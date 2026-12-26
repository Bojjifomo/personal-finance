import express from 'express';
import { IMPULSE_TRIGGERS, atomic, setSetting } from './db.mjs';
import { parseWithPeriod, unreadRows } from './statement-period.mjs';
import { extractStatement, MAX_STATEMENT_BYTES, validatePassword } from './statement-extractor.mjs';
import { candidates, classify, exclusions, identify, sha256, tidyMerchant } from './statement-rules.mjs';
import { frames, scrub, shapes } from './activity.mjs';
import { startInbox } from './inbox.mjs';

class RequestError extends Error {
  constructor(code, status) {
    super(code);
    this.status = status;
  }
}

function check(value, code = 'invalid_decision', status = 422) {
  if (!value) throw new RequestError(code, status);
}

const publicImport = ({ file_sha256, ...metadata }) => metadata;
const byHash = (db, hash) => db.prepare('SELECT * FROM statement_imports WHERE file_sha256=?').get(hash);

function stage(db, importId, { sourceType, rows }) {
  const config = exclusions(db);
  const occurrences = new Map();
  const find = db.prepare('SELECT id FROM statement_items WHERE fingerprint=?');
  const insert = db.prepare(`
    INSERT INTO statement_items (
      import_id,row_no,fingerprint,occurrence_idx,tx_date,posted_date,amount,direction,
      raw_desc,normalized_desc,merchant_key,status,reasons,confidence,category_id
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  let duplicates = 0;
  const overlapping = new Set();
  for (const row of rows) {
    const identity = identify(sourceType, row, occurrences);
    const { normalized, merchant, index, fingerprint } = identity;
    const group = JSON.stringify([row.date, row.amount, normalized]);
    if (find.get(fingerprint)) {
      duplicates++;
      overlapping.add(group);
      continue;
    }
    if (overlapping.has(group)) row.flags.push('ambiguous_occurrence');
    const result = classify(db, sourceType, row, identity, config);
    insert.run(importId, row.rowNo, fingerprint, index, row.date, row.postedDate ?? null,
      row.amount, row.direction, row.rawDescription, normalized, merchant,
      result.status, JSON.stringify(result.reasons), result.confidence, result.category);
  }
  return duplicates;
}

const DATED = /^\s*['"]?\d{1,2}[/-](?:\d{1,2}|[A-Z]{3})\b/i;

/** What happened to one file, described without any of its contents. */
function describeIngest(db, { bytes, origin, text, parsed, fault, result }) {
  const { id, status, error_code, duplicate_count, source_type } = result.import;
  const lines = (text ?? '').split(/[\r\n\f]+/).filter((line) => line.trim());
  const dated = lines.filter((line) => DATED.test(line));
  const detail = {
    asal: origin, jenis: bytes.subarray(0, 5).toString('latin1') === '%PDF-' ? 'pdf' : 'csv',
    sumber: source_type, hasil: result.duplicate ? 'sudah pernah diimpor' : error_code || status,
  };
  if (text !== undefined) detail.barisTeks = `${lines.length} (${dated.length} bertanggal)`;
  if (parsed && !result.duplicate) {
    detail.periode = parsed.periodFrom;
    detail.terbaca = parsed.rows.length;
    detail.duplikat = duplicate_count;
    detail.dipilah = db.prepare('SELECT status,COUNT(*) n FROM statement_items WHERE import_id=? GROUP BY status').all(id)
      .map((r) => `${r.status} ${r.n}`).join(', ');
  }
  if (fault) {
    detail.tahap = text === undefined ? 'membaca berkas' : 'memahami isi';
    detail.sebab = scrub(`${fault.name}: ${fault.message}`);
    detail.lokasi = frames(fault.stack);
  }
  // Show the layout when the parser failed or read fewer rows than the text seems to hold.
  if (text !== undefined && fault) detail.bentuk = shapes(lines, 40);
  else if (result.unread) {
    // Neighbouring lines matter when dates and amounts were separated.
    detail.tidakTerbaca = result.unread;
    detail.bentuk = shapes(lines, 40);
  } else if (parsed && dated.length > parsed.rows.length) detail.bentuk = shapes(dated, 20);
  return detail;
}

async function ingest(db, bytes, origin, options = {}, previous, log = () => {}) {
  check(bytes?.length && bytes.length <= MAX_STATEMENT_BYTES, 'invalid_size');
  const { password, period, sourceType } = options;
  check(password === undefined || validatePassword(password), 'invalid_password');
  check(period === undefined || typeof period === 'string' && period.length <= 21, 'invalid_period');
  check(sourceType === undefined || ['bca_debit', 'bca_cc'].includes(sourceType), 'invalid_source');
  const hash = sha256(bytes);
  check(!previous || hash === previous.file_sha256, 'file_mismatch', 409);
  const duplicate = record => ({ import: publicImport(record), duplicate: true });
  const existing = byHash(db, hash);
  // Sending an unfinished file again means "try again", often with a password this time.
  // The inbox repeats files by itself, so there only an unclear period is worth another try.
  const settled = (record) => record.status === 'staged' ||
    !previous && origin === 'inbox' && record.status !== 'needs_period';
  if (existing && settled(existing)) return duplicate(existing);

  // Extraction may await a child process. Recheck the hash under the writer lock.
  const started = performance.now();
  let parsed, text, fault, error = null, unread = 0;
  try {
    text = await extractStatement(bytes, password);
    parsed = parseWithPeriod(text, {
      period, sourceType: sourceType ?? previous?.source_type ?? undefined,
      assumeRecent: bytes.subarray(0, 5).toString('latin1') === '%PDF-',
    });
    unread = unreadRows(text, parsed);
    if (unread > parsed.rows.length) {
      // Mostly unread means the layout was misunderstood. Stage nothing, so the file can be sent again.
      fault = new Error(`terbaca ${parsed.rows.length}, terlewat ${unread}`);
      error = 'invalid_statement';
      parsed = undefined;
    }
  } catch (err) {
    fault = err;
    error = ['needs_password', 'needs_period', 'unsupported_pdf', 'invalid_period'].includes(err.message)
      ? err.message : 'invalid_statement';
  }
  const result = atomic(db, () => {
    const current = byHash(db, hash);
    if (current && settled(current)) return duplicate(current);
    const status = parsed ? 'staged' : error.startsWith('needs_') ? error : 'failed';
    const metadata = [parsed?.sourceType ?? sourceType ?? previous?.source_type ?? null,
      parsed?.periodStart ?? null, parsed?.periodEnd ?? null, status, error];
    let id = current?.id;
    if (current) {
      db.prepare('UPDATE statement_imports SET source_type=?,period_start=?,period_end=?,status=?,error_code=? WHERE id=?')
        .run(...metadata, id);
    } else {
      id = db.prepare(`INSERT INTO statement_imports
        (file_sha256,origin,source_type,period_start,period_end,status,error_code) VALUES (?,?,?,?,?,?,?)`)
        .run(hash, origin, ...metadata).lastInsertRowid;
    }
    if (parsed) {
      const n = stage(db, id, parsed);
      db.prepare('UPDATE statement_imports SET duplicate_count=? WHERE id=?').run(n, id);
    }
    return { import: publicImport(byHash(db, hash)), duplicate: false, ...(parsed && unread ? { unread } : {}) };
  });
  try {
    log('statement', 'impor', describeIngest(db, { bytes, origin, text, parsed, fault, result }),
      { level: result.import.status === 'failed' ? 'error' : fault || result.unread ? 'gagal' : 'info', ms: Math.round(performance.now() - started) });
  } catch { /* A failed description must not fail the import. */ }
  return result;
}

function uploadBytes(body) {
  if (Buffer.isBuffer(body)) return body;
  check(typeof body?.data === 'string' && /^[a-zA-Z0-9+/]+={0,2}$/.test(body.data), 'invalid_data');
  return Buffer.from(body.data, 'base64');
}

const itemQuery = `SELECT s.*, i.source_type FROM statement_items s
  JOIN statement_imports i ON i.id=s.import_id`;
function view({ normalized_desc, fingerprint, raw_desc, ...item }, detail = false) {
  return {
    ...item, merchant_key: tidyMerchant(item.merchant_key), reasons: JSON.parse(item.reasons),
    account: item.source_type === 'bca_cc' ? 'Kartu Kredit' : 'BCA',
    ...(detail ? { raw_desc } : {}),
  };
}
function getItem(db, id) {
  const row = db.prepare(itemQuery + ' WHERE s.id=?').get(id);
  check(row, 'item_not_found', 404);
  return view(row, true);
}
function editable(item, decision) {
  check(['needs_review', 'auto_ready'].includes(item.status) && item.version === decision?.version,
    'stale_item', 409);
}
function active(db, id) {
  check(Number.isSafeInteger(id) && db.prepare('SELECT id FROM categories WHERE id=? AND is_archived=0').get(id),
    'invalid_category');
  return id;
}
function selection(db, item, changes) {
  const { category_id = item.category_id, secondary_category_id = item.secondary_category_id,
    secondary_amount = item.secondary_amount, is_impulsive = item.is_impulsive,
    impulse_trigger = item.impulse_trigger } = changes;
  active(db, category_id);
  if (secondary_category_id !== null) {
    active(db, secondary_category_id);
    check(secondary_category_id !== category_id, 'invalid_split');
  }
  check(Number.isSafeInteger(secondary_amount) && secondary_amount >= 0 && secondary_amount < item.amount
    && (!secondary_amount || secondary_category_id), 'invalid_split');
  check([true, false, 0, 1].includes(is_impulsive) &&
    (impulse_trigger == null || IMPULSE_TRIGGERS.includes(impulse_trigger)), 'invalid_impulse');
  return [category_id, secondary_category_id, secondary_amount, Number(is_impulsive),
    is_impulsive ? impulse_trigger : null];
}

function learn(db, item, category = null) {
  check(item.merchant_key, 'ambiguous_merchant');
  db.prepare(`INSERT INTO merchant_rules (source_type,merchant_key,action,category_id)
    VALUES (?,?,?,?) ON CONFLICT(source_type,merchant_key) DO UPDATE SET
    action=excluded.action,category_id=excluded.category_id,updated_at=CURRENT_TIMESTAMP`)
    .run(item.source_type, item.merchant_key, category ? 'assign_category' : 'auto_ignore', category);
}

const assignment = 'category_id=?,secondary_category_id=?,secondary_amount=?,is_impulsive=?,impulse_trigger=?,version=version+1';
const MAX_DECISIONS = 1000;

function ignore(db, item, remember) {
  if (remember === true) learn(db, item);
  db.prepare("UPDATE statement_items SET status='ignored',version=version+1,reasons=? WHERE id=?")
    .run(JSON.stringify([...item.reasons, 'user_ignored']), item.id);
}

// Outgoing rows only. Restoring never records spending: the row returns to Revised.
function restore(db, id, version) {
  return atomic(db, () => {
    const item = getItem(db, id);
    check(item.status === 'ignored' && item.version === version, 'stale_item', 409);
    check(item.direction === 'DB', 'not_restorable');
    const reasons = item.reasons.filter(reason => reason !== 'user_ignored');
    if (candidates(db, item.tx_date, item.amount).length && !reasons.includes('possible_duplicate')) {
      reasons.push('possible_duplicate');
    }
    db.prepare("UPDATE statement_items SET status='needs_review',version=version+1,reasons=? WHERE id=?")
      .run(JSON.stringify(reasons), item.id);
    return getItem(db, item.id);
  });
}

function approve(db, decisions, bulk) {
  check(Array.isArray(decisions) && decisions.length > 0 && decisions.length <= MAX_DECISIONS &&
    new Set(decisions.map(d => d?.id)).size === decisions.length);
  const result = atomic(db, () => {
    // Manual entries can appear between import and approval. Persist the warning
    // without committing any of the requested batch, so the user can resolve it.
    let conflict = false;
    const pending = [];
    for (const decision of decisions) {
      check(Number.isSafeInteger(decision?.id));
      const item = getItem(db, decision.id);
      check(decision.action === undefined || !bulk && ['approve', 'ignore'].includes(decision.action));
      const ignoring = decision.action === 'ignore';
      if (item.status === (ignoring ? 'ignored' : 'committed')) continue;
      editable(item, decision);
      if (ignoring) {
        pending.push({ item, decision, ignoring });
        continue;
      }
      check(item.direction === 'DB');
      check(!bulk || item.status === 'auto_ready', 'not_auto_ready', 409);
      const matches = candidates(db, item.tx_date, item.amount);
      if (matches.length && (bulk || !item.reasons.includes('possible_duplicate') ||
          decision.confirm_duplicate !== true)) {
        conflict = true;
        if (!item.reasons.includes('possible_duplicate')) {
          db.prepare(`UPDATE statement_items SET status='needs_review',reasons=?,version=version+1 WHERE id=?`)
            .run(JSON.stringify([...item.reasons, 'possible_duplicate']), item.id);
        }
      }
      pending.push({ item, decision });
    }
    if (conflict) return null;
    let committed = 0;
    let ignored = 0;
    for (const { item, decision, ignoring } of pending) {
      if (ignoring) {
        ignore(db, item, decision.remember);
        ignored++;
        continue;
      }
      const values = selection(db, item, bulk ? {} : decision);
      const tx = db.prepare(`INSERT INTO transactions
        (date,description,amount,account,category_id,secondary_category_id,secondary_amount,is_impulsive,impulse_trigger)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(item.tx_date, item.merchant_key || 'Transaksi BCA',
          item.amount, item.account, ...values);
      if (!bulk && decision.remember === true) learn(db, item, values[0]);
      db.prepare(`UPDATE statement_items SET ${assignment},status='committed',transaction_id=? WHERE id=?`)
        .run(...values, tx.lastInsertRowid, item.id);
      committed++;
    }
    return ignored ? { committed, ignored } : { committed };
  });
  check(result, 'possible_duplicate', 409);
  return result;
}

