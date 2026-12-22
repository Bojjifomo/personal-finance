import test from 'node:test';
import assert from 'node:assert/strict';
import { initDatabase, setSetting } from '../server/db.mjs';
import { getMonthlyReport } from '../server/analytics.mjs';
import { generateAiReview } from '../server/ai-coach.mjs';

function setup(t) {
  const { db } = initDatabase(':memory:');
  t.after(() => db.close());
  const add = db.prepare(`
    INSERT INTO transactions(date, description, category_id, amount, account, is_impulsive)
    VALUES (?, ?, 1, ?, ?, 1)
  `);
  const imports = db.prepare(`
    INSERT INTO statement_imports(file_sha256, origin, source_type, status)
    VALUES (hex(randomblob(32)), 'upload', ?, 'staged')
  `);
  const link = db.prepare(`
    INSERT INTO statement_items(import_id, row_no, fingerprint, occurrence_idx,
      tx_date, amount, direction, raw_desc, normalized_desc, merchant_key, status,
      reasons, confidence, category_id, transaction_id)
    VALUES (?, 1, hex(randomblob(32)), 0, ?, ?, 'DB', 'local', ?, ?, ?, ?, 1, 1, ?)
  `);
  function spend(date, amount, merchant, options = {}) {
    const { account = 'Kartu Kredit', status = 'committed', reasons = [] } = options;
    const id = ['committed', 'manual'].includes(status)
      ? add.run(date, merchant, amount, account).lastInsertRowid
      : null;
    if (status !== 'manual') {
      const importId = imports.run(account === 'BCA' ? 'bca_debit' : 'bca_cc').lastInsertRowid;
      link.run(importId, date, amount, merchant, merchant.toUpperCase(), status, JSON.stringify(reasons), id);
    }
    return id;
  }
  return { db, spend };
}

test('forecast uses effective budget and rounds only once, with no staging effects', (t) => {
  const { db, spend } = setup(t);
  setSetting(db, 'monthly_spending_cap', 1_000_000);
  setSetting(db, 'payday_day', 25);
  spend('2024-02-01', 400_001, 'Market');
  spend('2024-02-02', 100_000, 'Cafe', { status: 'manual' });
  const report = () => getMonthlyReport(db, '2024-02', new Date(2024, 1, 10));
  const before = report();
  for (const status of ['ignored', 'auto_ready', 'needs_review']) {
    spend('2024-02-02', 123_000, 'Pending', { status });
  }
  assert.deepEqual(report(), before);
  assert.deepEqual(before.forecast, {
    projectedMonthEndIdr: 1_450_003, daysUntilPayday: 15, remainingBudgetIdr: 499_999,
    safeDailyUntilPaydayIdr: 33_333, projectedOverrunIdr: 450_003,
  });
  assert.equal(before.summary.projectedMonthTotal, 1_450_000);
});

test('payday clamps to February, rolls over New Year and caps overspent daily guidance at zero', (t) => {
  const { db, spend } = setup(t);
  setSetting(db, 'payday_day', 31);
  assert.equal(getMonthlyReport(db, '2024-02', new Date(2024, 1, 28)).forecast.daysUntilPayday, 1);
  for (const [year, end] of [[2023, 28], [2024, 29]]) {
    const { forecast } = getMonthlyReport(db, year + '-02', new Date(year, 1, end));
    assert.equal(forecast.daysUntilPayday, 0);
    assert.equal(forecast.safeDailyUntilPaydayIdr, null);
  }

  setSetting(db, 'monthly_spending_cap', 500);
  setSetting(db, 'payday_day', 3);
  const now = new Date(2024, 11, 31);
  spend('2024-12-01', 501, 'Cafe');
  const current = getMonthlyReport(db, '2024-12', now);
  assert.equal(current.forecast.daysUntilPayday, 3);
  assert.equal(current.forecast.remainingBudgetIdr, -1);
  assert.equal(current.forecast.safeDailyUntilPaydayIdr, 0);
  assert.equal(getMonthlyReport(db, '2024-11', now).forecast.safeDailyUntilPaydayIdr, null);
  assert.equal(getMonthlyReport(db, '2025-01', now).forecast.safeDailyUntilPaydayIdr, null);
});

