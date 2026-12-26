import { reportProblem, track } from './activity';
import type {
  BankImport, Decision, Exclusions, MerchantRule, StatementCounts, StatementDetail, StatementItem, StatementLane,
  AiCoachReview,
  AppSettings,
  Backlog,
  BudgetChange,
  CashflowLabData,
  CategorizeResult,
  MonthlyReport,
  ReceiptScanResult,
  ReviewGroup,
  SimulationResult,
  Transaction,
} from './types';

const SESSION_KEY = 'saku_session_token';

export function getStoredSession(): string | null {
  try {
    return localStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

export function setStoredSession(token: string | null): void {
  try {
    if (token) localStorage.setItem(SESSION_KEY, token);
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    // ignore storage quota errors
  }
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers as Record<string, string> | undefined),
  };
  const token = getStoredSession();
  if (token) headers['x-saku-session'] = token;

  const started = performance.now();
  const path = `${options.method ?? 'GET'} ${url.split('?')[0]}`;
  let res: Response;
  try {
    res = await fetch(url, { ...options, headers });
  } catch (err) {
    track('offline', { path, ms: performance.now() - started });
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  // The server cannot see these two: a request that never arrived, or a slow connection.
  if (data?.error === 'offline') track('offline', { path, ms: performance.now() - started });
  else if (performance.now() - started > 4000) track('lambat', { path, ms: performance.now() - started });
  if (!res.ok) {
    if (res.status >= 500 && data?.error !== 'offline') reportProblem();
    const err = new Error(data.message || data.error || `HTTP ${res.status}`) as Error & { status?: number; code?: string };
    err.status = res.status;
    err.code = data.error;
    throw err;
  }
  return data as T;
}

export const api = {
  authStatus: () => request<{ pinRequired: boolean; unlocked: boolean }>('/api/auth/status'),
  unlock: (pin: string) =>
    request<{ unlocked: boolean; token: string | null }>('/api/auth/unlock', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    }),

  getReport: (monthKey: string) => request<MonthlyReport>(`/api/report?month=${encodeURIComponent(monthKey)}`),

  getVersion: () => request<{ server: string; app: string }>('/api/activity/version', { cache: 'no-store' }),
  getBacklog: () => request<Backlog>('/api/activity'),
  addBacklogNote: (text: string, screen: string) =>
    request<unknown>('/api/activity/note', { method: 'POST', body: JSON.stringify({ text, screen }) }),

  getCashflowLab: (monthKey: string) =>
    request<CashflowLabData>(`/api/cashflow-lab?month=${encodeURIComponent(monthKey)}`),
  applyNextBudgets: (monthKey: string, allocations: BudgetChange[]) =>
    request<{ previous: { categoryId: number; allocated: number | null }[] }>('/api/cashflow-lab/budgets', {
      method: 'POST',
      body: JSON.stringify({ monthKey, allocations }),
    }),

  getTransactions: (params: Record<string, string | number | boolean | undefined>) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v));
    }
    return request<{ transactions: Transaction[] }>(`/api/transactions?${qs.toString()}`);
  },

  createTransaction: (payload: {
    date: string;
    time?: string;
    description: string;
    category_id: number;
    secondary_category_id?: number | null;
    secondary_amount?: number;
    receipt_meta?: Record<string, unknown> | string | null;
    amount: number;
    account: string;
    is_impulsive: boolean;
    impulse_trigger?: string | null;
    note?: string | null;
  }) =>
    request<{ transaction: Transaction }>('/api/transactions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  categorizeDescription: (payload: { description: string; amount?: number; time?: string }) =>
    request<CategorizeResult>('/api/categorize', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  scanReceipt: (payload: { imageBase64?: string; mimeType?: string; rawText?: string }) =>
    request<ReceiptScanResult>('/api/scan-receipt', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateTransaction: (id: number, payload: Record<string, unknown>) =>
    request<{ transaction: Transaction }>(`/api/transactions/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  deleteTransaction: (id: number) =>
    request<{ ok: boolean; deletedId: number }>(`/api/transactions/${id}`, {
      method: 'DELETE',
    }),

  createCategory: (payload: {
    name: string;
    group_type: 'Needs' | 'Wants';
    color?: string;
    icon?: string;
    default_budget: number;
    monthKey: string;
  }) =>
    request<{ id: number }>('/api/categories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCategory: (id: number, payload: Record<string, unknown>) =>
    request<{ ok: boolean }>(`/api/categories/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  bulkUpdateBudgets: (monthKey: string, allocations: { categoryId: number; allocated: number; updateDefault?: boolean }[]) =>
    request<{ ok: boolean }>('/api/budgets/bulk', {
      method: 'POST',
      body: JSON.stringify({ monthKey, allocations }),
    }),

  copyPrevBudgets: (monthKey: string) =>
    request<{ ok: boolean; copiedFrom: string; count: number }>('/api/budgets/copy-prev', {
      method: 'POST',
      body: JSON.stringify({ monthKey }),
    }),

  getLocalAi: (monthKey: string) =>
    request<{
      local: AiCoachReview;
      history: { id: number; monthKey: string; provider: string; model: string; createdAt: string; summary: AiCoachReview }[];
    }>(`/api/ai/local?month=${encodeURIComponent(monthKey)}`),

  generateAiReview: (monthKey: string, provider?: string) =>
    request<{ review: AiCoachReview }>('/api/ai/review', {
      method: 'POST',
      body: JSON.stringify({ monthKey, provider }),
    }),

  simulatePurchase: (payload: { monthKey: string; categoryId: number; amount: number; description?: string }) =>
    request<SimulationResult>('/api/ai/simulate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getSettings: () => request<AppSettings>('/api/settings'),
  updateSettings: (payload: Record<string, unknown>) =>
    request<AppSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  importCsv: (csvText: string) =>
    request<{ ok: boolean; imported: number; skipped: number }>('/api/import/csv', {
      method: 'POST',
      body: JSON.stringify({ csvText }),
    }),

  seedDemo: (monthKey: string) =>
    request<{ ok: boolean; inserted: number }>('/api/demo/seed', {
      method: 'POST',
      body: JSON.stringify({ monthKey }),
    }),

  clearDemo: () =>
    request<{ ok: boolean; deletedTransactions: number }>('/api/demo/clear', {
      method: 'POST',
    }),
};

function statement<T>(path: string, method = 'GET', payload?: unknown) {
  const binary = payload instanceof File;
  return request<T>(`/api/statements/${path}`, {
    method,
    cache: 'no-store',
    headers: binary ? { 'Content-Type': 'application/octet-stream' } : {},
    body: binary ? payload : JSON.stringify(payload),
  });
}

type ImportResult = { import: BankImport; duplicate: boolean; unread?: number };
function fileToBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Berkas tidak dapat dibaca.'));
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
}
export const statements = {
  imports: () => statement<{ imports: BankImport[] }>('imports'),
  upload: async (file: File, options?: { password?: string; period?: string }) => {
    if (options?.password || options?.period) {
      return statement<ImportResult>('import', 'POST', {
        data: await fileToBase64(file),
        password: options.password || undefined,
        period: options.period || undefined,
      });
    }
    return statement<ImportResult>('import', 'POST', file);
  },
  retry: (id: number, action: 'unlock' | 'period', payload: {
    password?: string; period?: string; data?: string;
  }) => statement<ImportResult>(`imports/${id}/${action}`, 'POST', payload),
  list: (status: StatementLane | 'counts') =>
    statement<{ items: StatementItem[]; counts: StatementCounts }>(`items?status=${status}`),
  groups: () => statement<{ groups: ReviewGroup[]; counts: StatementCounts }>('groups'),
  restore: (id: number, version: number) =>
    statement<{ item: StatementItem }>(`items/${id}/restore`, 'POST', { version }),
  detail: (id: number) => statement<StatementDetail>(`items/${id}`),
  save: ({ id, ...payload }: Decision) =>
    statement<{ item: StatementItem }>(`items/${id}`, 'PATCH', payload),
  commit: (items: Decision[], bulk = false) =>
    statement<{ committed: number; ignored?: number }>(bulk ? 'approve-ready' : 'commit', 'POST', { items }),
  ignore: (id: number, version: number, remember: boolean) =>
    statement(`items/${id}/ignore`, 'POST', { version, remember }),
  rules: () => statement<{ rules: MerchantRule[] }>('rules'),
  updateRule: (id: number, category_id: number | null) =>
    statement(`rules/${id}`, 'PUT', { action: category_id ? 'assign_category' : 'auto_ignore', category_id }),
  removeRule: (id: number) => statement(`rules/${id}`, 'DELETE'),
  inbox: () => statement<{ enabled: boolean; error?: string }>('inbox'),
  exclusions: () => statement<Exclusions>('exclusions'),
  updateExclusions: (data: Exclusions) => statement('exclusions', 'PUT', data),
};