function list(db, status) {
  const counts = { needs_review: 0, auto_ready: 0, ignored: 0, committed: 0 };
  check(!status || status === 'counts' || Object.hasOwn(counts, status), 'invalid_status');
  for (const row of db.prepare('SELECT status,COUNT(*) n FROM statement_items GROUP BY status').all()) {
    counts[row.status] = row.n;
  }
  if (status === 'counts') return { counts, items: [] };
  const condition = status ? 's.status=?' : "s.status IN ('auto_ready','needs_review')";
  const rows = db.prepare(itemQuery + ' WHERE ' + condition + ' ORDER BY s.tx_date DESC,s.id DESC')
    .all(...(status ? [status] : []));
  return { counts, items: rows.map(row => view(row)) };
}

// Rows that need individual judgement never join a batch: unknown merchants,
// person transfers, possible duplicates, unusual amounts and restored exclusions.
const BATCHABLE = new Set(['unknown_merchant', 'low_confidence', 'inactive_category', 'installment', 'ewallet_topup', 'cc_payment', 'period_guessed']);
const batchable = item => item.merchant_key !== '' && item.direction === 'DB' &&
  item.reasons.every(reason => BATCHABLE.has(reason));

// Most-used categories first: this merchant's own history, then recent habits.
// Suggest one only from that history or a shared categorizer result, never from habit alone.
function categoryRanking(db) {
  const active = db.prepare('SELECT id FROM categories WHERE is_archived=0 ORDER BY sort_order,id').all().map(r => r.id);
  const recent = db.prepare(`SELECT category_id id,COUNT(*) n FROM transactions
    WHERE date>=date((SELECT MAX(date) FROM transactions),'-90 day') GROUP BY category_id`).all();
  const overall = new Map(recent.map(r => [r.id, r.n]));
  const history = db.prepare(`SELECT t.category_id id,COUNT(*) n FROM transactions t
    JOIN statement_items s ON s.transaction_id=t.id WHERE s.merchant_key=? GROUP BY t.category_id`);
  return (merchant, items) => {
    const own = new Map(merchant ? history.all(merchant).map(r => [r.id, r.n]) : []);
    const score = (map, id) => map.get(id) ?? 0;
    const ids = [...active].sort((a, b) => score(own, b) - score(own, a) || score(overall, b) - score(overall, a));
    const shared = new Set(items.map(item => item.category_id));
    const suggested = own.size ? ids[0] : shared.size === 1 ? items[0].category_id : null;
    if (!active.includes(suggested) || own.size && !own.has(suggested)) return { suggested_category_id: null, category_ids: ids };
    return { suggested_category_id: suggested, category_ids: [suggested, ...ids.filter(id => id !== suggested)] };
  };
}