test('recurring uses linked ledger transactions, distinct months, median, month ends and deletions', (t) => {
  const { db, spend } = setup(t);
  spend('2023-12-31', 100_000, 'Music');
  const jan = spend('2024-01-31', 102_000, 'Music');
  const report = () => getMonthlyReport(db, '2024-01', new Date(2024, 0, 31));
  assert.deepEqual(report().recurring, [{
    merchantKey: 'MUSIC', merchantName: 'Music', account: 'Kartu Kredit',
    typicalAmountIdr: 101_000, monthsObserved: 2, lastDate: '2024-01-31',
    expectedNextDate: '2024-02-29', confidence: 0.7,
  }]);
  spend('2024-02-29', 99_000, 'Music');
  const feb = getMonthlyReport(db, '2024-02', new Date(2024, 1, 29));
  assert.equal(feb.recurring[0].expectedNextDate, '2024-03-31');
  assert.equal(feb.recurring[0].monthsObserved, 3);
  assert.ok(feb.recurring[0].confidence > report().recurring[0].confidence);
  assert.equal(report().summary.totalSpent, 102_000);
  db.prepare('DELETE FROM transactions WHERE id=?').run(jan);
  assert.deepEqual(report().recurring, []);
});

test('recurring rejects installments, unmatched amounts, days, accounts and data outside six months', (t) => {
  const { db, spend } = setup(t);
  for (const month of ['01', '02']) {
    spend('2024-' + month + '-10', 50_000, 'Phone', { reasons: ['installment'] });
    spend('2024-' + month + '-12', 50_000, 'Manual', { status: 'manual' });
    spend('2024-' + month + '-15', 50_000, 'Stream', { account: 'BCA' });
  }
  spend('2024-01-01', 50_000, 'Once');
  spend('2024-01-02', 50_000, 'Once');
  spend('2024-01-01', 50_000, 'Varied');
  spend('2024-02-01', 90_000, 'Varied');
  spend('2024-01-01', 50_000, 'Drift');
  spend('2024-02-09', 50_000, 'Drift');
  spend('2024-01-01', 50_000, 'Mixed', { account: 'BCA' });
  spend('2024-02-01', 50_000, 'Mixed');
  spend('2023-08-12', 50_000, 'Old');
  spend('2024-02-12', 50_000, 'Old');
  const { recurring } = getMonthlyReport(db, '2024-02', new Date(2024, 1, 29));
  assert.equal(recurring.length, 1);
  assert.equal(recurring[0].merchantName, 'Stream');
  assert.equal(recurring[0].account, 'BCA');
});

test('AI review stays local for statement reports and trend comparisons, even on explicit overrides', async (t) => {
  const { db, spend } = setup(t);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request'); });
  setSetting(db, 'ai_provider', 'openai');
  setSetting(db, 'openai_api_key', 'test');
  setSetting(db, 'gemini_api_key', 'test');
  spend('2024-01-01', 10_000, 'Imported');
  spend('2024-02-01', 50_000, 'Manual', { status: 'manual' });
  for (const month of ['2024-01', '2024-02']) {
    for (const requested of [undefined, 'ollama', 'gemini', 'openai']) {
      const result = await generateAiReview(db, month, requested);
      assert.equal(result.provider, 'local');
      assert.match(result.fallbackNotice, /lokal/);
      assert.equal(fetch.mock.callCount(), 0);
    }
  }
  // Outside the comparison window existing provider routing remains available.
  spend('2024-07-01', 10_000, 'Manual', { status: 'manual' });
  await generateAiReview(db, '2024-07', 'openai');
  assert.equal(fetch.mock.callCount(), 1);
});
