import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/index.mjs';
import { scrub, shape } from '../server/activity.mjs';
import { tidyMerchant } from '../server/statement-rules.mjs';

const noon = new Date(2026, 11, 24, 12).getTime();

async function setup(t, { pin = '' } = {}) {
  const before = process.env.APP_PIN;
  process.env.APP_PIN = pin;
  const time = { now: noon };
  const { app, db, stop, activity } = createApp({ dbPath: ':memory:', inboxDir: '', clock: () => time.now });
  if (before === undefined) delete process.env.APP_PIN; else process.env.APP_PIN = before;
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await stop();
    db.close();
  });
  const call = async (path, body, headers = {}, method = body ? 'POST' : 'GET') => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body),
    });
    const data = await res.json();
    await new Promise((resolve) => setTimeout(resolve, 5)); // The row is written when the response closes.
    return { status: res.status, data };
  };
  const upload = (text) => call('/api/statements/import', { data: Buffer.from(text).toString('base64') });
  const report = async () => (await call('/api/activity')).data.report;
  return { db, time, call, upload, report, activity };
}

const header = 'Tanggal,Keterangan,Cabang,Jumlah,,Saldo\n';

test('a statement that cannot be read leaves its cause and layout, never its contents', async (t) => {
  const { upload, report, call } = await setup(t);
  const { data } = await upload(header + '01/12/2026,TRSF E-BANKING DB 1212/FTSCY/WS95031 750000.00 RINA MELATI,0000,"750,000.00",XX,"9,123,456.00"\n');
  assert.equal(data.import.status, 'failed');
  const text = await report();
  assert.match(text, /\[error\] statement impor/);
  assert.match(text, /tahap=memahami isi/);
  assert.match(text, /di bca-parser\.mjs:\d+:\d+/);
  assert.match(text, /TRSF E-BANKING DB 9999\/FTSCY\/WS99999/);
  assert.doesNotMatch(text, /RINA|MELATI|750[.,]?000|123[.,]?456|1212|95031/i);
  assert.equal((await call('/api/activity')).data.errors, 1);
});

