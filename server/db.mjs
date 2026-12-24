import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// Default categories derived directly from the user's "Contoh format budgeting" Google Sheet
// (Needs: Family, Pulsa, Food, Supplies, Transportation, Bank Admin, Biaya Lain-lain)
// plus structured Wants pos-pos for impulse-spending visibility.
export const DEFAULT_CATEGORIES = [
  { name: 'Food', group_type: 'Needs', color: '#0F766E', icon: 'utensils', default_budget: 2500000, sort_order: 1 },
  { name: 'Transportation', group_type: 'Needs', color: '#0369A1', icon: 'car', default_budget: 900000, sort_order: 2 },
  { name: 'Family', group_type: 'Needs', color: '#15803D', icon: 'home', default_budget: 1500000, sort_order: 3 },
  { name: 'Supplies', group_type: 'Needs', color: '#4D7C0F', icon: 'box', default_budget: 600000, sort_order: 4 },
  { name: 'Pulsa', group_type: 'Needs', color: '#0E7490', icon: 'phone', default_budget: 250000, sort_order: 5 },
  { name: 'Bank Admin', group_type: 'Needs', color: '#475569', icon: 'landmark', default_budget: 100000, sort_order: 6 },
  { name: 'Biaya Lain-lain', group_type: 'Needs', color: '#64748B', icon: 'layers', default_budget: 400000, sort_order: 7 },
  { name: 'Coffee & Nongkrong', group_type: 'Wants', color: '#B45309', icon: 'coffee', default_budget: 750000, sort_order: 8 },
  { name: 'Shopping', group_type: 'Wants', color: '#BE123C', icon: 'bag', default_budget: 800000, sort_order: 9 },
  { name: 'Entertainment', group_type: 'Wants', color: '#C2410C', icon: 'sparkles', default_budget: 450000, sort_order: 10 },
  { name: 'Subscriptions', group_type: 'Wants', color: '#7C2D12', icon: 'repeat', default_budget: 300000, sort_order: 11 },
];

export const DEFAULT_ACCOUNTS = ['BCA', 'Bank Jago', 'QRIS / GoPay', 'Cash', 'Kartu Kredit'];

export const IMPULSE_TRIGGERS = [
  'Laper / Bosen',
  'Promo / Diskon',
  'Nongkrong / FOMO',
  'Malas Masak',
  'Late Night',
  'Stress / Reward',
  'Lainnya',
];

export function hashPin(pin) {
  return crypto.createHash('sha256').update(`saku-pin-v1:${String(pin).trim()}`).digest('hex');
}

