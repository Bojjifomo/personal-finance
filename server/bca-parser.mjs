// Parse locally extracted text, never a path. No bank input in exceptions.
const invalid = () => { throw new Error('invalid_statement'); };
const needPeriod = () => { throw new Error('needs_period'); };

const months = ['JAN', 'FEB', 'MAR', 'APR', 'MEI', 'JUN', 'JUL', 'AGU', 'SEP', 'OKT', 'NOV', 'DES'];
function monthNumber(value) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) {
    const n = Number(value);
    return n >= 1 && n <= 12 ? n : 0;
  }
  const key = value.toUpperCase().slice(0, 3);
  const mapped = ({ MAY: 'MEI', AUG: 'AGU', OCT: 'OKT', DEC: 'DES', AGS: 'AGU' })[key] || key;
  return months.indexOf(mapped) + 1;
}

function iso(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day || year < 1900 || year > 2199) invalid();
  return d.toISOString().slice(0, 10);
}

function monthRange(year, month) {
  return [iso(year, month, 1), iso(year, month, new Date(Date.UTC(year, month, 0)).getUTCDate())];
}

function explicitPeriod(period) {
  if (typeof period !== 'string') invalid();
  if (/^\d{4}-\d{2}$/.test(period)) return monthRange(...period.split('-').map(Number));
  if (!/^\d{4}-\d{2}-\d{2}\/\d{4}-\d{2}-\d{2}$/.test(period)) invalid();
  return period.split('/').map(d => iso(...d.split('-').map(Number)));
}

