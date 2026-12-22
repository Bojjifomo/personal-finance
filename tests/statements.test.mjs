import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/index.mjs';
import { initDatabase } from '../server/db.mjs';
import { parseStatement } from '../server/bca-parser.mjs';
import { buildFundMonthlySummary } from '../scripts/export-fund-summary.mjs';

const fixture = name => readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8');
const csv = fixture('bca-debit.csv');
const debit = fixture('bca-debit-pdf.txt');
const credit = fixture('bca-cc-pdf.txt');
const header = 'Tanggal,Keterangan,Jumlah,DB/CR,Saldo';
const rows = (...lines) => ['Periode,01/12/2026 - 31/12/2026', header, ...lines].join('\n');
const encode = text => Buffer.from(text).toString('base64');
const ref = ({ id, version }) => ({ id, version });

async function setup(t) {
  const { app, db, stop } = createApp({ dbPath: ':memory:', inboxDir: '' });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await stop();
    db.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  let session = '';
  async function request(path, method = 'GET', body, status = 200) {
    const binary = Buffer.isBuffer(body);
    const response = await fetch(base + path, {
      method,
      headers: {
        'Content-Type': binary ? 'application/octet-stream' : 'application/json',
        'X-Saku-Session': session,
      },
      body: binary ? body : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, method + ' ' + path + ' ' + (data.error || ''));
    if (path.startsWith('statements/') && status === 200) {
      assert.equal(response.headers.get('cache-control'), 'no-store');
    }
    return data;
  }
  const api = (path, ...args) => request('statements/' + path, ...args);
  const upload = text => api('import', 'POST', Buffer.from(text));
  const items = async status => (await api('items' + (status ? '?status=' + status : ''))).items;
  const cat = name => db.prepare('SELECT id FROM categories WHERE name = ?').get(name).id;
  return {
    db, api, upload, items, request,
    unlock: async pin => { session = (await request('auth/unlock', 'POST', { pin })).token; },
    fund: () => buildFundMonthlySummary(db, '2026-12'),
    food: cat('Food'), coffee: cat('Coffee & Nongkrong'), bank: cat('Bank Admin'),
  };
}

test('KlikBCA CSV accepts quoted multiline descriptions, embedded DB and separate CR, and strips totals', () => {
  const result = parseStatement('\uFEFF' + csv.replaceAll('\n', '\r\n'));
  assert.equal(result.sourceType, 'bca_debit');
  assert.equal(result.periodStart, '2026-12-01');
  assert.equal(result.periodEnd, '2026-12-31');
  assert.deepEqual(result.rows.map(row => row.amount), [185000, 250000, 350000, 2000000, 15000, 100000]);
  assert.deepEqual(result.rows.map(row => row.direction), ['DB', 'DB', 'DB', 'DB', 'DB', 'CR']);
  assert.match(result.rows[0].rawDescription, /TOKO BERKAH/);
  assert.match(result.rows[1].rawDescription, /BUDI SANTOSO/);
  assert.equal(result.rows[2].date, '2026-12-04');
});

test('Debit PDF text skips repeated headers, balances and branch numbers, retaining merchant continuations', () => {
  const result = parseStatement(debit);
  assert.equal(result.sourceType, 'bca_debit');
  assert.deepEqual(result.rows.map(row => row.amount), [185000, 85000, 350000, 2000, 400]);
  assert.match(result.rows[0].rawDescription, /TOKO BERKAH/);
  assert.doesNotMatch(result.rows[1].rawDescription, /HALAMAN|PERIODE|TANGGAL|SALDO/i);
  assert.equal(result.rows[3].direction, 'CR');
});

test('CC PDF uses transaction date across New Year and counts only the billed IDR installment and FX values', () => {
  const result = parseStatement(credit);
  assert.equal(result.sourceType, 'bca_cc');
  assert.deepEqual(result.rows.map(row => row.amount), [250000, 100000, 300000, 10000, 125000, 350000, 50000]);
  assert.equal(result.rows[1].date, '2026-12-31');
  assert.equal(result.rows[1].postedDate, '2027-01-02');
  assert.ok(result.rows[2].flags.includes('installment'));
  assert.deepEqual(result.rows.slice(-2).map(row => row.direction), ['CR', 'CR']);
});

test('Invalid dates and missing years fail closed, including a bad row after a valid row', () => {
  const valid = '02/12,QRIS TEST,50000,DB,100000';
  assert.throws(() => parseStatement(header + '\n' + valid), /needs_period/);
  assert.throws(() => parseStatement(rows(valid, '32/12,QRIS TEST,50000,DB,50000')), /invalid_statement/);
  assert.throws(() => parseStatement(rows(valid, '03/12,QRIS TEST,oops,DB,50000')), /invalid_statement/);
});

test('Migration is additive and repeatable for a populated legacy ledger', t => {
  const dir = mkdtempSync(join(tmpdir(), 'saku-migration-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'legacy.db');
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE transactions (
      id INTEGER PRIMARY KEY, date TEXT, time TEXT, description TEXT, category_id INTEGER,
      amount INTEGER, account TEXT, is_impulsive INTEGER, impulse_trigger TEXT, note TEXT,
      created_at TEXT, secondary_category_id INTEGER, secondary_amount INTEGER, receipt_meta TEXT
    );
    INSERT INTO transactions VALUES
      (77, '2026-12-03', '12:10', 'Lunch', 1, 70000, 'Cash', 0, NULL, NULL,
       '2026-12-03', 8, 20000, '{"source":"receipt"}');
  `);
  old.close();
  for (let pass = 0; pass < 2; pass++) {
    const { db } = initDatabase(file);
    try {
      assert.equal(db.prepare('SELECT receipt_meta FROM transactions WHERE id=77').get().receipt_meta, '{"source":"receipt"}');
      const summary = buildFundMonthlySummary(db, '2026-12');
      assert.equal(summary.tx_count, 1);
      assert.equal(summary.totals.needs_idr, 50000);
      assert.equal(summary.totals.wants_idr, 20000);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      for (const table of ['statement_imports', 'statement_items', 'merchant_rules']) {
        assert.equal(db.prepare('SELECT count(*) n FROM ' + table).get().n, 0);
      }
    } finally {
      db.close();
    }
  }
});

test('PIN middleware covers every statement endpoint and preserves X-Saku-Session unlock', async t => {
  const { api, request, unlock, upload } = await setup(t);
  await request('settings', 'PUT', { new_pin: '2864' });
  for (const [method, paths] of Object.entries({
    GET: ['items', 'items/1', 'imports', 'rules', 'inbox', 'exclusions'],
    POST: ['import', 'imports/1/unlock', 'imports/1/period', 'items/1/ignore', 'commit', 'approve-ready'],
    PUT: ['rules/1', 'exclusions'],
    PATCH: ['items/1'],
    DELETE: ['rules/1'],
  })) {
    for (const path of paths) {
      const body = method === 'GET' ? undefined : {};
      assert.equal((await api(path, method, body, 401)).error, 'locked');
    }
  }
  await unlock('2864');
  assert.equal((await api('imports')).imports.length, 0);
  assert.equal((await upload(csv)).import.status, 'staged');
  assert.equal((await api('inbox')).enabled, false);
});

test('Missing period needs explicit resolution and stages only after resubmitting the same file', async t => {
  const { api, upload, items } = await setup(t);
  const text = header + '\n01/12,QRIS TEST,50000,DB,100000';
  const card = (await upload(text)).import;
  assert.equal(card.status, 'needs_period');
  assert.equal((await items()).length, 0);
  const mismatch = await api('imports/' + card.id + '/period', 'POST', {
    period: '2026-12', data: encode(text + '\n'),
  }, 409);
  assert.equal(mismatch.error, 'file_mismatch');
  const result = await api('imports/' + card.id + '/period', 'POST', { period: '2026-12', data: encode(text) });
  assert.equal(result.import.status, 'staged');
  assert.equal(result.import.id, card.id);
  assert.equal((await items())[0].tx_date, '2026-12-01');
});

test('Debit and CC overlap, settlement exclusions, fees and person transfers never silently enter the ledger', async t => {
  const { api, upload, items, fund, bank } = await setup(t);
  await upload(csv);
  const overlap = (await upload(debit)).import;
  assert.equal(overlap.duplicate_count, 1);
  await upload(credit);
  const pending = await items();
  const ignored = await items('ignored');
  assert.equal(pending.length + ignored.length, 6 + 5 - 1 + 7);
  assert.equal(ignored.length, 8); // three CSV, three debit PDF and two CC rows
  const settlements = ignored.filter(item => item.reasons.includes('cc_settlement'));
  assert.equal(settlements.length, 3);
  assert.equal(settlements.filter(item => item.account === 'BCA').length, 2);
  const transfer = pending.find(item => item.reasons.includes('person_transfer'));
  assert.equal(transfer.status, 'needs_review');
  assert.equal(transfer.amount, 250000);
  assert.ok(pending.every(item => !('raw_desc' in item)));
  assert.match((await api('items/' + transfer.id)).item.raw_desc, /BUDI SANTOSO/);
  for (const amount of [10000, 125000, 15000]) {
    const fee = pending.find(item => item.amount === amount);
    assert.equal(fee.category_id, bank);
    assert.equal(fee.status, 'auto_ready');
    assert.ok(fee.confidence >= 0.8);
  }
  assert.equal(pending.find(item => item.amount === 300000).account, 'Kartu Kredit');
  assert.equal(fund().tx_count, 0);
});

test('File hash and deterministic occurrence numbers retain two genuine purchases across replays', async t => {
  const { db, api, upload, items, fund, food } = await setup(t);
  const line = '02/12,QRIS MITRA UNIK,51000,DB,';
  const batch = rows(line + '51000', line + '0');
  assert.equal((await upload(batch)).duplicate, false);
  assert.equal((await upload(batch)).duplicate, true);
  assert.equal((await api('imports')).imports.length, 1);
  const pending = await items();
  assert.equal(pending.length, 2);
  const records = db.prepare('SELECT occurrence_idx, fingerprint FROM statement_items ORDER BY occurrence_idx').all();
  assert.deepEqual(records.map(row => row.occurrence_idx), [0, 1]);
  for (const row of records) {
    const key = 'bca_debit|2026-12-02|51000|DB QRIS MITRA UNIK|' + row.occurrence_idx;
    assert.equal(row.fingerprint, createHash('sha256').update(key).digest('hex'));
  }
  const payload = { items: pending.map(item => ({ ...ref(item), category_id: food })) };
  assert.equal((await api('commit', 'POST', payload)).committed, 2);
  assert.equal((await api('commit', 'POST', payload)).committed, 0);
  const overlap = await upload(rows(line + '51000', line + '0', '03/12,QRIS MITRA BARU,56000,DB,0'));
  assert.equal(overlap.import.duplicate_count, 2);
  assert.equal((await items()).length, 1);
  assert.equal(fund().totals.spending_idr, 102000);
  // Ledger deletions must not resurrect rows on a later re-import.
  db.exec('DELETE FROM transactions');
  assert.equal((await upload(batch + '\n')).import.duplicate_count, 2);
  assert.equal(fund().tx_count, 0);
});

test('Atomic decisions validate splits and stale versions before writing transactions or rules', async t => {
  const { api, items, upload, fund, food, coffee } = await setup(t);
  await upload(rows('02/12,QRIS MITRA UNIK,100000,DB,50000', '03/12,QRIS GRIYA BARU,50000,DB,0'));
  const [first, second] = await items();
  const decision = { ...ref(first), category_id: food, remember: true };
  await api('commit', 'POST', { items: [decision, {
    ...ref(second), category_id: food, secondary_category_id: coffee, secondary_amount: second.amount,
  }] }, 422);
  assert.equal(fund().tx_count, 0);
  assert.equal((await api('rules')).rules.length, 0);
  const split = (await api('items/' + second.id, 'PATCH', {
    version: second.version, category_id: food, secondary_category_id: coffee, secondary_amount: 20000,
    is_impulsive: true, impulse_trigger: 'Late Night',
  })).item;
  assert.ok(split.version > second.version);
  await api('commit', 'POST', { items: [decision, ref(second)] }, 409);
  assert.equal(fund().tx_count, 0);
  assert.equal((await api('rules')).rules.length, 0);
  await api('commit', 'POST', { items: [decision, ref(split)] });
  const summary = fund();
  assert.equal(summary.tx_count, 2);
  assert.equal(summary.totals.spending_idr, 150000);
  assert.equal(summary.totals.needs_idr, 130000);
  assert.equal(summary.totals.wants_idr, 20000);
  assert.equal(summary.totals.impulsive_idr, second.amount);
  assert.equal((await items('committed')).length, 2);
  assert.equal((await api('rules')).rules[0].action, 'assign_category');
});

test('Learn, apply, edit and delete source-specific merchant rules without storing prior split amounts', async t => {
  const { api, items, upload, food, coffee, fund } = await setup(t);
  const batch = day => rows(
    day + '/12,QRIS ANGKASA UNIK,82000,DB,50000',
    day + '/12,QRIS BINTANG UNIK,50000,DB,0'
  );
  await upload(batch('02'));
  const review = await items('needs_review');
  const purchase = review.find(item => item.amount === 82000);
  const skip = review.find(item => item.amount === 50000);
  await api('items/' + skip.id + '/ignore', 'POST', { version: skip.version, remember: true });
  await api('commit', 'POST', { items: [{
    ...ref(purchase), remember: true, category_id: food, secondary_category_id: coffee, secondary_amount: 25000,
  }] });
  const { rules } = await api('rules');
  assert.equal(rules.length, 2);
  const ignore = rules.find(rule => rule.action === 'auto_ignore');
  const assign = rules.find(rule => rule.action === 'assign_category');
  assert.equal(assign.category_id, food);
  assert.equal(ignore.source_type, 'bca_debit');
  await upload(batch('08'));
  const ready = await items('auto_ready');
  assert.equal(ready.length, 1);
  assert.equal(ready[0].category_id, food);
  assert.equal(ready[0].secondary_amount, 0);
  assert.equal(ready[0].secondary_category_id, null);
  assert.equal((await items('ignored')).length, 2);
  assert.equal(fund().tx_count, 1);
  assert.equal((await api('approve-ready', 'POST', { items: ready.map(ref) })).committed, 1);
  assert.equal(fund().tx_count, 2);
  await api('import', 'POST', {
    sourceType: 'bca_cc', period: '2026-12', data: encode('08/12 09/12 BINTANG UNIK JAKARTA ID  50.000,00'),
  });
  const cardPurchase = (await items()).find(item => item.source_type === 'bca_cc');
  assert.equal(cardPurchase.merchant_key, ignore.merchant_key);
  await api('rules/' + ignore.id, 'PUT', { action: 'assign_category', category_id: coffee });
  await api('rules/' + assign.id, 'DELETE');
  await upload(batch('10'));
  assert.equal((await items()).find(item => item.amount === 50000 && item.source_type === 'bca_debit').category_id, coffee);
  assert.equal((await api('rules')).rules.length, 1);
});

test('Transfer exclusions use configured aliases and whole keywords, anomalies override automatic approval', async t => {
  const { api, upload, items } = await setup(t);
  const config = await api('exclusions');
  assert.ok(config.keywords.includes('RDN'));
  await api('exclusions', 'PUT', {
    aliases: ['SARI UTAMI'], keywords: [...config.keywords, 'INVESTASI X'], threshold: 200000,
  });
  await upload(rows(
    '01/12,TRSF E-BANKING DB SARI UTAMI,100000,DB,600000',
    '02/12,TRSF E-BANKING DB INVESTASI X,100000,DB,500000',
    '03/12,TRSF E-BANKING DB INDODAX,100000,DB,400000',
    '04/12,QRIS TOKO PINTU,50000,DB,350000',
    '05/12,BIAYA ADM,350000,DB,0'
  ));
  const ignore = await items('ignored');
  assert.equal(ignore.length, 3);
  assert.ok(ignore.some(item => item.reasons.includes('self_transfer')));
  assert.equal(ignore.filter(item => item.reasons.includes('investment')).length, 2);
  const pending = await items();
  assert.equal(pending.length, 2);
  const anomaly = pending.find(item => item.amount === 350000);
  assert.equal(anomaly.status, 'needs_review');
  assert.ok(anomaly.reasons.includes('large_anomaly'));
});

test('Manual QRIS duplicate window is inclusive at ±1 day and requires explicit confirmation', async t => {
  const { api, upload, items, request, food, fund } = await setup(t);
  for (const day of ['03', '04', '06', '07']) {
    await request('transactions', 'POST', {
      date: '2026-12-' + day, description: 'Manual', account: 'QRIS / GoPay', amount: 15000, category_id: food,
    }, 201);
  }
  await upload(rows('05/12,BIAYA ADM,15000,DB,0'));
  const [item] = await items();
  assert.equal(item.status, 'needs_review');
  assert.ok(item.reasons.includes('possible_duplicate'));
  const { candidates } = await api('items/' + item.id);
  assert.deepEqual(candidates.map(row => row.date).sort(), ['2026-12-04', '2026-12-06']);
  await api('commit', 'POST', { items: [ref(item)] }, 409);
  assert.equal(fund().tx_count, 4);
  await api('commit', 'POST', { items: [{ ...ref(item), confirm_duplicate: true }] });
  assert.equal(fund().tx_count, 5);
});

test('Ready batch rechecks manual duplicates created after staging and rolls back', async t => {
  const { api, upload, items, request, food, fund } = await setup(t);
  await upload(rows('05/12,BIAYA ADM,15000,DB,20000', '06/12,BIAYA ADM,20000,DB,0'));
  const ready = await items('auto_ready');
  assert.equal(ready.length, 2);
  await request('transactions', 'POST', {
    date: ready[1].tx_date, description: 'Manual', account: 'BCA', amount: ready[1].amount, category_id: food,
  }, 201);
  await api('approve-ready', 'POST', { items: ready.map(ref) }, 409);
  assert.equal(fund().tx_count, 1);
  assert.equal((await items('committed')).length, 0);
  const [warning] = await items('needs_review');
  assert.equal(warning.id, ready[1].id);
  assert.ok(warning.reasons.includes('possible_duplicate'));
  assert.equal((await items('auto_ready')).length, 1);
  await api('commit', 'POST', { items: [{ ...ref(warning), confirm_duplicate: true }] });
  assert.equal(fund().tx_count, 2);
});

test('A parse failure retains only safe metadata and a debit total mismatch blocks bulk approval', async t => {
  const { api, upload, items, db, fund } = await setup(t);
  const bad = rows('01/12,BIAYA ADM,15000,DB,100000', '02/12,PRIVATE_SENTINEL,not-an-amount,DB,0');
  const result = await upload(bad);
  assert.equal(result.import.status, 'failed');
  assert.equal(result.import.error_code, 'invalid_statement');
  assert.doesNotMatch(JSON.stringify(await api('imports')), /PRIVATE_SENTINEL/);
  assert.equal(db.prepare('SELECT count(*) n FROM statement_items').get().n, 0);
  await upload(csv.replace('2,800,000.00', '2,900,000.00'));
  const fee = (await items()).find(item => item.amount === 15000);
  assert.equal(fee.status, 'needs_review');
  assert.ok(fee.reasons.includes('totals_mismatch'));
  await api('approve-ready', 'POST', { items: [ref(fee)] }, 409);
  assert.equal(fund().tx_count, 0);
});

test('Bank files cannot enter the existing spreadsheet or cloud image import paths', async t => {
  const { request, fund } = await setup(t);
  await request('import/csv', 'POST', { csvText: rows('02/12/2026,QRIS TEST,15000,DB,0') }, 422);
  for (const data of [csv, '%PDF-1.7']) {
    await request('scan-receipt', 'POST', { imageBase64: encode(data), mimeType: 'image/jpeg' }, 422);
  }
  assert.equal(fund().tx_count, 0);
});

test('Extra identical rows in an overlapping export require review, duplicate IDs cannot be committed twice', async t => {
  const { upload, items, api, fund } = await setup(t);
  const fee = '20/12,BIAYA ADM,12500,DB,100000';
  await upload(rows(fee));
  const result = await upload(rows(fee, fee));
  assert.equal(result.import.duplicate_count, 1);
  const [extra] = await items('needs_review');
  assert.ok(extra.reasons.includes('ambiguous_occurrence'));
  await api('commit', 'POST', { items: [ref(extra), ref(extra)] }, 422);
  assert.equal(fund().tx_count, 0);
});

test('Real-world BCA Debit PDF handles non-zero sen, unmarked credits, wrapped PERIODE, and multi-line PDFKit layout', () => {
  const realDebitPdf = [
    'REKENING TAHAPAN XPRESI',
    'KCP SUDIRMAN',
    'PERIODE',
    ': DESEMBER 2026',
    'HALAMAN : 1 / 2',
    'TANGGAL',
    'KETERANGAN',
    'CBG',
    'MUTASI',
    'SALDO',
    '01/12 SALDO AWAL 5,000,000.43',
    '02/12',
    'TRSF E-BANKING DB',
    '0212/FTSCY/WS95011',
    '185000.00',
    'WARUNG KOPI KENANGAN',
    '0000',
    '185,000.00 DB',
    '4,815,000.43',
    '05/12 SETORAN TUNAI 500,000.00 5,315,000.43',
    '31/12 BUNGA 1,234.56 5,316,234.99',
    '31/12 PAJAK BUNGA 246.91 DB 5,315,988.08',
    'CATATAN : APABILA DALAM 14 HARI TIDAK ADA SANGGAHAN',
    'HALO BCA 1500888',
  ].join('\n');

  const res = parseStatement(realDebitPdf);
  assert.equal(res.sourceType, 'bca_debit');
  assert.equal(res.periodStart, '2026-12-01');
  assert.equal(res.periodEnd, '2026-12-31');
  assert.deepEqual(res.rows.map(r => r.amount), [185000, 500000, 1235, 247]);
  assert.deepEqual(res.rows.map(r => r.direction), ['DB', 'CR', 'CR', 'DB']);
  assert.match(res.rows[0].rawDescription, /WARUNG KOPI KENANGAN/);
});

test('Real-world KlikBCA CSV accepts Tanggal Transaksi header and skips PEND rows', () => {
  const realKlikCsv = [
    'Informasi Rekening',
    'Periode,01/12/2026 - 22/12/2026',
    '"Tanggal Transaksi","Keterangan","Cabang","Jumlah","Saldo"',
    "'02/12,\"QRIS KOPI TUKU\",0000,\"42,000.00 DB\",\"4,958,000.00\"",
    "'PEND,\"QRIS PENDING MERCHANT\",0000,\"50,000.00 DB\",\"4,908,000.00\"",
    'Saldo Awal,5000000.00',
  ].join('\n');

  const res = parseStatement(realKlikCsv);
  assert.equal(res.sourceType, 'bca_debit');
  assert.equal(res.rows.length, 1);
  assert.equal(res.rows[0].amount, 42000);
  assert.equal(res.rows[0].direction, 'DB');
});

test('Real-world BCA Credit Card PDF handles DD-DES dates, header due dates, CR without space, and legal footers', () => {
  const realCcPdf = [
    'PT. BANK CENTRAL ASIA TBK',
    'LAPORAN TAGIHAN KARTU KREDIT',
    'TANGGAL CETAK TAGIHAN',
    '15 DESEMBER 2026',
    'TANGGAL JATUH TEMPO',
    '05/01/2027',
    'KREDIT LIMIT 25.000.000',
    'PEMBAYARAN MINIMUM 500.000',
    'TGL. TRANSAKSI TGL. PEMBUKUAN KETERANGAN JUMLAH (RP)',
    '04-DES 05-DES STARBUCKS GRAND INDONESIA 68.000',
    '07-DES',
    '08-DES',
    'UNIQLO SENAYAN CITY JAKARTA',
    '499.000,50',
    '10-DES 11-DES PEMBAYARAN - THANK YOU 1.500.000,00CR',
    'SUB TOTAL 567.001',
    'REWARD BCA : 12.500',
    'APABILA DALAM 14 HARI SEJAK TANGGAL CETAK',
    'HALO BCA 1500888',
  ].join('\n');

  const res = parseStatement(realCcPdf);
  assert.equal(res.sourceType, 'bca_cc');
  assert.deepEqual(res.rows.map(r => r.date), ['2026-12-04', '2026-12-07', '2026-12-10']);
  assert.deepEqual(res.rows.map(r => r.amount), [68000, 499001, 1500000]);
  assert.deepEqual(res.rows.map(r => r.direction), ['DB', 'DB', 'CR']);
});