test('the report holds the sequence of actions without names, amounts or secrets', async (t) => {
  const { db, call, upload, report } = await setup(t);
  await call('/api/transactions', { date: '2026-12-24', time: '10:00', description: 'Kado Rahasia Sinta', category_id: 1, amount: 987654, account: 'BCA' });
  await call('/api/transactions', { date: '2026-12-24', description: 'Dompet Sinta', category_id: 1, amount: 0 });
  await upload(header + '02/12/2026,QRIS 1234567890 TOKO SINTA,0000,"45,000.00",DB,"1,000,000.00"\n');
  await call('/api/statements/imports/1/unlock', { password: 'rahasia17081945' });
  await call('/api/quick-add', { amount: 5000, token: 'token-salah-123' }, { 'x-quick-add-token': 'token-salah-123' });
  await call('/api/activity', { events: [
    { event: 'layar', screen: 'ledger', at: '11:59:01' },
    { event: 'error', screen: 'ledger', message: 'Unexpected token \'S\', "Sinta 987654"... is not valid JSON', stack: 'at x (https://saku.example/assets/index-abc.js:10:2345)' },
    { event: 'error', message: "Cannot read properties of undefined (reading 'amount')" },
    { event: 'hack', message: 'ignored' },
  ] });
  const text = await report();
  assert.match(text, /POST \/api\/transactions .*status=201/);
  assert.match(text, /status=400 .*kiriman=.*description:teks\(12\).*amount:0/);
  assert.match(text, /impor .*terbaca=1 .*dipilah=needs_review 1/);
  assert.match(text, /POST \/api\/statements\/imports\/:id\/unlock/);
  assert.match(text, /reading 'amount'/);
  assert.match(text, /index-abc\.js:10:2345/);
  assert.match(text, /## Kegiatan terakhir\n11:59:01 \[info\] app layar/, 'Phone events are ordered by when they happened');
  assert.match(text, /Kecepatan: laporan \d+ ms, arus kas \d+ ms, antrean \d+ ms/);
  assert.doesNotMatch(text, /sinta|987|45[.,]000|rahasia|token-salah|hack|saku\.example/i);
  const stored = JSON.stringify(db.prepare('SELECT * FROM activity_log').all());
  assert.doesNotMatch(stored, /sinta|987654|rahasia|token-salah/i, 'Nothing private may be stored either');
});

test('an internal failure is traced to a file and line', async (t) => {
  const { db, call, report } = await setup(t);
  db.exec('ALTER TABLE monthly_budgets RENAME TO hilang');
  assert.equal((await call('/api/report')).status, 500);
  const text = await report();
  assert.match(text, /\[error\] api GET \/api\/report .*sebab=Error: no such table: monthly_budgets\n\s+di (?:db|analytics)\.mjs:\d+:\d+/);
  assert.match(text, /laporan GAGAL/);
});

test('notes keep the user\'s words and everything disappears when the day changes', async (t) => {
  const { db, time, call, report } = await setup(t);
  assert.equal((await call('/api/activity/note', { text: '  ' })).status, 400);
  assert.equal((await call('/api/activity/note', { text: 'Tombol Catat tidak jalan', screen: 'statements' })).status, 201);
  assert.match(await report(), /## Catatan\n12:00:00 \(statements\) Tombol Catat tidak jalan/);
  time.now = noon + 11.9 * 3600_000;
  assert.match(await report(), /Tombol Catat/);
  time.now = noon + 12.1 * 3600_000;
  assert.doesNotMatch(await report(), /Tombol Catat/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM activity_log').get().n, 0);
});

test('the log stays small, merges repeats and keeps errors longest', async (t) => {
  const { db, activity } = await setup(t);
  activity.record('app', 'error', { n: 'first' }, { level: 'error' });
  activity.record('catatan', 'catatan', { teks: 'a' });
  for (let i = 0; i < 700; i++) activity.record('app', 'layar', { screen: i % 2 ? 'a' : 'b' });
  for (let i = 0; i < 30; i++) activity.record('app', 'offline', {}, { level: 'gagal' });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM activity_log').get().n, 500);
  assert.equal(db.prepare("SELECT count FROM activity_log WHERE event='offline'").get().count, 30);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM activity_log WHERE level='error' OR source='catatan'").get().n, 2);
});

test('the backlog needs the PIN and never blocks the app when it fails', async (t) => {
  const locked = await setup(t, { pin: '2468' });
  assert.equal((await locked.call('/api/activity')).status, 401);
  assert.equal((await locked.call('/api/activity', { events: [] })).status, 401);
  assert.equal((await locked.call('/api/auth/unlock', { pin: '1357' })).status, 401);
  assert.doesNotMatch(JSON.stringify(locked.db.prepare('SELECT * FROM activity_log').all()), /1357/);
  locked.db.exec('DROP TABLE activity_log');
  const { status, data } = await locked.call('/api/auth/unlock', { pin: '2468' });
  assert.equal(status, 200);
  assert.equal((await locked.call('/api/report', undefined, { 'x-saku-session': data.token })).status, 200);
});

test('error text and line layouts lose names and numbers', () => {
  assert.equal(scrub('gagal di "Toko Sinta" 1.250.000 lihat https://x.y/z a@b.co'), 'gagal di "…" # lihat URL EMAIL');
  assert.equal(shape('01/12 TRSF E-BANKING DB Budi Santoso 1,250,000.00'), '99/99 TRSF E-BANKING DB A 9,999.99');
});

test('one shop keeps one name across dates, and older rules still match', async (t) => {
  assert.equal(tidyMerchant('TRANSAKSI DEBIT TGL: 04/12 QR 014 00000.00INDOMARET'), 'INDOMARET');
  assert.equal(tidyMerchant('.00 BUDI SANTOSO'), 'BUDI SANTOSO');
  assert.equal(tidyMerchant('39358/OVO - -'), 'OVO');
  assert.equal(tidyMerchant('TARIKAN ATM 03/12'), 'TARIKAN ATM');
  assert.equal(tidyMerchant('7 ELEVEN'), '7 ELEVEN');
  const { db, call, upload } = await setup(t);
  const id = (name) => db.prepare('SELECT id FROM categories WHERE name=?').get(name).id;
  const rows = () => db.prepare('SELECT * FROM statement_items ORDER BY id').all().map((r) => ({ ...r, reasons: JSON.parse(r.reasons) }));
  await upload(header + '03/12/2026,TRANSAKSI DEBIT TGL: 03/12 QR 014 00000.00LUMINA SENJA,0000,"45,000.00",DB,0\n');
  const [first] = rows();
  await call('/api/statements/commit', { items: [{ id: first.id, version: first.version, category_id: id('Food'), remember: true }] });
  db.prepare("INSERT INTO merchant_rules (source_type,merchant_key,action,category_id) VALUES ('bca_debit','KARTU DEBIT RIMBA KELANA','assign_category',?)").run(id('Shopping'));
  await upload(header + [
    '09/12/2026,TRANSAKSI DEBIT TGL: 09/12 QR 014 00000.00LUMINA SENJA,0000,"46,000.00",DB,0',
    '10/12/2026,KARTU DEBIT RIMBA KELANA,0000,"47,000.00",DB,0',
    '11/12/2026,KARTU KREDIT/PL BCA CARD,0000,"900,000.00",DB,0',
    '12/12/2026,TRSF E-BANKING DB 1212/FTFVA/WS95031 39358/OVO - -,0000,"100,000.00",DB,0',
    '13/12/2026,TRSF E-BANKING DB 1312/FTSCY/WS95031 50000.00 BUDI SANTOSO,0000,"50,000.00",DB,0',
  ].join('\n'));
  const [, shop, legacy, card, wallet, person] = rows();
  assert.deepEqual([shop.status, shop.category_id], ['auto_ready', id('Food')]);
  assert.deepEqual([legacy.status, legacy.category_id], ['auto_ready', id('Shopping')]);
  assert.equal(card.status, 'needs_review');
  assert.ok(card.reasons.includes('cc_payment'));
  assert.ok(wallet.reasons.includes('ewallet_topup') && !wallet.reasons.includes('person_transfer'));
  assert.ok(person.reasons.includes('person_transfer'));
});
