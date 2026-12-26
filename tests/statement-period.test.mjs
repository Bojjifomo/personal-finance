import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/index.mjs';
import { parseWithPeriod, unreadRows } from '../server/statement-period.mjs';

const now = Date.UTC(2026, 11, 24);
const dates = (parsed) => parsed.rows.map((row) => row.date);
// PDF text often lists all labels first and their values much later.
const card = (values) => ['KARTU KREDIT BCA', 'NOMOR CUSTOMER', 'TANGGAL REKENING', 'TANGGAL JATUH TEMPO', 'BATAS KREDIT',
  '12345678', '10.000.000', '25.000.000', ...values, 'TANGGAL TRANSAKSI TANGGAL PEMBUKUAN KETERANGAN JUMLAH',
  '24-OKT 26-OKT LUMINA SENJA JAKARTA ID 150.000', '02-NOV 03-NOV RIMBA KELANA BANDUNG ID 75.000',
  '18-NOV 19-NOV KOPI ANGKASA JAKARTA ID 45.000'].join('\n');

test('a November card bill with October rows resolves by itself', () => {
  const parsed = parseWithPeriod(card(['20 NOVEMBER 2026', '05 DESEMBER 2026']), { now });
  assert.equal(parsed.sourceType, 'bca_cc');
  assert.deepEqual(dates(parsed), ['2026-10-24', '2026-11-02', '2026-11-18']);
  assert.equal(parsed.periodEnd, '2026-11-20');
  assert.ok(parsed.rows.every((row) => !row.flags.includes('period_guessed')));
});

test('choosing November no longer rejects its October rows', () => {
  for (const period of ['2026-11', '2026-11-01/2026-11-30']) {
    assert.deepEqual(dates(parseWithPeriod(card([]), { period, now })), ['2026-10-24', '2026-11-02', '2026-11-18']);
  }
});

test('years follow the bill across New Year, and unrelated dates do not win', () => {
  const text = card(['20 JANUARI 2026', '05 FEBRUARI 2026', 'ANGGOTA SEJAK 14 MARET 2019', 'PROMO S/D 30 JUNI 2026'])
    .replace('24-OKT 26-OKT', '24-DES 26-DES').replace('02-NOV 03-NOV', '31-DES 02-JAN').replace('18-NOV 19-NOV', '18-JAN 19-JAN');
  assert.deepEqual(dates(parseWithPeriod(text, { now })), ['2025-12-24', '2025-12-31', '2026-01-18']);
});

test('an old instalment date keeps its own month', () => {
  const text = card(['20 NOVEMBER 2026']) + '\n15-JUN 19-NOV CICILAN 5/12 TOKO ANGKASA 200.000';
  assert.equal(dates(parseWithPeriod(text, { now })).at(-1), '2026-06-15');
});

test('a debit statement takes its month from the document', () => {
  const text = ['REKENING TAHAPAN', 'PERIODE', 'NOMOR REKENING', 'HALAMAN', 'MATA UANG', '1234567890', '1 / 2', 'IDR', 'NOVEMBER 2026',
    'TANGGAL KETERANGAN CBG MUTASI SALDO', '01/11 QRIS LUMINA SENJA 50,000.00 DB 950,000.00', '30/11 BIAYA ADM 15,000.00 DB 935,000.00'].join('\n');
  const parsed = parseWithPeriod(text, { now });
  assert.deepEqual([parsed.periodStart, parsed.periodEnd], ['2026-11-01', '2026-11-30']);
  assert.deepEqual(dates(parsed), ['2026-11-01', '2026-11-30']);
});

test('without any year, only a PDF is assumed recent and every row is marked', () => {
  assert.throws(() => parseWithPeriod(card([]), { now }), /needs_period/);
  const parsed = parseWithPeriod(card([]), { now, assumeRecent: true });
  assert.deepEqual(dates(parsed), ['2026-10-24', '2026-11-02', '2026-11-18']);
  assert.ok(parsed.rows.every((row) => row.flags.includes('period_guessed')));
});

test('two possible years are marked for checking', () => {
  const parsed = parseWithPeriod(card(['20 NOVEMBER 2025', '20 NOVEMBER 2026']), { now });
  assert.ok(parsed.rows.every((row) => row.flags.includes('period_guessed')));
});

test('uploading an unfinished file again retries it', async (t) => {
  const { app, db, stop } = createApp({ dbPath: ':memory:', inboxDir: '' });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await stop();
    db.close();
  });
  const upload = async () => (await fetch(`http://127.0.0.1:${server.address().port}/api/statements/import`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: card(['20 NOVEMBER 2026']),
  })).json();
  assert.equal((await upload()).import.status, 'staged');
  // As left behind by the previous version.
  db.exec("DELETE FROM statement_items; UPDATE statement_imports SET status='needs_period', error_code='needs_period'");
  const again = await upload();
  assert.deepEqual([again.import.status, again.duplicate, again.import.id], ['staged', false, 1]);
  assert.equal((await upload()).duplicate, true);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM statement_items').get().n, 3);
});

test('dates written with spaces or short years still make a card bill', () => {
  for (const change of [(t) => t.replace(/^(\d\d)-(\w{3}) (\d\d)-(\w{3})/gm, '$1 $2 $3 $4'),
    (t) => t.replace(/^(\d\d-\w{3}) (\d\d-\w{3})/gm, '$1-26 $2-26')]) {
    const parsed = parseWithPeriod(change(card(['20 NOVEMBER 2026'])), { now });
    assert.equal(parsed.sourceType, 'bca_cc');
    assert.deepEqual(dates(parsed), ['2026-10-24', '2026-11-02', '2026-11-18']);
    assert.equal(unreadRows(change(card(['20 NOVEMBER 2026'])), parsed), 0);
  }
});

test('a bill read column by column stages nothing and says so', async (t) => {
  const columns = ['KARTU KREDIT BCA', '20 NOVEMBER 2026', '24-OKT', '02-NOV', '18-NOV', '26-OKT', '03-NOV', '19-NOV',
    'LUMINA SENJA', 'RIMBA KELANA', 'KOPI ANGKASA', '150.000', '75.000', '45.000'].join('\n');
  const { app, db, stop, activity } = createApp({ dbPath: ':memory:', inboxDir: '' });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await stop();
    db.close();
  });
  const origin = `http://127.0.0.1:${server.address().port}/api/`;
  const res = await (await fetch(origin + 'statements/import', {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: columns,
  })).json();
  assert.equal(res.import.status, 'failed');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM statement_items').get().n, 0);
  const report = activity.report();
  assert.match(report, /terbaca 1, terlewat 2/);
  assert.doesNotMatch(report, /LUMINA|150\.000/);
  assert.deepEqual(Object.keys(await (await fetch(origin + 'activity/version')).json()), ['server', 'app']);
});

test('a heading date right above the table does not swallow the first row', () => {
  const text = ['KARTU KREDIT BCA', 'TANGGAL REKENING', '20 NOVEMBER 2026', '24-OKT 26-OKT LUMINA SENJA 150.000', '18-NOV 19-NOV KOPI ANGKASA 45.000'].join('\n');
  assert.deepEqual(dates(parseWithPeriod(text, { now })), ['2026-10-24', '2026-11-18']);
});
