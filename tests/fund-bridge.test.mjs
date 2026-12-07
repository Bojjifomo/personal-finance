import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initDatabase } from '../server/db.mjs';
import { exportFundSummaryFromFile } from '../scripts/export-fund-summary.mjs';

test('exportFundSummaryFromFile aggregates Needs, Wants, dual-pos splits, and impulse spending read-only', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'saku-fund-bridge-'));
  const dbPath = path.join(dir, 'saku.db');
  const { db } = initDatabase(dbPath);
  try {
    const foodId = db.prepare("SELECT id FROM categories WHERE name = 'Food'").get().id;
    const coffeeId = db.prepare("SELECT id FROM categories WHERE name = 'Coffee & Nongkrong'").get().id;
    const shopId = db.prepare("SELECT id FROM categories WHERE name = 'Shopping'").get().id;

    // 1) Pure Needs tx
    db.prepare(
      "INSERT INTO transactions (date, description, category_id, amount, account, is_impulsive) VALUES (?, ?, ?, ?, ?, ?)"
    ).run('2026-12-05', 'Makan siang', foodId, 75000, 'QRIS / GoPay', 0);

    // 2) Dual-pos split tx: Rp 100.000 total -> Rp 60.000 Food (Needs) + Rp 40.000 Coffee (Wants)
    db.prepare(
      "INSERT INTO transactions (date, description, category_id, amount, account, is_impulsive, secondary_category_id, secondary_amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).run('2026-12-06', 'Lunch + Es Kopi', foodId, 100000, 'BCA', 0, coffeeId, 40000);

    // 3) Impulsive Wants tx
    db.prepare(
      "INSERT INTO transactions (date, description, category_id, amount, account, is_impulsive) VALUES (?, ?, ?, ?, ?, ?)"
    ).run('2026-12-07', 'Flash sale gadget', shopId, 225000, 'Kartu Kredit', 1);

    // 4) Other month tx (should be excluded from 2026-12)
    db.prepare(
      "INSERT INTO transactions (date, description, category_id, amount, account, is_impulsive) VALUES (?, ?, ?, ?, ?, ?)"
    ).run('2026-11-28', 'November food', foodId, 50000, 'BCA', 0);
  } finally {
    db.close();
  }

  const out = exportFundSummaryFromFile(dbPath, '2026-12');
  assert.equal(out.month, '2026-12');
  assert.equal(out.tx_count, 3);
  assert.equal(out.totals.spending_idr, 400000);
  assert.equal(out.totals.needs_idr, 135000);   // 75k + 60k
  assert.equal(out.totals.wants_idr, 265000);   // 40k + 225k
  assert.equal(out.totals.impulsive_idr, 225000);
  assert.equal(out.totals.impulsive_count, 1);
  assert.equal(out.by_account_idr['Kartu Kredit'], 225000);
  assert.equal(out.top_categories[0].category, 'Shopping');
  assert.equal(out.top_categories[0].spent_idr, 225000);

  fs.rmSync(dir, { recursive: true, force: true });
});
