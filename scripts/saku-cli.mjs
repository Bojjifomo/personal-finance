#!/usr/bin/env node
import { initDatabase, getMonthKey, getSettings } from '../server/db.mjs';
import { getMonthlyReport } from '../server/analytics.mjs';
import { buildLocalCoachSummary } from '../server/ai-coach.mjs';

const [, , cmd, ...args] = process.argv;

function fmtRp(n) {
  const abs = Math.abs(Math.round(Number(n) || 0));
  return `${n < 0 ? '-' : ''}Rp ${abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

function usage() {
  console.log(`Saku CLI — Spending & Budget Coach

Commands:
  npm run saku -- summary [YYYY-MM]
  npm run saku -- audit [YYYY-MM]
  npm run saku -- categories
  npm run saku -- add <amount> <category> <description> [--account=BCA] [--impulsive] [--trigger="Laper / Bosen"] [--date=YYYY-MM-DD]
`);
}

const { db } = initDatabase();

if (!cmd || cmd === 'help' || cmd === '--help') {
  usage();
  process.exit(0);
}

if (cmd === 'categories') {
  const rows = db
    .prepare('SELECT id, name, group_type, default_budget FROM categories WHERE is_archived = 0 ORDER BY group_type, sort_order')
    .all();
  for (const r of rows) {
    console.log(`[${r.group_type.padEnd(5)}] ${r.name.padEnd(22)} default: ${fmtRp(r.default_budget)}`);
  }
  process.exit(0);
}

if (cmd === 'summary') {
  const mk = args[0] || getMonthKey();
  const report = getMonthlyReport(db, mk);
  const { summary } = report;
  console.log(`\n=== Ringkasan Spending: ${report.monthLabel} ===`);
  console.log(`Total Spending : ${fmtRp(summary.totalSpent)} / ${fmtRp(summary.totalBudget)} (${summary.budgetUsedPct}%)`);
  console.log(`Sisa Budget    : ${fmtRp(summary.remainingBudget)} · Aman/hari: ${fmtRp(summary.dailySafeToSpend)}`);
  console.log(`Needs / Wants  : ${summary.needsPct}% / ${summary.wantsPct}% (Target Wants ≤ ${summary.wantsCapPercent}%)`);
  console.log(`Impulsif       : ${summary.impulsiveCount}x · ${fmtRp(summary.impulsiveTotal)} (${summary.impulsiveRatio}%)\n`);
  console.log('Pos-Pos Pengeluaran:');
  for (const c of report.categories) {
    const icon = c.status === 'over' ? '🔴' : c.status === 'warning' ? '🟡' : '🟢';
    console.log(
      `  ${icon} ${c.name.padEnd(20)} ${fmtRp(c.spent).padStart(14)} / ${fmtRp(c.allocated).padStart(14)} (${String(c.percentUsed).padStart(5)}%)`
    );
  }
  console.log('');
  process.exit(0);
}

if (cmd === 'audit') {
  const mk = args[0] || getMonthKey();
  const report = getMonthlyReport(db, mk);
  const settings = getSettings(db);
  const coach = buildLocalCoachSummary(report, settings);
  console.log(`\n=== AI Coach Audit: ${report.monthLabel} ===`);
  console.log(`Skor Disiplin  : ${coach.score}/100 (${coach.status_badge})`);
  console.log(`Headline       : ${coach.headline}\n`);
  console.log('Batasan:');
  for (const b of coach.boundaries) {
    console.log(`  • ${b.title}: ${b.value} — ${b.detail}`);
  }
  console.log('\nTemuan Penting:');
  for (const f of coach.key_findings) {
    console.log(`  - ${f}`);
  }
  console.log('\nLangkah Minggu Ini:');
  for (const a of coach.action_plan) {
    console.log(`  ✓ ${a}`);
  }
  console.log('');
  process.exit(0);
}

if (cmd === 'add') {
  const positional = args.filter((a) => !a.startsWith('--'));
  const flags = Object.fromEntries(
    args
      .filter((a) => a.startsWith('--'))
      .map((f) => {
        const [k, ...rest] = f.slice(2).split('=');
        return [k, rest.length ? rest.join('=') : true];
      })
  );

  const amount = Math.round(Number(String(positional[0] || '').replace(/[^\d]/g, '')));
  const catQuery = positional[1];
  const desc = positional.slice(2).join(' ') || catQuery;

  if (!amount || !catQuery) {
    console.error('Usage: npm run saku -- add <amount> <category> <description> [--impulsive]');
    process.exit(1);
  }

  let cat = db
    .prepare('SELECT id, name FROM categories WHERE LOWER(name) = LOWER(?) AND is_archived = 0')
    .get(catQuery);
  if (!cat) {
    cat = db
      .prepare('SELECT id, name FROM categories WHERE LOWER(name) LIKE LOWER(?) AND is_archived = 0 LIMIT 1')
      .get(`%${catQuery}%`);
  }
  if (!cat) {
    console.error(`Pos "${catQuery}" tidak ditemukan. Jalankan: npm run saku -- categories`);
    process.exit(1);
  }

  const now = new Date();
  const date =
    typeof flags.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(flags.date)
      ? flags.date
      : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const account = typeof flags.account === 'string' ? flags.account : 'BCA';
  const isImpulsive = Boolean(flags.impulsive);
  const trigger = typeof flags.trigger === 'string' ? flags.trigger : null;

  db.prepare(`
    INSERT INTO transactions (date, time, description, category_id, amount, account, is_impulsive, impulse_trigger, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(date, time, desc, cat.id, amount, account, isImpulsive ? 1 : 0, isImpulsive ? trigger : null, 'CLI');

  const rep = getMonthlyReport(db, date.slice(0, 7));
  const cRep = rep.categories.find((c) => c.id === cat.id);
  console.log(
    `✅ Tercatat ${fmtRp(amount)} di ${cat.name} ("${desc}") · Pos ${cRep?.percentUsed ?? 0}% terpakai (sisa ${fmtRp(cRep?.remaining ?? 0)}) · Aman/hari ${fmtRp(rep.summary.dailySafeToSpend)}`
  );
  process.exit(0);
}

usage();
process.exit(1);