export function reviewGroups(db) {
  const { counts, items } = list(db, 'needs_review');
  const rank = categoryRanking(db);
  const groups = new Map();
  for (const item of items) {
    const batch = batchable(item);
    const key = batch ? item.source_type + '|' + item.merchant_key : 'item|' + item.id;
    if (!groups.has(key)) {
      groups.set(key, { key, merchant_key: item.merchant_key, source_type: item.source_type, account: item.account,
        total: 0, items: [] });
    }
    const group = groups.get(key);
    group.items.push(item);
    group.total += item.amount;
  }
  // The largest decisions first: most rows settled per tap, then most money.
  for (const group of groups.values()) Object.assign(group, rank(group.merchant_key, group.items));
  return { counts, groups: [...groups.values()].sort((a, b) => b.items.length - a.items.length || b.total - a.total) };
}

function validateFilter(words) {
  check(Array.isArray(words) && words.length <= 100 &&
    words.every(word => typeof word === 'string' && word.trim().length >= 2 && word.length <= 100),
    'invalid_filter');
  return words.map(word => word.trim());
}

export function mountStatements(app, db, dir, log) {
  const inbox = startInbox({ dir, ingest: bytes => ingest(db, bytes, 'inbox', {}, undefined, log) });
  const router = express.Router();
  app.use('/api/statements', router);
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.use(express.json({ limit: '12mb', inflate: false }));
  router.post('/import', express.raw({ limit: MAX_STATEMENT_BYTES, inflate: false }), async (req, res) => {
    res.json(await ingest(db, uploadBytes(req.body), 'upload', req.body, undefined, log));
  });
  router.get('/imports', (_req, res) => {
    const imports = db.prepare('SELECT * FROM statement_imports ORDER BY id DESC').all();
    res.json({ imports: imports.map(publicImport) });
  });
  router.post(['/imports/:id/unlock', '/imports/:id/period'], async (req, res) => {
    const record = db.prepare('SELECT * FROM statement_imports WHERE id=?').get(req.params.id);
    check(record, 'import_not_found', 404);
    if (req.path.endsWith('/unlock')) check(validatePassword(req.body?.password), 'invalid_password');
    const bytes = record.origin === 'inbox' ? await inbox.read(record.file_sha256) : uploadBytes(req.body);
    res.json(await ingest(db, bytes, record.origin, req.body, record, log));
  });
  router.get('/items', (req, res) => res.json(list(db, req.query.status)));
  router.get('/groups', (_req, res) => res.json(reviewGroups(db)));
  router.get('/items/:id', (req, res) => {
    const item = getItem(db, req.params.id);
    res.json({ item, candidates: candidates(db, item.tx_date, item.amount) });
  });
  router.patch('/items/:id', (req, res) => {
    const item = getItem(db, req.params.id);
    editable(item, req.body);
    const update = db.prepare(`UPDATE statement_items SET ${assignment} WHERE id=? AND version=?`);
    check(update.run(...selection(db, item, req.body), item.id, item.version).changes, 'stale_item', 409);
    res.json({ item: getItem(db, item.id) });
  });
  router.post('/items/:id/ignore', (req, res) => {
    atomic(db, () => {
      const item = getItem(db, req.params.id);
      editable(item, req.body);
      ignore(db, item, req.body.remember);
    });
    res.json({ ok: true });
  });
  router.post('/items/:id/restore', (req, res) => {
    res.json({ item: restore(db, req.params.id, req.body?.version) });
  });
  router.post('/commit', (req, res) => res.json(approve(db, req.body?.items, false)));
  router.post('/approve-ready', (req, res) => res.json(approve(db, req.body?.items, true)));

  router.get('/rules', (_req, res) => {
    res.json({ rules: db.prepare('SELECT * FROM merchant_rules ORDER BY merchant_key').all() });
  });
  router.put('/rules/:id', (req, res) => {
    const { action, category_id } = req.body || {};
    check(['assign_category', 'auto_ignore'].includes(action));
    const id = action === 'assign_category' ? active(db, category_id) : null;
    const result = db.prepare('UPDATE merchant_rules SET action=?,category_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?')
      .run(action, id, req.params.id);
    check(result.changes, 'rule_not_found', 404);
    res.json({ ok: true });
  });
  router.delete('/rules/:id', (req, res) => {
    check(db.prepare('DELETE FROM merchant_rules WHERE id=?').run(req.params.id).changes, 'rule_not_found', 404);
    res.json({ ok: true });
  });
  router.get('/exclusions', (_req, res) => res.json(exclusions(db)));
  router.put('/exclusions', (req, res) => {
    const { keywords, aliases, threshold } = { ...exclusions(db), ...req.body };
    check(Number.isSafeInteger(threshold) && threshold > 0, 'invalid_threshold');
    const config = { keywords: validateFilter(keywords), aliases: validateFilter(aliases), threshold };
    setSetting(db, 'statement_exclusions', JSON.stringify(config));
    res.json(config);
  });
  router.get('/inbox', (_req, res) => res.json(inbox.status()));
  // Never forward body-parser snippets, SQL errors or subprocess diagnostics to Express logs.
  router.use((err, _req, res, _next) => {
    res.locals.fault = err;
    const known = err instanceof RequestError;
    const status = known ? err.status : err.status === 413 ? 413 : err.status === 400 ? 400 : 422;
    const error = known ? err.message : err.message === 'inbox_unavailable' ? 'inbox_unavailable' : 'statement_error';
    const message = error === 'possible_duplicate' ? 'Ada kemungkinan duplikat. Buka Revised untuk memeriksa.' :
      status === 409 ? 'Data berubah atau ada duplikat. Periksa kembali.' :
      'Statement tidak dapat diproses. Periksa berkas dan pilihan Anda.';
    res.status(status).json({ error, message });
  });
  return inbox.stop;
}
