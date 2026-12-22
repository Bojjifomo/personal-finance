// Parse locally extracted text, never a path. No bank input in exceptions.
const invalid = () => { throw new Error('invalid_statement'); };
const needPeriod = () => { throw new Error('needs_period'); };

const months = ['JAN', 'FEB', 'MAR', 'APR', 'MEI', 'JUN', 'JUL', 'AGU', 'SEP', 'OKT', 'NOV', 'DES'];
function monthNumber(value) {
  if (/^\d+$/.test(value)) return Number(value);
  const key = value.toUpperCase().slice(0, 3);
  return months.indexOf(({ MAY: 'MEI', AUG: 'AGU', OCT: 'OKT', DEC: 'DES' })[key] || key) + 1;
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
function readPeriod(text, period, card) {
  if (period) return explicitPeriod(period);
  const line = text.match(/^[ \t]*["']?(?:PERIODE|PERIOD|STATEMENT DATE|TANGGAL TAGIHAN|TGL TAGIHAN)\b.*$/im)?.[0];
  if (!line) return [];
  const interval = line.match(/\b\d{4}-\d{2}-\d{2}\b/g);
  if (interval?.length === 2) return explicitPeriod(interval.join('/'));
  const dates = [...line.matchAll(/\b(\d{1,2})[ /-](\d{1,2}|[a-z]{3,9})[ /-](\d{4})\b/gi)]
    .map(([, d, m, y]) => iso(+y, monthNumber(m), +d));
  if (dates.length >= 2) return dates;
  if (dates.length && card) return [new Date(Date.parse(dates[0]) - 60 * 86400000).toISOString().slice(0, 10), dates[0]];
  const ym = line.match(/\b(\d{4})-(\d{2})\b/);
  if (ym) return monthRange(+ym[1], +ym[2]);
  const my = line.match(/\b([a-z]{3,9}|\d{1,2})[ /-]+(\d{4})\b/i);
  if (my && monthNumber(my[1])) return monthRange(+my[2], monthNumber(my[1]));
  const y = line.match(/\b(20\d{2})\b/)?.[1];
  return y ? [iso(+y, 1, 1), iso(+y, 12, 31)] : [];
}

const datePattern = /^'?(\d{1,2})(?:[/-](\d{1,2}|[a-z]{3,9})(?:[/-](\d{4}|\d{2}))?|\s+([a-z]{3,9})(?:\s+(\d{4}))?)(?=\s|$)/i;

function takeDate(value, range) {
  const match = datePattern.exec(value);
  if (!match) invalid();
  const day = +match[1], month = monthNumber(match[2] || match[4]);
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

// Distinguish grouping from decimal separators. Reject fractional IDR instead of rounding.
function rupiah(token) {
  const match = token.match(/^(?:(\d{1,3}(?:,\d{3})+|\d+)(?:\.0{1,2})?|(\d{1,3}(?:\.\d{3})+|\d+)(?:,0{1,2})?)$/);
  if (!match) invalid();
  const n = Number((match[1] || match[2]).replace(/[.,]/g, ''));
  if (!Number.isSafeInteger(n)) invalid();
  return n;
}

function csvRows(text, separator) {
  const rows = [];
  let cells = [], value = '', quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? '\n';
    if (ch === '"' && (quoted || !value)) {
      if (quoted && text[i+1] === '"') {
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

const summary = /^(?:SALDO (?:AWAL|AKHIR|SEBELUMNYA)|MUTASI (?:DB|CR|DEB[EI]T|KREDIT)|TOTAL (?:TAGIHAN|TRANSAKSI|PEMAKAIAN|PEMBAYARAN)|TAGIHAN (?:BULAN|SEBELUMNYA)|PEMBAYARAN MINIMUM|MINIMUM PAYMENT|BUNGA PER BULAN|BATAS KREDIT|LIMIT KREDIT|SISA LIMIT|TANGGAL JATUH TEMPO)\b/i;
const heading = /^(?:REKENING (?:TAHAPAN|GIRO)|TAHAPAN BCA|HALAMAN|PAGE|PERIODE|TANGGAL\b|TGL\b|TRANSACTION DATE|KETERANGAN\b|NO\.? (?:REKENING|KARTU)|NAMA\s*:|MATA UANG|KCU\b|KCP\b|BERSAMBUNG|CATATAN\s*:|BCA KARTU KREDIT|PT BANK CENTRAL ASIA|KARTU KREDIT BCA|RINCIAN TRANSAKSI|KARTU UTAMA|KARTU TAMBAHAN|(?:\d{4}[- ]?){1,2}[X*]{2,})/i;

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
    if (!cells.some(Boolean) || heading.test(first) || summary.test(first) || summary.test(cells[desc])) continue;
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

const foreign = /\b(?:USD|SGD|EUR|JPY|GBP|AUD|HKD|MYR|THB|CNY|KRW)\s*[\d.,]+/i;
const principal = /^(?:NILAI TRANSAKSI AWAL|HARGA AWAL|TOTAL POKOK|SISA POKOK|NILAI POKOK|NOMINAL AWAL)\b/i;
const credit = /\b(?:REFUND|REVERSAL|PEMBAYARAN\s*[-–]?\s*THANK YOU)\b/i;

function cardCharge(lines) {
  const flags = [];
  // Foreign currency and principal lines are metadata. Count only the billed amount.
  const main = lines.filter((line, i) => !i || (!principal.test(line) &&
    !(foreign.test(line) && !/\b(?:IDR|RP)\b/i.test(line))));
  const value = main.join(' ').trim();
  const charge = value.match(/(?:^|\s)(?:(CR|DB)\s+)?(?:(IDR|RP\.?)\s*)?(-?)(\d[\d.,]*)\s*(CR|DB|-)?$/i);
  if (!charge) invalid();
  const foreignAmount = foreign.exec(value);
  if (foreignAmount && foreignAmount.index + foreignAmount[0].length > charge.index) invalid();
  const description = value.slice(0, charge.index).replace(foreign, '').trim();
  if (/\b(?:KURS|RATE)\s*[:=]?\s*$/i.test(description)) invalid();
  if (/\bCICILAN\b/i.test(description)) {
    const sequence = description.match(/\b(\d{1,2})\s*\/\s*(\d{1,2})\b/);
    if (sequence && +sequence[1] > 0 && +sequence[1] <= +sequence[2]) flags.push('installment');
    else flags.push('installment_review');
  }
  if (/\bKONVERSI\b/i.test(description)) flags.push('installment_review');
  if (charge[1] && charge[5]) invalid();
  const isCredit = credit.test(description) || charge[3] || /^(?:CR|-)$/i.test(charge[1] || charge[5]);
  return { rawDescription: description, amount: rupiah(charge[4]), direction: isCredit ? 'CR' : 'DB', flags };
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
  // BCA savings PDFs can leave the direction blank for a credit.
  const blank = /(?:^|[ \t])(\d[\d.,]*[.,]\d\d)(?:[ \t]+-?\d[\d.,]*[.,]\d\d)?[ \t]*$/im;
  const match = suffixMatch || prefixMatch || value.match(blank);
  if (!match) invalid();
  const amount = rupiah(prefixMatch ? match[2] : match[1]);
  const direction = (prefixMatch ? match[1] : match[2])?.toUpperCase();
  const left = value.slice(0, match.index).replace(/[ \t]+0{4}$/, '');
  const right = value.slice(match.index + match[0].length);
  if (right.match(suffix) || right.match(prefix)) invalid();
  const rawDescription = (left + right).trim();
  if (!direction && (/\bDB\b/i.test(rawDescription) || !/\b(?:CR|BUNGA|JASA GIRO)\b/i.test(rawDescription))) invalid();
  return { rawDescription, amount, direction: direction || 'CR', flags: [] };
}

function parsePdf(text, card, range) {
  const rows = [];
  let current;
  function finish() {
    if (!current) return;
    if (card && !current.postedDate) invalid();
    const charge = card ? cardCharge(current.lines) : debitCharge(current.lines);
    rows.push({ date: current.date, postedDate: current.postedDate, ...charge });
    current = null;
  }

  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(/[ \t]+/g, ' ');
    if (!line || heading.test(line)) continue;
    if (summary.test(line)) {
      finish();
      continue;
    }
    if (card && current && !current.postedDate) {
      const [postedDate, description] = takeDate(line, range);
      current.postedDate = postedDate;
      current.lines.push(description);
    } else if (datePattern.test(line)) {
      finish();
      const [date, rest] = takeDate(line, range);
      if (summary.test(rest)) continue;
      const [postedDate, description] = card && rest ? takeDate(rest, range) : [null, rest];
      current = { date, postedDate, lines: [description] };
    } else if (/^(?:PEND(?:ING)?\b|\d{1,2}\/\d)/i.test(line)) invalid();
    else if (current) current.lines.push(line);
  }
  finish();
  return rows;
}

function checkTotal(text, rows) {
  const debitTotal = text.match(/^[ \t"']*MUTASI\s+(?:DB|DEBET|DEBIT)\b[ \t"',:;=]*(?:RP\.?\s*)?(\d[\d.,]*\d)(?=$|[\s";,])/im);
  if (!debitTotal) return;
  const sum = rows.reduce((total, row) => total + (row.direction === 'DB' ? row.amount : 0), 0);
  if (rupiah(debitTotal[1]) !== sum) {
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
  const header = /^[ \t]*"?(?:TANGGAL|DATE)"? *([,;\t])/im.exec(text);
  const card = sourceType === 'bca_cc' || (!sourceType && !header &&
    /(?:TGL|TANGGAL)\.?\s+PEMBUKUAN|POSTING DATE|^ *KARTU KREDIT BCA|^ *BCA KARTU KREDIT|^ *\d{1,2}\/\d{1,2}\s+\d{1,2}\/\d{1,2}\s/im.test(text));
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
