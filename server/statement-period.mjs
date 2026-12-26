import { parseStatement } from './bca-parser.mjs';

// Statement rows often say only "28/10". Work out the year from the dates printed
// anywhere in the document, so nobody has to type the period by hand.
const DAY = 86_400_000;
const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MEI: 5, MAY: 5, JUN: 6, JUL: 7, AGU: 8, AGS: 8, AUG: 8, SEP: 9, OKT: 10, OCT: 10, NOV: 11, DES: 12, DEC: 12 };
const MONTH = '(?:JAN|FEB|MAR|APR|MEI|MAY|JUN|JUL|AGU|AGS|AUG|SEP|OKT|OCT|NOV|DES|DEC)[A-Z]*';
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

function utc(year, month, day) {
  const ms = Date.UTC(year, month - 1, day);
  const date = new Date(ms);
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? ms : null;
}
const monthOf = (text) => (/^\d+$/.test(text) ? Number(text) : MONTHS[text.toUpperCase().slice(0, 3)] ?? 0);

/** Every complete date in the text. A bare "NOVEMBER 2026" counts as its last day. */
function printedDates(text, latest) {
  const found = [];
  const add = (ms) => { if (ms !== null && ms <= latest && ms >= latest - 15 * 365 * DAY) found.push(ms); };
  const full = new RegExp(`(?<![\\d/-])(\\d{1,2})[ /.-]{1,3}(\\d{1,2}|${MONTH})[ /.,-]{1,3}(20\\d{2})(?!\\d)`, 'gi');
  // "24-DES 26-DES" is two dates, so a short year needs the same separator on both sides.
  const short = new RegExp(`(?<![\\d/-])(\\d{1,2})([/-])(\\d{1,2}|${MONTH})\\2(\\d{2})(?![\\d/-])`, 'gi');
  const parts = [...[...text.matchAll(full)].map(([, d, m, y]) => [d, m, Number(y)]),
    ...[...text.matchAll(short)].map(([, d, , m, y]) => [d, m, 2000 + Number(y)])];
  for (const [day, month, year] of parts) {
    const m = monthOf(month);
    if (m >= 1 && m <= 12) add(utc(year, m, Number(day)));
  }
  for (const [, y, m, d] of text.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/g)) add(utc(+y, +m, +d));
  for (const [, month, year] of text.matchAll(new RegExp(`(?<!\\d[ /.-]{1,3})\\b(${MONTH})[ /,.-]{1,3}(20\\d{2})\\b`, 'gi'))) {
    add(Math.min(latest, Date.UTC(Number(year), monthOf(month), 0)));
  }
  return found;
}

/** Day and month at the start of each row. Lines with a printed year are headings, not rows. The posting date wins when a row has two. */
function rowDates(text) {
  const one = `'?(\\d{1,2})[/ -](\\d{1,2}|${MONTH})(?![/-]?\\d)`;
  const row = new RegExp(`^[ \\t"]*${one}(?:[ \\t]+${one})?(?=[\\s,;"]|$)(?![ \\t]+20\\d{2}\\b)`, 'gim');
  const rows = [];
  for (const [, d1, m1, d2, m2] of text.matchAll(row)) {
    const day = Number(d2 ?? d1), month = monthOf(m2 ?? m1);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) rows.push([month, day]);
  }
  return rows;
}

/**
 * Card rows start with two dates. Write "24 OKT 26 OKT" and "24-OKT-26 26-OKT-26" the way the
 * parser expects, or it takes the bill for a debit statement.
 */
function tidyCardRows(text) {
  const spaced = new RegExp(`^([ \\t]*)(\\d{1,2}) (${MONTH})[ \\t]+(\\d{1,2}) (${MONTH})(?=[ \\t]|$)`, 'gim');
  const yearly = new RegExp(`^([ \\t]*\\d{1,2}[/-](?:\\d{1,2}|${MONTH})[/-])(\\d{2})([ \\t]+\\d{1,2}[/-](?:\\d{1,2}|${MONTH})[/-])(\\d{2})(?=[ \\t]|$)`, 'gim');
  let card = false;
  const tidy = text
    .replace(spaced, (_, pad, d1, m1, d2, m2) => { card = true; return `${pad}${d1}-${m1} ${d2}-${m2}`; })
    .replace(yearly, (_, first, y1, second, y2) => { card = true; return `${first}20${y1}${second}20${y2}`; });
  return { text: tidy, card };
}

/** Card transactions whose dates are in the text but which the parser did not return. */
export function unreadRows(text, parsed) {
  if (parsed.sourceType !== 'bca_cc') return 0;
  const date = `\\d{1,2}[/ -](?:\\d{1,2}|${MONTH})(?:[/-](?:20)?\\d{2})?(?![\\d/-])`;
  const start = new RegExp(`^[ \\t]*(${date})([ \\t]+${date})?(?=[ \\t]|$)(?![ \\t]+20\\d{2}\\b)`, 'gim');
  // Two dates make one row, whether they share a line or not.
  let dates = 0;
  for (const match of tidyCardRows(text).text.matchAll(start)) dates += match[2] ? 2 : 1;
  return Math.max(0, Math.floor(dates / 2) - parsed.rows.length);
}

