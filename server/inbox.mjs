import { constants, lstatSync, realpathSync, watch } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { MAX_STATEMENT_BYTES } from './statement-extractor.mjs';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const stamp = (s) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':');
const eligible = (s) => s.isFile() && s.nlink === 1 && s.size > 0 && s.size <= MAX_STATEMENT_BYTES;
const unavailable = () => new Error('inbox_unavailable');

// Pin the directory identity. Never accept a filename or path from an HTTP request.
function bindDirectory(dir) {
  if (!path.isAbsolute(dir) || dir.split(path.sep).includes('..')) throw unavailable();
  const root = realpathSync(dir);
  const initial = lstatSync(path.resolve(dir));
  if (!initial.isDirectory() || root === path.parse(root).root) throw unavailable();

  async function checkRoot() {
    const now = await lstat(root);
    if (!now.isDirectory() || now.dev !== initial.dev || now.ino !== initial.ino ||
        await realpath(root) !== root) throw unavailable();
  }

  async function* files() {
    await checkRoot();
    for (const name of await readdir(root)) {
      if (name.startsWith('.') || !/\.(pdf|csv)$/i.test(name)) continue;
      const file = path.join(root, name);
      if (path.dirname(file) !== root) continue;
      const info = await lstat(file).catch(() => null);
      if (info && eligible(info)) yield { file, signature: stamp(info) };
    }
  }

  async function load({ file, signature }) {
    await checkRoot();
    const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await fd.stat();
      if (!eligible(info) || stamp(info) !== signature) throw unavailable();
      await checkRoot();
      const data = Buffer.alloc(info.size);
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await fd.read(data, offset, data.length - offset, offset);
        if (!bytesRead) throw unavailable();
        offset += bytesRead;
      }
      if (stamp(await fd.stat()) !== signature || stamp(await lstat(file)) !== signature) {
        throw unavailable();
      }
      return data;
    } finally {
      await fd.close();
    }
  }
  return { root, files, load };
}

export function startInbox({ dir, ingest, settleMs = 1200, intervalMs = 30_000 } = {}) {
  let folder, watcher, timer, settleTimer, running, error = null;
  let stopped = false;
  const observed = new Map();
  const handled = new Set();

  // Explicit unlock/period retries must resolve exactly the original bytes, even
  // after a rename or process restart. The persisted file hash lives in SQLite.
  async function read(hash) {
    if (stopped || !folder || !/^[a-f0-9]{64}$/.test(hash)) throw unavailable();
    try {
      for await (const item of folder.files()) {
        const data = await folder.load(item).catch(() => null);
        if (data && sha(data) === hash) return data;
      }
    } catch { /* Hide filesystem details. */ }
    throw unavailable();
  }

  function schedule() {
    if (stopped || settleTimer) return;
    settleTimer = setTimeout(() => {
      settleTimer = undefined;
      reconcile();
    }, settleMs);
    settleTimer.unref();
  }

  async function scan() {
    const live = new Set();
    let failure = null;
    for await (const item of folder.files()) {
      if (stopped) return;
      live.add(item.file);
      const previous = observed.get(item.file);
      if (previous?.signature !== item.signature) {
        observed.set(item.file, { signature: item.signature, since: Date.now() });
        schedule();
        continue;
      }
      if (previous.done) continue;
      if (Date.now() - previous.since < settleMs) {
        schedule();
        continue;
      }
      try {
        const data = await folder.load(item);
        if (stopped) return;
        const hash = sha(data);
        if (!handled.has(hash)) {
          await ingest(data);
          handled.add(hash);
        }
        previous.done = true;
      } catch {
        // A racing writer or transient database failure can retry at the next poll.
        failure = 'inbox_read_failed';
      }
    }
    for (const file of observed.keys()) if (!live.has(file)) observed.delete(file);
    error = failure;
  }

  function reconcile() {
    if (stopped || !folder) return;
    if (running) {
      schedule();
      return running;
    }
    running = scan()
      .catch(() => { error = 'inbox_unavailable'; })
      .finally(() => { running = undefined; });
    return running;
  }

  async function stop() {
    if (!stopped) {
      stopped = true;
      clearInterval(timer);
      clearTimeout(settleTimer);
      watcher?.close();
    }
    await running;
  }

  if (dir) {
    try {
      folder = bindDirectory(dir);
      // Polling remains active when filesystem notifications are unavailable.
      timer = setInterval(reconcile, intervalMs);
      timer.unref();
      reconcile();
      watcher = watch(folder.root, { persistent: false }, reconcile);
      watcher.on('error', () => watcher.close());
    } catch {
      error = 'inbox_unavailable';
    }
  }
  return {
    read, stop,
    status: () => ({ enabled: !!folder && !stopped, error }),
  };
}
