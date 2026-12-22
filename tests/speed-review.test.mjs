import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/index.mjs';

const header = 'Tanggal,Keterangan,Jumlah,DB/CR,Saldo';

async function setup(t) {
  const { app, db, stop } = createApp({ dbPath: ':memory:', inboxDir: '' });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await stop();
    db.close();
  });
  const api = async (path, method = 'GET', body, status = 200) => {
    const binary = Buffer.isBuffer(body);
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/statements/${path}`, {
      method, headers: { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' },
      body: binary ? body : JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, path + ' ' + (data.error || ''));
    return data;
  };
  const upload = (...lines) => api('import', 'POST', Buffer.from(['Periode,01/12/2026 - 31/12/2026', header, ...lines].join('\n')));
  const cat = (name) => db.prepare('SELECT id FROM categories WHERE name = ?').get(name).id;
  const count = (sql) => db.prepare(sql).get().n;
  return { db, api, upload, cat, count, ledger: () => count('SELECT COUNT(*) n FROM transactions') };
}
const line = (day, text, amount, direction = 'DB') => `${day}/12/2026,${text},${amount},${direction},0`;

test('groups share source and merchant, while rows needing judgement stay alone', async (t) => {
  const { db, api, upload } = await setup(t);
  db.prepare("INSERT INTO transactions (date, description, category_id, amount) VALUES ('2026-12-04', 'Tunai', 1, 41000)").run();
  await upload(
    line('01', 'QRIS 1234567890 LUMINA SENJA', 40000), line('02', 'QRIS 1234567891 LUMINA SENJA', 45000),
    line('03', 'QRIS 1234567892 LUMINA SENJA', 47000), line('04', 'QRIS 1234567893 LUMINA SENJA', 41000),
    line('05', 'QRIS 1234567894 LUMINA SENJA', 5000000),
    line('06', 'QRIS 1234567890', 10000), line('07', 'QRIS 1234567891', 11000),
    line('08', 'TRANSFER BUDI SANTOSO', 20000), line('09', 'TRANSFER BUDI SANTOSO', 21000),
  );
  const { groups, counts } = await api('groups');
  assert.equal(counts.needs_review, 9);
  assert.deepEqual(groups.map((g) => g.items.length), [3, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual([groups[0].merchant_key, groups[0].total, groups[0].source_type], ['LUMINA SENJA', 132000, 'bca_debit']);
  assert.doesNotMatch(JSON.stringify(groups), /raw_desc|fingerprint|1234567890/);
});

test('quick categories put this merchant first, then recent habits, and skip archived pos', async (t) => {
  const { db, api, upload, cat } = await setup(t);
  const add = db.prepare("INSERT INTO transactions (date, description, category_id, amount) VALUES ('2026-12-01', 'x', ?, 777)");
  for (const [name, n] of [['Shopping', 4], ['Pulsa', 3], ['Family', 5]]) for (let i = 0; i < n; i++) add.run(cat(name));
  db.exec("UPDATE categories SET is_archived = 1 WHERE name = 'Family'");
  await upload(line('01', 'QRIS 1234567890 LUMINA SENJA', 40000), line('02', 'QRIS 1234567890 LUMINA SENJA', 45000));
  const [first] = (await api('groups')).groups[0].items;
  assert.deepEqual((await api('groups')).groups[0].category_ids.slice(0, 2), [cat('Shopping'), cat('Pulsa')]);
  assert.equal((await api('groups')).groups[0].suggested_category_id, null, 'habit alone is not a suggestion');
  await api('commit', 'POST', { items: [{ id: first.id, version: first.version, category_id: cat('Supplies') }] });
  const { category_ids: ids, suggested_category_id: suggested } = (await api('groups')).groups[0];
  assert.equal(suggested, cat('Supplies'));
  assert.deepEqual(ids.slice(0, 2), [cat('Supplies'), cat('Shopping')]);
  assert.equal(ids.includes(cat('Family')), false);
  assert.equal(ids.length, 10);
});

test('one atomic commit records approvals, splits, ignores and rules, and replays safely', async (t) => {
  const { db, api, upload, cat, count, ledger } = await setup(t);
  await upload(line('01', 'QRIS 1234567890 LUMINA SENJA', 40000), line('02', 'QRIS 1234567890 LUMINA SENJA', 45000),
    line('03', 'QRIS 1234567890 ZORVA PELITA', 30000));
  const groups = (await api('groups')).groups;
  const [a, b] = groups[0].items;
  const [c] = groups[1].items;
  assert.equal(ledger(), 0, 'nothing is recorded before approval');
  const ref = ({ id, version }) => ({ id, version });
  const items = [
    { ...ref(a), action: 'approve', category_id: cat('Food'), secondary_category_id: cat('Shopping'), secondary_amount: 10000, remember: true },
    { ...ref(b), action: 'approve', category_id: cat('Food') },
    { ...ref(c), action: 'ignore' },
  ];
  const stale = [items[0], items[1], { ...items[2], version: 99 }];
  await api('commit', 'POST', { items: stale }, 409);
  await api('commit', 'POST', { items: [items[0], { ...items[1], category_id: 9999 }] }, 422);
  await api('commit', 'POST', { items: [{ ...items[0], action: 'delete' }] }, 422);
  await api('approve-ready', 'POST', { items: [{ ...items[2] }] }, 422);
  assert.equal(ledger(), 0, 'a failed batch records nothing');
  assert.equal(count('SELECT COUNT(*) n FROM merchant_rules'), 0);

  assert.deepEqual(await api('commit', 'POST', { items }), { committed: 2, ignored: 1 });
  assert.equal(ledger(), 2);
  assert.equal(count("SELECT COUNT(*) n FROM merchant_rules WHERE merchant_key = 'LUMINA SENJA'"), 1);
  assert.equal(count('SELECT SUM(secondary_amount) n FROM transactions'), 10000);
  assert.deepEqual(await api('commit', 'POST', { items }), { committed: 0 });
  assert.equal(ledger(), 2);
});

test('a duplicate that appears during review stops the whole batch and marks the row', async (t) => {
  const { db, api, upload, cat, ledger } = await setup(t);
  await upload(line('01', 'QRIS 1234567890 LUMINA SENJA', 40000), line('08', 'QRIS 1234567890 LUMINA SENJA', 45000));
  const { items } = (await api('groups')).groups[0];
  db.prepare("INSERT INTO transactions (date, description, category_id, amount) VALUES ('2026-12-01', 'Manual', 1, 40000)").run();
  const decisions = items.map(({ id, version }) => ({ id, version, action: 'approve', category_id: cat('Food') }));
  assert.equal((await api('commit', 'POST', { items: decisions }, 409)).error, 'possible_duplicate');
  assert.equal(ledger(), 1);
  const { groups } = await api('groups');
  assert.equal(groups.length, 2);
  assert.equal(groups.filter((g) => g.items[0].reasons.includes('possible_duplicate')).length, 1);
});

test('ignored outgoing rows return to Revised; credits, stale and recorded rows do not', async (t) => {
  const { db, api, upload, cat, ledger } = await setup(t);
  await upload(line('01', 'BUNGA MAWAR FLORIST', 150000), line('02', 'QRIS 1234567890 LUMINA SENJA', 40000), line('03', 'BUNGA', 500, 'CR'));
  let ignored = (await api('items?status=ignored')).items;
  const florist = ignored.find((i) => i.amount === 150000);
  const credit = ignored.find((i) => i.amount === 500);
  await api(`items/${credit.id}/restore`, 'POST', { version: credit.version }, 422);
  await api(`items/${florist.id}/restore`, 'POST', { version: 99 }, 409);
  const { item } = await api(`items/${florist.id}/restore`, 'POST', { version: florist.version });
  assert.deepEqual([item.status, item.version, item.reasons], ['needs_review', 2, ['bank_interest']]);
  assert.equal(ledger(), 0);
  await api(`items/${florist.id}/restore`, 'POST', { version: 2 }, 409);
  await api('commit', 'POST', { items: [{ id: item.id, version: 2, category_id: cat('Family') }] });
  assert.equal(ledger(), 1);
  await api(`items/${item.id}/restore`, 'POST', { version: 3 }, 409);

  const lumina = (await api('items?status=needs_review')).items[0];
  await api(`items/${lumina.id}/ignore`, 'POST', { version: lumina.version });
  db.prepare("INSERT INTO transactions (date, description, category_id, amount) VALUES ('2026-12-02', 'Manual', 1, 40000)").run();
  ignored = (await api('items?status=ignored')).items.find((i) => i.id === lumina.id);
  const again = (await api(`items/${lumina.id}/restore`, 'POST', { version: ignored.version })).item;
  assert.deepEqual(again.reasons, ['unknown_merchant', 'possible_duplicate']);
});

test('wallet top-ups go to Revised with a warning unless the user already has a rule', async (t) => {
  const { db, api, upload, cat } = await setup(t);
  await upload(line('01', 'FLAZZ BCA TOPUP', 100000), line('02', 'GOPAY TOP UP', 200000),
    line('03', 'QRIS 1234567890 TOP UP BURGER', 50000));
  const reasons = async () => Object.fromEntries((await api('items?status=needs_review')).items.map((i) => [i.amount, i.reasons]));
  const first = await reasons();
  assert.ok(first[100000].includes('ewallet_topup'));
  assert.ok(first[200000].includes('ewallet_topup'));
  assert.equal((first[50000] || []).includes('ewallet_topup'), false);
  db.prepare("INSERT INTO merchant_rules (source_type, merchant_key, action, category_id) VALUES ('bca_debit', 'FLAZZ BCA TOPUP', 'assign_category', ?)")
    .run(cat('Transportation'));
  await upload(line('09', 'FLAZZ BCA TOPUP', 60000));
  assert.equal((await api('items?status=auto_ready')).items.filter((i) => i.amount === 60000).length, 1);
});
