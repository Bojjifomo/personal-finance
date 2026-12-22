/**
 * Cashflow Lab: waterfall, honest pace, savings baselines, silent leaks and the
 * monthly close. Everything is computed locally from committed transactions.
 *
 * Keep these results out of getMonthlyReport: that report feeds the AI coach prompt.
 */
import { buildFundMonthlySummary } from '../scripts/export-fund-summary.mjs';
import { computePaydayCountdown, formatMonthLabel, getDaysInMonth, getMonthlyReport, median } from './analytics.mjs';
import {
  atomic, getMonthKey, getSettings, isMonthKey, nextMonthKey, prevMonthKey, resolveMonthBudgets,
} from './db.mjs';

const DAY = 86_400_000;
const HISTORY_MONTHS = 5;
const PROJECTION_DAYS = { withHistory: 4, withoutHistory: 7 };
const CREEP = { recentDays: 45, baselineDays: 90, visits: 3, months: 2, rise: 0.15, minRise: 5000 };
const MICRO = { visits: 5, share: 0.1 };
const WEEKDAYS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

// Calendar dates are handled in UTC so no time zone or DST shift can move them.
const toDays = (date) => Date.parse(date + 'T00:00:00Z') / DAY;
const toDate = (days) => new Date(days * DAY).toISOString().slice(0, 10);
const monthEnd = (mk) => `${mk}-${String(getDaysInMonth(mk)).padStart(2, '0')}`;
const localDate = (now) => `${getMonthKey(now)}-${String(now.getDate()).padStart(2, '0')}`;
const sum = (rows, pick) => rows.reduce((total, row) => total + pick(row), 0);
const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

