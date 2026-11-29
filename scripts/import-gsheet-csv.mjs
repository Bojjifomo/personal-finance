#!/usr/bin/env node
import fs from 'node:fs';
import { initDatabase } from '../server/db.mjs';

const csvPath = process.argv[2];
if (!csvPath || !fs.existsSync(csvPath)) {
  console.error('Usage: npm run import:csv -- /path/to/Spending.csv');
  process.exit(1);
}

const { db } = initDatabase();
const csvText = fs.readFileSync(csvPath, 'utf8');
const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);

const parseLine = (line) => {
  const out = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else inQ = !inQ;
    } else if (ch === ',' && !inQ) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
};

let headerIdx = -1;
let headers = [];
for (let i = 0; i < Math.min(lines.length, 12); i++) {
  const cols = parseLine(lines[i]).map((h) => h.toLowerCase());
  if (cols.some((c) => c.includes('date') || c.includes('tanggal')) && cols.some((c) => c.includes('total') || c.includes('amount'))) {
    headerIdx = i;
    headers = cols;
    break;
  }
}

if (headerIdx === -1) {
  console.error('❌ Header CSV tidak ditemukan (harus punya kolom Date dan Total/Amount).');
  process.exit(1);
}

const idxDate = headers.findIndex((h) => h.includes('date') || h.includes('tanggal'));
const idxDesc = headers.findIndex((h) => h.includes('desc') || h.includes('ket'));
const idxCat = headers.findIndex((h) => h.includes('cat') || h.includes('pos'));
const idxAmt = headers.findIndex((h) => h.includes('total') || h.includes('amount'));

const cats = db.prepare('SELECT id, name FROM categories WHERE is_archived = 0').all();
const catMap = new Map(cats.map((c) => [c.name.toLowerCase(), c.id]));
const fallbackId = catMap.get('biaya lain-lain') || cats[0].id;

const insert = db.prepare(`
  INSERT INTO transactions (date, time, description, category_id, amount, account, is_impulsive, note)
  VALUES (?, '12:00', ?, ?, ?, 'BCA', 0, 'Imported from Google Sheet CSV')
`);

let imported = 0;
let skipped = 0;

for (let i = headerIdx + 1; i < lines.length; i++) {
  const cols = parseLine(lines[i]);
  const rawDate = cols[idxDate] || '';
  let isoDate = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) isoDate = rawDate;
  else {
    const m = rawDate.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (m) isoDate = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  const amt = Math.round(Number((cols[idxAmt] || '').replace(/[^\d.-]/g, '')));
  if (!isoDate || !amt || amt <= 0) {
    skipped++;
    continue;
  }
  const catName = (cols[idxCat] || '').trim();
  let cid = catMap.get(catName.toLowerCase());
  if (!cid && catName) {
    const info = db
      .prepare('INSERT INTO categories (name, group_type, color, icon, default_budget, sort_order) VALUES (?, ?, ?, ?, ?, ?)')
      .run(catName, 'Needs', '#64748B', 'tag', 0, 50);
    cid = Number(info.lastInsertRowid);
    catMap.set(catName.toLowerCase(), cid);
  }
  insert.run(isoDate, (idxDesc >= 0 ? cols[idxDesc] : '') || catName || 'Pengeluaran', cid || fallbackId, amt);
  imported++;
}

console.log(`✅ Selesai impor CSV: ${imported} transaksi masuk, ${skipped} baris kosong/dilewati.`);