function lastOccurrence([month, day], end) {
  const year = new Date(end).getUTCFullYear();
  const ms = utc(year, month, day);
  return ms !== null && ms <= end ? ms : utc(year - 1, month, day);
}

/**
 * The date the statement was most likely printed: rows must fall shortly before it.
 * `guessed` is true when the document leaves more than one year possible.
 */
function closingDate(rows, dates) {
  const options = [...new Set(dates)].map((end) => {
    const gaps = rows.map((row) => lastOccurrence(row, end)).filter((ms) => ms !== null).map((ms) => (end - ms) / DAY);
    const near = gaps.filter((gap) => gap <= 65).length;
    return { end, newest: end - Math.min(...gaps) * DAY, fits: gaps.length > 0 && near >= gaps.length * 0.7, near };
  }).filter((option) => option.fits);
  if (!options.length) return null;
  // The same rows in the same year describe one statement, whichever nearby date matched.
  const years = new Map();
  for (const option of options) {
    const key = iso(option.newest);
    const known = years.get(key) ?? { mentions: 0, end: Infinity };
    years.set(key, { mentions: known.mentions + dates.filter((d) => d === option.end).length, end: Math.min(known.end, option.end) });
  }
  const ranked = [...years.values()].sort((a, b) => b.mentions - a.mentions || b.end - a.end);
  return { end: ranked[0].end, guessed: ranked.length > 1 };
}

/**
 * Parse a statement and resolve its period without asking.
 * `assumeRecent` allows the latest possible year when the document prints none.
 */
export function parseWithPeriod(source, { period, sourceType: chosen, assumeRecent = false, now = Date.now() } = {}) {
  const { text, card } = tidyCardRows(source);
  const sourceType = chosen ?? (card ? 'bca_cc' : undefined);
  try {
    let parsed = parseStatement(text, { period, sourceType });
    // A heading such as "20 NOVEMBER 2026" just above the table would be paired with the first row's date.
    const body = text.replace(new RegExp(`^[ \\t]*\\d{1,2} ${MONTH} 20\\d{2}[ \\t]*$`, 'gim'), '');
    if (parsed.sourceType === 'bca_cc' && body !== text) {
      parsed = parseStatement(body, { sourceType: 'bca_cc', period: parsed.periodStart + '/' + parsed.periodEnd });
    }
    return { ...parsed, periodFrom: period ? 'dipilih' : 'tertulis' };
  } catch (err) {
    if (err.message !== 'needs_period') throw err;
    const today = Math.floor(now / DAY) * DAY + DAY; // One day of slack for the time zone.
    const rows = rowDates(text);
    let found, from;
    if (period) {
      // A card bill closed in November also lists October, so the choice only sets the end.
      const last = period.split('/').pop();
      const [y, m, d] = last.split('-').map(Number);
      found = { end: d ? utc(y, m, d) : Date.UTC(y, m, 0), guessed: false };
      from = 'dipilih';
    } else {
      found = closingDate(rows, printedDates(text, today + 45 * DAY));
      from = 'dari tanggal di dokumen';
      if (!found && assumeRecent && rows.length) {
        found = closingDate(rows, [today]) ?? { end: Math.max(...rows.map((row) => lastOccurrence(row, today) ?? 0)) };
        found.guessed = true;
        from = 'perkiraan tahun terbaru';
      }
    }
    if (!found?.end) throw err;
    // Just under a year: every day and month has exactly one match, old instalments included.
    // Rows here carry no year, so a line holding only a complete date is a heading. Two of
    // those in a row would otherwise look like a transaction date and a posting date.
    const body = text.replace(new RegExp(`^[ \\t]*\\d{1,2}[ /-](?:\\d{1,2}|${MONTH})[ /-]20\\d{2}[ \\t]*$`, 'gim'), '');
    const parsed = parseStatement(body, { sourceType, period: iso(found.end - 364 * DAY) + '/' + iso(found.end) });
    const newest = parsed.rows.reduce((max, row) => [max, row.date, row.postedDate ?? ''].sort().at(-1), '');
    if (parsed.sourceType === 'bca_cc') {
      // The parser stores card statements as the 60 days before the closing date.
      parsed.periodEnd = iso(found.end);
      parsed.periodStart = iso(found.end - 60 * DAY);
    } else {
      const oldest = parsed.rows.reduce((min, row) => (row.date < min ? row.date : min), newest);
      const [y, m] = newest.split('-').map(Number);
      parsed.periodStart = oldest.slice(0, 7) + '-01';
      parsed.periodEnd = iso(Date.UTC(y, m, 0));
    }
    if (found.guessed) for (const row of parsed.rows) row.flags.push('period_guessed');
    return { ...parsed, periodFrom: from };
  }
}
