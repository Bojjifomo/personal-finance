import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server/index.mjs';

function startTestServer() {
  const { app, db } = createApp({ dbPath: ':memory:' });
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        db,
        close: () => new Promise((r) => server.close(() => { db.close(); r(); })),
      });
    });
  });
}

async function req(baseUrl, path, opts = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...opts,
    headers: {
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* plain text / csv */ }
  return { status: res.status, json, text };
}

test('Saku API end-to-end: health, default pos categories, transactions CRUD, analytics & AI coach', async () => {
  const srv = await startTestServer();
  try {
    // 1. Health check
    const h = await req(srv.baseUrl, '/api/health');
    assert.equal(h.status, 200);
    assert.equal(h.json.ok, true);
    assert.ok(h.json.categories >= 11, 'Should seed default Needs + Wants categories from Google Sheet template');

    // 2. Monthly report initializes default monthly budgets
    const r0 = await req(srv.baseUrl, '/api/report?month=2026-11');
    assert.equal(r0.status, 200);
    assert.equal(r0.json.summary.totalSpent, 0);
    assert.ok(r0.json.summary.totalBudget > 0);
    const foodCat = r0.json.categories.find((c) => c.name === 'Food');
    const coffeeCat = r0.json.categories.find((c) => c.name === 'Coffee & Nongkrong');
    assert.ok(foodCat && coffeeCat);

    // 3. Create planned & impulsive transactions
    const t1 = await req(srv.baseUrl, '/api/transactions', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-11-05',
        time: '12:30',
        description: 'Makan siang warteg',
        category_id: foodCat.id,
        amount: 45000,
        account: 'QRIS / GoPay',
        is_impulsive: false,
      }),
    });
    assert.equal(t1.status, 201);

    const t2 = await req(srv.baseUrl, '/api/transactions', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-11-06',
        time: '23:10',
        description: 'Kopi & dessert malam',
        category_id: coffeeCat.id,
        amount: 600000,
        account: 'QRIS / GoPay',
        is_impulsive: true,
        impulse_trigger: 'Late Night',
      }),
    });
    assert.equal(t2.status, 201);

    // 4. Verify analytics reflect spending, traffic-light status & impulse triggers
    const r1 = await req(srv.baseUrl, '/api/report?month=2026-11');
    assert.equal(r1.json.summary.totalSpent, 645000);
    assert.equal(r1.json.summary.impulsiveTotal, 600000);
    assert.equal(r1.json.summary.impulsiveCount, 1);
    const coffeeAfter = r1.json.categories.find((c) => c.id === coffeeCat.id);
    assert.equal(coffeeAfter.status, 'warning', '600k / 750k = 80% should trigger yellow warning status');
    assert.equal(r1.json.behavior.triggers[0].trigger, 'Late Night');

    // 5. AI Coach local analysis + Pre-Purchase Impulse Simulator
    const ai = await req(srv.baseUrl, '/api/ai/local?month=2026-11');
    assert.equal(ai.status, 200);
    assert.ok(ai.json.local.score >= 0 && ai.json.local.score <= 100);
    assert.ok(ai.json.local.boundaries.length >= 2);
    assert.ok(ai.json.local.action_plan.length >= 2);

    const sim = await req(srv.baseUrl, '/api/ai/simulate', {
      method: 'POST',
      body: JSON.stringify({
        monthKey: '2026-11',
        categoryId: coffeeCat.id,
        amount: 250000,
        description: 'Nongkrong lagi',
      }),
    });
    assert.equal(sim.status, 200);
    assert.equal(sim.json.verdict, 'TAHAN_DULU', 'Adding 250k to 600k/750k pos must trigger TAHAN_DULU');

    // 6. Apple Shortcuts Quick-Add Webhook (token auth)
    const settings = await req(srv.baseUrl, '/api/settings');
    const token = settings.json.quick_add_token;
    const qaBad = await req(srv.baseUrl, '/api/quick-add', {
      method: 'POST',
      body: JSON.stringify({ amount: 30000, category: 'Food', description: 'Snack' }),
    });
    assert.equal(qaBad.status, 401);

    const qaOk = await req(srv.baseUrl, '/api/quick-add', {
      method: 'POST',
      headers: { 'x-quick-add-token': token },
      body: JSON.stringify({ amount: 30000, category: 'Food', description: 'Snack sore', date: '2026-11-07' }),
    });
    assert.equal(qaOk.status, 201);
    assert.equal(qaOk.json.category, 'Food');

    // 7. Google Sheet CSV import & export
    const csvSample = [
      '✓,Date,Description,Category,Total',
      '0,08/11/2026,Isi bensin Pertamax,Transportation,200000',
      '0,09/11/2026,Pulsa bulanan,Pulsa,100000',
    ].join('\n');
    const imp = await req(srv.baseUrl, '/api/import/csv', {
      method: 'POST',
      body: JSON.stringify({ csvText: csvSample }),
    });
    assert.equal(imp.status, 200);
    assert.equal(imp.json.imported, 2);

    const exp = await req(srv.baseUrl, '/api/export/csv?month=2026-11');
    assert.equal(exp.status, 200);
    assert.ok(exp.text.includes('Isi bensin Pertamax'));

    // 8. PIN Lock enforcement & unlock
    await req(srv.baseUrl, '/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ new_pin: '2580' }),
    });
    const lockedRes = await req(srv.baseUrl, '/api/report?month=2026-11');
    assert.equal(lockedRes.status, 401);

    const unlockRes = await req(srv.baseUrl, '/api/auth/unlock', {
      method: 'POST',
      body: JSON.stringify({ pin: '2580' }),
    });
    assert.equal(unlockRes.status, 200);
    assert.ok(unlockRes.json.token);

    const unlockedReport = await req(srv.baseUrl, '/api/report?month=2026-11', {
      headers: { 'x-saku-session': unlockRes.json.token },
    });
    assert.equal(unlockedReport.status, 200);
    assert.equal(unlockedReport.json.summary.totalSpent, 975000);
  } finally {
    await srv.close();
  }
});