export function getMonthKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function isMonthKey(value) {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function nextMonthKey(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  return getMonthKey(new Date(y, m, 1));
}

// Only synchronous work is permitted between BEGIN and COMMIT.
export function atomic(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = work();
    db.exec('COMMIT');
    return value;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function prevMonthKey(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(y, m - 2, 1);
  return getMonthKey(d);
}

export function initDatabase(dbPath) {
  const resolved = dbPath || process.env.SAKU_DB_PATH || path.resolve(process.cwd(), 'data', 'saku.db');
  const dir = path.dirname(resolved);
  if (resolved !== ':memory:' && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(resolved);

  // Wait for a concurrent CLI write or backup instead of failing immediately.
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      group_type TEXT NOT NULL CHECK (group_type IN ('Needs', 'Wants')),
      color TEXT NOT NULL DEFAULT '#0F766E',
      icon TEXT NOT NULL DEFAULT 'tag',
      default_budget INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS monthly_budgets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      month_key TEXT NOT NULL,
      category_id INTEGER NOT NULL,
      allocated_amount INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(month_key, category_id),
      FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      time TEXT DEFAULT '12:00',
      description TEXT NOT NULL,
      category_id INTEGER NOT NULL,
      amount INTEGER NOT NULL CHECK (amount > 0),
      account TEXT NOT NULL DEFAULT 'BCA',
      is_impulsive INTEGER NOT NULL DEFAULT 0,
      impulse_trigger TEXT,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (category_id) REFERENCES categories(id)
    );

    CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
    CREATE INDEX IF NOT EXISTS idx_tx_cat ON transactions(category_id);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      month_key TEXT NOT NULL,
      provider TEXT NOT NULL,
      model TEXT,
      summary_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Safe idempotent migrations for existing Mac mini SQLite databases (zero data loss)
  const txCols = new Set(db.prepare('PRAGMA table_info(transactions)').all().map((r) => r.name));
  if (!txCols.has('secondary_category_id')) {
    db.exec('ALTER TABLE transactions ADD COLUMN secondary_category_id INTEGER REFERENCES categories(id)');
  }
  if (!txCols.has('secondary_amount')) {
    db.exec('ALTER TABLE transactions ADD COLUMN secondary_amount INTEGER NOT NULL DEFAULT 0');
  }
  if (!txCols.has('receipt_meta')) {
    db.exec('ALTER TABLE transactions ADD COLUMN receipt_meta TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_tx_sec_cat ON transactions(secondary_category_id)');

  // Keep bank provenance and deduplication entirely outside the live ledger.
  db.exec(`
    CREATE TABLE IF NOT EXISTS statement_imports (
     id INTEGER PRIMARY KEY,
     file_sha256 TEXT NOT NULL UNIQUE CHECK(length(file_sha256)=64),
     origin TEXT NOT NULL CHECK(origin IN ('upload','inbox')),
     source_type TEXT CHECK(source_type IN ('bca_debit','bca_cc')),
     period_start TEXT, period_end TEXT,
     status TEXT NOT NULL CHECK(status IN
       ('needs_password','needs_period','staged','failed')),
     error_code TEXT,
     duplicate_count INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS merchant_rules (
     id INTEGER PRIMARY KEY,
     source_type TEXT NOT NULL CHECK(source_type IN ('bca_debit','bca_cc')),
     merchant_key TEXT NOT NULL CHECK(length(merchant_key)>0),
     action TEXT NOT NULL CHECK(action IN ('assign_category','auto_ignore')),
     category_id INTEGER REFERENCES categories(id),
     updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
     UNIQUE(source_type,merchant_key),
     CHECK((action='assign_category')=(category_id IS NOT NULL))
    );

    CREATE TABLE IF NOT EXISTS statement_items (
     id INTEGER PRIMARY KEY,
     import_id INTEGER NOT NULL REFERENCES statement_imports(id),
     row_no INTEGER NOT NULL,
     fingerprint TEXT NOT NULL UNIQUE CHECK(length(fingerprint)=64),
     occurrence_idx INTEGER NOT NULL CHECK(occurrence_idx>=0),
     tx_date TEXT NOT NULL, posted_date TEXT,
     amount INTEGER NOT NULL CHECK(amount>0),
     direction TEXT NOT NULL CHECK(direction IN ('DB','CR')),
     raw_desc TEXT NOT NULL, normalized_desc TEXT NOT NULL,
     merchant_key TEXT NOT NULL,
     status TEXT NOT NULL CHECK(status IN
       ('auto_ready','needs_review','ignored','committed')),
     reasons TEXT NOT NULL CHECK(json_valid(reasons)),
     confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
     category_id INTEGER REFERENCES categories(id),
     secondary_category_id INTEGER REFERENCES categories(id),
     secondary_amount INTEGER NOT NULL DEFAULT 0,
     is_impulsive INTEGER NOT NULL DEFAULT 0 CHECK(is_impulsive IN (0,1)),
     impulse_trigger TEXT,
     version INTEGER NOT NULL DEFAULT 1,
     transaction_id INTEGER UNIQUE REFERENCES transactions(id) ON DELETE SET NULL,
     UNIQUE(import_id,row_no),
     CHECK(secondary_amount>=0 AND secondary_amount<amount),
     CHECK(secondary_amount=0 OR secondary_category_id IS NOT NULL),
     CHECK(secondary_category_id IS NULL OR secondary_category_id<>category_id),
     CHECK(status<>'auto_ready' OR confidence>=0.80),
     CHECK(status NOT IN ('auto_ready','committed') OR
       (category_id IS NOT NULL AND direction='DB')),
     CHECK(transaction_id IS NULL OR status='committed')
    );
    CREATE INDEX IF NOT EXISTS idx_si_queue ON statement_items(status,tx_date,id);
    CREATE INDEX IF NOT EXISTS idx_si_merchant ON statement_items(merchant_key,tx_date);
  `);

  // Seed default categories if table is empty
  const catCount = db.prepare('SELECT COUNT(*) as c FROM categories').get().c;
  if (catCount === 0) {
    const insertCat = db.prepare(`
      INSERT INTO categories (name, group_type, color, icon, default_budget, sort_order)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const c of DEFAULT_CATEGORIES) {
      insertCat.run(c.name, c.group_type, c.color, c.icon, c.default_budget, c.sort_order);
    }
  }

  // Seed default settings if missing
  const defaultSettings = {
    payday_day: '25',
    accounts: JSON.stringify(DEFAULT_ACCOUNTS),
    ai_provider: process.env.AI_PROVIDER || 'local',
    ollama_url: process.env.OLLAMA_URL || 'http://127.0.0.1:11434',
    ollama_model: process.env.OLLAMA_MODEL || 'qwen2.5:7b',
    ollama_vision_model: process.env.OLLAMA_VISION_MODEL || 'qwen2.5vl:7b',
    gemini_api_key: process.env.GEMINI_API_KEY || '',
    gemini_model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    openai_api_key: process.env.OPENAI_API_KEY || '',
    openai_base_url: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
    openai_model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    cooling_off_threshold: '150000',
    wants_cap_percent: '30',
    monthly_spending_cap: '0',
    quick_add_token: process.env.QUICK_ADD_TOKEN || crypto.randomBytes(12).toString('hex'),
  };

  const upsertDefault = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaultSettings)) {
    upsertDefault.run(k, String(v));
  }

  if (process.env.APP_PIN && process.env.APP_PIN.trim().length >= 4) {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
      'app_pin_hash',
      hashPin(process.env.APP_PIN)
    );
  }

  return { db, dbPath: resolved };
}

export function getSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const map = {};
  for (const r of rows) {
    map[r.key] = r.value;
  }
  let accounts = DEFAULT_ACCOUNTS;
  try {
    accounts = JSON.parse(map.accounts || '[]');
    if (!Array.isArray(accounts) || accounts.length === 0) accounts = DEFAULT_ACCOUNTS;
  } catch {
    accounts = DEFAULT_ACCOUNTS;
  }
  return {
    payday_day: Math.min(31, Math.max(1, Number(map.payday_day) || 25)),
    accounts,
    ai_provider: map.ai_provider || 'local',
    ollama_url: map.ollama_url || 'http://127.0.0.1:11434',
    ollama_model: map.ollama_model || 'qwen2.5:7b',
    ollama_vision_model: map.ollama_vision_model || 'qwen2.5vl:7b',
    gemini_api_key: map.gemini_api_key || '',
    gemini_model: map.gemini_model || 'gemini-2.5-flash',
    openai_api_key: map.openai_api_key || '',
    openai_base_url: map.openai_base_url || 'https://api.openai.com/v1',
    openai_model: map.openai_model || 'gpt-4o-mini',
    cooling_off_threshold: Number(map.cooling_off_threshold) || 150000,
    wants_cap_percent: Number(map.wants_cap_percent) || 30,
    monthly_spending_cap: Number(map.monthly_spending_cap) || 0,
    micro_leak_threshold: Number(map.micro_leak_threshold) || 75000,
    has_pin: Boolean(map.app_pin_hash && map.app_pin_hash.length > 0),
    app_pin_hash: map.app_pin_hash || '',
    quick_add_token: map.quick_add_token || '',
  };
}

export function setSetting(db, key, value) {
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, String(value));
}

/**
 * Ensures monthly_budgets rows exist for all active categories in a given month.
 * If a category has no budget for `monthKey`, inherits from previous month or default_budget.
 */
export function ensureMonthBudgets(db, monthKey) {
  const cats = db.prepare('SELECT id, default_budget FROM categories WHERE is_archived = 0').all();
  const prev = prevMonthKey(monthKey);
  const existing = db.prepare('SELECT category_id FROM monthly_budgets WHERE month_key = ?').all(monthKey);
  const existingSet = new Set(existing.map((r) => r.category_id));

  const prevRows = db.prepare('SELECT category_id, allocated_amount FROM monthly_budgets WHERE month_key = ?').all(prev);
  const prevMap = new Map(prevRows.map((r) => [r.category_id, r.allocated_amount]));

  const insert = db.prepare(`
    INSERT OR IGNORE INTO monthly_budgets (month_key, category_id, allocated_amount)
    VALUES (?, ?, ?)
  `);

  for (const c of cats) {
    if (!existingSet.has(c.id)) {
      const amount = prevMap.has(c.id) ? prevMap.get(c.id) : c.default_budget;
      insert.run(monthKey, c.id, amount);
    }
  }
}

/**
 * Budgets for a month, without freezing a month that has not started.
 * Future months inherit the latest allocation until they begin, so changes made
 * this month still carry over. Returns Map<categoryId, amount> for active categories.
 */
export function resolveMonthBudgets(db, monthKey, now = new Date()) {
  const current = getMonthKey(now);
  ensureMonthBudgets(db, monthKey > current ? current : monthKey);
  const rows = db.prepare(`
    SELECT c.id, COALESCE((
      SELECT mb.allocated_amount FROM monthly_budgets mb
      WHERE mb.category_id = c.id AND mb.month_key <= ? AND mb.month_key >= ?
      ORDER BY mb.month_key DESC LIMIT 1
    ), c.default_budget) AS allocated
    FROM categories c WHERE c.is_archived = 0
  `).all(monthKey, monthKey > current ? current : monthKey);
  return new Map(rows.map((r) => [r.id, r.allocated]));
}

export function seedDemoData(db, targetMonthKey) {
  const mk = targetMonthKey || getMonthKey();
  const [year, month] = mk.split('-').map(Number);

  // Ensure budgets for target month and 2 prior months
  const m0 = mk;
  const m1 = prevMonthKey(m0);
  const m2 = prevMonthKey(m1);
  ensureMonthBudgets(db, m2);
  ensureMonthBudgets(db, m1);
  ensureMonthBudgets(db, m0);

  const cats = db.prepare('SELECT id, name FROM categories WHERE is_archived = 0').all();
  const catByName = new Map(cats.map((c) => [c.name, c.id]));

  const insertTx = db.prepare(`
    INSERT INTO transactions (date, time, description, category_id, amount, account, is_impulsive, impulse_trigger, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const today = new Date();
  const maxDayCurrent =
    today.getFullYear() === year && today.getMonth() + 1 === month
      ? Math.max(5, Math.min(today.getDate(), 28))
      : 26;

  const makeDate = (monthKeyStr, day) => {
    const [yy, mm] = monthKeyStr.split('-').map(Number);
    const maxD = new Date(yy, mm, 0).getDate();
    const clamped = Math.max(1, Math.min(day, maxD));
    return `${yy}-${String(mm).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
  };

  const demoRows = [
    // Current month (m0) — realistic Indonesian monthly spending with clear coaching opportunities
    { m: m0, d: 1, t: '08:30', desc: 'Kirim bulanan orang tua', cat: 'Family', amt: 1500000, acc: 'BCA', imp: 0, trig: null },
    { m: m0, d: 1, t: '09:10', desc: 'Paket data & pulsa bulanan', cat: 'Pulsa', amt: 185000, acc: 'Bank Jago', imp: 0, trig: null },
    { m: m0, d: 2, t: '10:00', desc: 'Spotify, iCloud+ & YouTube', cat: 'Subscriptions', amt: 249000, acc: 'Kartu Kredit', imp: 0, trig: null },
    { m: m0, d: 2, t: '12:20', desc: 'Makan siang warteg & buah', cat: 'Food', amt: 48000, acc: 'QRIS / GoPay', imp: 0, trig: null },
    { m: m0, d: 3, t: '15:40', desc: 'Es kopi susu + pastry', cat: 'Coffee & Nongkrong', amt: 78000, acc: 'QRIS / GoPay', imp: 1, trig: 'Laper / Bosen' },
    { m: m0, d: 4, t: '08:15', desc: 'Isi bensin Pertamax', cat: 'Transportation', amt: 220000, acc: 'BCA', imp: 0, trig: null },
    { m: m0, d: 5, t: '19:30', desc: 'Belanja bulanan supermarket', cat: 'Supplies', amt: 435000, acc: 'BCA', imp: 0, trig: null },
    { m: m0, d: 6, t: '22:45', desc: 'Checkout flash sale sepatu & kaos', cat: 'Shopping', amt: 489000, acc: 'Kartu Kredit', imp: 1, trig: 'Promo / Diskon' },
    { m: m0, d: 7, t: '20:15', desc: 'Nongkrong weekend bareng teman', cat: 'Coffee & Nongkrong', amt: 245000, acc: 'QRIS / GoPay', imp: 1, trig: 'Nongkrong / FOMO' },
    { m: m0, d: 8, t: '13:10', desc: 'GoFood ayam bakar + minum', cat: 'Food', amt: 92000, acc: 'QRIS / GoPay', imp: 1, trig: 'Malas Masak' },
    { m: m0, d: 10, t: '12:05', desc: 'Meal prep & sayur pasar', cat: 'Food', amt: 310000, acc: 'Cash', imp: 0, trig: null },
    { m: m0, d: 11, t: '18:20', desc: 'GoRide pulang kantor hujan', cat: 'Transportation', amt: 54000, acc: 'QRIS / GoPay', imp: 0, trig: null },
    { m: m0, d: 12, t: '16:00', desc: 'Kopi kekinian sore', cat: 'Coffee & Nongkrong', amt: 62000, acc: 'QRIS / GoPay', imp: 1, trig: 'Laper / Bosen' },
    { m: m0, d: 13, t: '21:50', desc: 'Pesan martabak & boba malam', cat: 'Food', amt: 118000, acc: 'QRIS / GoPay', imp: 1, trig: 'Late Night' },
    { m: m0, d: 14, t: '19:00', desc: 'Nonton bioskop IMAX + popcorn', cat: 'Entertainment', amt: 215000, acc: 'Bank Jago', imp: 0, trig: null },
    { m: m0, d: 15, t: '11:30', desc: 'Admin bulanan bank & topup fee', cat: 'Bank Admin', amt: 27500, acc: 'BCA', imp: 0, trig: null },
    { m: m0, d: 16, t: '12:40', desc: 'Makan siang kantor 4 hari', cat: 'Food', amt: 240000, acc: 'QRIS / GoPay', imp: 0, trig: null },
    { m: m0, d: 17, t: '23:10', desc: 'Beli aksesoris desk setup', cat: 'Shopping', amt: 365000, acc: 'Kartu Kredit', imp: 1, trig: 'Late Night' },
    { m: m0, d: 18, t: '15:15', desc: 'Kopi & brunch weekend', cat: 'Coffee & Nongkrong', amt: 185000, acc: 'QRIS / GoPay', imp: 1, trig: 'Nongkrong / FOMO' },
    { m: m0, d: 19, t: '08:40', desc: 'Isi bensin & parkir mingguan', cat: 'Transportation', amt: 260000, acc: 'BCA', imp: 0, trig: null },
    { m: m0, d: 20, t: '19:45', desc: 'GoFood ramen karena capek kerja', cat: 'Food', amt: 134000, acc: 'QRIS / GoPay', imp: 1, trig: 'Stress / Reward' },
    { m: m0, d: 21, t: '14:20', desc: 'Sabun, laundry & toiletries', cat: 'Supplies', amt: 145000, acc: 'Bank Jago', imp: 0, trig: null },
    { m: m0, d: 22, t: '16:10', desc: 'Matcha latte & snack', cat: 'Coffee & Nongkrong', amt: 84000, acc: 'QRIS / GoPay', imp: 1, trig: 'Laper / Bosen' },
    { m: m0, d: 24, t: '13:00', desc: 'Makan siang & buah mingguan', cat: 'Food', amt: 285000, acc: 'BCA', imp: 0, trig: null },
    { m: m0, d: 25, t: '20:30', desc: 'Dinner payday celebration', cat: 'Coffee & Nongkrong', amt: 210000, acc: 'Kartu Kredit', imp: 1, trig: 'Stress / Reward' },
    { m: m0, d: 26, t: '10:15', desc: 'Service ringan & fotokopi', cat: 'Biaya Lain-lain', amt: 165000, acc: 'Cash', imp: 0, trig: null },

    // Previous month (m1) — for multi-month trend comparison
    { m: m1, d: 2, t: '09:00', desc: 'Kirim bulanan orang tua', cat: 'Family', amt: 1500000, acc: 'BCA', imp: 0, trig: null },
    { m: m1, d: 3, t: '10:00', desc: 'Paket data & langganan', cat: 'Pulsa', amt: 190000, acc: 'Bank Jago', imp: 0, trig: null },
    { m: m1, d: 5, t: '12:00', desc: 'Belanja makan & groceries bulan lalu', cat: 'Food', amt: 1980000, acc: 'BCA', imp: 0, trig: null },
    { m: m1, d: 9, t: '17:00', desc: 'Transportasi & bensin', cat: 'Transportation', amt: 780000, acc: 'BCA', imp: 0, trig: null },
    { m: m1, d: 12, t: '19:00', desc: 'Kebutuhan rumah tangga', cat: 'Supplies', amt: 520000, acc: 'Bank Jago', imp: 0, trig: null },
    { m: m1, d: 15, t: '21:30', desc: 'Coffee & hangout bulan lalu', cat: 'Coffee & Nongkrong', amt: 910000, acc: 'QRIS / GoPay', imp: 1, trig: 'Nongkrong / FOMO' },
    { m: m1, d: 19, t: '22:15', desc: 'Belanja online marketplace', cat: 'Shopping', amt: 670000, acc: 'Kartu Kredit', imp: 1, trig: 'Promo / Diskon' },
    { m: m1, d: 22, t: '14:00', desc: 'Langganan digital', cat: 'Subscriptions', amt: 249000, acc: 'Kartu Kredit', imp: 0, trig: null },
    { m: m1, d: 24, t: '18:00', desc: 'Bioskop & hiburan', cat: 'Entertainment', amt: 310000, acc: 'QRIS / GoPay', imp: 0, trig: null },

    // Two months ago (m2)
    { m: m2, d: 2, t: '09:00', desc: 'Kirim bulanan orang tua', cat: 'Family', amt: 1500000, acc: 'BCA', imp: 0, trig: null },
    { m: m2, d: 4, t: '12:00', desc: 'Makan & groceries', cat: 'Food', amt: 2150000, acc: 'BCA', imp: 0, trig: null },
    { m: m2, d: 8, t: '08:30', desc: 'Bensin & transportasi', cat: 'Transportation', amt: 840000, acc: 'BCA', imp: 0, trig: null },
    { m: m2, d: 11, t: '19:00', desc: 'Supplies bulanan', cat: 'Supplies', amt: 490000, acc: 'Bank Jago', imp: 0, trig: null },
    { m: m2, d: 14, t: '16:30', desc: 'Kopi & nongkrong', cat: 'Coffee & Nongkrong', amt: 680000, acc: 'QRIS / GoPay', imp: 1, trig: 'Laper / Bosen' },
    { m: m2, d: 18, t: '22:40', desc: 'Shopping impulsif promo tanggal kembar', cat: 'Shopping', amt: 950000, acc: 'Kartu Kredit', imp: 1, trig: 'Promo / Diskon' },
    { m: m2, d: 20, t: '10:00', desc: 'Pulsa & Subscriptions', cat: 'Subscriptions', amt: 249000, acc: 'Kartu Kredit', imp: 0, trig: null },
    { m: m2, d: 21, t: '11:00', desc: 'Pulsa & internet', cat: 'Pulsa', amt: 185000, acc: 'Bank Jago', imp: 0, trig: null },
  ];

  let inserted = 0;
  for (const r of demoRows) {
    const cid = catByName.get(r.cat);
    if (!cid) continue;
    const day = r.m === m0 ? Math.min(r.d, maxDayCurrent) : r.d;
    insertTx.run(makeDate(r.m, day), r.t, r.desc, cid, r.amt, r.acc, r.imp, r.trig, 'Demo data');
    inserted++;
  }

  return inserted;
}