/** Group branches of one merchant: drop store codes, references and the branch suffix. */
export function merchantGroup(value) {
  const name = String(value || '').normalize('NFKC').toUpperCase().replace(/\s+/g, ' ').trim();
  const short = name.split(' - ')[0].split(' ').filter((word) => !/\d/.test(word))
    .join(' ').replace(/[*#/.,:-]+$/, '').trim();
  return /\p{L}{2}/u.test(short) ? short : name;
}

function loadTransactions(db, from, to) {
  return db.prepare(`
    SELECT t.id, t.date, t.time, t.description, t.amount, t.note, t.is_impulsive, t.category_id,
      c.group_type, sc.id AS second_id, sc.group_type AS second_group,
      COALESCE(t.secondary_amount, 0) AS secondary_amount,
      s.id AS item_id, s.merchant_key, s.reasons
    FROM transactions t
    JOIN categories c ON c.id = t.category_id
    LEFT JOIN categories sc ON sc.id = t.secondary_category_id
    LEFT JOIN statement_items s ON s.transaction_id = t.id
    WHERE substr(t.date, 1, 10) BETWEEN ? AND ?
    ORDER BY t.date, t.id
  `).all(from, to).map((row) => {
    // The same split rule as the Fund export: the parts always equal the amount.
    const second = row.second_id ? Math.min(row.amount, Math.max(0, row.secondary_amount)) : 0;
    const first = row.amount - second;
    const reasons = row.reasons ? JSON.parse(row.reasons) : [];
    const wants = (row.group_type === 'Wants' ? first : 0) + (row.second_group === 'Wants' ? second : 0);
    return {
      id: row.id, date: row.date, month: row.date.slice(0, 7), amount: row.amount, time: row.time,
      note: row.note, wants, needs: row.amount - wants, impulsive: row.is_impulsive === 1,
      bank: row.item_id !== null, reasons, merchant: merchantGroup(row.merchant_key || row.description),
      parts: [[row.category_id, first], ...(second ? [[row.second_id, second]] : [])],
    };
  });
}

/**
 * Bills: one similar charge per month, about a month apart, in at least two months.
 * A daily coffee at a steady price has many similar charges in a month, so it is
 * a habit and not a fixed cost.
 */
const isInstallment = (row) => row.reasons.some((reason) => reason.startsWith('installment'));

function findBills(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (isInstallment(row)) continue;
    if (!groups.has(row.merchant)) groups.set(row.merchant, []);
    groups.get(row.merchant).push(row);
  }
  const bills = [];
  for (const [merchant, charges] of groups) {
    const typical = median(charges.map((row) => row.amount));
    const similar = charges.filter((row) => Math.abs(row.amount - typical) <= typical * 0.1);
    const months = new Set(similar.map((row) => row.month));
    if (months.size < 2 || months.size !== similar.length) continue;
    // Payment dates may drift around a weekend or month end, but stay about a month apart.
    const monthly = similar.slice(1).every((row, i) => {
      const [y1, m1] = similar[i].month.split('-').map(Number);
      const [y2, m2] = row.month.split('-').map(Number);
      const gap = (toDays(row.date) - toDays(similar[i].date)) / ((y2 - y1) * 12 + m2 - m1);
      return gap >= 20 && gap <= 41;
    });
    if (!monthly) continue;
    bills.push({
      merchant, typical: Math.round(median(similar.map((row) => row.amount))),
      ids: new Set(similar.map((row) => row.id)), months, lastMonth: similar.at(-1).month,
    });
  }
  return bills;
}

/** Give every rupiah one bucket. Impulsive wins, so it always equals the Fund figure. */
function waterfall(rows, bills, budget) {
  const fixedIds = new Set(bills.flatMap((bill) => [...bill.ids]));
  const steps = Object.fromEntries(['impulsive', 'fixed', 'needs', 'wants']
    .map((key) => [key, { key, amountIdr: 0, needsIdr: 0, wantsIdr: 0 }]));
  const put = (key, needs, wants) => {
    steps[key].needsIdr += needs;
    steps[key].wantsIdr += wants;
    steps[key].amountIdr += needs + wants;
  };
  for (const row of rows) {
    if (row.impulsive) put('impulsive', row.needs, row.wants);
    else if (fixedIds.has(row.id) || isInstallment(row)) put('fixed', row.needs, row.wants);
    else {
      put('needs', row.needs, 0);
      put('wants', 0, row.wants);
    }
  }
  const list = Object.values(steps);
  const spentIdr = sum(list, (step) => step.amountIdr);
  return {
    budgetIdr: budget, steps: list, spentIdr, remainingIdr: budget - spentIdr, txCount: rows.length,
    needsIdr: sum(list, (step) => step.needsIdr), wantsIdr: sum(list, (step) => step.wantsIdr),
  };
}

// Prior months with a complete record. A ledger that started mid-month is not one.
function fullMonths(rows, before, firstDate) {
  const months = [];
  let mk = prevMonthKey(before);
  for (let i = 0; i < 3 && firstDate && firstDate <= mk + '-07'; i++, mk = prevMonthKey(mk)) {
    if (rows.filter((row) => row.month === mk).length >= 5) months.push(mk);
  }
  return months;
}

function projectMonth({ rows, all, bills, months, flow, monthKey, day, total }) {
  const base = { spentIdr: flow.spentIdr, historyMonths: months.length, projectedIdr: null, remainingIdr: null, upcomingBillsIdr: 0 };
  if (day === null) return { ...base, status: 'future' };
  if (day === total && flow.closed) {
    return { ...base, status: 'closed', projectedIdr: flow.spentIdr, remainingIdr: flow.remainingIdr };
  }
  const previous = prevMonthKey(monthKey);
  const upcoming = sum(bills.filter((bill) => bill.lastMonth === previous), (bill) => bill.typical);
  const startDay = months.length ? PROJECTION_DAYS.withHistory : PROJECTION_DAYS.withoutHistory;
  if (!rows.length || day < startDay) return { ...base, status: 'insufficient', startDay, upcomingBillsIdr: upcoming };

  const billIds = new Set(bills.flatMap((bill) => [...bill.ids]));
  const variable = (list) => sum(list.filter((row) => !billIds.has(row.id) && !isInstallment(row)), (row) => row.amount);
  const current = variable(rows) / day;
  let daily = current;
  if (months.length) {
    const usual = sum(months, (mk) => variable(all.filter((row) => row.month === mk)) / getDaysInMonth(mk)) / months.length;
    const weight = day / total;
    daily = weight * current + (1 - weight) * usual;
  }
  const projectedIdr = Math.round(flow.spentIdr + upcoming + daily * (total - day));
  return { ...base, status: 'ok', projectedIdr, remainingIdr: flow.budgetIdr - projectedIdr, upcomingBillsIdr: upcoming };
}

/**
 * The budget resets with the calendar month, not on payday. When payday falls in
 * this month the allowance therefore runs to month end. Otherwise it blends in the
 * days of next month before payday, but never exceeds this month's own pace.
 */
export function safeToSpend({ remaining, nextBudget, paydayDay, now }) {
  const day = now.getDate();
  const monthKey = getMonthKey(now);
  const left = getDaysInMonth(monthKey) - day + 1;
  const { daysUntil } = computePaydayCountdown(paydayDay, now);
  const available = Math.max(0, remaining);
  const monthPace = available / left;
  const nextDays = daysUntil - left;
  if (nextDays <= 0) return { perDayIdr: Math.floor(monthPace), days: left, horizon: 'month_end', daysUntilPayday: daysUntil };
  const blended = (available + (nextBudget / getDaysInMonth(nextMonthKey(monthKey))) * nextDays) / daysUntil;
  return { perDayIdr: Math.floor(Math.min(monthPace, blended)), days: daysUntil, horizon: 'payday', daysUntilPayday: daysUntil };
}

/** Savings count only against real spending. Trimming an unused budget saves nothing. */
export const savingsFor = (baseline, target) => Math.max(0, baseline - target);

function categorySpend(rows, id) {
  return sum(rows, (row) => sum(row.parts.filter(([category]) => category === id), ([, amount]) => amount));
}

function rebalancer(db, now, all, months) {
  const current = getMonthKey(now);
  const targetMonth = nextMonthKey(current);
  const nextBudgets = resolveMonthBudgets(db, targetMonth, now);
  const day = now.getDate();
  const total = getDaysInMonth(current);
  const source = months.length ? 'history' : day >= PROJECTION_DAYS.withoutHistory ? 'pace' : 'insufficient';
  const currentRows = all.filter((row) => row.month === current);
  const relevant = all.filter((row) => months.includes(row.month) || row.month === current);
  const categories = source === 'insufficient' ? [] : db.prepare(`
    SELECT id, name, group_type, color FROM categories WHERE is_archived = 0
  `).all().map((c) => ({
    categoryId: c.id, name: c.name, groupType: c.group_type, color: c.color,
    baselineIdr: Math.round(months.length
      ? median(months.map((mk) => categorySpend(all.filter((row) => row.month === mk), c.id)))
      : (categorySpend(currentRows, c.id) / day) * total),
    nextBudgetIdr: nextBudgets.get(c.id),
    impulsive: relevant.some((row) => row.impulsive && row.parts.some(([id]) => id === c.id)),
  })).filter((c) => c.baselineIdr > 0 && (c.groupType === 'Wants' || c.impulsive))
    .sort((a, b) => (b.groupType === 'Wants') - (a.groupType === 'Wants') || b.baselineIdr - a.baselineIdr)
    .slice(0, 6).map(({ impulsive, ...c }) => c);
  return { source, months: months.length, targetMonth, targetLabel: formatMonthLabel(targetMonth, true), daysInMonth: total, categories };
}

function priceCreep(rows, anchor) {
  const end = toDays(anchor);
  const recentFrom = toDate(end - CREEP.recentDays + 1);
  const baseFrom = toDate(end - CREEP.recentDays - CREEP.baselineDays + 1);
  const groups = new Map();
  for (const row of rows) {
    if (row.date < baseFrom || row.date > anchor || row.reasons.includes('person_transfer')) continue;
    if (!groups.has(row.merchant)) groups.set(row.merchant, { recent: [], before: [] });
    groups.get(row.merchant)[row.date >= recentFrom ? 'recent' : 'before'].push(row);
  }
  let compared = 0;
  const items = [];
  for (const [merchant, { recent, before }] of groups) {
    if (recent.length < CREEP.visits || before.length < CREEP.visits ||
        new Set(before.map((row) => row.month)).size < CREEP.months) continue;
    compared++;
    const now = median(recent.map((row) => row.amount));
    const then = median(before.map((row) => row.amount));
    if (now - then < CREEP.minRise || now < then * (1 + CREEP.rise)) continue;
    items.push({
      merchant, recentIdr: Math.round(now), baselineIdr: Math.round(then), risePct: pct(now - then, then),
      recentVisits: recent.length, baselineVisits: before.length,
      monthlyExtraIdr: Math.round(((now - then) * recent.length * 30) / CREEP.recentDays),
    });
  }
  items.sort((a, b) => b.monthlyExtraIdr - a.monthlyExtraIdr);
  return { status: items.length ? 'found' : compared ? 'clear' : 'insufficient', compared, items: items.slice(0, 5) };
}

function microLeaks(rows, bills, threshold) {
  const billIds = new Set(bills.flatMap((bill) => [...bill.ids]));
  const spent = sum(rows, (row) => row.amount);
  // Ordinary needs, such as a daily lunch, are not a leak unless tagged impulsive.
  const small = rows.filter((row) => row.amount < threshold && !billIds.has(row.id) && (row.impulsive || row.wants > 0))
    .map((row) => ({ ...row, leak: row.impulsive ? row.amount : row.wants }));
  const totalIdr = sum(small, (row) => row.leak);
  const merchants = new Map();
  const weekdays = WEEKDAYS.map((label) => ({ label, count: 0, amountIdr: 0 }));
  for (const row of small) {
    const entry = merchants.get(row.merchant) || { merchant: row.merchant, count: 0, amountIdr: 0 };
    entry.count++;
    entry.amountIdr += row.leak;
    merchants.set(row.merchant, entry);
    const weekday = weekdays[new Date(toDays(row.date) * DAY).getUTCDay()];
    weekday.count++;
    weekday.amountIdr += row.leak;
  }
  // Statement and CSV rows hold a placeholder time. Only hand-logged entries know the hour.
  const timed = small.filter((row) => !row.bank && row.note !== 'Imported CSV' && /^\d{2}:/.test(row.time || ''));
  const evening = timed.filter((row) => row.time >= '19:00' || row.time < '05:00').length;
  return {
    status: small.length >= MICRO.visits && totalIdr > spent * MICRO.share ? 'found' : 'clear',
    thresholdIdr: threshold, count: small.length, totalIdr, sharePct: pct(totalIdr, spent),
    merchants: [...merchants.values()].sort((a, b) => b.amountIdr - a.amountIdr).slice(0, 5),
    weekdays, eveningPct: timed.length >= MICRO.visits ? pct(evening, timed.length) : null,
  };
}

function statementCoverage(db, monthKey) {
  const first = toDays(monthKey + '-01');
  const last = toDays(monthEnd(monthKey));
  return [['bca_debit', 'BCA Debit'], ['bca_cc', 'Kartu Kredit BCA']].map(([source, label]) => {
    const imports = db.prepare(`SELECT period_start, period_end FROM statement_imports
      WHERE source_type = ? AND status = 'staged' AND period_start IS NOT NULL AND period_end IS NOT NULL`).all(source);
    const covered = new Set();
    for (const { period_start, period_end } of imports) {
      const end = toDays(period_end);
      // A card bill stores a 60-day date-resolution window. Count one billing cycle only.
      const start = source === 'bca_cc' ? Math.max(toDays(period_start), end - 30) : toDays(period_start);
      for (let day = Math.max(start, first); day <= Math.min(end, last); day++) covered.add(day);
    }
    const missing = [];
    for (let day = first; day <= last; day++) if (!covered.has(day)) missing.push(day);
    return {
      source, label, used: imports.length > 0, coveredDays: covered.size, totalDays: last - first + 1,
      complete: missing.length === 0, missingFrom: missing.length ? toDate(missing[0]) : null,
      missingTo: missing.length ? toDate(missing.at(-1)) : null,
    };
  });
}

const maskDigits = (value) => String(value).replace(/\d(?:[ .-]?\d){5,}/g, '••••');

/** The Fund export with any account-like number in user-made labels hidden. Totals are untouched. */
export function maskFundSummary(summary) {
  const accounts = {};
  for (const [name, amount] of Object.entries(summary.by_account_idr)) {
    const key = maskDigits(name);
    accounts[key] = (accounts[key] || 0) + amount;
  }
  return {
    ...summary, by_account_idr: accounts,
    top_categories: summary.top_categories.map((c) => ({ ...c, category: maskDigits(c.category) })),
  };
}

function monthlyClose(db, monthKey, now, budget) {
  const pending = { needs_review: 0, auto_ready: 0 };
  let pendingIdr = 0;
  let otherMonths = 0;
  for (const row of db.prepare(`SELECT status, substr(tx_date, 1, 7) = ? AS here, COUNT(*) AS n, SUM(amount) AS total
      FROM statement_items WHERE status IN ('needs_review', 'auto_ready') GROUP BY 1, 2`).all(monthKey)) {
    if (!row.here) otherMonths += row.n;
    else {
      pending[row.status] += row.n;
      pendingIdr += row.total;
    }
  }
  const waiting = db.prepare("SELECT COUNT(*) AS n FROM statement_imports WHERE status IN ('needs_password', 'needs_period')").get().n;
  const refunds = db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS totalIdr FROM statement_items i
    WHERE direction = 'CR' AND substr(tx_date, 1, 7) = ?
      AND EXISTS (SELECT 1 FROM json_each(i.reasons) WHERE value IN ('reversal', 'refund'))`).get(monthKey);
  const coverage = statementCoverage(db, monthKey);
  const ended = monthKey < getMonthKey(now);
  const blocked = pending.needs_review + pending.auto_ready + waiting > 0;
  const gaps = coverage.some((c) => c.used && !c.complete);
  const summary = buildFundMonthlySummary(db, monthKey);
  return {
    status: !ended ? 'open' : blocked ? 'blocked' : gaps ? 'check' : 'ready',
    needsReview: pending.needs_review, autoReady: pending.auto_ready, pendingIdr, otherMonths,
    waitingImports: waiting, coverage, refunds: { ...refunds },
    budget: { sakuIdr: budget, fundIdr: summary.totals.budget_allocated_idr },
    fund: maskFundSummary(summary),
  };
}

export function buildCashflowLab(db, rawMonthKey, now = new Date()) {
  const current = getMonthKey(now);
  const monthKey = isMonthKey(rawMonthKey) ? rawMonthKey : current;
  const report = getMonthlyReport(db, monthKey, now);
  const settings = getSettings(db);
  const budget = report.summary.totalBudget;
  const firstDate = db.prepare('SELECT MIN(date) AS d FROM transactions').get().d;
  const history = (mk) => {
    let from = mk;
    for (let i = 0; i < HISTORY_MONTHS; i++) from = prevMonthKey(from);
    return loadTransactions(db, from + '-01', mk + '-31');
  };

  const all = history(monthKey);
  const rows = all.filter((row) => row.month === monthKey);
  const bills = findBills(all);
  const flow = waterfall(rows, bills, budget);
  const months = fullMonths(all, monthKey, firstDate);
  const total = getDaysInMonth(monthKey);
  const day = report.isFutureMonth ? null : report.isCurrentMonth ? now.getDate() : total;
  const pace = projectMonth({
    rows, all, bills, months, monthKey, day, total, flow: { ...flow, closed: !report.isCurrentMonth },
  });

  let safe = null;
  if (report.isCurrentMonth) {
    const nextBudget = settings.monthly_spending_cap ||
      [...resolveMonthBudgets(db, nextMonthKey(current), now).values()].reduce((a, b) => a + b, 0);
    safe = safeToSpend({ remaining: flow.remainingIdr, nextBudget, paydayDay: settings.payday_day, now });
  }

  // The simulator plans from today, whichever month is on screen.
  const planRows = monthKey === current ? all : history(current);
  const planMonths = monthKey === current ? months : fullMonths(planRows, current, firstDate);
  const anchor = report.isCurrentMonth ? localDate(now) : monthEnd(monthKey);
  return {
    monthKey, monthLabel: report.monthLabel, isCurrentMonth: report.isCurrentMonth,
    waterfall: flow, pace, safe,
    rebalancer: rebalancer(db, now, planRows, planMonths),
    leaks: { creep: priceCreep(all, anchor), micro: microLeaks(rows, bills, settings.micro_leak_threshold) },
    close: monthlyClose(db, monthKey, now, budget),
  };
}

export class BudgetError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/**
 * Write selected allocations to next month only. Each entry states the budget the
 * user saw, so a change made elsewhere is refused. `allocated: null` removes the
 * override, which is how undo returns to inheriting this month's budget.
 */
export function applyBudgets(db, body, now = new Date()) {
  const { monthKey, allocations } = body || {};
  const invalid = () => { throw new BudgetError('invalid_budget', 'Pilihan budget tidak valid.'); };
  if (monthKey !== nextMonthKey(getMonthKey(now))) {
    throw new BudgetError('invalid_month', 'Budget hanya dapat diterapkan ke bulan depan.');
  }
  if (!Array.isArray(allocations) || !allocations.length || allocations.length > 100) invalid();
  const amount = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 1e12;
  if (new Set(allocations.map((a) => a?.categoryId)).size !== allocations.length ||
      !allocations.every((a) => a && Number.isSafeInteger(a.categoryId) && amount(a.expected) &&
        (a.allocated === null || amount(a.allocated)))) invalid();

  return atomic(db, () => {
    const budgets = resolveMonthBudgets(db, monthKey, now);
    const stored = db.prepare('SELECT allocated_amount AS amount FROM monthly_budgets WHERE month_key = ? AND category_id = ?');
    const save = db.prepare(`INSERT INTO monthly_budgets (month_key, category_id, allocated_amount) VALUES (?, ?, ?)
      ON CONFLICT(month_key, category_id) DO UPDATE SET allocated_amount = excluded.allocated_amount, updated_at = datetime('now')`);
    const remove = db.prepare('DELETE FROM monthly_budgets WHERE month_key = ? AND category_id = ?');
    const previous = [];
    for (const { categoryId, allocated, expected } of allocations) {
      if (!budgets.has(categoryId)) invalid();
      if (budgets.get(categoryId) !== expected) {
        throw new BudgetError('stale_budget', 'Budget berubah di tempat lain. Muat ulang lalu coba lagi.', 409);
      }
      previous.push({ categoryId, allocated: stored.get(monthKey, categoryId)?.amount ?? null });
      if (allocated === null) remove.run(monthKey, categoryId);
      else save.run(monthKey, categoryId, allocated);
    }
    return { ok: true, monthKey, count: allocations.length, previous };
  });
}
