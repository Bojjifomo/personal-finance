import { createHash } from 'node:crypto';
import { analyzeDescription } from './categorizer.mjs';

export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const defaults = {
  aliases: [],
  keywords: ['RDN', 'BIBIT', 'STOCKBIT', 'INDODAX', 'PINTU'],
  threshold: 2_000_000,
};

export function exclusions(db) {
  const row = db.prepare("SELECT value FROM settings WHERE key='statement_exclusions'").get();
  return row ? JSON.parse(row.value) : defaults;
}

export function canonical(value) {
  return value.normalize('NFKC').toUpperCase().replace(/\s+/gu, ' ').trim();
}

/**
 * Drop the bank's own wording around the merchant. Dates and terminal codes inside
 * the name would split one shop per day and stop a remembered rule from matching.
 */
export function tidyMerchant(key) {
  const name = key
    .replace(/^(?:TRANSAKSI DEBIT|KARTU DEBIT|DB OTOMATIS|BYR VIA E-BANKING)\b\s*/, '')
    .replace(/^(?:TGL\.?\s*:?\s*)?\d{2}\/\d{2}\b\s*/, '')
    .replace(/^(?:QR\s*\d{3}|WSID\s*:?\s*\w+)\b\s*/, '')
    .replace(/^\d*\.00\s*/, '')
    .replace(/^\d{3,5}\/\s*(?=\p{L})/u, '')
    .replace(/^(TARIKAN ATM|SETORAN TUNAI)\s+\d{2}\/\d{2}\b/, '$1')
    .replace(/[\s-]+$/, '').trim();
  return /\p{L}/u.test(name) ? name : '';
}

