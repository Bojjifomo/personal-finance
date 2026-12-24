import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import { createActivity, frames, scrub } from './activity.mjs';
import { mountStatements, reviewGroups } from './statements.mjs';
import { fileURLToPath } from 'node:url';
import {
  IMPULSE_TRIGGERS,
  atomic,
  getMonthKey,
  getSettings,
  hashPin,
  initDatabase,
  isMonthKey,
  prevMonthKey,
  resolveMonthBudgets,
  seedDemoData,
  setSetting,
} from './db.mjs';
import { getMonthlyReport } from './analytics.mjs';
import { BudgetError, applyBudgets, buildCashflowLab } from './cashflow-lab.mjs';
import { buildLocalCoachSummary, generateAiReview, simulatePurchase } from './ai-coach.mjs';
import { analyzeDescription } from './categorizer.mjs';
import { scanReceipt } from './scanner.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// Load .env manually if present (zero extra dependencies)
function loadDotEnv() {
  const envPath = path.join(ROOT_DIR, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const FREE_PIN_ATTEMPTS = 5;
const isLoopback = (host) => /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/.test(host);

/**
 * Whether a state-changing request may proceed. Browsers attach Origin to every
 * cross-site write; Apple Shortcuts, curl and the CLI send none and are allowed.
 * Tailscale Serve terminates HTTPS, so compare hosts and not the scheme.
 */
export function isTrustedWrite(req) {
  const { origin, host } = req.headers;
  if (origin === undefined) return req.headers['sec-fetch-site'] !== 'cross-site';
  let source;
  try {
    source = new URL(origin);
  } catch {
    return false; // Includes the opaque origin "null".
  }
  if (!['http:', 'https:'].includes(source.protocol)) return false;
  const sameHost = (value) => {
    try {
      return Boolean(value) && new URL(source.protocol + '//' + value.trim()).host === source.host;
    } catch {
      return false;
    }
  };
  if (sameHost(host)) return true;
  // Only the local proxy may state the public name it was reached by.
  const proxied = /^(?:::1|(?:::ffff:)?127\.)/.test(req.socket?.remoteAddress || '');
  if (proxied && sameHost(String(req.headers['x-forwarded-host'] || '').split(',')[0])) return true;
  // The Vite dev proxy rewrites Host. Never applies to the installed service.
  return process.env.NODE_ENV !== 'production' && proxied && isLoopback(source.hostname);
}

export function createApp({ dbPath, inboxDir, clock = Date.now } = {}) {
  loadDotEnv();
  const { db } = initDatabase(dbPath);
  const app = express();
  const activity = createActivity(db, {
    clock,
    probes: {
      laporan: () => getMonthlyReport(db, getMonthKey()),
      'arus kas': () => buildCashflowLab(db, getMonthKey()),
      antrean: () => reviewGroups(db),
    },
  });
  app.use(activity.middleware);

  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || isTrustedWrite(req)) return next();
    return res.status(403).json({ error: 'cross_origin', message: 'Permintaan dari situs lain ditolak.' });
  });

  const json = express.json({ limit: '12mb' });
  // Parse bank payloads only after authentication, with a dedicated error boundary.
  app.use((req, res, next) => /^\/api\/statements(?:\/|$)/i.test(req.path)
    ? next() : json(req, res, next));

  // In-memory session tokens for optional PIN unlock (valid while server runs)
  const validSessions = new Map();
  function sessionValid(token) {
    const expires = validSessions.get(token);
    if (expires > clock()) return true;
    validSessions.delete(token);
    return false;
  }
  // Every client arrives through the local proxy, so the delay is shared by all of
  // them. Sessions that are already unlocked keep working.
  const pinGuard = { failures: 0, until: 0 };

  function maskSettings(s) {
    return {
      payday_day: s.payday_day,
      accounts: s.accounts,
      ai_provider: s.ai_provider,
      ollama_url: s.ollama_url,
      ollama_model: s.ollama_model,
      ollama_vision_model: s.ollama_vision_model,
      gemini_api_key_set: Boolean(s.gemini_api_key),
      gemini_model: s.gemini_model,
      openai_api_key_set: Boolean(s.openai_api_key),
      openai_base_url: s.openai_base_url,
      openai_model: s.openai_model,
      cooling_off_threshold: s.cooling_off_threshold,
      wants_cap_percent: s.wants_cap_percent,
      monthly_spending_cap: s.monthly_spending_cap,
      micro_leak_threshold: s.micro_leak_threshold,
      has_pin: s.has_pin,
      quick_add_token: s.quick_add_token,
      impulse_triggers: IMPULSE_TRIGGERS,
      native_ocr_available: process.platform === 'darwin',
    };
  }

  // Health endpoint (always open for LaunchAgent / status checks)
  app.get('/api/health', (_req, res) => {
    const catCount = db.prepare('SELECT COUNT(*) as c FROM categories WHERE is_archived = 0').get().c;
    res.json({
      ok: true,
      app: 'saku',
      categories: catCount,
      timestamp: new Date().toISOString(),
    });
  });

  // Auth status & PIN verification
  app.get('/api/auth/status', (req, res) => {
    const s = getSettings(db);
    if (!s.has_pin) {
      return res.json({ pinRequired: false, unlocked: true });
    }
    const token = req.headers['x-saku-session'];
    return res.json({ pinRequired: true, unlocked: sessionValid(token) });
  });

  app.post('/api/auth/unlock', (req, res) => {
    const s = getSettings(db);
    if (!s.has_pin) {
      return res.json({ unlocked: true, token: null });
    }
    const wait = Math.ceil((pinGuard.until - clock()) / 1000);
    if (wait > 0) {
      res.set('Retry-After', String(wait));
      return res.status(429).json({ error: 'pin_locked', message: `Terlalu banyak percobaan. Coba lagi dalam ${wait} detik.` });
    }
    const { pin } = req.body || {};
    if (!pin || !crypto.timingSafeEqual(Buffer.from(hashPin(pin)), Buffer.from(s.app_pin_hash))) {
      pinGuard.failures += 1;
      const excess = pinGuard.failures - FREE_PIN_ATTEMPTS;
      if (excess >= 0) pinGuard.until = clock() + Math.min(900, 30 * 2 ** Math.min(excess, 10)) * 1000;
      return res.status(401).json({ error: 'PIN salah. Coba lagi.' });
    }
    const token = crypto.randomBytes(24).toString('hex');
    pinGuard.failures = 0;
    for (const [old, expires] of validSessions) if (expires <= clock()) validSessions.delete(old);
    validSessions.set(token, clock() + SESSION_MS);
    return res.json({ unlocked: true, token });
  });

  // Apple Shortcuts / Webhook Quick-Add endpoint (token-authenticated)
  app.post('/api/quick-add', (req, res) => {
    const s = getSettings(db);
    const providedToken = req.headers['x-quick-add-token'] || req.query.token || req.body?.token;
    if (s.quick_add_token && providedToken !== s.quick_add_token) {
      return res.status(401).json({ error: 'Invalid quick-add token' });
    }

    const { amount, description, category, account, is_impulsive, impulse_trigger, date } = req.body || {};
    const numAmt = Math.round(Number(String(amount || '').replace(/[^\d]/g, '')));
    if (!numAmt || numAmt <= 0) {
      return res.status(400).json({ error: 'Nominal tidak valid' });
    }

    // Match category by name (case-insensitive) or fallback to Biaya Lain-lain / Food
    let catRow = null;
    if (category) {
      catRow = db
        .prepare('SELECT id, name FROM categories WHERE LOWER(name) = LOWER(?) AND is_archived = 0')
        .get(String(category).trim());
      if (!catRow) {
        catRow = db
          .prepare('SELECT id, name FROM categories WHERE LOWER(name) LIKE LOWER(?) AND is_archived = 0 LIMIT 1')
          .get(`%${String(category).trim()}%`);
      }
    }
    if (!catRow) {
      catRow = db.prepare('SELECT id, name FROM categories WHERE is_archived = 0 ORDER BY sort_order ASC LIMIT 1').get();
    }

    const now = new Date();
    const txDate = /^\d{4}-\d{2}-\d{2}$/.test(date || '')
      ? date
      : `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const txTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    const info = db
      .prepare(`
        INSERT INTO transactions (date, time, description, category_id, amount, account, is_impulsive, impulse_trigger, note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        txDate,
        txTime,
        String(description || catRow.name).trim(),
        catRow.id,
        numAmt,
        String(account || s.accounts[0] || 'BCA'),
        is_impulsive ? 1 : 0,
        impulse_trigger || null,
        'Quick-Add'
      );

    const report = getMonthlyReport(db, txDate.slice(0, 7));
    const catReport = report.categories.find((c) => c.id === catRow.id);

    res.status(201).json({
      id: Number(info.lastInsertRowid),
      category: catRow.name,
      amount: numAmt,
      categoryPercentUsed: catReport?.percentUsed ?? 0,
      categoryRemaining: catReport?.remaining ?? 0,
      dailySafeToSpend: report.summary.dailySafeToSpend,
      message: `Tercatat Rp ${numAmt.toLocaleString('id-ID')} di ${catRow.name} (${catReport?.percentUsed ?? 0}% terpakai).`,
    });
  });

  // Protect remaining /api/* endpoints when PIN is enabled
  app.use('/api', (req, res, next) => {
    const s = getSettings(db);
    if (!s.has_pin) return next();
    const token = req.headers['x-saku-session'];
    if (sessionValid(token)) return next();
    return res.status(401).json({ error: 'locked', message: 'Masukkan PIN untuk membuka Saku.' });
  });

  activity.mount(app);
  const stopInbox = mountStatements(app, db, inboxDir, activity.record);
  const stop = () => {
    activity.close();
    return stopInbox();
  };

  // --- Monthly Report & Analytics ---
  app.get('/api/report', (req, res) => {
    const monthKey = req.query.month ? String(req.query.month) : getMonthKey();
    const report = getMonthlyReport(db, monthKey);
    res.json(report);
  });

  // Kept apart from the report, which feeds the AI coach prompt.
  app.get('/api/cashflow-lab', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(buildCashflowLab(db, isMonthKey(req.query.month) ? req.query.month : getMonthKey()));
  });
  app.post('/api/cashflow-lab/budgets', (req, res) => {
    try {
      res.json(applyBudgets(db, req.body));
    } catch (err) {
      if (!(err instanceof BudgetError)) throw err;
      res.status(err.status).json({ error: err.code, message: err.message });
    }
  });

  // --- Categories & Monthly Budgets ---
  app.get('/api/categories', (req, res) => {
    const monthKey = isMonthKey(req.query.month) ? req.query.month : getMonthKey();
    const budgets = resolveMonthBudgets(db, monthKey);
    const rows = db
      .prepare(`
        SELECT c.*
        FROM categories c
        WHERE c.is_archived = 0
        ORDER BY c.group_type ASC, c.sort_order ASC, c.id ASC
      `)
      .all()
      .map((row) => ({ ...row, allocated: budgets.get(row.id) }));
    res.json({ monthKey, categories: rows });
  });

  app.post('/api/categories', (req, res) => {
    const { name, group_type, color, icon, default_budget, monthKey } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Nama pos wajib diisi.' });
    }
    const grp = group_type === 'Wants' ? 'Wants' : 'Needs';
    const budget = Math.max(0, Math.round(Number(default_budget) || 0));
    const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM categories').get().m;

    try {
      const info = db
        .prepare(`
          INSERT INTO categories (name, group_type, color, icon, default_budget, sort_order)
          VALUES (?, ?, ?, ?, ?, ?)
        `)
        .run(
          String(name).trim(),
          grp,
          color || (grp === 'Wants' ? '#B45309' : '#0F766E'),
          icon || 'tag',
          budget,
          maxSort + 1
        );
      const id = Number(info.lastInsertRowid);
      const mk = isMonthKey(monthKey) ? monthKey : getMonthKey();
      db.prepare('INSERT OR REPLACE INTO monthly_budgets (month_key, category_id, allocated_amount) VALUES (?, ?, ?)').run(
        mk,
        id,
        budget
      );
      res.status(201).json({ id, name: String(name).trim(), group_type: grp, allocated: budget });
    } catch (err) {
      res.status(400).json({ error: err.message.includes('UNIQUE') ? 'Nama pos sudah ada.' : err.message });
    }
  });

  app.put('/api/categories/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Pos tidak ditemukan.' });

    const { name, group_type, color, icon, default_budget, allocated, monthKey, is_archived } = req.body || {};
    const newName = name !== undefined ? String(name).trim() : existing.name;
    const newGroup = group_type === 'Wants' || group_type === 'Needs' ? group_type : existing.group_type;
    const newColor = color || existing.color;
    const newIcon = icon || existing.icon;
    const newDefault = default_budget !== undefined ? Math.max(0, Math.round(Number(default_budget) || 0)) : existing.default_budget;
    const newArchived = is_archived !== undefined ? (is_archived ? 1 : 0) : existing.is_archived;

    try {
      db.prepare(`
        UPDATE categories
        SET name = ?, group_type = ?, color = ?, icon = ?, default_budget = ?, is_archived = ?
        WHERE id = ?
      `).run(newName, newGroup, newColor, newIcon, newDefault, newArchived, id);

      if (allocated !== undefined && isMonthKey(monthKey)) {
        const amt = Math.max(0, Math.round(Number(allocated) || 0));
        db.prepare(`
          INSERT INTO monthly_budgets (month_key, category_id, allocated_amount, updated_at)
          VALUES (?, ?, ?, datetime('now'))
          ON CONFLICT(month_key, category_id)
          DO UPDATE SET allocated_amount = excluded.allocated_amount, updated_at = datetime('now')
        `).run(monthKey, id, amt);
      }

      res.json({ ok: true, id });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/budgets/bulk', (req, res) => {
    const { monthKey, allocations } = req.body || {};
    if (!isMonthKey(monthKey) || !Array.isArray(allocations)) {
      return res.status(400).json({ error: 'Format monthKey/allocations tidak valid.' });
    }
    const known = new Set(db.prepare('SELECT id FROM categories').all().map((r) => r.id));
    const valid = allocations.every((item) => item && known.has(Number(item.categoryId)) &&
      Number.isSafeInteger(item.allocated) && item.allocated >= 0);
    if (!valid) return res.status(400).json({ error: 'Alokasi harus berupa angka bulat untuk pos yang ada.' });
    const stmt = db.prepare(`
      INSERT INTO monthly_budgets (month_key, category_id, allocated_amount, updated_at)
      VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(month_key, category_id)
      DO UPDATE SET allocated_amount = excluded.allocated_amount, updated_at = datetime('now')
    `);
    const updateDefault = db.prepare('UPDATE categories SET default_budget = ? WHERE id = ?');
    atomic(db, () => {
      for (const item of allocations) {
        stmt.run(monthKey, Number(item.categoryId), item.allocated);
        if (item.updateDefault) updateDefault.run(item.allocated, Number(item.categoryId));
      }
    });
    res.json({ ok: true, count: allocations.length });
  });

  app.post('/api/budgets/copy-prev', (req, res) => {
    const { monthKey } = req.body || {};
    if (!isMonthKey(monthKey)) {
      return res.status(400).json({ error: 'monthKey tidak valid.' });
    }
    const prev = prevMonthKey(monthKey);
    const prevRows = db.prepare('SELECT category_id, allocated_amount FROM monthly_budgets WHERE month_key = ?').all(prev);
    if (prevRows.length === 0) {
      return res.status(404).json({ error: `Belum ada alokasi tersimpan di bulan ${prev}.` });
    }
    const stmt = db.prepare(`
      INSERT INTO monthly_budgets (month_key, category_id, allocated_amount, updated_at)
      VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(month_key, category_id)
      DO UPDATE SET allocated_amount = excluded.allocated_amount, updated_at = datetime('now')
    `);
    atomic(db, () => {
      for (const r of prevRows) stmt.run(monthKey, r.category_id, r.allocated_amount);
    });
    res.json({ ok: true, copiedFrom: prev, count: prevRows.length });
  });

  // --- Transactions CRUD (supports Dual Category: Primary + Secondary Tag/Split) ---
  const TX_SELECT_SQL = `
    SELECT
      t.*,
      COALESCE(t.secondary_amount, 0) AS secondary_amount,
      c.name AS category_name,
      c.group_type,
      c.color AS category_color,
      c.icon AS category_icon,
      sc.name AS secondary_category_name,
      sc.group_type AS secondary_group_type,
      sc.color AS secondary_category_color,
      sc.icon AS secondary_category_icon
    FROM transactions t
    JOIN categories c ON c.id = t.category_id
    LEFT JOIN categories sc ON sc.id = t.secondary_category_id
  `;

  app.get('/api/transactions', (req, res) => {
    const { month, categoryId, group, impulsive, search, account } = req.query;
    const where = [];
    const params = [];

    if (month && /^\d{4}-\d{2}$/.test(String(month))) {
      where.push('t.date LIKE ?');
      params.push(`${month}-%`);
    }
    if (categoryId) {
      where.push('(t.category_id = ? OR t.secondary_category_id = ?)');
      params.push(Number(categoryId), Number(categoryId));
    }
    if (group === 'Needs' || group === 'Wants') {
      where.push('(c.group_type = ? OR sc.group_type = ?)');
      params.push(group, group);
    }
    if (impulsive === '1' || impulsive === 'true') {
      where.push('t.is_impulsive = 1');
    }
    if (account) {
      where.push('t.account = ?');
      params.push(String(account));
    }
    if (search && String(search).trim()) {
      where.push(
        '(LOWER(t.description) LIKE LOWER(?) OR LOWER(c.name) LIKE LOWER(?) OR LOWER(COALESCE(sc.name, "")) LIKE LOWER(?) OR LOWER(COALESCE(t.note, "")) LIKE LOWER(?))'
      );
      const q = `%${String(search).trim()}%`;
      params.push(q, q, q, q);
    }

    const sql = `
      ${TX_SELECT_SQL}
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY t.date DESC, t.time DESC, t.id DESC
      LIMIT 500
    `;
    const rows = db.prepare(sql).all(...params);
    res.json({ transactions: rows });
  });

  app.post('/api/transactions', (req, res) => {
    const {
      date,
      time,
      description,
      category_id,
      secondary_category_id,
      secondary_amount,
      receipt_meta,
      amount,
      account,
      is_impulsive,
      impulse_trigger,
      note,
    } = req.body || {};
    const numAmt = Math.round(Number(amount));
    if (!numAmt || numAmt <= 0) return res.status(400).json({ error: 'Nominal harus lebih dari 0.' });
    if (!category_id) return res.status(400).json({ error: 'Pilih pos pengeluaran.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return res.status(400).json({ error: 'Tanggal tidak valid.' });

    const cat = db.prepare('SELECT id, name FROM categories WHERE id = ?').get(Number(category_id));
    if (!cat) return res.status(400).json({ error: 'Pos pengeluaran tidak ditemukan.' });

    let secCatId = null;
    let secAmt = 0;
    if (secondary_category_id && Number(secondary_category_id) !== cat.id) {
      const secCat = db.prepare('SELECT id FROM categories WHERE id = ?').get(Number(secondary_category_id));
      if (secCat) {
        secCatId = secCat.id;
        secAmt = Math.min(Math.max(0, Math.round(Number(secondary_amount) || 0)), Math.max(0, numAmt - 1));
      }
    }

    const desc = String(description || '').trim() || cat.name;
    const txTime = /^\d{2}:\d{2}$/.test(time || '') ? time : new Date().toTimeString().slice(0, 5);
    const receiptStr = receipt_meta
      ? typeof receipt_meta === 'string'
        ? receipt_meta
        : JSON.stringify(receipt_meta)
      : null;

    const info = db
      .prepare(`
        INSERT INTO transactions (
          date, time, description, category_id, secondary_category_id, secondary_amount,
          receipt_meta, amount, account, is_impulsive, impulse_trigger, note
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        date,
        txTime,
        desc,
        cat.id,
        secCatId,
        secAmt,
        receiptStr,
        numAmt,
        String(account || 'BCA'),
        is_impulsive ? 1 : 0,
        is_impulsive ? impulse_trigger || null : null,
        note ? String(note).trim() : null
      );

    const created = db.prepare(`${TX_SELECT_SQL} WHERE t.id = ?`).get(Number(info.lastInsertRowid));
    res.status(201).json({ transaction: created });
  });

  app.put('/api/transactions/:id', (req, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Transaksi tidak ditemukan.' });

    const {
      date,
      time,
      description,
      category_id,
      secondary_category_id,
      secondary_amount,
      receipt_meta,
      amount,
      account,
      is_impulsive,
      impulse_trigger,
      note,
    } = req.body || {};
    const numAmt = amount !== undefined ? Math.round(Number(amount)) : existing.amount;
    if (!numAmt || numAmt <= 0) return res.status(400).json({ error: 'Nominal harus lebih dari 0.' });

    const primaryCatId = category_id ? Number(category_id) : existing.category_id;
    let secCatId = existing.secondary_category_id ?? null;
    if (secondary_category_id !== undefined) {
      if (secondary_category_id === null || secondary_category_id === '' || Number(secondary_category_id) === primaryCatId) {
        secCatId = null;
      } else {
        const secCat = db.prepare('SELECT id FROM categories WHERE id = ?').get(Number(secondary_category_id));
        secCatId = secCat ? secCat.id : null;
      }
    }
    const rawSecAmt = secondary_amount !== undefined ? Number(secondary_amount) : Number(existing.secondary_amount || 0);
    const secAmt = secCatId ? Math.min(Math.max(0, Math.round(rawSecAmt || 0)), Math.max(0, numAmt - 1)) : 0;

    const impFlag = is_impulsive !== undefined ? (is_impulsive ? 1 : 0) : existing.is_impulsive;
    const receiptStr =
      receipt_meta !== undefined
        ? receipt_meta
          ? typeof receipt_meta === 'string'
            ? receipt_meta
            : JSON.stringify(receipt_meta)
          : null
        : existing.receipt_meta;

    db.prepare(`
      UPDATE transactions
      SET date = ?, time = ?, description = ?, category_id = ?, secondary_category_id = ?,
          secondary_amount = ?, receipt_meta = ?, amount = ?, account = ?,
          is_impulsive = ?, impulse_trigger = ?, note = ?
      WHERE id = ?
    `).run(
      /^\d{4}-\d{2}-\d{2}$/.test(date || '') ? date : existing.date,
      /^\d{2}:\d{2}$/.test(time || '') ? time : existing.time,
      description !== undefined ? String(description).trim() || existing.description : existing.description,
      primaryCatId,
      secCatId,
      secAmt,
      receiptStr,
      numAmt,
      account !== undefined ? String(account) : existing.account,
      impFlag,
      impFlag ? (impulse_trigger !== undefined ? impulse_trigger || null : existing.impulse_trigger) : null,
      note !== undefined ? (note ? String(note).trim() : null) : existing.note,
      id
    );

    const updated = db.prepare(`${TX_SELECT_SQL} WHERE t.id = ?`).get(id);
    res.json({ transaction: updated });
  });

  app.delete('/api/transactions/:id', (req, res) => {
    const id = Number(req.params.id);
    const info = db.prepare('DELETE FROM transactions WHERE id = ?').run(id);
    if (info.changes === 0) return res.status(404).json({ error: 'Transaksi tidak ditemukan.' });
    res.json({ ok: true, deletedId: id });
  });

  // --- Smart Description Categorizer & Receipt/QRIS Photo Scanner ---
  app.post('/api/categorize', (req, res) => {
    const { description, amount, time } = req.body || {};
    const s = getSettings(db);
    const result = analyzeDescription(db, {
      description: String(description || ''),
      amount: Number(amount) || 0,
      time: String(time || ''),
      accounts: s.accounts,
    });
    res.json(result);
  });

  app.post('/api/scan-receipt', async (req, res) => {
    try {
      const { imageBase64, mimeType, rawText } = req.body || {};
      if (imageBase64) {
        const bytes = Buffer.from(String(imageBase64).split(',').pop(), 'base64');
        if (bytes.includes('%PDF-') || /pdf|csv/i.test(mimeType || '') ||
            /^(?:data:)?(?:application\/pdf|text\/csv)/i.test(imageBase64) ||
            /(?:tanggal|date)[,;\t].*(?:keterangan|description)/i.test(bytes.subarray(0, 4096).toString())) {
          return res.status(422).json({ error: 'Gunakan menu Statement BCA.' });
        }
      }
      if (!imageBase64 && !rawText) {
        return res.status(400).json({ error: 'Kirim foto struk (imageBase64) atau teks struk (rawText).' });
      }
      const result = await scanReceipt(db, { imageBase64, mimeType, rawText });
      res.json(result);
    } catch (err) {
      res.locals.fault = err;
      res.status(422).json({ error: err.message || 'Gagal membaca struk.' });
    }
  });

  // --- AI Coach & Pre-Purchase Simulator ---
  app.get('/api/ai/local', (req, res) => {
    const monthKey = req.query.month ? String(req.query.month) : getMonthKey();
    const report = getMonthlyReport(db, monthKey);
    const settings = getSettings(db);
    const local = buildLocalCoachSummary(report, settings);
    const history = db
      .prepare('SELECT id, month_key, provider, model, summary_json, created_at FROM ai_reviews WHERE month_key = ? ORDER BY id DESC LIMIT 5')
      .all(monthKey)
      .map((r) => ({
        id: r.id,
        monthKey: r.month_key,
        provider: r.provider,
        model: r.model,
        createdAt: r.created_at,
        summary: JSON.parse(r.summary_json),
      }));
    res.json({ local, history });
  });

  app.post('/api/ai/review', async (req, res) => {
    try {
      const { monthKey, provider } = req.body || {};
      const mk = isMonthKey(monthKey) ? monthKey : getMonthKey();
      const review = await generateAiReview(db, mk, provider);
      res.json({ review });
    } catch (err) {
      res.locals.fault = err;
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/ai/simulate', (req, res) => {
    try {
      const result = simulatePurchase(db, req.body || {});
      res.json(result);
    } catch (err) {
      res.locals.fault = err;
      res.status(400).json({ error: err.message });
    }
  });

  // --- Settings ---
  app.get('/api/settings', (_req, res) => {
    res.json(maskSettings(getSettings(db)));
  });

  app.put('/api/settings', (req, res) => {
    const body = req.body || {};
    const allowedSimple = [
      'payday_day',
      'ai_provider',
      'ollama_url',
      'ollama_model',
      'ollama_vision_model',
      'gemini_model',
      'openai_base_url',
      'openai_model',
      'cooling_off_threshold',
      'wants_cap_percent',
      'monthly_spending_cap',
    ];
    if (body.micro_leak_threshold !== undefined) {
      const threshold = Number(body.micro_leak_threshold);
      if (!Number.isSafeInteger(threshold) || threshold <= 0) {
        return res.status(400).json({ error: 'Batas transaksi kecil tidak valid.' });
      }
      setSetting(db, 'micro_leak_threshold', threshold);
    }
    for (const key of allowedSimple) {
      if (body[key] !== undefined) {
        setSetting(db, key, body[key]);
      }
    }
    if (Array.isArray(body.accounts) && body.accounts.length > 0) {
      setSetting(
        db,
        'accounts',
        JSON.stringify(body.accounts.map((a) => String(a).trim()).filter(Boolean))
      );
    }
    if (typeof body.gemini_api_key === 'string' && body.gemini_api_key.trim()) {
      setSetting(db, 'gemini_api_key', body.gemini_api_key.trim());
    }
    if (typeof body.openai_api_key === 'string' && body.openai_api_key.trim()) {
      setSetting(db, 'openai_api_key', body.openai_api_key.trim());
    }
    if (body.clear_pin === true) {
      db.prepare("DELETE FROM settings WHERE key = 'app_pin_hash'").run();
      validSessions.clear();
    } else if (typeof body.new_pin === 'string' && body.new_pin.trim().length >= 4) {
      setSetting(db, 'app_pin_hash', hashPin(body.new_pin.trim()));
      validSessions.clear();
    }
    if (body.rotate_quick_add_token === true) {
      setSetting(db, 'quick_add_token', crypto.randomBytes(12).toString('hex'));
    }

    res.json(maskSettings(getSettings(db)));
  });

  // --- Data Tools: CSV Export / Import / Demo Seed / Reset ---
  app.get('/api/export/csv', (req, res) => {
    const month = req.query.month ? String(req.query.month) : '';
    const rows = month && /^\d{4}-\d{2}$/.test(month)
      ? db
          .prepare(`
            SELECT t.date, t.time, t.description, c.name AS category, c.group_type, t.amount, t.account, t.is_impulsive, t.impulse_trigger, t.note
            FROM transactions t JOIN categories c ON c.id = t.category_id
            WHERE t.date LIKE ?
            ORDER BY t.date ASC, t.time ASC
          `)
          .all(`${month}-%`)
      : db
          .prepare(`
            SELECT t.date, t.time, t.description, c.name AS category, c.group_type, t.amount, t.account, t.is_impulsive, t.impulse_trigger, t.note
            FROM transactions t JOIN categories c ON c.id = t.category_id
            ORDER BY t.date ASC, t.time ASC
          `)
          .all();

    const header = 'Date,Time,Description,Category,Group,Total,Account,Impulsive,Trigger,Note';
    const esc = (v) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [header, ...rows.map((r) => [
      r.date, r.time, r.description, r.category, r.group_type, r.amount, r.account, r.is_impulsive ? 'Yes' : 'No', r.impulse_trigger || '', r.note || '',
    ].map(esc).join(','))];

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="saku-spending${month ? '-' + month : ''}.csv"`);
    res.send(lines.join('\n'));
  });

  app.post('/api/import/csv', (req, res) => {
    const { csvText } = req.body || {};
    if (!csvText || typeof csvText !== 'string') {
      return res.status(400).json({ error: 'File CSV kosong.' });
    }

    // Bank exports must go through staging even if the user opens the older sheet importer.
    if (/^[ \t"]*(?:TANGGAL|DATE)"?[,;\t][^\r\n]*(?:DB\/CR|DEBET|KREDIT|SALDO|MUTASI|CABANG|BALANCE)\b/im.test(csvText)) {
      return res.status(422).json({ error: 'Gunakan menu Statement BCA untuk mutasi bank.' });
    }
    const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return res.status(400).json({ error: 'CSV harus memiliki header dan minimal 1 baris data.' });

    const parseLine = (line) => {
      const out = [];
      let cur = '';
      let inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQ && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQ = !inQ;
          }
        } else if (ch === ',' && !inQ) {
          out.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      out.push(cur.trim());
      return out;
    };

    // Find header row (supports both Saku CSV and user's Google Sheet "Spending" tab with Date/Description/Category/Total)
    let headerIdx = 0;
    let headers = [];
    for (let i = 0; i < Math.min(lines.length, 10); i++) {
      const cols = parseLine(lines[i]).map((h) => h.toLowerCase());
      if (cols.some((c) => c.includes('date') || c.includes('tanggal')) && cols.some((c) => c.includes('total') || c.includes('amount') || c.includes('nominal'))) {
        headerIdx = i;
        headers = cols;
        break;
      }
    }
    if (headers.length === 0) {
      return res.status(400).json({ error: 'Header CSV tidak dikenali. Pastikan ada kolom Date, Description, Category, Total.' });
    }

    const idxDate = headers.findIndex((h) => h.includes('date') || h.includes('tanggal'));
    const idxDesc = headers.findIndex((h) => h.includes('desc') || h.includes('ket') || h.includes('item'));
    const idxCat = headers.findIndex((h) => h.includes('cat') || h.includes('pos'));
    const idxAmt = headers.findIndex((h) => h.includes('total') || h.includes('amount') || h.includes('nominal'));
    const idxAcc = headers.findIndex((h) => h.includes('acc') || h.includes('akun'));
    const idxTime = headers.findIndex((h) => h.includes('time') || h.includes('jam'));
    const idxImp = headers.findIndex((h) => h.includes('impuls'));
    const idxTrig = headers.findIndex((h) => h.includes('trig') || h.includes('pemicu'));

    const allCats = db.prepare('SELECT id, name FROM categories WHERE is_archived = 0').all();
    const catMap = new Map(allCats.map((c) => [c.name.toLowerCase(), c.id]));
    const fallbackCatId = catMap.get('biaya lain-lain') || allCats[0]?.id;

    const normalizeDate = (raw) => {
      if (!raw) return null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
      const m = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
      if (m) {
        const a = Number(m[1]);
        const b = Number(m[2]);
        const y = Number(m[3]);
        // Assume DD/MM/YYYY if first > 12, else DD/MM/YYYY (Indonesian locale default)
        const day = a > 12 ? a : a;
        const mon = a > 12 ? b : b;
        if (mon >= 1 && mon <= 12 && day >= 1 && day <= 31) {
          return `${y}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        }
      }
      const d = new Date(raw);
      if (!Number.isNaN(d.getTime())) {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      }
      return null;
    };

    const insertTx = db.prepare(`
      INSERT INTO transactions (date, time, description, category_id, amount, account, is_impulsive, impulse_trigger, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let imported = 0;
    let skipped = 0;

    for (let i = headerIdx + 1; i < lines.length; i++) {
      const cols = parseLine(lines[i]);
      const d = normalizeDate(cols[idxDate]);
      const amtRaw = (cols[idxAmt] || '').replace(/[^\d.-]/g, '');
      const amt = Math.round(Number(amtRaw));
      if (!d || !amt || amt <= 0) {
        skipped++;
        continue;
      }
      const catName = (cols[idxCat] || '').trim();
      let cid = catMap.get(catName.toLowerCase());
      if (!cid && catName) {
        const info = db
          .prepare('INSERT INTO categories (name, group_type, color, icon, default_budget, sort_order) VALUES (?, ?, ?, ?, ?, ?)')
          .run(catName, 'Needs', '#64748B', 'tag', 0, 50);
        cid = Number(info.lastInsertRowid);
        catMap.set(catName.toLowerCase(), cid);
      }
      cid = cid || fallbackCatId;

      const desc = (idxDesc >= 0 ? cols[idxDesc] : '') || catName || 'Pengeluaran';
      const acc = (idxAcc >= 0 && cols[idxAcc]) || 'BCA';
      const time = idxTime >= 0 && /^\d{2}:\d{2}$/.test(cols[idxTime] || '') ? cols[idxTime] : '12:00';
      const imp = idxImp >= 0 && /^(1|yes|true|ya|impulsif)$/i.test(cols[idxImp] || '') ? 1 : 0;
      const trig = idxTrig >= 0 && cols[idxTrig] ? cols[idxTrig] : null;

      insertTx.run(d, time, desc, cid, amt, acc, imp, imp ? trig : null, 'Imported CSV');
      imported++;
    }

    res.json({ ok: true, imported, skipped });
  });

  app.post('/api/demo/seed', (req, res) => {
    const mk = isMonthKey(req.body?.monthKey) ? req.body.monthKey : getMonthKey();
    const inserted = seedDemoData(db, mk);
    res.json({ ok: true, inserted });
  });

  app.post('/api/demo/clear', (_req, res) => {
    const info = db.prepare('DELETE FROM transactions').run();
    db.prepare('DELETE FROM ai_reviews').run();
    res.json({ ok: true, deletedTransactions: info.changes });
  });

  // Answer in JSON. Never return stack traces, SQL or request snippets to the client.
  app.use('/api', (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    res.locals.fault = err;
    if (status === 500) console.error('Saku API error:', err.code || err.name);
    return res.status(status).json({ error: status === 500 ? 'Terjadi kesalahan di server Saku.' : 'Permintaan tidak valid.' });
  });

  // Serve built frontend static files in production / unified mode
  const distDir = path.join(ROOT_DIR, 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { index: false }));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.status(200).send('Saku API is running. Run `npm run build` to serve the PWA UI, or open Vite dev server.');
    });
  }

  return { app, db, stop, activity };
}

// Direct server start when executed as main entry
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  loadDotEnv();
  const PORT = Number(process.env.PORT || 3456);
  const HOST = process.env.HOST || '127.0.0.1';
  const { app, db, stop, activity } = createApp({ inboxDir: process.env.SAKU_INBOX_DIR });
  const server = app.listen(PORT, HOST, () => {
    console.log(`Saku Spending Tracker running at http://${HOST}:${PORT}`);
    activity.record('server', 'mulai');
  });
  // Observes only: the process still exits and LaunchAgent restarts it.
  process.on('uncaughtExceptionMonitor', (err) => {
    activity.record('server', 'mati mendadak', { sebab: scrub(`${err?.name}: ${err?.message}`), lokasi: frames(err?.stack) }, { level: 'error' });
  });
  let closing = false;
  async function shutdown() {
    if (closing) return;
    closing = true;
    activity.record('server', 'berhenti normal');
    await Promise.all([stop(), new Promise(resolve => server.close(resolve))]);
    db.close();
  }
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
