#!/usr/bin/env node
/**
 * Read-only Saku -> Fund Monthly Cashflow Bridge (zero third-party deps, Node 22 built-in node:sqlite).
 *
 * Aggregates Saku's daily spending (including dual-pos secondary splits and impulse flags)
 * into a clean monthly JSON summary ready to be consumed by `fund` (net worth / IPS / savings rate)
 * without ever double-entering expenses.
 *
 * Usage:
 *   node scripts/export-fund-summary.mjs [--month 2026-12] [--db data/saku.db] [--out /path/to/saku-summary.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

export function buildFundMonthlySummary(db, monthKey) {
  const mk = /^\d{4}-\d{2}$/.test(monthKey || '')
    ? monthKey
    : new Date().toISOString().slice(0, 7);

  const cats = new Map();
  for (const c of db.prepare('SELECT id, name, group_type, default_budget FROM categories').all()) {
    cats.set(c.id, c);
  }

  const budgetRows = db.prepare(
    'SELECT category_id, allocated_amount FROM monthly_budgets WHERE month_key = ?'
  ).all(mk);
  const budgets = new Map(budgetRows.map((r) => [r.category_id, Number(r.allocated_amount || 0)]));

  const txCols = new Set(db.prepare('PRAGMA table_info(transactions)').all().map((r) => r.name));
  const hasSec = txCols.has('secondary_category_id') && txCols.has('secondary_amount');

  const sql = hasSec
    ? `SELECT id, date, description, category_id, amount, account, is_impulsive, secondary_category_id, secondary_amount
       FROM transactions WHERE substr(date, 1, 7) = ?`
    : `SELECT id, date, description, category_id, amount, account, is_impulsive, NULL AS secondary_category_id, 0 AS secondary_amount
       FROM transactions WHERE substr(date, 1, 7) = ?`;
  const txs = db.prepare(sql).all(mk);

  let totalSpendingIdr = 0;
  let needsIdr = 0;
  let wantsIdr = 0;
  let impulsiveIdr = 0;
  let impulsiveCount = 0;
  const byCat = new Map();
  const byAccount = new Map();

  function addCat(catId, amt) {
    if (!amt || amt <= 0) return;
    const cat = cats.get(catId) || { name: `Cat #${catId}`, group_type: 'Needs', default_budget: 0 };
    if (cat.group_type === 'Wants') wantsIdr += amt;
    else needsIdr += amt;
    const prev = byCat.get(cat.name) || {
      category: cat.name,
      group_type: cat.group_type,
      spent_idr: 0,
      budget_idr: budgets.has(catId) ? budgets.get(catId) : Number(cat.default_budget || 0),
    };
    prev.spent_idr += amt;
    byCat.set(cat.name, prev);
  }

  for (const t of txs) {
    const amt = Number(t.amount || 0);
    if (amt <= 0) continue;
    totalSpendingIdr += amt;
    if (Number(t.is_impulsive || 0) === 1) {
      impulsiveIdr += amt;
      impulsiveCount += 1;
    }
    const acct = t.account || 'Lainnya';
    byAccount.set(acct, (byAccount.get(acct) || 0) + amt);

    const secAmt = t.secondary_category_id && Number(t.secondary_amount || 0) > 0
      ? Math.min(amt, Number(t.secondary_amount))
      : 0;
    const priAmt = amt - secAmt;
    addCat(t.category_id, priAmt);
    if (secAmt > 0) addCat(t.secondary_category_id, secAmt);
  }

  const totalBudgetIdr = [...cats.values()].reduce((acc, c) => {
    const b = budgets.has(c.id) ? budgets.get(c.id) : Number(c.default_budget || 0);
    return acc + b;
  }, 0);

  const categories = [...byCat.values()]
    .map((c) => ({
      ...c,
      utilization_pct: c.budget_idr > 0 ? Math.round((c.spent_idr / c.budget_idr) * 1000) / 10 : null,
    }))
    .sort((a, b) => b.spent_idr - a.spent_idr);

  return {
    schema_version: 'saku-fund-bridge/v1',
    source: 'personal-finance/saku.db',
    month: mk,
    generated_at: new Date().toISOString(),
    tx_count: txs.length,
    totals: {
      spending_idr: totalSpendingIdr,
      needs_idr: needsIdr,
      wants_idr: wantsIdr,
      wants_share_pct: totalSpendingIdr > 0 ? Math.round((wantsIdr / totalSpendingIdr) * 1000) / 10 : 0,
      impulsive_idr: impulsiveIdr,
      impulsive_count: impulsiveCount,
      budget_allocated_idr: totalBudgetIdr,
      budget_utilization_pct: totalBudgetIdr > 0 ? Math.round((totalSpendingIdr / totalBudgetIdr) * 1000) / 10 : null,
    },
    by_account_idr: Object.fromEntries([...byAccount.entries()].sort((a, b) => b[1] - a[1])),
    top_categories: categories,
  };
}

export function exportFundSummaryFromFile(dbPath, monthKey) {
  const resolved = path.resolve(dbPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Saku DB not found: ${resolved}`);
  }
  const db = new DatabaseSync(resolved, { readOnly: true });
  try {
    return buildFundMonthlySummary(db, monthKey);
  } finally {
    db.close();
  }
}

function parseArgs(argv) {
  const opts = {
    month: new Date().toISOString().slice(0, 7),
    db: process.env.SAKU_DB_PATH || path.resolve(process.cwd(), 'data', 'saku.db'),
    out: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--month' && argv[i + 1]) opts.month = argv[++i];
    else if (argv[i] === '--db' && argv[i + 1]) opts.db = argv[++i];
    else if (argv[i] === '--out' && argv[i + 1]) opts.out = argv[++i];
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const opts = parseArgs(process.argv.slice(2));
  const summary = exportFundSummaryFromFile(opts.db, opts.month);
  const jsonText = `${JSON.stringify(summary, null, 2)}\n`;
  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, jsonText, 'utf8');
  } else {
    process.stdout.write(jsonText);
  }
}
