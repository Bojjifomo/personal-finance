export type GroupType = 'Needs' | 'Wants';
export type StatusLevel = 'safe' | 'warning' | 'over';

export interface CategoryReport {
  id: number;
  name: string;
  group_type: GroupType;
  color: string;
  icon: string;
  sort_order: number;
  default_budget: number;
  allocated: number;
  spent: number;
  remaining: number;
  percentUsed: number;
  status: StatusLevel;
  txCount: number;
  impulsiveSpent: number;
  dailySafe: number;
}

export interface Transaction {
  id: number;
  date: string;
  time: string;
  description: string;
  category_id: number;
  category_name: string;
  group_type: GroupType;
  category_color: string;
  category_icon: string;
  amount: number;
  account: string;
  is_impulsive: number;
  impulse_trigger: string | null;
  note: string | null;
  created_at: string;
}

export interface DailyPoint {
  day: number;
  dailySpent: number;
  impulsiveDaily: number;
  cumulativeSpent: number | null;
  idealCumulative: number;
}

export interface TrendPoint {
  monthKey: string;
  label: string;
  fullLabel: string;
  budgeted: number;
  spent: number;
  impulsive: number;
  needs: number;
  wants: number;
  txCount: number;
}

export interface MonthlyReport {
  monthKey: string;
  monthLabel: string;
  year: number;
  month: number;
  isCurrentMonth: boolean;
  isFutureMonth: boolean;
  totalDays: number;
  elapsedDays: number;
  remainingDays: number;
  monthElapsedPct: number;
  payday: {
    daysUntil: number;
    label: string;
  };
  summary: {
    totalBudget: number;
    totalAllocatedSum: number;
    totalSpent: number;
    remainingBudget: number;
    budgetUsedPct: number;
    dailyBurnRate: number;
    idealDailyBudget: number;
    dailySafeToSpend: number;
    projectedMonthTotal: number;
    paceStatus: 'safe' | 'warning' | 'overpace' | 'over';
    paceLabel: string;
    txCount: number;
    needsAllocated: number;
    wantsAllocated: number;
    needsSpent: number;
    wantsSpent: number;
    needsPct: number;
    wantsPct: number;
    wantsCapPercent: number;
    impulsiveTotal: number;
    impulsiveCount: number;
    impulsiveRatio: number;
    momSpentDiff: number;
    momSpentPct: number | null;
  };
  categories: CategoryReport[];
  dailySeries: DailyPoint[];
  trend: TrendPoint[];
  behavior: {
    triggers: { trigger: string; amount: number; count: number; share: number }[];
    accounts: { account: string; amount: number; count: number; impulsive: number; share: number }[];
    dayOfWeek: { dayIndex: number; label: string; total: number; impulsive: number; count: number }[];
    timeOfDay: { bucket: string; total: number; impulsive: number; count: number }[];
    latteLeaks: { category: string; amount: number; count: number; avgAmount: number }[];
    weekendTotal: number;
    weekdayTotal: number;
    weekendShare: number;
  };
  recentTransactions: Transaction[];
}

export interface AiBoundary {
  title: string;
  value: string;
  detail: string;
  level: 'safe' | 'warning' | 'over' | 'info';
}

export interface AiCoachReview {
  provider: string;
  model: string;
  score: number;
  status_badge: string;
  headline: string;
  narrative: string;
  score_breakdown: {
    budget_adherence: number;
    pace_control: number;
    wants_balance: number;
    impulse_control: number;
  };
  key_findings: string[];
  boundaries: AiBoundary[];
  action_plan: string[];
  reallocation_suggestions: string[];
  fallbackNotice?: string | null;
  generatedAt?: string;
}

export interface SimulationResult {
  verdict: 'AMAN' | 'PIKIR_24_JAM' | 'TAHAN_DULU';
  verdictTitle: string;
  description: string;
  categoryName: string;
  groupType: GroupType;
  amount: number;
  before: { catPct: number; catRemaining: number; dailySafe: number };
  after: { catPct: number; catRemaining: number; totalRemaining: number; dailySafe: number };
  daysOfBudgetEaten: number;
  reasons: string[];
}

export interface AppSettings {
  payday_day: number;
  accounts: string[];
  ai_provider: 'local' | 'ollama' | 'gemini' | 'openai';
  ollama_url: string;
  ollama_model: string;
  gemini_api_key_set: boolean;
  gemini_model: string;
  openai_api_key_set: boolean;
  openai_base_url: string;
  openai_model: string;
  cooling_off_threshold: number;
  wants_cap_percent: number;
  monthly_spending_cap: number;
  has_pin: boolean;
  quick_add_token: string;
  impulse_triggers: string[];
}