// Keep reference numbers in the fingerprint. Strip them only for merchant matching.
export function identify(source, row, occurrences) {
  const raw = canonical(row.rawDescription);
  const normalized = row.direction + ' ' + raw;
  const base = [source, row.date, row.amount, normalized].join('|');
  const index = occurrences.get(base) ?? 0;
  occurrences.set(base, index + 1);
  const transfer = /^(?:TRSF|TRANSFER|BI[- ]FAST|KIRIM)\b/.test(raw);
  const key = raw
    .replace(/^(?:TRSF E-BANKING|TRANSFER|TRSF|BI[- ]FAST|KIRIM)\s*(?:DB|CR)?\s*/, '')
    .replace(/^\d{4}\/\S+\s*/, '')
    .replace(/^(?:CICILAN\s+\d+\s*\/\s*\d+|QRIS(?: PAYMENT)?|DEBIT (?:EDC|CARD)|EDC|PURCHASE)\b\s*/, '')
    .replace(/\b(?:REF|MID|TID|NO KARTU)?[:# -]*\d{6,}\b/g, ' ')
    .replace(/\s+(?:JAKARTA(?: SELATAN| BARAT| TIMUR| UTARA| PUSAT)?|BANDUNG|BEKASI|TANGERANG|SURABAYA|DENPASAR|BALI|SINGAPORE)(?: ID| SG| IDN| INDONESIA)?$/, '')
    .replace(/\s+/g, ' ').trim();
  const legacy = /[A-Z\p{L}]/u.test(key) && !/^(?:QRIS|DEBIT|EDC|TRSF|E-BANKING|TRANSFER|DB|CR)$/.test(key) ? key : '';
  return { raw, normalized, merchant: tidyMerchant(legacy), legacy, transfer, index, fingerprint: sha256(base + '|' + index) };
}

export function candidates(db, date, amount) {
  return db.prepare("SELECT t.id,t.date,t.description,t.account,t.amount FROM transactions t " +
    "WHERE t.amount=? AND t.date BETWEEN date(?,'-1 day') AND date(?,'+1 day') " +
    "AND NOT EXISTS (SELECT 1 FROM statement_items s WHERE s.transaction_id=t.id) ORDER BY t.date,t.id")
    .all(amount, date, date);
}

function containsPhrase(raw, phrases) {
  const words = value => canonical(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const text = ' ' + words(raw) + ' ';
  return phrases.some(value => words(value) && text.includes(' ' + words(value) + ' '));
}

function exclusion(source, row, identity, config) {
  const { raw, transfer } = identity;
  if (/\b(?:REVERSAL|REVERSED|REFUND|RETUR|PEMBATALAN|PENGEMBALIAN DANA)\b/.test(raw)) return 'reversal';
  if (/\bPEMBAYARAN\s*[-–]?\s*THANK YOU\b/.test(raw) ||
      (source === 'bca_debit' && /\b(?:PEMBAYARAN (?:KARTU KREDIT|CC)|AUTO[- ]?DEBET (?:CC|KARTU KREDIT)|CC BCA)\b/.test(raw))) {
    return 'cc_settlement';
  }
  if (/^(?:PAJAK(?: ATAS)? BUNGA|BUNGA(?: TABUNGAN| BANK| GIRO| DEPOSITO)?\b|PAJAK$|JASA GIRO\b)/.test(raw)) return 'bank_interest';
  if (row.direction === 'CR') return 'credit';
  if (transfer && containsPhrase(raw, config.aliases)) return 'self_transfer';
  if ((transfer || source === 'bca_debit' && !/^(QRIS|DEBIT EDC)\b/.test(raw)) &&
      containsPhrase(raw, config.keywords)) return 'investment';
  return null;
}

// Loading an e-wallet is not spending by itself. If purchases made with the wallet
// are also logged by hand, approving the top-up would count the money twice.
const TOPUP = /\b(?:TOP[ -]?UP?|ISI SALDO|FTFVA)\b/;
const WALLET = /\b(?:GO-?PAY|OVO|DANA|SHOPEE ?PAY|LINK ?AJA|FLAZZ|E-?MONEY|BRIZZI|TAP ?CASH)\b/;

function anomaly(db, merchant, amount, config) {
  const amounts = db.prepare("SELECT t.amount FROM transactions t JOIN statement_items s ON s.transaction_id=t.id " +
    "WHERE s.merchant_key=? ORDER BY t.date DESC LIMIT 50").all(merchant)
    .map(r => r.amount).sort((a, b) => a - b);
  if (amounts.length < 3) return amount >= config.threshold;
  const middle = Math.floor(amounts.length / 2);
  const median = amounts.length % 2 ? amounts[middle] : (amounts[middle - 1] + amounts[middle]) / 2;
  return amount >= median * 3;
}

export function classify(db, source, row, identity, config) {
  const { raw, merchant, legacy, transfer } = identity;
  const findRule = db.prepare('SELECT * FROM merchant_rules WHERE source_type=? AND merchant_key=?');
  // Rules saved before the names were tidied still apply.
  const rule = findRule.get(source, merchant) ?? findRule.get(source, legacy);
  const skip = exclusion(source, row, identity, config) || (rule?.action === 'auto_ignore' && 'merchant_rule');
  if (skip) return { status: 'ignored', reasons: [skip], confidence: 1, category: null };

  const reasons = [...row.flags];
  const topup = source === 'bca_debit' && TOPUP.test(raw) && WALLET.test(raw);
  // FTFVA is a virtual account: a shop or wallet is being paid, not a person.
  if (transfer && !topup && !/\bFTFVA\b/.test(raw)) reasons.push('person_transfer');
  if (candidates(db, row.date, row.amount).length) reasons.push('possible_duplicate');
  if (anomaly(db, merchant, row.amount, config)) reasons.push('large_anomaly');

  // An explicit category rule records that the user already made this decision.
  if (topup && !rule) reasons.push('ewallet_topup');
  // Paying the card bill repeats purchases that the card statement already lists.
  if (source === 'bca_debit' && !rule && /\b(?:KARTU KREDIT|BCA CARD)\b/.test(raw)) reasons.push('cc_payment');

  let category = null;
  let confidence = 0;
  if (rule) {
    const active = db.prepare('SELECT id FROM categories WHERE id=? AND is_archived=0').get(rule.category_id);
    if (active) {
      category = active.id;
      confidence = 1;
    } else reasons.push('inactive_category');
  } else if (/\b(?:BIAYA (?:ADM(?:IN(?:ISTRASI)?)?|IURAN)|BEA M[AE]TERAI)\b/.test(raw)) {
    category = db.prepare("SELECT id FROM categories WHERE name='Bank Admin' AND is_archived=0").get()?.id ?? null;
    confidence = category ? 1 : 0;
  } else if (merchant) {
    const suggestion = analyzeDescription(db, { description: merchant, amount: row.amount });
    confidence = suggestion.confidence / 100;
    category = suggestion.primary?.categoryId ?? null;
  }
  if (!category || !merchant) reasons.push('unknown_merchant');
  else if (confidence < 0.8) reasons.push('low_confidence');
  const ready = reasons.every(reason => reason === 'installment');
  return { status: ready ? 'auto_ready' : 'needs_review', reasons, category, confidence };
}
