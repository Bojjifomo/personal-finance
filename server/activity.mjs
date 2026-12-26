import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Today's activity, kept so an error can be traced from what actually happened.
// The report is meant to be pasted outside the Mac, so nothing here may hold a
// merchant name, amount, account number, PIN, token or raw statement text.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_ROWS = 500;
const SLOW_MS = 800;
const CLIENT_EVENTS = { buka: 'info', layar: 'info', lambat: 'lambat', offline: 'gagal', error: 'error', promise: 'error', crash: 'error' };
const CLIENT_FIELDS = ['screen', 'message', 'path', 'bundle', 'device'];

const localDay = (ms) => {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};
const localTime = (ms) => new Date(ms).toTimeString().slice(0, 8);

/** Error text without quoted data, numbers, addresses or keys. Property names stay: they locate the bug. */
export function scrub(value, max = 200) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .replace(/\bhttps?:\/\/\S+/gi, 'URL')
    .replace(/\S+@\S+/g, 'EMAIL')
    .replace(/(?<!reading |setting )(?<![\p{L}\p{N}])(["'`“])(?:(?!\1|”).){1,400}(?:\1|”)/gu, '"…"')
    .replace(/\b(?:sk|pk|key|AIza)[-_*\w]{6,}/g, '#')
    .replace(/[\w-]{24,}/g, '#')
    .replace(/\d[\d.,]{3,}/g, '#')
    .slice(0, max).trim();
}

/** File, line and column only. Directory names can contain the account name. */
export function frames(stack, max = 5) {
  const all = [...String(stack ?? '').matchAll(/([\w.-]+\.(?:mjs|js|tsx?)):(\d+):(\d+)/g)].map((m) => m[0]);
  // On the server Saku's own files are .mjs. Library frames only add noise.
  const own = all.filter((frame) => frame.includes('.mjs:'));
  return (own.length ? own : all).slice(0, max);
}

const route = (url) => String(url).split('?')[0].replace(/\/\d+(?=\/|$)/g, '/:id').replace(/[^\w/:.-]/g, '').slice(0, 80);

const SECRET = /pin|pass|token|key|data|base64|text/i;
function kind(name, value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.length}]`;
  if (SECRET.test(name)) return 'ada';
  if (typeof value === 'number') return !Number.isFinite(value) ? 'NaN' : value === 0 ? '0' : (value < 0 ? '-' : '') + (Number.isInteger(value) ? 'bulat' : 'desimal');
  if (typeof value === 'string') return value ? `teks(${value.length})` : 'kosong';
  return typeof value === 'boolean' ? String(value) : typeof value;
}
/** What a failed request looked like, by field name and type. Never the values. */
export function bodyShape(body) {
  if (!body || typeof body !== 'object' || Buffer.isBuffer(body)) return '';
  const fields = (value) => Object.entries(value).filter(([k]) => /^\w{1,30}$/.test(k)).slice(0, 20)
    .map(([k, v]) => `${k}:${kind(k, v)}`).join(' ');
  const list = Object.values(body).find((v) => Array.isArray(v) && v[0] && typeof v[0] === 'object');
  return fields(body) + (list ? ` | baris pertama: ${fields(list[0])}` : '');
}

// Words that belong to the bank's layout. Every other word becomes "A".
const BANK_WORDS = new Set(`TRSF TRANSFER E BANKING DB CR BI FAST KIRIM FTSCY FTFVA WS WSID TGL TANGGAL QR QRIS EDC DEBIT KREDIT KARTU CARD BCA
TRANSAKSI TARIKAN SETORAN ATM TUNAI OTOMATIS BYR BAYAR VIA BIAYA ADM ADMIN BUNGA PAJAK SWITCHING KETERANGAN CABANG CBG JUMLAH SALDO MUTASI
AWAL AKHIR PERIODE HALAMAN REKENING TAHAPAN TOTAL TAGIHAN PEMBAYARAN CICILAN PEND PL RP IDR USD SGD REF MID TID TOPUP TOP UP GOPAY OVO SHOPEEPAY
FLAZZ LLG RTGS REVERSAL REFUND JATUH TEMPO CETAK BERSAMBUNG JANUARI FEBRUARI MARET APRIL MEI JUNI JULI AGUSTUS SEPTEMBER OKTOBER NOVEMBER DESEMBER
JAN FEB MAR APR MAY JUN JUL AGU AUG SEP OKT OCT NOV DES DEC`.split(/\s+/));

/** The layout of one line: "TRSF E-BANKING DB 9999/FTSCY/WS99999 A". */
export function shape(line) {
  return String(line).normalize('NFKC').toUpperCase()
    .replace(/\p{L}[\p{L}\p{M}]*/gu, (word) => (BANK_WORDS.has(word) ? word : 'A'))
    .replace(/\d{1,3}(?:([.,])\d{3})+(?!\d)/g, '9$1999')
    .replace(/\d+/g, (run) => (run.length > 6 ? '9+' : '9'.repeat(run.length)))
    .replace(/\s+/g, ' ')
    .replace(/A(?:[ .&'*/-]*A\b)+/g, 'A')
    .trim().slice(0, 120);
}
export function shapes(lines, max = 25) {
  const seen = new Map();
  for (const line of lines) {
    const key = shape(line);
    if (key) seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return [...seen].sort((a, b) => b[1] - a[1]).slice(0, max).map(([text, n]) => (n > 1 ? `${text} ×${n}` : text));
}

function diskCommit() {
  try {
    const git = path.join(ROOT, '.git');
    const head = fs.readFileSync(path.join(git, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref: ')) return head.slice(0, 7);
    const ref = head.slice(5);
    const loose = path.join(git, ref);
    if (fs.existsSync(loose)) return fs.readFileSync(loose, 'utf8').slice(0, 7);
    return fs.readFileSync(path.join(git, 'packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(' ' + ref))?.slice(0, 7) ?? '?';
  } catch {
    return '?';
  }
}
function diskBundle() {
  try {
    return fs.readFileSync(path.join(ROOT, 'dist/index.html'), 'utf8').match(/assets\/(index-[\w-]+\.js)/)?.[1] ?? '?';
  } catch {
    return '?';
  }
}

export function createActivity(db, { clock = Date.now, probes = {} } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, at INTEGER NOT NULL, last_at INTEGER NOT NULL,
    level TEXT NOT NULL, source TEXT NOT NULL, event TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}',
    ms INTEGER, count INTEGER NOT NULL DEFAULT 1)`);
  const commit = diskCommit();
  let closed = false;

  // The log exists for one day only.
  const purge = () => db.prepare('DELETE FROM activity_log WHERE day<>?').run(localDay(clock()));
  // Logging must never break the request it describes.
  const safely = (work) => {
    try {
      return closed ? undefined : work();
    } catch {
      return undefined;
    }
  };

  function record(source, event, detail = {}, { level = 'info', ms = null, count = 1 } = {}) {
    safely(() => {
      const now = clock();
      purge();
      const text = JSON.stringify(detail);
      const last = db.prepare('SELECT id,source,event,detail,level FROM activity_log ORDER BY id DESC LIMIT 1').get();
      if (last && source !== 'catatan' && last.source === source && last.event === event && last.detail === text && last.level === level) {
        db.prepare('UPDATE activity_log SET count=count+?,last_at=?,ms=MAX(COALESCE(ms,0),?) WHERE id=?').run(count, now, ms ?? 0, last.id);
        return;
      }
      db.prepare('INSERT INTO activity_log (day,at,last_at,level,source,event,detail,ms,count) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(localDay(now), now, now, level, source, event, text, ms, count);
      // Keep notes and errors longest when a busy day reaches the limit.
      const extra = db.prepare('SELECT COUNT(*) n FROM activity_log').get().n - MAX_ROWS;
      if (extra > 0) {
        db.prepare(`DELETE FROM activity_log WHERE id IN (SELECT id FROM activity_log
          ORDER BY source='catatan', level='error', level<>'info', id LIMIT ?)`).run(extra);
      }
    });
  }

  /** Records every write, and any read that failed or was slow. */
  function middleware(req, res, next) {
    const url = route(req.originalUrl);
    if (!url.startsWith('/api/') || /^\/api\/(?:activity|health)/.test(url)) return next();
    const started = performance.now();
    const json = res.json.bind(res);
    let reply;
    res.json = (body) => {
      if (res.statusCode >= 400) reply = body;
      return json(body);
    };
    res.once('close', () => {
      const ms = Math.round(performance.now() - started);
      const status = res.statusCode;
      const failed = status >= 400;
      const done = res.writableFinished;
      const quiet = req.method === 'GET' || url === '/api/categorize';
      if (done && quiet && !failed && ms < SLOW_MS) return;
      const fault = res.locals.fault;
      const detail = { status: done ? status : 'terputus' };
      if (failed) {
        const shown = [...new Set([reply?.error, reply?.message].filter(Boolean).map((t) => scrub(t)))].join(' / ');
        if (shown) detail.pesan = shown;
        const sent = bodyShape(req.body);
        if (sent) detail.kiriman = sent;
      }
      if (fault) {
        detail.sebab = scrub(`${fault.name}: ${fault.message}`);
        detail.lokasi = frames(fault.stack);
      }
      const level = status >= 500 ? 'error' : failed || !done ? 'gagal' : ms >= SLOW_MS ? 'lambat' : 'info';
      record('api', `${req.method} ${url}`, detail, { level, ms });
    });
    return next();
  }

  function fromClient(events) {
    if (!Array.isArray(events)) return;
    for (const item of events.slice(0, 50)) {
      const level = Object.hasOwn(CLIENT_EVENTS, item?.event) && CLIENT_EVENTS[item.event];
      if (!level) continue;
      const detail = {};
      for (const field of CLIENT_FIELDS) {
        if (item[field]) detail[field] = field === 'bundle' ? String(item[field]).replace(/[^\w.-]/g, '').slice(0, 60)
          : field === 'path' ? route(item[field]) : scrub(item[field]);
      }
      // Clock time on the phone, for events that waited for a connection.
      if (/^\d\d:\d\d:\d\d$/.test(item.at)) detail.jam = item.at;
      const lines = frames(item.stack);
      if (lines.length) detail.lokasi = lines;
      const number = (v, max) => (Number.isFinite(v) && v > 0 ? Math.min(max, Math.round(v)) : null);
      record('app', item.event, detail, { level, ms: number(item.ms, 600_000), count: number(item.count, 10_000) ?? 1 });
    }
  }

  function summary() {
    purge();
    const row = db.prepare(`SELECT COALESCE(SUM(count),0) total, COALESCE(SUM(CASE WHEN level='error' THEN count END),0) errors,
      COALESCE(SUM(CASE WHEN level='gagal' THEN count END),0) failed, COALESCE(SUM(source='catatan'),0) notes FROM activity_log`).get();
    return { day: localDay(clock()), version: commit, ...row };
  }

  /** Counts and data checks only, so real data can be judged without being seen. */
  function condition() {
    const one = (sql) => {
      try {
        return db.prepare(sql).get().n;
      } catch (err) {
        return 'gagal: ' + scrub(err.message, 80);
      }
    };
    const tally = (sql) => db.prepare(sql).all().map((r) => `${r.k} ${r.n}`).join(', ') || 'kosong';
    const month = localDay(clock()).slice(0, 7);
    const lines = [
      `Transaksi: ${one('SELECT COUNT(*) n FROM transactions')} total, ${one(`SELECT COUNT(*) n FROM transactions WHERE date LIKE '${month}%'`)} bulan ini`,
      `Pos aktif: ${one('SELECT COUNT(*) n FROM categories WHERE is_archived=0')}, aturan merchant: ${one('SELECT COUNT(*) n FROM merchant_rules')}`,
      `Baris statement: ${tally('SELECT status k,COUNT(*) n FROM statement_items GROUP BY status')}`,
      `Impor: ${tally("SELECT COALESCE(source_type,'?')||'/'||status||COALESCE('/'||error_code,'') k,COUNT(*) n FROM statement_imports GROUP BY 1")}`,
    ];
    const reasons = new Map();
    const waiting = db.prepare("SELECT reasons,raw_desc FROM statement_items WHERE status='needs_review'").all();
    for (const row of waiting) for (const code of JSON.parse(row.reasons)) reasons.set(code, (reasons.get(code) ?? 0) + 1);
    if (reasons.size) lines.push('Alasan di Revised: ' + [...reasons].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', '));
    const checks = {
      'pos sudah diarsipkan (bulan ini)': `SELECT COUNT(*) n FROM transactions t JOIN categories c ON c.id=t.category_id WHERE c.is_archived=1 AND t.date LIKE '${month}%'`,
      'pos tidak ada': 'SELECT COUNT(*) n FROM transactions WHERE category_id NOT IN (SELECT id FROM categories)',
      'tanggal tidak valid': 'SELECT COUNT(*) n FROM transactions WHERE date(date) IS NOT date',
      'tanggal di masa depan': `SELECT COUNT(*) n FROM transactions WHERE date>'${localDay(clock())}'`,
      'nominal pos kedua melebihi total': 'SELECT COUNT(*) n FROM transactions WHERE secondary_amount>amount',
      'kemungkinan tercatat dua kali (bulan ini)': `SELECT COALESCE(SUM(c-1),0) n FROM (SELECT COUNT(*) c FROM transactions
        WHERE date LIKE '${month}%' GROUP BY date,amount,LOWER(description) HAVING c>1)`,
    };
    const odd = Object.entries(checks).map(([name, sql]) => [name, one(sql)]).filter(([, n]) => n);
    lines.push('Data janggal: ' + (odd.length ? odd.map(([name, n]) => `${name} ${n}`).join(', ') : 'tidak ada'));
    const speed = Object.entries(probes).map(([name, run]) => {
      const started = performance.now();
      try {
        run();
        return `${name} ${Math.round(performance.now() - started)} ms`;
      } catch (err) {
        return `${name} GAGAL ${scrub(err.message)} @ ${frames(err.stack, 3).join(' < ')}`;
      }
    });
    if (speed.length) lines.push('Kecepatan: ' + speed.join(', '));
    return { lines, waiting: shapes(waiting.map((r) => r.raw_desc), 15) };
  }

  function report({ live = true } = {}) {
    const totals = summary();
    // Phone events arrive in batches, so order everything by when it happened.
    const rows = db.prepare('SELECT * FROM activity_log ORDER BY id').all().map((r) => {
      const { jam, ...detail } = JSON.parse(r.detail);
      return { ...r, detail, time: jam ?? localTime(r.at) };
    }).sort((a, b) => a.time.localeCompare(b.time) || a.id - b.id);
    const text = (r) => {
      const { lokasi, bentuk, ...rest } = r.detail;
      const facts = Object.entries(rest).filter(([, v]) => v !== null && v !== '').map(([k, v]) => `${k}=${v}`);
      return `${r.time} [${r.level}] ${r.source} ${r.event}${r.count > 1 ? ` ×${r.count} s/d ${localTime(r.last_at)}` : ''}` +
        `${r.ms ? ` ${r.ms}ms` : ''}${facts.length ? ' · ' + facts.join(' · ') : ''}` +
        `${lokasi ? `\n    di ${lokasi.join(' < ')}` : ''}${bentuk ? `\n    ${bentuk.join('\n    ')}` : ''}`;
    };
    const out = [`# Backlog Saku ${totals.day}`, ''];
    const now = diskCommit();
    const bundle = diskBundle();
    const opened = rows.filter((r) => r.event === 'buka');
    out.push(`Server: ${live ? commit : now} · Node ${process.version} · ${process.platform}`);
    if (live && now !== commit) out.push(`PERHATIAN: kode di Mac sudah ${now}, server belum direstart.`);
    out.push(`App: ${bundle}`);
    for (const device of new Set(opened.map((r) => `${r.detail.device ?? '?'} · ${r.detail.bundle ?? '?'}`))) {
      out.push(`Dibuka dari: ${device}${device.endsWith(bundle) ? '' : ' · PERHATIAN: versi lama, tutup lalu buka lagi app-nya'}`);
    }
    const section = (title, list) => { if (list.length) out.push('', `## ${title}`, ...list); };
    section('Catatan', rows.filter((r) => r.source === 'catatan').map((r) => `${localTime(r.at)} (${r.detail.screen || '?'}) ${r.detail.teks}`));
    section('Error dan kegagalan', rows.filter((r) => ['error', 'gagal', 'lambat'].includes(r.level)).slice(-40).map(text));
    const { lines, waiting } = condition();
    section('Kondisi data', lines);
    section('Pola teks di Revised (A = kata, 9 = angka)', waiting);
    section('Kegiatan terakhir', rows.filter((r) => r.source !== 'catatan').slice(-60).map(text));
    return out.join('\n') + '\n';
  }

  /** Mount after the PIN check. */
  function mount(app) {
    app.post('/api/activity', (req, res) => {
      fromClient(req.body?.events);
      res.json({ ok: true });
    });
    // The app compares this with its own file and reloads after an update.
    app.get('/api/activity/version', (_req, res) => res.json({ server: commit, app: diskBundle() }));
    app.post('/api/activity/note', (req, res) => {
      const teks = String(req.body?.text ?? '').trim().slice(0, 1000);
      if (!teks) return res.status(400).json({ error: 'Tulis dulu masalahnya.' });
      record('catatan', 'catatan', { screen: scrub(req.body.screen, 30), teks });
      return res.status(201).json(summary());
    });
    app.get('/api/activity', (_req, res) => {
      res.set('Cache-Control', 'no-store');
      res.json({ ...summary(), report: report() });
    });
  }

  safely(purge);
  const timer = setInterval(() => safely(purge), 10 * 60 * 1000);
  timer.unref();
  function close() {
    closed = true;
    clearInterval(timer);
  }
  return { record, middleware, mount, report, summary, close };
}
