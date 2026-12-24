import { getMonthKey, getSettings, isMonthKey, prevMonthKey, resolveMonthBudgets } from './db.mjs';
import { auditDescriptionCategories } from './categorizer.mjs';

const ID_MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const ID_MONTHS_FULL = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];
// The secondary share of a split, clamped as in the Fund export. Zero for plain tags.
const SPLIT = `(CASE WHEN sc.id IS NULL THEN 0
  ELSE MIN(t.amount, MAX(0, COALESCE(t.secondary_amount, 0))) END)`;
const ID_DAYS = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

export function formatMonthLabel(monthKey, full = false) {
  const [y, m] = monthKey.split('-').map(Number);
  const arr = full ? ID_MONTHS_FULL : ID_MONTHS_SHORT;
  return `${arr[(m - 1) % 12]} ${y}`;
}

export function getDaysInMonth(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return new Date(y, m, 0).getDate();
}

export function computePaydayCountdown(paydayDay, now = new Date()) {
  const todayDay = now.getDate();
  const daysInCurMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const clampedPayday = Math.min(paydayDay, daysInCurMonth);

  if (todayDay === clampedPayday) {
    return { daysUntil: 0, label: 'Hari ini gajian!' };
  }
  if (todayDay < clampedPayday) {
    const diff = clampedPayday - todayDay;
    return { daysUntil: diff, label: `Gajian ${diff} hari lagi` };
  }
  const nextMonthDays = new Date(now.getFullYear(), now.getMonth() + 2, 0).getDate();
  const nextClamped = Math.min(paydayDay, nextMonthDays);
  const diff = daysInCurMonth - todayDay + nextClamped;
  return { daysUntil: diff, label: `Gajian ${diff} hari lagi` };
}

function getTimeBucket(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return 'Siang (11-15)';
  const hour = Number(timeStr.split(':')[0]);
  if (Number.isNaN(hour)) return 'Siang (11-15)';
  if (hour >= 5 && hour < 11) return 'Pagi (05-11)';
  if (hour >= 11 && hour < 15) return 'Siang (11-15)';
  if (hour >= 15 && hour < 19) return 'Sore (15-19)';
  if (hour >= 19 && hour < 22) return 'Malam (19-22)';
  return 'Late Night (22-05)';
}

export function median(values) {
  const amounts = [...values].sort((a, b) => a - b);
  const mid = Math.floor(amounts.length / 2);
  return amounts.length % 2 ? amounts[mid] : (amounts[mid - 1] + amounts[mid]) / 2;
}

const medianAmount = (rows) => median(rows.map((row) => row.amount));

// Use the ledger for amounts, accounts and dates so edits and deletions take effect.
// Only the stable merchant key and installment flag come from staging.
function recurringCharges(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!row.merchant_key || !['BCA', 'Kartu Kredit'].includes(row.account)) continue;
    const reasons = JSON.parse(row.reasons);
    if (reasons.includes('installment') || reasons.includes('installment_review')) continue;
    const key = row.account + '|' + row.merchant_key;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const recurring = [];
  for (const charges of groups.values()) {
    if (charges.length < 2) continue;
    const median = medianAmount(charges);
    const similar = charges.filter((row) => Math.abs(row.amount - median) <= median * 0.1);
    if (similar.length < 2) continue;

    // Find the strongest billing window. Count each month once, preferring
    // the most recent charge if multiple purchases fall in the same window.
    let best = [];
    for (let day = 1; day <= 24; day++) {
      const months = new Map();
      for (const row of similar) {
        const billed = Number(row.date.slice(8));
        if (billed >= day && billed <= day + 7) months.set(row.date.slice(0, 7), row);
      }
      if (months.size >= best.length) best = [...months.values()];
    }
    if (best.length < 2) continue;
    const typical = medianAmount(best);
    if (best.some((row) => Math.abs(row.amount - typical) > typical * 0.1)) continue;
    const last = best.at(-1);
    const [year, month, day] = last.date.split('-').map(Number);
    const nextMonth = getMonthKey(new Date(year, month, 1));
    const endOfMonth = best.every((row) => Number(row.date.slice(8)) === getDaysInMonth(row.date.slice(0, 7)));
    const days = getDaysInMonth(nextMonth);
    const nextDay = endOfMonth ? days : Math.min(day, days);
    recurring.push({
      merchantKey: last.merchant_key,
      merchantName: last.description,
      account: last.account,
      typicalAmountIdr: Math.round(typical),
      monthsObserved: best.length,
      lastDate: last.date,
      expectedNextDate: `${nextMonth}-${String(nextDay).padStart(2, '0')}`,
      confidence: Math.min(95, 50 + 10 * best.length) / 100,
    });
  }
  return recurring.sort((a, b) => b.typicalAmountIdr - a.typicalAmountIdr);
}

