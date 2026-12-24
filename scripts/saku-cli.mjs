#!/usr/bin/env node
import fs from 'node:fs';
import { initDatabase, getMonthKey, getSettings } from '../server/db.mjs';
import { getMonthlyReport } from '../server/analytics.mjs';
import { buildLocalCoachSummary } from '../server/ai-coach.mjs';
import { analyzeDescription } from '../server/categorizer.mjs';
import { scanReceipt } from '../server/scanner.mjs';
import { extractStatement } from '../server/statement-extractor.mjs';
import { createActivity } from '../server/activity.mjs';
import { parseStatement } from '../server/bca-parser.mjs';

const [, , cmd, ...args] = process.argv;

function fmtRp(n) {
  const abs = Math.abs(Math.round(Number(n) || 0));
  return `${n < 0 ? '-' : ''}Rp ${abs.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

function usage() {
  console.log(`Saku CLI — Spending & Budget Coach

Commands:
  npm run saku -- summary [YYYY-MM]
  npm run saku -- audit [YYYY-MM] [--markdown]
  npm run saku -- backlog                 Laporan error & kegiatan hari ini
  npm run saku -- categories
  npm run saku -- categorize "<description>" [--amount=50000] [--time=22:30]
  npm run saku -- scan <path/to/receipt.jpg>
  npm run saku -- test-statement <path/to/statement.pdf|csv> [--password=DDMMYYYY] [--period=YYYY-MM]
  npm run saku -- add <amount> <category> <description> [--secondary=<cat>] [--split=<amount>] [--account=BCA] [--impulsive] [--trigger="Laper / Bosen"] [--date=YYYY-MM-DD]
`);
}

const { db } = initDatabase();

if (!cmd || cmd === 'help' || cmd === '--help') {
  usage();
  process.exit(0);
}

if (cmd === 'test-statement') {
  const filePath = args.find((a) => !a.startsWith('--'));
  const flags = Object.fromEntries(
    args
      .filter((a) => a.startsWith('--'))
      .map((f) => {
        const [k, ...rest] = f.slice(2).split('=');
        return [k, rest.length ? rest.join('=') : true];
      })
  );
  if (!filePath || !fs.existsSync(filePath)) {
    console.error('Usage: npm run saku -- test-statement /path/to/estatement.pdf [--password=DDMMYYYY] [--period=YYYY-MM]');
    process.exit(1);
  }
  const bytes = fs.readFileSync(filePath);
  const password = typeof flags.password === 'string' ? flags.password : undefined;
  const period = typeof flags.period === 'string' ? flags.period : undefined;
  try {
    const text = await extractStatement(bytes, password);
    const pages = text.split('\f').filter((p) => p.trim()).length;
    console.log(`✅ Ekstraksi berhasil (${pages} halaman teks, ${text.length} karakter).`);
    try {
      const parsed = parseStatement(text, { period });
      const dbSum = parsed.rows.filter((r) => r.direction === 'DB').reduce((s, r) => s + r.amount, 0);
      const crSum = parsed.rows.filter((r) => r.direction === 'CR').reduce((s, r) => s + r.amount, 0);
      console.log(`✅ Parsing BCA berhasil!`);
      console.log(`   Tipe    : ${parsed.sourceType}`);
      console.log(`   Periode : ${parsed.periodStart} s/d ${parsed.periodEnd}`);
      console.log(`   Baris   : ${parsed.rows.length} transaksi (DB: ${fmtRp(dbSum)}, CR: ${fmtRp(crSum)})`);
    } catch (parseErr) {
      console.error(`❌ Ekstraksi PDF sukses, tapi parsing gagal: ${parseErr.message}`);
      console.error('   Tip: jika perlu debug layout tanpa bocor data pribadi, cek 15 baris struktur awal (angka disensor):');
      const masked = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 20)
        .map((l) => l.replace(/\d{6,}/g, '******'));
      for (const l of masked) console.error('   | ' + l);
      process.exit(2);
    }
  } catch (err) {
    console.error(`❌ Gagal ekstrak berkas: ${err.message}`);
    process.exit(1);
  }
  process.exit(0);
}

if (cmd === 'backlog') {
  console.log(createActivity(db).report({ live: false }));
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

if (cmd === 'categorize') {
  const positional = args.filter((a) => !a.startsWith('--'));
  const flags = Object.fromEntries(
    args
      .filter((a) => a.startsWith('--'))
      .map((f) => {
        const [k, ...rest] = f.slice(2).split('=');
        return [k, rest.length ? rest.join('=') : true];
      })
  );
  const desc = positional.join(' ').trim();
  if (!desc) {
    console.error('Usage: npm run saku -- categorize "Es kopi kenangan + makan siang"');
    process.exit(1);
  }
  const settings = getSettings(db);
  const res = analyzeDescription(db, {
    description: desc,
    amount: Number(flags.amount) || 0,
    time: typeof flags.time === 'string' ? flags.time : '',
    accounts: settings.accounts,
  });
  console.log(`\nAnalisa Keterangan: "${desc}"`);
  console.log(`  Pos Utama   : ${res.primary ? `${res.primary.categoryName} (${res.primary.groupType})` : '—'} [${res.confidence}% · ${res.source}]`);
  console.log(`  Pos ke-2    : ${res.secondary ? `${res.secondary.categoryName} (${res.secondary.groupType})` : '—'}`);
  console.log(`  Alasan      : ${res.reasons.join(', ') || '—'}`);
  console.log(`  Impulsif    : ${res.suggestImpulsive ? `Ya (${res.suggestedTrigger || 'Umum'})` : 'Tidak'}`);
  if (res.suggestedAccount) console.log(`  Akun        : ${res.suggestedAccount}`);
  console.log('');
  process.exit(0);
}

if (cmd === 'scan') {
  const imgPath = args[0];
  if (!imgPath || !fs.existsSync(imgPath)) {
    console.error('Usage: npm run saku -- scan /path/to/struk.jpg');
    process.exit(1);
  }
  const buf = fs.readFileSync(imgPath);
  const mimeType = imgPath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
  const res = await scanReceipt(db, { imageBase64: buf.toString('base64'), mimeType });
  console.log(JSON.stringify(res, null, 2));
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
  const positional = args.filter((a) => !a.startsWith('--'));
  const isMd = args.includes('--markdown') || args.includes('--md');
  const mk = positional[0] || getMonthKey();
  const report = getMonthlyReport(db, mk);
  const settings = getSettings(db);
  const coach = buildLocalCoachSummary(report, settings);
  const insights = report.descriptionInsights;

  if (isMd) {
    console.log(`# Saku Monthly Audit — ${report.monthLabel}`);
    console.log(`- **Skor Disiplin**: ${coach.score}/100 (${coach.status_badge})`);
    console.log(`- **Total Spending**: ${fmtRp(report.summary.totalSpent)} / ${fmtRp(report.summary.totalBudget)} (${report.summary.budgetUsedPct}%)`);
    console.log(`- **Batas Aman/Hari**: ${fmtRp(report.summary.dailySafeToSpend)} (${report.remainingDays} hari tersisa)`);
    console.log(`- **Needs vs Wants**: ${report.summary.needsPct}% / ${report.summary.wantsPct}% (Target Wants ≤ ${report.summary.wantsCapPercent}%)`);
    console.log(`- **Impulsif**: ${report.summary.impulsiveCount}x · ${fmtRp(report.summary.impulsiveTotal)} (${report.summary.impulsiveRatio}%)`);
    console.log('\n## Pos-Pos Pengeluaran');
    console.log('| Pos | Group | Terpakai | Alokasi | % |');
    console.log('|---|---|---:|---:|---:|');
    for (const c of report.categories) {
      console.log(`| ${c.name} | ${c.group_type} | ${fmtRp(c.spent)} | ${fmtRp(c.allocated)} | ${c.percentUsed}% |`);
    }
    if (insights?.topKeywords?.length) {
      console.log('\n## Kata Kunci Teratas dari Keterangan');
      for (const kw of insights.topKeywords.slice(0, 6)) {
        console.log(`- **${kw.keyword}** (${kw.count}x): ${fmtRp(kw.totalAmount)} [${kw.categories.join(', ')}]`);
      }
    }
    if (insights?.mismatchSuggestions?.length) {
      console.log('\n## Potensi Salah Kategori');
      for (const m of insights.mismatchSuggestions) {
        console.log(`- "${m.description}" (${fmtRp(m.amount)}): ${m.currentCategoryName} → **${m.suggestedCategoryName}** (${m.reason})`);
      }
    }
    console.log('\n## Temuan & Langkah Minggu Ini');
    for (const f of coach.key_findings) console.log(`- ${f}`);
    for (const a of coach.action_plan) console.log(`- [ ] ${a}`);
    process.exit(0);
  }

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
  if (insights?.mismatchSuggestions?.length) {
    console.log('\nAudit Kesesuaian Kategori:');
    for (const m of insights.mismatchSuggestions) {
      console.log(`  ! "${m.description}" (${fmtRp(m.amount)}): ${m.currentCategoryName} -> ${m.suggestedCategoryName} (${m.reason})`);
    }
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
    console.error('Usage: npm run saku -- add <amount> <category> <description> [--secondary=<cat>] [--split=<amount>] [--impulsive]');
    process.exit(1);
  }

  const findCat = (q) =>
    db.prepare('SELECT id, name FROM categories WHERE LOWER(name) = LOWER(?) AND is_archived = 0').get(q) ||
    db.prepare('SELECT id, name FROM categories WHERE LOWER(name) LIKE LOWER(?) AND is_archived = 0 LIMIT 1').get(`%${q}%`);

  const cat = findCat(catQuery);
  if (!cat) {
    console.error(`Pos "${catQuery}" tidak ditemukan. Jalankan: npm run saku -- categories`);
    process.exit(1);
  }

  let secCat = null;
  let secAmt = 0;
  if (typeof flags.secondary === 'string') {
    secCat = findCat(flags.secondary);
    if (secCat && secCat.id !== cat.id && flags.split) {
      secAmt = Math.min(Math.max(0, Math.round(Number(String(flags.split).replace(/[^\d]/g, '')) || 0)), amount - 1);
    }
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
    INSERT INTO transactions (date, time, description, category_id, secondary_category_id, secondary_amount, amount, account, is_impulsive, impulse_trigger, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    date,
    time,
    desc,
    cat.id,
    secCat ? secCat.id : null,
    secAmt,
    amount,
    account,
    isImpulsive ? 1 : 0,
    isImpulsive ? trigger : null,
    'CLI'
  );

  const rep = getMonthlyReport(db, date.slice(0, 7));
  const cRep = rep.categories.find((c) => c.id === cat.id);
  console.log(
    `✅ Tercatat ${fmtRp(amount)} di ${cat.name}${secCat ? ` + ${secCat.name}` : ''} ("${desc}") · Pos ${cRep?.percentUsed ?? 0}% terpakai (sisa ${fmtRp(cRep?.remaining ?? 0)}) · Aman/hari ${fmtRp(rep.summary.dailySafeToSpend)}`
  );
  process.exit(0);
}

usage();
process.exit(1);
