#!/usr/bin/env node
/**
 * Saku Categorizer & Indonesian Receipt OCR Evaluation Harness.
 * Run via: npm run eval
 * Benchmarks real Indonesian descriptions, dual-category combos, impulse detection,
 * and messy receipt / QRIS OCR extraction.
 */
import assert from 'node:assert/strict';
import { initDatabase } from '../server/db.mjs';
import { analyzeDescription } from '../server/categorizer.mjs';
import { parseIndonesianReceiptText } from '../server/scanner.mjs';

const { db } = initDatabase(':memory:');

const DESCRIPTION_CASES = [
  { desc: 'Makan siang warteg & buah', expectedPrimary: 'Food' },
  { desc: 'Es kopi susu Kenangan + croissant', expectedPrimary: 'Coffee & Nongkrong' },
  { desc: 'Isi bensin Pertamax SPBU', expectedPrimary: 'Transportation' },
  { desc: 'GoRide ke kantor hujan', expectedPrimary: 'Transportation' },
  { desc: 'Paket data Telkomsel bulanan', expectedPrimary: 'Pulsa' },
  { desc: 'Kirim uang bulanan orang tua', expectedPrimary: 'Family' },
  { desc: 'Belanja bulanan sabun & tisu Indomaret', expectedPrimary: 'Supplies' },
  { desc: 'Checkout flash sale sepatu Nike di Shopee', expectedPrimary: 'Shopping', expectImpulsive: true },
  { desc: 'Nonton bioskop IMAX XXI bareng teman', expectedPrimary: 'Entertainment' },
  { desc: 'Langganan Spotify dan iCloud+', expectedPrimary: 'Subscriptions' },
  { desc: 'Biaya admin bank bulanan BCA', expectedPrimary: 'Bank Admin' },
  { desc: 'Token listrik PLN rumah', expectedPrimary: 'Supplies' },
  { desc: 'GoFood ayam geprek karena mager', expectedPrimary: 'Food', expectImpulsive: true },
  { desc: 'Nongkrong matcha latte di Fore Coffee', expectedPrimary: 'Coffee & Nongkrong' },
  { desc: 'Bayar tol e-toll & parkir mall', expectedPrimary: 'Transportation' },
  // Dual-category cases (must detect BOTH categories)
  {
    desc: 'Makan siang nasi padang & es kopi susu Fore',
    expectedSet: ['Food', 'Coffee & Nongkrong'],
    expectDual: true,
  },
  {
    desc: 'Makan malam bareng orang tua & keluarga',
    expectedSet: ['Food', 'Family'],
    expectDual: true,
  },
  {
    desc: 'Belanja Indomaret sabun & isi bensin Pertamax',
    expectedSet: ['Supplies', 'Transportation'],
    expectDual: true,
  },
];

const RECEIPT_CASES = [
  {
    name: 'Kopi Kenangan QRIS Screenshot',
    text: `m-BCA
Transaksi Berhasil
QRIS
Merchant: KOPI KENANGAN GRAND INDONESIA
04 Des 2026 15:42 WIB
Total Bayar
Rp 68.000
No Ref: 8839201938`,
    expectedAmount: 68000,
    expectedAccount: 'BCA',
    expectedDate: '2026-12-04',
    expectedCategory: 'Coffee & Nongkrong',
  },
  {
    name: 'Indomaret Thermal Receipt',
    text: `PT INDOMARCO PRISMATAMA
INDOMARET KEMANG RAYA
02/12/2026 19:15
1x SABUN LIFEBUOY     24.500
1x TISU PASEO         18.000
1x AQUA GALON         21.000
GRAND TOTAL           63.500
TUNAI                100.000
KEMBALI               36.500`,
    expectedAmount: 63500,
    expectedAccount: 'Cash',
    expectedDate: '2026-12-02',
    expectedCategory: 'Supplies',
  },
  {
    name: 'GoPay QRIS Warteg / Food',
    text: `GoPay
Pembayaran QRIS Berhasil
Bayar ke: WARTEG BAHARI SUDIRMAN
Tanggal: 03-12-2026 12:25
Nominal: Rp 38.000`,
    expectedAmount: 38000,
    expectedAccount: 'QRIS / GoPay',
    expectedDate: '2026-12-03',
    expectedCategory: 'Food',
  },
  {
    name: 'SPBU Pertamina Receipt',
    text: `PERTAMINA SPBU 34-12902
01/12/2026 08:10
PERTAMAX 18.5L
TOTAL BAYAR Rp 240.000
VISA CREDIT CARD`,
    expectedAmount: 240000,
    expectedAccount: 'Kartu Kredit',
    expectedDate: '2026-12-01',
    expectedCategory: 'Transportation',
  },
];

let passedDesc = 0;
for (const tc of DESCRIPTION_CASES) {
  const res = analyzeDescription(db, { description: tc.desc, accounts: ['BCA', 'Bank Jago', 'QRIS / GoPay', 'Cash', 'Kartu Kredit'] });
  let ok = true;
  if (tc.expectDual) {
    const got = [res.primary?.categoryName, res.secondary?.categoryName].filter(Boolean);
    ok = tc.expectedSet.every((name) => got.includes(name));
  } else {
    ok = res.primary?.categoryName === tc.expectedPrimary;
  }
  if (tc.expectImpulsive && !res.suggestImpulsive) ok = false;

  if (ok) passedDesc++;
  else {
    console.error(`❌ DESC FAIL: "${tc.desc}" -> got primary=${res.primary?.categoryName}, secondary=${res.secondary?.categoryName}, imp=${res.suggestImpulsive}`);
  }
}

let passedReceipts = 0;
for (const rc of RECEIPT_CASES) {
  const parsed = parseIndonesianReceiptText(rc.text);
  const cat = analyzeDescription(db, {
    description: `${parsed.description} ${parsed.items.join(' ')}`,
    amount: parsed.amount,
    time: parsed.time || '',
    accounts: ['BCA', 'Bank Jago', 'QRIS / GoPay', 'Cash', 'Kartu Kredit'],
  });
  const ok =
    parsed.amount === rc.expectedAmount &&
    parsed.account === rc.expectedAccount &&
    parsed.date === rc.expectedDate &&
    cat.primary?.categoryName === rc.expectedCategory;

  if (ok) passedReceipts++;
  else {
    console.error(`❌ RECEIPT FAIL [${rc.name}]:`, { parsed, predictedCat: cat.primary?.categoryName });
  }
}

const descAcc = Math.round((passedDesc / DESCRIPTION_CASES.length) * 100);
const receiptAcc = Math.round((passedReceipts / RECEIPT_CASES.length) * 100);

console.log(`\n=== Saku Categorizer & OCR Eval Harness ===`);
console.log(`Description & Dual-Category Accuracy : ${passedDesc}/${DESCRIPTION_CASES.length} (${descAcc}%)`);
console.log(`Indonesian Receipt / QRIS Accuracy   : ${passedReceipts}/${RECEIPT_CASES.length} (${receiptAcc}%)`);

db.close();
assert.ok(descAcc >= 90, `Description accuracy ${descAcc}% below 90% threshold`);
assert.ok(receiptAcc >= 90, `Receipt OCR parsing accuracy ${receiptAcc}% below 90% threshold`);
console.log('✅ All evaluation harness thresholds passed!\n');
