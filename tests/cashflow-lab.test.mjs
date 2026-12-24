import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { createApp, isTrustedWrite } from '../server/index.mjs';
import { applyBudgets, buildCashflowLab, maskFundSummary, merchantGroup, safeToSpend, savingsFor } from '../server/cashflow-lab.mjs';
import { getMonthlyReport } from '../server/analytics.mjs';
import { getMonthKey, initDatabase, nextMonthKey, setSetting } from '../server/db.mjs';
import { buildFundMonthlySummary } from '../scripts/export-fund-summary.mjs';

const at = (y, m, d) => new Date(y, m - 1, d);

function setup(t) {
  const { db } = initDatabase(':memory:');
  t.after(() => db.close());
  const cat = (name) => db.prepare('SELECT id FROM categories WHERE name = ?').get(name).id;
  const insert = db.prepare(`INSERT INTO transactions
    (date, time, description, category_id, amount, account, is_impulsive, secondary_category_id, secondary_amount, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const spend = (date, amount, category = 'Food', o = {}) => insert.run(date, o.time ?? '12:00', o.desc ?? 'Belanja', cat(category),
    amount, o.account ?? 'BCA', o.impulsive ? 1 : 0, o.second ? cat(o.second) : null, o.secondAmount ?? 0, o.note ?? null).lastInsertRowid;
  const imported = (start, end, source = 'bca_debit', status = 'staged') => db.prepare(`INSERT INTO statement_imports
    (file_sha256, origin, source_type, period_start, period_end, status) VALUES (lower(hex(randomblob(32))), 'upload', ?, ?, ?, ?)`)
    .run(source, start, end, status).lastInsertRowid;
  let row = 0;
  const item = (importId, date, amount, o = {}) => db.prepare(`INSERT INTO statement_items
    (import_id, row_no, fingerprint, occurrence_idx, tx_date, amount, direction, raw_desc, normalized_desc, merchant_key,
      status, reasons, confidence, category_id, transaction_id)
    VALUES (?, ?, lower(hex(randomblob(32))), 0, ?, ?, ?, 'raw', 'raw', ?, ?, ?, 1, ?, ?)`)
    .run(importId, ++row, date, amount, o.direction ?? 'DB', o.merchant ?? 'SHOP', o.status ?? 'needs_review',
      JSON.stringify(o.reasons ?? []), o.category ? cat(o.category) : null, o.tx ?? null);
  const lab = (mk, now) => buildCashflowLab(db, mk, now);
  return { db, cat, spend, imported, item, lab };
}
const step = (lab, key) => lab.waterfall.steps.find((s) => s.key === key);

test('waterfall gives each rupiah one bucket and matches the Fund export, with splits, tags and archived pos', (t) => {
  const { db, spend, lab } = setup(t);
  for (const month of ['10', '11', '12']) spend(`2026-${month}-02`, 249_000, 'Subscriptions', { desc: 'Netflix' });
  spend('2026-12-03', 100_000, 'Food', { second: 'Coffee & Nongkrong', secondAmount: 40_000 });
  spend('2026-12-04', 90_000, 'Food', { second: 'Shopping', secondAmount: 30_000, impulsive: true });
  spend('2026-12-05', 70_000, 'Food', { second: 'Shopping' });
  spend('2026-12-06', 300_000, 'Entertainment');
  db.exec("UPDATE categories SET is_archived = 1 WHERE name = 'Entertainment'");

  const result = lab('2026-12', at(2026, 12, 20));
  const flow = result.waterfall;
  const { totals } = buildFundMonthlySummary(db, '2026-12');
  assert.deepEqual(flow.steps.map((s) => [s.key, s.amountIdr]),
    [['impulsive', 90_000], ['fixed', 249_000], ['needs', 130_000], ['wants', 340_000]]);
  assert.equal(flow.spentIdr, totals.spending_idr);
  assert.equal(flow.needsIdr, totals.needs_idr);
  assert.equal(flow.wantsIdr, totals.wants_idr);
  assert.equal(step(result, 'impulsive').amountIdr, totals.impulsive_idr);
  assert.equal(flow.remainingIdr, flow.budgetIdr - flow.spentIdr);
  assert.equal(flow.txCount, 5);
});

test('fixed costs are monthly bills, not a daily habit at a steady price', (t) => {
  const { spend, lab } = setup(t);
  for (const month of ['11', '12']) {
    spend(`2026-${month}-01`, 1_500_000, 'Family', { desc: 'Kirim orang tua' });
    for (const day of ['03', '05', '07', '09']) spend(`2026-${month}-${day}`, 45_000, 'Coffee & Nongkrong', { desc: 'Kopi Tuku' });
  }
  const result = lab('2026-12', at(2026, 12, 20));
  assert.equal(step(result, 'fixed').amountIdr, 1_500_000);
  assert.equal(step(result, 'wants').amountIdr, 180_000);
});

test('projection waits for data, counts a bill once and blends usual spending', (t) => {
  const { spend, lab } = setup(t);
  spend('2026-12-01', 1_500_000, 'Family', { desc: 'Kirim orang tua' });
  spend('2026-12-02', 60_000);
  const pace = (day) => lab('2026-12', at(2026, 12, day)).pace;
  for (const day of [1, 3, 6]) {
    assert.equal(pace(day).status, 'insufficient');
    assert.equal(pace(day).projectedIdr, null);
  }
  assert.equal(pace(7).status, 'ok');

  // Two complete prior months: a bill plus Rp 100.000 a day of variable spending.
  for (const [month, days] of [['10', 31], ['11', 30]]) {
    spend(`2026-${month}-01`, 1_500_000, 'Family', { desc: 'Kirim orang tua' });
    for (let d = 1; d <= days; d++) spend(`2026-${month}-${String(d).padStart(2, '0')}`, 100_000, 'Food', { desc: 'Makan' });
  }
  assert.equal(pace(3).status, 'insufficient');
  const early = pace(4);
  assert.equal(early.status, 'ok');
  // Spent 1.560.000, then 27 days at 4/31 of 15.000 plus 27/31 of 100.000.
  assert.equal(early.projectedIdr, Math.round(1_560_000 + 27 * ((4 / 31) * 15_000 + (27 / 31) * 100_000)));
  const closed = lab('2026-11', at(2026, 12, 20)).pace;
  assert.equal(closed.status, 'closed');
  assert.equal(closed.projectedIdr, 4_500_000);
  assert.equal(lab('2027-01', at(2026, 12, 20)).pace.status, 'future');
});

test('a bill not yet charged this month is expected once', (t) => {
  const { spend, lab } = setup(t);
  for (const month of ['10', '11']) {
    spend(`2026-${month}-20`, 500_000, 'Supplies', { desc: 'Listrik' });
    for (const day of ['01', '03', '05', '07', '09']) spend(`2026-${month}-${day}`, 30_000 + Number(day) * 1000);
  }
  spend('2026-12-01', 30_000);
  assert.equal(lab('2026-12', at(2026, 12, 10)).pace.upcomingBillsIdr, 500_000);
  spend('2026-12-10', 505_000, 'Supplies', { desc: 'Listrik' });
  const paid = lab('2026-12', at(2026, 12, 20));
  assert.equal(paid.pace.upcomingBillsIdr, 0, 'an early payment is still the same bill');
  assert.equal(step(paid, 'fixed').amountIdr, 505_000);
});

test('daily allowance lasts until the budget resets, whichever side of payday today is', () => {
  const safe = (day, over = {}) => safeToSpend({ remaining: 1_200_000, nextBudget: 7_750_000, paydayDay: 25, now: at(2026, 12, day), ...over });
  assert.deepEqual(safe(20), { perDayIdr: 100_000, days: 12, horizon: 'month_end', daysUntilPayday: 5 });
  assert.equal(safe(24).perDayIdr, 150_000);
  assert.equal(safe(25).perDayIdr, 171_428);
  assert.equal(safe(26).perDayIdr, 200_000);
  assert.equal(safe(26).horizon, 'payday');
  // A tight next month lowers the figure: (1.200.000 + 24 days x 10.000) / 30.
  assert.equal(safe(26, { nextBudget: 310_000 }).perDayIdr, 48_000);
  assert.equal(safe(26, { remaining: -5 }).perDayIdr, 0);
  assert.equal(safe(31, { paydayDay: 1 }).horizon, 'month_end');
});

test('rebalancer measures savings against real spending and offers discretionary pos only', (t) => {
  assert.equal(savingsFor(400_000, 600_000), 0);
  assert.equal(savingsFor(900_000, 600_000), 300_000);
  const { spend, lab, cat } = setup(t);
  spend('2026-08-01', 1000);
  for (const [month, coffee] of [['09', 300_000], ['10', 900_000], ['11', 600_000]]) {
    spend(`2026-${month}-10`, coffee, 'Coffee & Nongkrong');
    for (const day of ['02', '04', '06', '08']) spend(`2026-${month}-${day}`, 80_000, 'Food');
  }
  const { rebalancer } = lab('2026-10', at(2026, 12, 2));
  assert.equal(rebalancer.targetMonth, '2027-01');
  assert.equal(rebalancer.source, 'history');
  assert.deepEqual(rebalancer.categories.map((c) => [c.categoryId, c.baselineIdr]), [[cat('Coffee & Nongkrong'), 600_000]]);
});

test('applying a budget touches selected pos in next month only, detects races and can be undone', (t) => {
  const { db, cat } = setup(t);
  const now = at(2026, 12, 20);
  const coffee = cat('Coffee & Nongkrong');
  const shopping = cat('Shopping');
  const budget = (mk, id) => getMonthlyReport(db, mk, now).categories.find((c) => c.id === id).allocated;
  const rows = () => db.prepare("SELECT category_id, allocated_amount FROM monthly_budgets WHERE month_key = '2027-01'").all().map((r) => ({ ...r }));
  const before = budget('2026-12', coffee);
  const body = { monthKey: '2027-01', allocations: [{ categoryId: coffee, allocated: 500_000, expected: before }] };

  const result = applyBudgets(db, body, now);
  assert.deepEqual(rows(), [{ category_id: coffee, allocated_amount: 500_000 }]);
  assert.equal(budget('2026-12', coffee), before);
  assert.equal(budget('2027-01', coffee), 500_000);
  assert.equal(db.prepare('SELECT default_budget AS b FROM categories WHERE id = ?').get(coffee).b, before);
  // Pos that were not selected still follow this month.
  db.prepare("UPDATE monthly_budgets SET allocated_amount = 111 WHERE month_key = '2026-12' AND category_id = ?").run(shopping);
  assert.equal(budget('2027-01', shopping), 111);

  assert.throws(() => applyBudgets(db, body, now), { code: 'stale_budget', status: 409 });
  applyBudgets(db, { monthKey: '2027-01', allocations: result.previous.map((p) => ({ ...p, expected: 500_000 })) }, now);
  assert.deepEqual(rows(), []);

  const bad = (allocations, monthKey = '2027-01') => assert.throws(() => applyBudgets(db, { monthKey, allocations }, now));
  const good = body.allocations[0];
  bad([good], '2026-12');
  bad([]);
  bad([null]);
  bad([good, good]);
  bad([{ ...good, allocated: -1 }]);
  bad([{ ...good, allocated: '500000' }]);
  bad([good, { categoryId: 9999, allocated: 1, expected: 1 }]);
  assert.deepEqual(rows(), [], 'a rejected batch writes nothing');
});

test('viewing a future month does not freeze its budgets', (t) => {
  const { db, cat } = setup(t);
  const now = at(2026, 12, 20);
  const id = cat('Shopping');
  const allocated = () => getMonthlyReport(db, '2027-02', now).categories.find((c) => c.id === id).allocated;
  allocated();
  db.prepare("UPDATE monthly_budgets SET allocated_amount = 111 WHERE month_key = '2026-12' AND category_id = ?").run(id);
  assert.equal(allocated(), 111);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM monthly_budgets WHERE month_key > '2026-12'").get().n, 0);
  // Once the month begins it inherits normally.
  assert.equal(getMonthlyReport(db, '2027-01', at(2027, 1, 1)).categories.find((c) => c.id === id).allocated, 111);
});

test('six-month trend respects splits and bank rows stay out of time-of-day patterns', (t) => {
  const { db, spend, imported, item } = setup(t);
  spend('2026-12-05', 100_000, 'Food', { second: 'Coffee & Nongkrong', secondAmount: 40_000 });
  const tx = spend('2026-12-06', 50_000, 'Food');
  item(imported('2026-12-01', '2026-12-31'), '2026-12-06', 50_000, { status: 'committed', category: 'Food', tx });
  const report = getMonthlyReport(db, '2026-12', at(2026, 12, 20));
  assert.deepEqual([report.trend.at(-1).needs, report.trend.at(-1).wants], [110_000, 40_000]);
  assert.equal(report.behavior.timeOfDay.reduce((n, b) => n + b.count, 0), 1);
  assert.equal(report.behavior.dayOfWeek.reduce((n, d) => n + d.count, 0), 2);
});

test('price creep needs a verified baseline, a real rise and groups branches', (t) => {
  const { spend, lab } = setup(t);
  const now = at(2026, 12, 20);
  const visits = (desc, dates, amount) => dates.forEach((date) => spend(date, amount, 'Coffee & Nongkrong', { desc }));
  const recent = ['2026-12-01', '2026-12-08', '2026-12-15'];
  visits('Sparse', ['2026-11-20', ...recent], 90_000);
  assert.equal(lab('2026-12', now).leaks.creep.status, 'insufficient');

  const before = ['2026-09-10', '2026-10-01', '2026-10-20'];
  visits('KOPI KENANGAN - PIK 2', before, 40_000);
  visits('KOPI KENANGAN - SENAYAN', recent, 40_000);
  assert.equal(lab('2026-12', now).leaks.creep.status, 'clear');

  visits('Naik', before, 40_000);
  visits('Naik', recent, 50_000);
  visits('Receh', before, 10_000);
  visits('Receh', recent, 14_000);
  visits('Tipis', before, 100_000);
  visits('Tipis', recent, 114_000);
  visits('Satu bulan', ['2026-10-01', '2026-10-05', '2026-10-09'], 40_000);
  visits('Satu bulan', recent, 80_000);
  const { creep } = lab('2026-12', now).leaks;
  assert.equal(creep.status, 'found');
  assert.deepEqual(creep.items.map((i) => [i.merchant, i.baselineIdr, i.recentIdr, i.risePct]), [['NAIK', 40_000, 50_000, 25]]);
  assert.equal(merchantGroup('INDOMARET T7XA'), 'INDOMARET');
  assert.equal(merchantGroup('GRAB* A-8K3PQ'), 'GRAB');
  assert.equal(merchantGroup('7 11'), '7 11');
});

test('micro leaks need five small wants above ten percent, and honour the configured limit', (t) => {
  const { db, spend, lab } = setup(t);
  const micro = () => lab('2026-12', at(2026, 12, 20)).leaks.micro;
  for (const day of ['01', '02', '03', '04', '07', '08']) spend(`2026-12-${day}`, 40_000, 'Food', { desc: 'Warteg' });
  assert.equal(micro().count, 0, 'ordinary lunches are not a leak');
  for (const day of ['01', '08', '15', '22']) spend(`2026-12-${day}`, 30_000, 'Coffee & Nongkrong', { desc: 'Kopi Tuku' });
  assert.equal(micro().status, 'clear');
  spend('2026-12-10', 50_000, 'Food', { desc: 'Boba', impulsive: true });
  spend('2026-12-11', 75_000, 'Shopping', { desc: 'Tepat batas' });
  const found = micro();
  assert.equal(found.status, 'found');
  assert.deepEqual([found.count, found.totalIdr], [5, 170_000]);
  assert.deepEqual(found.merchants[0], { merchant: 'KOPI TUKU', count: 4, amountIdr: 120_000 });
  assert.equal(found.weekdays.find((d) => d.label === 'Sel').count, 4);
  setSetting(db, 'micro_leak_threshold', 40_000);
  assert.equal(micro().count, 4);
});

test('monthly close reports pending rows, statement gaps and refunds before it says ready', (t) => {
  const { db, spend, imported, item, lab } = setup(t);
  const close = (now = at(2027, 1, 20)) => lab('2026-12', now).close;
  spend('2026-12-05', 50_000);
  assert.equal(close(at(2026, 12, 20)).status, 'open');
  assert.equal(close().status, 'ready');

  const debit = imported('2026-12-01', '2026-12-31');
  assert.equal(close().status, 'ready');
  // A card bill dated 15 December leaves the rest of the month unbilled.
  imported('2026-10-16', '2026-12-15', 'bca_cc');
  let card = close().coverage[1];
  assert.equal(close().status, 'check');
  assert.deepEqual([card.coveredDays, card.missingFrom, card.missingTo], [15, '2026-12-16', '2026-12-31']);
  imported('2026-11-16', '2027-01-15', 'bca_cc');
  assert.equal(close().status, 'ready');

  item(debit, '2026-11-30', 10_000);
  item(debit, '2026-12-31', 25_000);
  item(debit, '2026-12-20', 99_000, { direction: 'CR', status: 'ignored', reasons: ['reversal'] });
  const blocked = close();
  assert.equal(blocked.status, 'blocked');
  assert.deepEqual([blocked.needsReview, blocked.pendingIdr, blocked.otherMonths], [1, 25_000, 1]);
  assert.deepEqual(blocked.refunds, { count: 1, totalIdr: 99_000 });
  db.exec("DELETE FROM statement_items WHERE status = 'needs_review'");
  imported(null, null, null, 'needs_password');
  assert.equal(close().status, 'blocked');
});

test('Fund preview equals the exporter, with account-like numbers hidden', (t) => {
  const { db, spend, lab } = setup(t);
  spend('2026-12-05', 50_000, 'Food', { account: 'BCA 1234567890', desc: 'RAHASIA' });
  spend('2026-12-06', 20_000, 'Shopping', { account: 'BCA 123-456-7899' });
  spend('2026-12-07', 5_000, 'Shopping', { account: 'Kartu 2026' });
  const exported = buildFundMonthlySummary(db, '2026-12');
  const { fund } = lab('2026-12', at(2027, 1, 5)).close;
  assert.deepEqual({ ...fund, generated_at: 0 }, { ...maskFundSummary(exported), generated_at: 0 });
  assert.deepEqual(fund.totals, exported.totals);
  assert.deepEqual(fund.by_account_idr, { 'BCA ••••': 70_000, 'Kartu 2026': 5_000 });
  assert.doesNotMatch(JSON.stringify(fund), /RAHASIA|\d{3}-\d{3}-\d{4}|1234567890/);
});

// --- Server hardening ---
async function serve(t, options = {}) {
  const previous = process.env.APP_PIN;
  process.env.APP_PIN = options.pin ?? '';
  const { app, db, stop } = createApp({ dbPath: ':memory:', inboxDir: '', clock: options.clock });
  process.env.APP_PIN = previous ?? '';
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await stop();
    db.close();
  });
  // node:http can set Host and Origin exactly as Tailscale Serve forwards them.
  const send = (path, { method = 'POST', body = {}, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, path: '/api/' + path, method,
      headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(method === 'GET' ? undefined : JSON.stringify(body));
  });
  return { db, send };
}

test('write guard accepts Tailscale Serve HTTPS and Origin-less clients, and rejects other sites', async (t) => {
  const { db, send } = await serve(t);
  const name = 'saku.tail7f2fff.ts.net';
  const origin = 'https://' + name;
  const status = async (headers) => (await send('budgets/copy-prev', { body: { monthKey: 'x' }, headers })).status;
  // 400 means the request reached the handler and failed validation there.
  for (const headers of [
    { Host: name, Origin: origin },
    { Host: '127.0.0.1:3456', 'X-Forwarded-Host': name, 'X-Forwarded-Proto': 'https', Origin: origin },
    { Host: name + ':443', Origin: origin },
    { Host: name + ':8443', Origin: origin + ':8443' },
    { Host: '127.0.0.1:3456', Origin: 'http://127.0.0.1:3456' },
    { Host: '127.0.0.1:3456', Origin: 'http://localhost:5173' }, // Vite development proxy
    { Host: name },
  ]) assert.equal(await status(headers), 400, JSON.stringify(headers));
  for (const headers of [
    { Host: name, Origin: 'https://evil.example' },
    { Host: name, Origin: 'null' },
    { Host: name, Origin: 'https://' + name + '.evil.example' },
    { Host: name, Origin: origin + ':8443' },
    { Host: '127.0.0.1:3456', 'X-Forwarded-Host': name, Origin: 'https://evil.example' },
    { Host: name, 'Sec-Fetch-Site': 'cross-site' },
    { Host: name, Origin: 'file://' },
  ]) assert.equal(await status(headers), 403, JSON.stringify(headers));

  db.prepare("INSERT INTO transactions (date, description, category_id, amount) VALUES ('2026-12-01', 'x', 1, 1000)").run();
  const wipe = await send('demo/clear', { headers: { Host: name, Origin: 'https://evil.example', 'Content-Type': 'text/plain' } });
  assert.equal(wipe.status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, 1);
  const shortcut = await send('quick-add', { body: { amount: 25_000, description: 'Kopi' },
    headers: { Host: name, 'X-Quick-Add-Token': db.prepare("SELECT value FROM settings WHERE key = 'quick_add_token'").get().value } });
  assert.equal(shortcut.status, 201);
  assert.equal((await send('statements/commit', { body: { items: [] }, headers: { Host: name, Origin: 'https://evil.example' } })).status, 403);
});

test('forwarded host counts only from the local proxy, and the dev allowance ends in production', (t) => {
  const req = (remoteAddress, headers) => ({ headers, socket: { remoteAddress } });
  const forwarded = { host: '127.0.0.1:3456', 'x-forwarded-host': 'saku.example', origin: 'https://saku.example' };
  assert.equal(isTrustedWrite(req('::ffff:127.0.0.1', forwarded)), true);
  assert.equal(isTrustedWrite(req('192.168.1.9', forwarded)), false);
  const dev = req('127.0.0.1', { host: '127.0.0.1:3456', origin: 'http://localhost:5173' });
  const previous = process.env.NODE_ENV;
  t.after(() => { if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous; });
  process.env.NODE_ENV = 'production';
  assert.equal(isTrustedWrite(dev), false);
});

test('PIN guessing is delayed, unlocked sessions continue, and sessions expire after 30 days', async (t) => {
  let time = 1_000_000;
  const { send } = await serve(t, { pin: '1749', clock: () => time });
  const unlock = (pin) => send('auth/unlock', { body: { pin } });
  const token = (await unlock('1749')).json.token;
  const read = async (path = 'settings') => (await send(path, { method: 'GET', headers: { 'X-Saku-Session': token } })).status;

  for (let i = 0; i < 5; i++) assert.equal((await unlock('0000')).status, 401);
  const locked = await unlock('1749');
  assert.equal(locked.status, 429);
  assert.equal(locked.headers['retry-after'], '30');
  assert.equal(await read(), 200);
  time += 30_000;
  assert.equal((await unlock('0000')).status, 401);
  assert.equal((await unlock('1749')).headers['retry-after'], '60');
  time += 60_000;
  for (let i = 0; i < 8; i++) { await unlock('0000'); time += 900_000; }
  await unlock('0000');
  assert.equal((await unlock('1749')).headers['retry-after'], '900');
  time += 900_000;
  assert.equal((await unlock('1749')).status, 200);
  assert.equal((await unlock('0000')).status, 401, 'success resets the counter');

  assert.equal((await send('cashflow-lab', { method: 'GET' })).status, 401);
  assert.equal((await send('cashflow-lab/budgets')).status, 401);
  assert.equal((await send('statements/groups', { method: 'GET' })).status, 401);
  assert.equal(await read('cashflow-lab'), 200);
  time = 1_000_000 + 30 * 86_400_000;
  assert.equal(await read(), 401);
});

test('budget and month input is validated, atomic and never leaks internals', async (t) => {
  const { db, send } = await serve(t);
  const rows = () => db.prepare('SELECT COUNT(*) AS n FROM monthly_budgets WHERE month_key NOT IN (?)').get(getMonthKey()).n;
  const bulk = (allocations, monthKey = '2020-01') => send('budgets/bulk', { body: { monthKey, allocations } });
  const good = { categoryId: 1, allocated: 777 };
  for (const bad of [[good, { categoryId: 9999, allocated: 5 }], [good, { categoryId: 2, allocated: '1.500.000' }], [null], [{ ...good, allocated: -1 }]]) {
    assert.equal((await bulk(bad)).status, 400);
  }
  assert.equal((await bulk([good], '2026-99')).status, 400);
  assert.equal(rows(), 0);
  assert.equal((await bulk([good])).status, 200);
  assert.equal(rows(), 1);
  for (const month of ['garbage', '2026-99', '2026-00']) {
    assert.equal((await send('categories?month=' + month, { method: 'GET' })).json.monthKey, getMonthKey());
    assert.equal((await send('report?month=' + month, { method: 'GET' })).json.monthKey, getMonthKey());
    assert.equal((await send('cashflow-lab?month=' + month, { method: 'GET' })).json.monthKey, getMonthKey());
  }
  assert.equal(rows(), 1);
  assert.deepEqual(Object.keys((await send('health', { method: 'GET' })).json).sort(), ['app', 'categories', 'ok', 'timestamp']);
  assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);

  const next = nextMonthKey(getMonthKey());
  const expected = db.prepare('SELECT default_budget AS b FROM categories WHERE id = 1').get().b;
  const apply = await send('cashflow-lab/budgets', { body: { monthKey: next, allocations: [{ categoryId: 1, allocated: 5, expected }] } });
  assert.deepEqual(apply.json, { ok: true, monthKey: next, count: 1, previous: [{ categoryId: 1, allocated: null }] });
  assert.equal((await send('cashflow-lab/budgets', { body: { monthKey: next, allocations: [{ categoryId: 1, allocated: 5, expected }] } })).status, 409);
});
