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

test('Saku v2: dual-category split & tag, live description categorizer, receipt scan & mismatch audit', async () => {
  const srv = await startTestServer();
  try {
    const r0 = await req(srv.baseUrl, '/api/report?month=2026-12');
    const foodCat = r0.json.categories.find((c) => c.name === 'Food');
    const coffeeCat = r0.json.categories.find((c) => c.name === 'Coffee & Nongkrong');
    const shopCat = r0.json.categories.find((c) => c.name === 'Shopping');

    // 1. Live description categorization with dual-category detection
    const catRes = await req(srv.baseUrl, '/api/categorize', {
      method: 'POST',
      body: JSON.stringify({ description: 'Makan siang nasi padang & es kopi susu Fore', amount: 110000 }),
    });
    assert.equal(catRes.status, 200);
    assert.ok(catRes.json.primary && catRes.json.secondary, 'Should detect both Food and Coffee & Nongkrong');

    // 2. Receipt scan from OCR text
    const scanRes = await req(srv.baseUrl, '/api/scan-receipt', {
      method: 'POST',
      body: JSON.stringify({
        rawText: 'm-BCA\nQRIS\nMerchant: KOPI KENANGAN\n04 Des 2026 16:20\nTotal Bayar\nRp 55.000',
      }),
    });
    assert.equal(scanRes.status, 200);
    assert.equal(scanRes.json.amount, 55000);
    assert.equal(scanRes.json.date, '2026-12-04');
    assert.equal(scanRes.json.primary_category_id, coffeeCat.id);

    // 3. Create dual-category SPLIT transaction: Rp 100k = Rp 60k Food (Needs) + Rp 40k Coffee (Wants)
    const splitTx = await req(srv.baseUrl, '/api/transactions', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-12-02',
        time: '13:00',
        description: 'Makan siang & es kopi susu',
        category_id: foodCat.id,
        secondary_category_id: coffeeCat.id,
        secondary_amount: 40000,
        amount: 100000,
        account: 'QRIS / GoPay',
        is_impulsive: false,
      }),
    });
    assert.equal(splitTx.status, 201);

    // 4. Create intentionally misclassified transaction to test Description Audit
    await req(srv.baseUrl, '/api/transactions', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-12-03',
        time: '22:30',
        description: 'Checkout flash sale sepatu Nike Shopee',
        category_id: foodCat.id, // intentionally wrong pos!
        amount: 350000,
        account: 'Kartu Kredit',
        is_impulsive: true,
        impulse_trigger: 'Promo / Diskon',
      }),
    });

    const r1 = await req(srv.baseUrl, '/api/report?month=2026-12');
    // Verify ZERO double-counting: totalSpent must equal 100k + 350k = 450k
    assert.equal(r1.json.summary.totalSpent, 450000);
    // Needs = 60k (Food split) + 350k (currently in Food) = 410k; Wants = 40k (Coffee split)
    assert.equal(r1.json.summary.needsSpent, 410000);
    assert.equal(r1.json.summary.wantsSpent, 40000);
    // Verify filtering transactions by secondary category finds the split tx
    const coffeeTxs = await req(srv.baseUrl, `/api/transactions?month=2026-12&categoryId=${coffeeCat.id}`);
    assert.equal(coffeeTxs.json.transactions.length, 1);
    assert.equal(coffeeTxs.json.transactions[0].secondary_category_id, coffeeCat.id);
    // Verify Description Audit flags the Shopee/Nike tx as belonging to Shopping!
    const mismatch = r1.json.descriptionInsights.mismatchSuggestions.find(
      (m) => m.suggestedCategoryId === shopCat.id
    );
    assert.ok(mismatch, 'Description auditor must flag Shopee/Nike transaction placed under Food');
  } finally {
    await srv.close();
  }
});