export function getMonthlyReport(db, rawMonthKey, now = new Date()) {
  const monthKey = isMonthKey(rawMonthKey) ? rawMonthKey : getMonthKey(now);
  const budgets = resolveMonthBudgets(db, monthKey, now);

  const settings = getSettings(db);
  const [year, month] = monthKey.split('-').map(Number);
  const totalDays = getDaysInMonth(monthKey);
  const curMonthKey = getMonthKey(now);

  let elapsedDays = totalDays;
  let isCurrentMonth = false;
  let isFutureMonth = false;
  if (monthKey === curMonthKey) {
    elapsedDays = Math.max(1, now.getDate());
    isCurrentMonth = true;
  } else if (monthKey > curMonthKey) {
    elapsedDays = 0;
    isFutureMonth = true;
  }
  const remainingDays = Math.max(1, totalDays - elapsedDays + (isCurrentMonth ? 1 : 0));
  const monthElapsedPct = totalDays > 0 ? Math.round((elapsedDays / totalDays) * 1000) / 10 : 0;

  // Categories + allocated budgets for this month
  const catRows = db.prepare(`
    SELECT
      c.id,
      c.name,
      c.group_type,
      c.color,
      c.icon,
      c.default_budget,
      c.sort_order,
      c.is_archived
    FROM categories c
    WHERE c.is_archived = 0
    ORDER BY c.group_type ASC, c.sort_order ASC, c.id ASC
  `).all();

  // Transactions for this month (with optional secondary dual-category join)
  const startDate = `${monthKey}-01`;
  const endDate = `${monthKey}-${String(totalDays).padStart(2, '0')}`;
  const txRows = db.prepare(`
    SELECT
      t.id, t.date, t.time, t.description, t.category_id, t.amount,
      t.secondary_category_id, COALESCE(t.secondary_amount, 0) AS secondary_amount,
      t.receipt_meta, t.account, t.is_impulsive, t.impulse_trigger, t.note, t.created_at,
      c.name AS category_name, c.group_type, c.color AS category_color, c.icon AS category_icon,
      sc.name AS secondary_category_name, sc.group_type AS secondary_group_type,
      sc.color AS secondary_category_color, sc.icon AS secondary_category_icon
    FROM transactions t
    JOIN categories c ON c.id = t.category_id
    LEFT JOIN categories sc ON sc.id = t.secondary_category_id
    WHERE t.date >= ? AND t.date <= ?
    ORDER BY t.date DESC, t.time DESC, t.id DESC
  `).all(startDate, endDate);

  // Aggregate by category (supports both Dual-Tag and Split Budget without double-counting)
  const spentByCat = new Map();
  const countByCat = new Map();
  const impulsiveByCat = new Map();
  const secondaryTagAmountByCat = new Map();
  const secondaryTagCountByCat = new Map();

  let totalSpent = 0;
  let needsSpent = 0;
  let wantsSpent = 0;
  let impulsiveTotal = 0;
  let impulsiveCount = 0;

  const dailyTotals = Array.from({ length: totalDays }, (_, i) => ({
    day: i + 1,
    dailySpent: 0,
    impulsiveDaily: 0,
    cumulativeSpent: 0,
    idealCumulative: 0,
  }));

  const triggerMap = new Map();
  const accountMap = new Map();
  const dowTotals = Array.from({ length: 7 }, (_, i) => ({
    dayIndex: i,
    label: ID_DAYS[i],
    total: 0,
    impulsive: 0,
    count: 0,
  }));
  const timeBucketsOrder = [
    'Pagi (05-11)',
    'Siang (11-15)',
    'Sore (15-19)',
    'Malam (19-22)',
    'Late Night (22-05)',
  ];
  const timeMap = new Map(timeBucketsOrder.map((b) => [b, { bucket: b, total: 0, impulsive: 0, count: 0 }]));

  const smallTxMap = new Map();

  // Statements carry no clock time, so bank rows hold a placeholder of 12:00.
  // Leave them out of time-of-day patterns rather than report a false lunch peak.
  const bankIds = new Set(db.prepare(`
    SELECT t.id FROM transactions t JOIN statement_items s ON s.transaction_id = t.id
    WHERE t.date BETWEEN ? AND ?
  `).all(startDate, endDate).map((row) => row.id));

  for (const tx of txRows) {
    const amt = Number(tx.amount) || 0;
    const hasSecondary = Boolean(tx.secondary_category_id && tx.secondary_category_id !== tx.category_id);
    const secAmt = hasSecondary ? Math.min(Math.max(0, Number(tx.secondary_amount) || 0), amt) : 0;
    const primaryAmt = amt - secAmt;

    totalSpent += amt;
    spentByCat.set(tx.category_id, (spentByCat.get(tx.category_id) || 0) + primaryAmt);
    countByCat.set(tx.category_id, (countByCat.get(tx.category_id) || 0) + 1);

    if (hasSecondary && secAmt > 0) {
      // Split Budget mode: secondary category gets its exact split share (zero double-counting!)
      spentByCat.set(tx.secondary_category_id, (spentByCat.get(tx.secondary_category_id) || 0) + secAmt);
      countByCat.set(tx.secondary_category_id, (countByCat.get(tx.secondary_category_id) || 0) + 1);
    } else if (hasSecondary) {
      // Dual-Tag mode: 100% stays in primary budget, tracked as secondary cross-tag
      secondaryTagAmountByCat.set(
        tx.secondary_category_id,
        (secondaryTagAmountByCat.get(tx.secondary_category_id) || 0) + amt
      );
      secondaryTagCountByCat.set(
        tx.secondary_category_id,
        (secondaryTagCountByCat.get(tx.secondary_category_id) || 0) + 1
      );
    }

    if (tx.group_type === 'Needs') needsSpent += primaryAmt;
    else wantsSpent += primaryAmt;

    if (hasSecondary && secAmt > 0) {
      if (tx.secondary_group_type === 'Needs') needsSpent += secAmt;
      else wantsSpent += secAmt;
    }

    if (tx.is_impulsive) {
      impulsiveTotal += amt;
      impulsiveCount += 1;
      impulsiveByCat.set(tx.category_id, (impulsiveByCat.get(tx.category_id) || 0) + primaryAmt);
      if (hasSecondary && secAmt > 0) {
        impulsiveByCat.set(tx.secondary_category_id, (impulsiveByCat.get(tx.secondary_category_id) || 0) + secAmt);
      }
      const trig = tx.impulse_trigger || 'Tanpa Tag';
      const entry = triggerMap.get(trig) || { trigger: trig, amount: 0, count: 0 };
      entry.amount += amt;
      entry.count += 1;
      triggerMap.set(trig, entry);
    }

    // Daily bucket
    const dayNum = Number(tx.date.slice(8, 10));
    if (dayNum >= 1 && dayNum <= totalDays) {
      dailyTotals[dayNum - 1].dailySpent += amt;
      if (tx.is_impulsive) dailyTotals[dayNum - 1].impulsiveDaily += amt;
    }

    // Day of week
    const [yy, mm, dd] = tx.date.split('-').map(Number);
    const dow = new Date(yy, mm - 1, dd).getDay();
    dowTotals[dow].total += amt;
    dowTotals[dow].count += 1;
    if (tx.is_impulsive) dowTotals[dow].impulsive += amt;

    // Time of day
    const tb = getTimeBucket(tx.time);
    const tbEntry = bankIds.has(tx.id) ? null : timeMap.get(tb);
    if (tbEntry) {
      tbEntry.total += amt;
      tbEntry.count += 1;
      if (tx.is_impulsive) tbEntry.impulsive += amt;
    }

    // Account breakdown
    const acc = tx.account || 'Lainnya';
    const accEntry = accountMap.get(acc) || { account: acc, amount: 0, count: 0, impulsive: 0 };
    accEntry.amount += amt;
    accEntry.count += 1;
    if (tx.is_impulsive) accEntry.impulsive += amt;
    accountMap.set(acc, accEntry);

    // Small recurring leaks ("latte factor": <= 125,000 in Wants or impulsive Food)
    if (amt <= 125000 && (tx.group_type === 'Wants' || tx.is_impulsive)) {
      const key = tx.category_name;
      const sEntry = smallTxMap.get(key) || { category: key, amount: 0, count: 0, avgAmount: 0 };
      sEntry.amount += amt;
      sEntry.count += 1;
      smallTxMap.set(key, sEntry);
    }
  }

  let totalAllocatedSum = 0;
  let needsAllocated = 0;
  let wantsAllocated = 0;

  const categories = catRows.map((c) => {
    const allocated = Number(budgets.get(c.id)) || 0;
    const spent = spentByCat.get(c.id) || 0;
    const remaining = allocated - spent;
    const percentUsed = allocated > 0 ? Math.round((spent / allocated) * 1000) / 10 : spent > 0 ? 100 : 0;

    totalAllocatedSum += allocated;
    if (c.group_type === 'Needs') needsAllocated += allocated;
    else wantsAllocated += allocated;

    // Matching the Google Sheet sparkline thresholds: <70% green, 70-99% amber, >=100% red
    let status = 'safe';
    if (allocated === 0 && spent > 0) status = 'over';
    else if (percentUsed >= 100) status = 'over';
    else if (percentUsed >= 70) status = 'warning';

    return {
      id: c.id,
      name: c.name,
      group_type: c.group_type,
      color: c.color,
      icon: c.icon,
      sort_order: c.sort_order,
      default_budget: Number(c.default_budget) || 0,
      allocated,
      spent,
      remaining,
      percentUsed,
      status,
      txCount: countByCat.get(c.id) || 0,
      impulsiveSpent: impulsiveByCat.get(c.id) || 0,
      secondaryTaggedAmount: secondaryTagAmountByCat.get(c.id) || 0,
      secondaryTaggedCount: secondaryTagCountByCat.get(c.id) || 0,
      dailySafe: remaining > 0 ? Math.floor(remaining / remainingDays) : 0,
    };
  });

  const descriptionInsights = auditDescriptionCategories(db, txRows, categories);

  const totalBudget = settings.monthly_spending_cap > 0 ? settings.monthly_spending_cap : totalAllocatedSum;
  const remainingBudget = totalBudget - totalSpent;
  const budgetUsedPct = totalBudget > 0 ? Math.round((totalSpent / totalBudget) * 1000) / 10 : 0;
  const dailyBurnRate = elapsedDays > 0 ? Math.round(totalSpent / elapsedDays) : 0;
  const projectedMonthTotal = isFutureMonth ? 0 : Math.round(dailyBurnRate * totalDays);
  const dailySafeToSpend = remainingBudget > 0 ? Math.floor(remainingBudget / remainingDays) : 0;
  const idealDailyBudget = totalBudget > 0 ? Math.floor(totalBudget / totalDays) : 0;

  // Pace status
  let paceStatus = 'safe';
  let paceLabel = 'Terkendali';
  if (totalBudget > 0 && totalSpent > totalBudget) {
    paceStatus = 'over';
    paceLabel = 'Melebihi Batas';
  } else if (isCurrentMonth && totalBudget > 0 && budgetUsedPct > monthElapsedPct + 12) {
    paceStatus = 'overpace';
    paceLabel = 'Terlalu Cepat';
  } else if (totalBudget > 0 && budgetUsedPct >= 75) {
    paceStatus = 'warning';
    paceLabel = 'Mendekati Batas';
  }

  // Cumulative Burn-Down curve
  let running = 0;
  for (let i = 0; i < totalDays; i++) {
    running += dailyTotals[i].dailySpent;
    dailyTotals[i].cumulativeSpent = isCurrentMonth && i + 1 > elapsedDays ? null : running;
    dailyTotals[i].idealCumulative = Math.round((totalBudget / totalDays) * (i + 1));
  }

  // 6-month trend ending at monthKey
  const trendMonths = [];
  let cursor = monthKey;
  for (let i = 0; i < 6; i++) {
    trendMonths.unshift(cursor);
    cursor = prevMonthKey(cursor);
  }

  const trend = trendMonths.map((mk) => {
    const dim = getDaysInMonth(mk);
    const s = `${mk}-01`;
    const e = `${mk}-${String(dim).padStart(2, '0')}`;
    const agg = db.prepare(`
      SELECT
        COALESCE(SUM(t.amount), 0) AS spent,
        COALESCE(SUM(CASE WHEN t.is_impulsive = 1 THEN t.amount ELSE 0 END), 0) AS impulsive,
        COALESCE(SUM(CASE WHEN c.group_type = 'Needs' THEN t.amount - ${SPLIT} ELSE 0 END
          + CASE WHEN sc.group_type = 'Needs' THEN ${SPLIT} ELSE 0 END), 0) AS needs,
        COALESCE(SUM(CASE WHEN c.group_type = 'Wants' THEN t.amount - ${SPLIT} ELSE 0 END
          + CASE WHEN sc.group_type = 'Wants' THEN ${SPLIT} ELSE 0 END), 0) AS wants,
        COUNT(*) AS count
      FROM transactions t
      JOIN categories c ON c.id = t.category_id
      LEFT JOIN categories sc ON sc.id = t.secondary_category_id
      WHERE t.date >= ? AND t.date <= ?
    `).get(s, e);

    const bRow = db.prepare(`
      SELECT COALESCE(SUM(allocated_amount), 0) AS budgeted
      FROM monthly_budgets
      WHERE month_key = ?
    `).get(mk);

    const fallbackBudget = bRow.budgeted > 0 && mk <= curMonthKey ? bRow.budgeted : totalAllocatedSum;

    return {
      monthKey: mk,
      label: ID_MONTHS_SHORT[Number(mk.split('-')[1]) - 1],
      fullLabel: formatMonthLabel(mk, true),
      budgeted: Number(fallbackBudget) || 0,
      spent: Number(agg.spent) || 0,
      impulsive: Number(agg.impulsive) || 0,
      needs: Number(agg.needs) || 0,
      wants: Number(agg.wants) || 0,
      txCount: Number(agg.count) || 0,
    };
  });

  // Month-over-Month delta
  const prevTrend = trend.length >= 2 ? trend[trend.length - 2] : null;
  const momSpentDiff = prevTrend ? totalSpent - prevTrend.spent : 0;
  const momSpentPct =
    prevTrend && prevTrend.spent > 0 ? Math.round((momSpentDiff / prevTrend.spent) * 1000) / 10 : null;

  // Format behavioral breakdowns
  const triggers = Array.from(triggerMap.values())
    .sort((a, b) => b.amount - a.amount)
    .map((t) => ({
      ...t,
      share: impulsiveTotal > 0 ? Math.round((t.amount / impulsiveTotal) * 1000) / 10 : 0,
    }));

  const accounts = Array.from(accountMap.values())
    .sort((a, b) => b.amount - a.amount)
    .map((a) => ({
      ...a,
      share: totalSpent > 0 ? Math.round((a.amount / totalSpent) * 1000) / 10 : 0,
    }));

  const latteLeaks = Array.from(smallTxMap.values())
    .map((l) => ({ ...l, avgAmount: Math.round(l.amount / Math.max(1, l.count)) }))
    .filter((l) => l.count >= 2)
    .sort((a, b) => b.amount - a.amount);

  const weekendTotal = dowTotals[0].total + dowTotals[6].total;
  const weekdayTotal = totalSpent - weekendTotal;

  const needsPct = totalSpent > 0 ? Math.round((needsSpent / totalSpent) * 1000) / 10 : 0;
  const wantsPct = totalSpent > 0 ? Math.round((wantsSpent / totalSpent) * 1000) / 10 : 0;
  const impulsiveRatio = totalSpent > 0 ? Math.round((impulsiveTotal / totalSpent) * 1000) / 10 : 0;

  const payday = computePaydayCountdown(settings.payday_day, now);
  // Round once at month end. Preserve the legacy rounded daily projection in summary.
  const projectedMonthEndIdr = elapsedDays ? Math.round((totalSpent / elapsedDays) * totalDays) : 0;
  const linkedRows = db.prepare(`
    SELECT t.date, t.amount, t.account, t.description, s.merchant_key, s.reasons
    FROM transactions t JOIN statement_items s ON s.transaction_id = t.id
    WHERE s.status = 'committed' AND t.date BETWEEN ? AND ?
    ORDER BY t.date, t.id
  `).all(`${trendMonths[0]}-01`, endDate);

  return {
    monthKey,
    monthLabel: formatMonthLabel(monthKey, true),
    year,
    month,
    isCurrentMonth,
    isFutureMonth,
    totalDays,
    elapsedDays,
    remainingDays,
    monthElapsedPct,
    payday,
    forecast: {
      projectedMonthEndIdr,
      daysUntilPayday: payday.daysUntil,
      remainingBudgetIdr: remainingBudget,
      safeDailyUntilPaydayIdr: isCurrentMonth && payday.daysUntil > 0
        ? Math.floor(Math.max(0, remainingBudget) / payday.daysUntil)
        : null,
      projectedOverrunIdr: Math.max(0, projectedMonthEndIdr - totalBudget),
    },
    hasStatementData: linkedRows.length > 0,
    recurring: recurringCharges(linkedRows),
    summary: {
      totalBudget,
      totalAllocatedSum,
      totalSpent,
      remainingBudget,
      budgetUsedPct,
      dailyBurnRate,
      idealDailyBudget,
      dailySafeToSpend,
      projectedMonthTotal,
      paceStatus,
      paceLabel,
      txCount: txRows.length,
      needsAllocated,
      wantsAllocated,
      needsSpent,
      wantsSpent,
      needsPct,
      wantsPct,
      wantsCapPercent: settings.wants_cap_percent,
      impulsiveTotal,
      impulsiveCount,
      impulsiveRatio,
      momSpentDiff,
      momSpentPct,
    },
    categories,
    dailySeries: dailyTotals,
    trend,
    behavior: {
      triggers,
      accounts,
      dayOfWeek: dowTotals,
      timeOfDay: Array.from(timeMap.values()),
      latteLeaks,
      weekendTotal,
      weekdayTotal,
      weekendShare: totalSpent > 0 ? Math.round((weekendTotal / totalSpent) * 1000) / 10 : 0,
    },
    descriptionInsights,
    recentTransactions: txRows.slice(0, 8),
  };
}
