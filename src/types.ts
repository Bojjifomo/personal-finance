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
  secondaryTaggedAmount?: number;
  secondaryTaggedCount?: number;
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
  secondary_category_id?: number | null;
  secondary_category_name?: string | null;
  secondary_group_type?: GroupType | null;
  secondary_category_color?: string | null;
  secondary_category_icon?: string | null;
  secondary_amount?: number;
  receipt_meta?: string | null;
  amount: number;
  account: string;
  is_impulsive: number;
  impulse_trigger: string | null;
  note: string | null;
  created_at: string;
}

export interface DescriptionInsights {
  topKeywords: {
    keyword: string;
    count: number;
    totalAmount: number;
    impulsiveCount: number;
    categories: string[];
  }[];
  mismatchSuggestions: {
    txId: number;
    date: string;
    description: string;
    amount: number;
    currentCategoryId: number;
    currentCategoryName: string;
    suggestedCategoryId: number;
    suggestedCategoryName: string;
    suggestedGroupType: GroupType;
    reason: string;
    suggestDual: boolean;
  }[];
  dualCategoryPairs: {
    pair: string;
    primaryName: string;
    secondaryName: string;
    count: number;
    totalAmount: number;
    splitAmount: number;
  }[];
}

export interface CategorizeResult {
  primary: {
    categoryId: number;
    categoryName: string;
    groupType: GroupType;
    color: string;
    score: number;
    reasons: string[];
  } | null;
  secondary: {
    categoryId: number;
    categoryName: string;
    groupType: GroupType;
    color: string;
    score: number;
    reasons: string[];
    suggestedSplitRatio?: number;
  } | null;
  confidence: number;
  reasons: string[];
  suggestImpulsive: boolean;
  suggestedTrigger: string | null;
  suggestedAccount: string | null;
  source: 'history' | 'rules' | 'hybrid' | 'none';
}

export interface ReceiptScanResult {
  ok: boolean;
  engine: string;
  amount: number;
  description: string;
  merchant: string;
  items: string[];
  date: string | null;
  time: string | null;
  account: string;
  primary_category_id: number | null;
  secondary_category_id: number | null;
  secondary_amount: number;
  is_impulsive: boolean;
  impulse_trigger: string | null;
  reasoning: string;
  rawOcrText: string;
  fallbackNotice?: string | null;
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
  forecast: {
    projectedMonthEndIdr: number;
    daysUntilPayday: number;
    remainingBudgetIdr: number;
    safeDailyUntilPaydayIdr: number | null;
    projectedOverrunIdr: number;
  };
  recurring: Array<{
    merchantKey: string;
    merchantName: string;
    account: 'BCA' | 'Kartu Kredit';
    typicalAmountIdr: number;
    monthsObserved: number;
    lastDate: string;
    expectedNextDate: string;
    confidence: number;
  }>;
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
  descriptionInsights?: DescriptionInsights;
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
  ollama_vision_model?: string;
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
  native_ocr_available?: boolean;
}

export type StatementSource = 'bca_cc' | 'bca_debit';
export type StatementLane = 'auto_ready' | 'needs_review' | 'ignored' | 'committed';
export type StatementCounts = Record<StatementLane, number>;

export interface BankImport {
  id: number;
  source_type: StatementSource | null;
  origin: 'upload' | 'inbox';
  period_start: string | null;
  period_end: string | null;
  status: 'needs_password' | 'needs_period' | 'staged' | 'failed';
  error_code: string | null;
  duplicate_count: number;
}

export interface StatementItem {
  id: number;
  version: number;
  import_id: number;
  tx_date: string;
  posted_date: string | null;
  source_type: StatementSource;
  account: string;
  merchant_key: string;
  amount: number;
  status: StatementLane;
  confidence: number;
  reasons: string[];
  category_id: number | null;
  secondary_category_id: number | null;
  secondary_amount: number;
  is_impulsive: number;
  impulse_trigger: string | null;
  transaction_id: number | null;
}

export interface StatementDetail {
  item: StatementItem & { raw_desc: string };
  candidates: Pick<Transaction, 'id' | 'date' | 'description' | 'amount' | 'account'>[];
}

export type Decision = Pick<StatementItem, 'id' | 'version'> & {
  category_id?: number;
  secondary_category_id?: number | null;
  secondary_amount?: number;
  is_impulsive?: boolean;
  impulse_trigger?: string | null;
  remember?: boolean;
  confirm_duplicate?: boolean;
};

export interface MerchantRule {
  id: number;
  merchant_key: string;
  source_type: StatementSource;
  action: 'auto_ignore' | 'assign_category';
  category_id: number | null;
}

export interface Exclusions {
  keywords: string[];
  aliases: string[];
  threshold: number;
}