// Resolve omitted years from an explicit interval, including December–January.
// Supports both single-line ("PERIODE : DESEMBER 2026") and PDFKit two-line ("PERIODE\n: DESEMBER 2026").
function readPeriod(text, period, card) {
  if (period) return explicitPeriod(period);
  const lines = text.split('\n');
  const labelRe = /^[ \t]*["']?(?:PERIODE(?:\s+TAGIHAN)?|PERIOD|STATEMENT DATE|BILLING DATE|TANGGAL\s+(?:CETAK(?:\s+TAGIHAN)?|TAGIHAN|REKENING)|TGL\.?\s+(?:CETAK|TAGIHAN))\b/i;

  for (let i = 0; i < lines.length; i++) {
    if (!labelRe.test(lines[i])) continue;
    const candidate = [lines[i], lines[i + 1] || '', lines[i + 2] || ''].join(' ');
    const interval = candidate.match(/\b\d{4}-\d{2}-\d{2}\b/g);
    if (interval?.length === 2) return explicitPeriod(interval.join('/'));
    const dates = [...candidate.matchAll(/\b(\d{1,2})[ /-](\d{1,2}|[a-z]{3,9})[ /-](\d{4})\b/gi)]
      .map(([, d, m, y]) => {
        const mn = monthNumber(m);
        return mn ? iso(+y, mn, +d) : null;
      })
      .filter(Boolean);
    if (dates.length >= 2) return [dates[0], dates[1]];
    if (dates.length === 1 && card) {
      return [new Date(Date.parse(dates[0]) - 60 * 86400000).toISOString().slice(0, 10), dates[0]];
    }
    const ym = candidate.match(/\b(\d{4})-(\d{2})\b/);
    if (ym && monthNumber(ym[2])) return monthRange(+ym[1], +ym[2]);
    const my = candidate.match(/\b([a-z]{3,9})[ /,-]+(20\d{2})\b/i);
    if (my && monthNumber(my[1])) return monthRange(+my[2], monthNumber(my[1]));
    const numMy = candidate.match(/\b(0?[1-9]|1[0-2])[ /-]+(20\d{2})\b/);
    if (numMy) return monthRange(+numMy[2], +numMy[1]);
    if (dates.length === 1) return monthRange(+dates[0].slice(0, 4), +dates[0].slice(5, 7));
    const y = candidate.match(/\b(20\d{2})\b/)?.[1];
    if (y) return [iso(+y, 1, 1), iso(+y, 12, 31)];
  }
  return [];
}

const datePattern = /^'?(\d{1,2})(?:[/-](\d{1,2}|[a-z]{3,9})(?:[/-](\d{4}|\d{2}))?|\s+([a-z]{3,9})(?:\s+(\d{4}))?)(?=\s|$)/i;

function isPlausibleDateStart(value) {
  const match = datePattern.exec(value);
  if (!match) return false;
  const day = +match[1];
  const month = monthNumber(match[2] || match[4]);
  return day >= 1 && day <= 31 && month >= 1 && month <= 12;
}

function takeDate(value, range) {
  const match = datePattern.exec(value);
  if (!match) invalid();
  const day = +match[1], month = monthNumber(match[2] || match[4]);
  if (!month) invalid();
  const year = match[3] || match[5];
  let date;
  if (year) {
    date = iso(year.length === 2 ? 2000 + +year : +year, month, day);
  } else {
    if (!range.length) needPeriod();
    const [start, end] = range;
    const md = iso(2000, month, day).slice(5);
    const candidates = [];
    for (let y = +start.slice(0, 4); y <= +end.slice(0, 4); y++) {
      const candidate = String(y) + '-' + md;
      if (candidate >= start && candidate <= end) candidates.push(y);
    }
    if (candidates.length !== 1) needPeriod();
    date = iso(candidates[0], month, day);
  }
  return [date, value.slice(match[0].length).trim()];
}

// Parse US-style (1,234,567.89) and Indonesian-style (1.234.567,89) IDR amounts.
// Real BCA statements have non-zero sen on BUNGA / PAJAK BUNGA / FX conversions; round to nearest IDR.
function rupiah(token) {
  const cleaned = String(token || '').trim();
  const us = cleaned.match(/^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/);
  if (us) {
    const whole = Number(us[1].replace(/,/g, ''));
    const dec = us[2] ? Number('0.' + us[2]) : 0;
    const n = Math.round(whole + dec);
    if (!Number.isSafeInteger(n)) invalid();
    return n;
  }
  const id = cleaned.match(/^(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/);
  if (id) {
    const whole = Number(id[1].replace(/\./g, ''));
    const dec = id[2] ? Number('0.' + id[2]) : 0;
    const n = Math.round(whole + dec);
    if (!Number.isSafeInteger(n)) invalid();
    return n;
  }
  invalid();
}

function csvRows(text, separator) {
  const rows = [];
  let cells = [], value = '', quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n';
    if (ch === '"' && (quoted || !value)) {
      if (quoted && text[i + 1] === '"') {
        value += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (ch === separator || ch === '\n')) {
      if (cells.length >= 64 || rows.length >= 50000) invalid();
      cells.push(value.trim());
      value = '';
      if (ch === '\n') {
        rows.push(cells);
        cells = [];
      }
    } else if (quoted || value || ch !== ' ') value += ch;
  }
  if (quoted) invalid();
  return rows;
}

const summary = /^(?:SALDO (?:AWAL|AKHIR|SEBELUMNYA|TERHUTANG)|MUTASI (?:DB|CR|DEB[EI]T|KREDIT)|TOTAL (?:TAGIHAN|TRANSAKSI|PEMAKAIAN|PEMBAYARAN|PENYESUAIAN|BIAYA|BUNGA)|SUB\s*TOTAL|TAGIHAN (?:BULAN|SEBELUMNYA|BARU)|PEMBAYARAN (?:MINIMUM|YANG DITERIMA|BULAN)|MINIMUM PAYMENT|BUNGA (?:PER BULAN|RITEL|TARIK TUNAI)|BATAS KREDIT|LIMIT KREDIT|KREDIT LIMIT|SISA (?:LIMIT|KREDIT)|TANGGAL (?:JATUH TEMPO|CETAK)|TGL\.?\s*(?:JATUH TEMPO|CETAK)|REWARD BCA|POIN REWARD|DETAIL PERHITUNGAN|INFORMASI PENTING|APABILA DALAM|PERHATIAN\s*:?)\b/i;

const heading = /^(?:REKENING (?:TAHAPAN|GIRO)|TAHAPAN(?:\s+(?:BCA|XPRESI|GOLD|PRESTASI))?|TAPRES|HALAMAN\b|PAGE\b|PERIODE\b|PERIOD\b|TANGGAL\b|TGL\.?\b|TRANSACTION DATE|POSTING DATE|KETERANGAN\b|URAIAN\b|MUTASI\b|SALDO\b|CBG\b|CABANG\b|JUMLAH\b|NO\.?\s*(?:REKENING|KARTU|CUSTOMER|PELANGGAN)|NOMOR (?:REKENING|KARTU)|NAMA\s*:?|MATA UANG|KCU\b|KCP\b|BERSAMBUNG|CATATAN\s*:?|BCA KARTU KREDIT|PT\.?\s*BANK CENTRAL ASIA|KARTU KREDIT BCA|LAPORAN TAGIHAN|RINCIAN TRANSAKSI|KARTU UTAMA|KARTU TAMBAHAN|HALO BCA|WWW\.BCA\.CO\.ID|(?:\d{4}[- ]?){1,2}[X*]{2,})/i;

function parseCsv(text, header, separator, range) {
  const [columns, ...lines] = csvRows(text.slice(header.index), separator);
  const col = regex => columns.findIndex(c => regex.test(c));
  const desc = col(/^(?:KETERANGAN|DESKRIPSI|URAIAN|DESCRIPTION)$/i);
  const amount = col(/^(?:JUMLAH|MUTASI|NOMINAL|AMOUNT)\b/i);
  const marker = col(/^(?:DB\/CR|D\/K|TIPE|JENIS|TYPE)$/i);
  const debit = col(/^(?:DB|DEB[EI]T)$/i);
  const credit = col(/^(?:CR|KREDIT|CREDIT)$/i);
  if (desc < 0 || (amount < 0 && (debit < 0 || credit < 0))) invalid();
  const rows = [];
  for (const cells of lines) {
    const [first] = cells;
    if (!cells.some(Boolean) || heading.test(first) || summary.test(first) || summary.test(cells[desc] || '')) continue;
    // KlikBCA mid-month CSV exports include 'PEND pending rows without settled dates; skip cleanly.
    if (/^'?PEND(?:ING)?$/i.test(first)) continue;
    if (!first && cells[desc] && !cells[amount] && !cells[debit] && !cells[credit] && rows.length) {
      rows.at(-1).rawDescription += '\n' + cells[desc];
      continue;
    }
    const [date, rest] = takeDate(first, range);
    if (rest || !cells[desc]) invalid();
    if (amount < 0) {
      const value = i => !cells[i] || cells[i] === '-' ? 0 : rupiah(cells[i]);
      const db = value(debit), cr = value(credit);
      if (!!db === !!cr) invalid();
      rows.push({ date, postedDate: null, rawDescription: cells[desc],
        amount: db || cr, direction: db ? 'DB' : 'CR', flags: [] });
      continue;
    }
    const field = cells[amount] || '';
    const match = field.match(/^'?(?:(DB|CR)\s*)?(?:RP\.?|IDR)?\s*([\d.,]+)\s*(DB|CR)?$/i);
    if (!match) invalid();
    const after = cells[amount + 1];
    const markers = [match[1], match[3], cells[marker], /^(DB|CR)$/i.test(after) && after]
      .filter(Boolean).map(m => m.toUpperCase());
    if (!markers.length || new Set(markers).size !== 1 || !/^(DB|CR)$/.test(markers[0])) invalid();
    rows.push({ date, postedDate: null, rawDescription: cells[desc],
      amount: rupiah(match[2]), direction: markers[0], flags: [] });
  }
  return rows;
}

const foreign = /\b(?:USD|SGD|EUR|JPY|GBP|AUD|HKD|MYR|THB|CNY|KRW|TWD|VND|PHP)\s*[\d.,]+/i;
const principal = /^(?:NILAI TRANSAKSI AWAL|HARGA AWAL|TOTAL POKOK|SISA POKOK|NILAI POKOK|NOMINAL AWAL|SISA CICILAN)\b/i;
const credit = /\b(?:REFUND|REVERSAL|PEMBAYARAN\s*[-–]?\s*THANK YOU|PAYMENT\s*[-–]?\s*THANK YOU|CASHBACK|PENGKREDITAN)\b/i;

function cardCharge(lines) {
  const flags = [];
  // Foreign currency and principal lines are metadata. Count only the billed amount.
  const main = lines.filter((line, i) => !i || (!principal.test(line) &&
    !(foreign.test(line) && !/\b(?:IDR|RP)\b/i.test(line))));
  const value = main.join(' ').trim();
  // Support trailing amount with optional CR/DB/- or parentheses (350.000,00) credit notation
  const charge = value.match(/(?:^|\s)(?:(CR|DB)\s+)?(?:(IDR|RP\.?)\s*)?(\(?)(-?)(\d[\d.,]*)(\)?)\s*(CR|DB|-)?$/i);
  if (!charge) return null;
  const foreignAmount = foreign.exec(value);
  if (foreignAmount && foreignAmount.index + foreignAmount[0].length > charge.index) return null;
  const description = value.slice(0, charge.index).replace(foreign, '').trim();
  if (!description || /\b(?:KURS|RATE)\s*[:=]?\s*$/i.test(description)) return null;
  if (/\bCICILAN\b/i.test(description)) {
    const sequence = description.match(/\b(\d{1,2})\s*\/\s*(\d{1,2})\b/);
    if (sequence && +sequence[1] > 0 && +sequence[1] <= +sequence[2]) flags.push('installment');
    else flags.push('installment_review');
  }
  if (/\bKONVERSI\b/i.test(description)) flags.push('installment_review');
  if (charge[1] && charge[7]) return null;
  const isParenCredit = charge[3] === '(' && charge[6] === ')';
  const isCredit = credit.test(description) || Boolean(charge[4]) || isParenCredit || /^(?:CR|-)$/i.test(charge[1] || charge[7] || '');
  let amt;
  try { amt = rupiah(charge[5]); } catch { return null; }
  return { rawDescription: description, amount: amt, direction: isCredit ? 'CR' : 'DB', flags };
}

function debitCharge(lines) {
  // PDFKit may place amount, direction and balance on separate lines.
  const value = lines.join('\n')
    .replace(/(\d)\n(DB|CR)\b/gi, '$1 $2')
    .replace(/(\d[ \t]*(?:DB|CR))\n-?(\d[\d.,]*[.,]\d\d)$/gim, '$1 $2');
  // Layout-preserving PDF text has a mutation amount, optional DB/CR suffix,
  // and optional balance. Look for the suffix first, not a DB in a transfer label.
  const suffix = /(?:^|[ \t])(?:(?:RP\.?|IDR)[ \t]*)?(\d[\d.,]*)[ \t]*(DB|CR)(?:[ \t]+-?[\d.,]+)?[ \t]*$/im;
  const prefix = /(?:^|[ \t])(DB|CR)[ \t]+(?:(?:RP\.?|IDR)[ \t]*)?(\d[\d.,]*)(?:[ \t]+-?[\d.,]+)?[ \t]*$/im;
  const suffixMatch = value.match(suffix);
  const prefixMatch = suffixMatch ? null : value.match(prefix);
  // BCA savings PDFs omit CR for credits (only DB is printed on debits).
  const blank = /(?:^|[ \t])(\d[\d.,]*[.,]\d\d)(?:[ \t]+-?\d[\d.,]*[.,]\d\d)?[ \t]*$/im;
  const match = suffixMatch || prefixMatch || value.match(blank);
  if (!match) return null;
  let amount;
  try { amount = rupiah(prefixMatch ? match[2] : match[1]); } catch { return null; }
  let direction = (prefixMatch ? match[1] : match[2])?.toUpperCase();
  const left = value.slice(0, match.index).replace(/[ \t]+0{4}$/, '');
  const right = value.slice(match.index + match[0].length)
    // Strip standalone trailing running balance line if PDFKit wrapped it onto its own line
    .replace(/^\s*-?\d{1,3}(?:[.,]\d{3})+[.,]\d\d\s*$/gm, '');
  if (right.match(suffix) || right.match(prefix)) return null;
  const rawDescription = (left + right).trim();
  if (!rawDescription) return null;
  if (!direction) {
    // On BCA Debit PDFs, unmarked mutations are credits unless the description explicitly states a debit code.
    direction = /\b(?:TRSF E-BANKING DB|BI-FAST DB|SWITCHING DB|DEBIT EDC|TARIKAN ATM|BIAYA ADM|PAJAK BUNGA|AUTODEBET|QRIS)\b/i.test(rawDescription)
      ? 'DB'
      : 'CR';
  }
  return { rawDescription, amount, direction, flags: [] };
}

function parsePdf(text, card, range) {
  const rows = [];
  let current;
  function finish() {
    if (!current) return;
    if (card && !current.postedDate) {
      // Header metadata dates (e.g. Tanggal Jatuh Tempo / Tanggal Cetak) have only 1 date; skip safely.
      current = null;
      return;
    }
    const charge = card ? cardCharge(current.lines) : debitCharge(current.lines);
    if (charge && charge.amount > 0 && charge.rawDescription) {
      rows.push({ date: current.date, postedDate: current.postedDate, ...charge });
    }
    current = null;
  }

  const footerBreak = /^(?:APABILA|CATATAN|PERHATIAN|HALO BCA|PT\.?\s*BANK CENTRAL ASIA|DETAIL PERHITUNGAN|INFORMASI|RINGKASAN|REWARD BCA|POIN REWARD|BCA REWARD|SUB\s*TOTAL|TOTAL\s+(?:TAGIHAN|PEMAKAIAN|TRANSAKSI|PEMBAYARAN))\b/i;

  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(/[ \t]+/g, ' ');
    if (!line || heading.test(line)) continue;
    if (summary.test(line) || footerBreak.test(line)) {
      finish();
      continue;
    }
    if (card && current && !current.postedDate && isPlausibleDateStart(line)) {
      const [postedDate, description] = takeDate(line, range);
      current.postedDate = postedDate;
      if (description) current.lines.push(description);
    } else if (isPlausibleDateStart(line)) {
      finish();
      const [date, rest] = takeDate(line, range);
      if (summary.test(rest) || footerBreak.test(rest)) continue;
      if (card && rest && isPlausibleDateStart(rest)) {
        const [postedDate, description] = takeDate(rest, range);
        current = { date, postedDate, lines: description ? [description] : [] };
      } else {
        current = { date, postedDate: null, lines: rest ? [rest] : [] };
      }
    } else if (current) {
      // Skip wrapped page counters like "1 / 3" or "2/4"
      if (/^\d{1,2}\s*\/\s*\d{1,2}$/.test(line)) continue;
      current.lines.push(line);
    }
  }
  finish();
  return rows;
}

function checkTotal(text, rows) {
  const debitTotal = text.match(/^[ \t"']*MUTASI\s+(?:DB|DEBET|DEBIT)\b[ \t"',:;=]*(?:RP\.?\s*)?(\d[\d.,]*\d)(?=$|[\s";,])/im);
  if (!debitTotal) return;
  const sum = rows.reduce((total, row) => total + (row.direction === 'DB' ? row.amount : 0), 0);
  if (Math.abs(rupiah(debitTotal[1]) - sum) > 5) {
    for (const row of rows) row.flags.push('totals_mismatch');
  }
}

export function parseStatement(text, { period, sourceType } = {}) {
  if (typeof text !== 'string' || text.includes('\0') || text.length > 8 * 1024 * 1024) invalid();
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?|\f/g, '\n').replace(/\u00a0/g, ' ');
  let lineCount = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n' && ++lineCount > 50000) invalid();
  }
  // Support both "Tanggal,..." and real KlikBCA "Tanggal Transaksi,..." CSV headers
  const header = /^[ \t]*"?(?:TANGGAL(?:\s+TRANSAKSI)?|TGL\.?(?:\s+TRANSAKSI)?|DATE)"? *([,;\t])/im.exec(text);
  const card = sourceType === 'bca_cc' || (!sourceType && !header &&
    /(?:TGL|TANGGAL)\.?\s+PEMBUKUAN|POSTING DATE|KARTU KREDIT BCA|BCA KARTU KREDIT|LAPORAN TAGIHAN KARTU KREDIT|BATAS KREDIT|PEMBAYARAN MINIMUM|MINIMUM PAYMENT|^\s*\d{1,2}[/-](?:\d{1,2}|[a-z]{3})\s+\d{1,2}[/-](?:\d{1,2}|[a-z]{3})\s/im.test(text));
  if (card && header) invalid();
  const range = readPeriod(text, period, card);
  if (range[1] < range[0]) invalid();
  const rows = header ? parseCsv(text, header, header[1], range) : parsePdf(text, card, range);
  if (!rows.length) invalid();
  let first = rows[0].date, last = first;
  rows.forEach((row, i) => {
    if (!row.amount || !row.rawDescription || row.rawDescription.length > 4096) invalid();
    row.rowNo = i + 1;
    if (row.date < first) first = row.date;
    if (row.date > last) last = row.date;
  });
  if (!card) checkTotal(text, rows);
  return { sourceType: card ? 'bca_cc' : 'bca_debit',
    periodStart: range[0] || first, periodEnd: range[1] || last, rows };
}
