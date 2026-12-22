import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile, rename, truncate, link, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter, once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Writable, PassThrough } from 'node:stream';
import { startInbox } from '../server/inbox.mjs';
import { extractStatement, validatePassword, MAX_STATEMENT_BYTES } from '../server/statement-extractor.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function eventually(condition) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await wait(15);
  }
  assert.fail('Timed out waiting for inbox reconciliation');
}

async function setup(t) {
  const base = await mkdtemp(path.join(tmpdir(), 'saku-inbox-'));
  const dir = path.join(base, 'incoming');
  await mkdir(dir);
  const watchers = [];
  t.after(async () => {
    for (const watcher of watchers) await watcher.stop();
    await rm(base, { recursive: true, force: true });
  });
  return {
    base, dir,
    start(ingest, options = {}) {
      const watcher = startInbox({ dir, ingest, settleMs: 35, intervalMs: 50, ...options });
      watchers.push(watcher);
      return watcher;
    },
  };
}

test('Inbox stays disabled when unset, relative, traversing or symlinked', async (t) => {
  const { base, dir, start } = await setup(t);
  const alias = path.join(base, 'alias');
  await symlink(dir, alias);
  for (const candidate of [undefined, 'relative', dir + '/../incoming', alias]) {
    const inbox = start(assert.fail, { dir: candidate });
    assert.equal(inbox.status().enabled, false);
    await assert.rejects(inbox.read('../file'), /inbox_unavailable/);
    await inbox.stop();
    await inbox.stop();
  }
});

test('Inbox skips hidden, partial, symlinked, linked, oversized and nested files', async (t) => {
  const { dir, base, start } = await setup(t);
  const external = path.join(base, 'outside.csv');
  await writeFile(external, 'outside');
  await symlink(external, path.join(dir, 'alias.csv'));
  await link(external, path.join(dir, 'hardlink.csv'));
  await mkdir(path.join(dir, 'child'));
  for (const name of ['.hidden.csv', 'unstable.pdf.part', 'child/nested.csv', 'text.txt', 'huge.pdf']) {
    await writeFile(path.join(dir, name), 'skipped');
  }
  await truncate(path.join(dir, 'huge.pdf'), MAX_STATEMENT_BYTES + 1);
  const seen = [];
  const inbox = start((bytes) => seen.push(bytes.toString()));
  await writeFile(path.join(dir, 'ok.CSV'), 'accepted');
  await eventually(() => seen.length > 0);
  await wait(100);
  assert.deepEqual(seen, ['accepted']);
  await assert.rejects(inbox.read(hash('outside')), /inbox_unavailable/);
  await rename(dir, path.join(base, 'old'));
  await symlink(base, dir);
  await assert.rejects(inbox.read(hash('outside')), /inbox_unavailable/);
  await eventually(() => inbox.status().error === 'inbox_unavailable');
});

test('Changing files settle, duplicate hashes are skipped and retry checks exact bytes', async (t) => {
  const { dir, start } = await setup(t);
  const file = path.join(dir, 'a.pdf');
  await writeFile(file, 'partial');
  const seen = [];
  const inbox = start((bytes) => seen.push(bytes.toString()), { settleMs: 90 });
  await wait(25);
  await writeFile(file, 'complete');
  await eventually(() => seen.length > 0);
  await writeFile(path.join(dir, 'b.pdf'), 'complete');
  await writeFile(file, 'complete');
  await wait(220);
  assert.deepEqual(seen, ['complete']);
  await inbox.stop();
  assert.equal(inbox.status().enabled, false);
  await assert.rejects(inbox.read(hash('complete')), /inbox_unavailable/);
  const next = start(() => {});
  assert.equal((await next.read(hash('complete'))).toString(), 'complete');
  await writeFile(file, 'changed');
  await writeFile(path.join(dir, 'b.pdf'), 'changed');
  await assert.rejects(next.read(hash('complete')), /inbox_unavailable/);
});

test('stop drains an in-flight callback exactly once and prevents subsequent imports', async (t) => {
  const { dir, start } = await setup(t);
  const pending = Promise.withResolvers();
  let calls = 0;
  const inbox = start(async () => {
    calls++;
    await pending.promise;
  });
  await writeFile(path.join(dir, 'first.pdf'), 'first');
  await eventually(() => calls > 0);
  const stopping = Promise.all([inbox.stop(), inbox.stop()]);
  await writeFile(path.join(dir, 'second.pdf'), 'second');
  const drained = await Promise.race([stopping.then(() => true), wait(80, false)]);
  pending.resolve();
  await stopping;
  assert.equal(drained, false);
  assert.equal(calls, 1);
});

test('An active watcher alone does not pin a Node process', async (t) => {
  const { dir } = await setup(t);
  await writeFile(path.join(dir, 'pending.pdf'), 'pending');
  const script = `
    import {startInbox} from ${JSON.stringify(new URL('../server/inbox.mjs', import.meta.url).href)};
    startInbox({dir:process.argv[1], ingest:()=>{}, settleMs:60000});
  `;
  const child = childProcess.spawnSync(process.execPath, ['--input-type=module', '-e', script, dir], {
    timeout: 3000, stdio: 'ignore',
  });
  assert.equal(child.status, 0);
});

test('Password limits allow short, custom and Unicode printable passwords only', async () => {
  for (const value of ['1', '123456', '01012003', ' custom pass! ', 'Ü'.repeat(64), '🔑'.repeat(64)]) {
    assert.equal(validatePassword(value), true);
  }
  for (const value of [null, false, 1, {}, '', '   ', 'x\0', '\n', 'a\r', 'A\t', '\u007F', '\u2028', 'a'.repeat(65)]) {
    assert.equal(validatePassword(value), false);
    await assert.rejects(extractStatement(Buffer.from('%PDF-1.7'), value), /invalid_password/);
  }
  assert.equal(await extractStatement(Buffer.from('\uFEFFsample\fpage')), 'sample\fpage');
  await assert.rejects(extractStatement(Buffer.alloc(MAX_STATEMENT_BYTES + 1)), /file_too_large/);
  await assert.rejects(extractStatement(Buffer.alloc(10)), /invalid_statement/);
});

// Simulate the PDFKit/pypdf pipe. No external executables or real bank files.
function mockHelper(t, file, pw, text) {
  const seen = [];
  const spawnMock = t.mock.method(childProcess, 'spawn', (command, args, options) => {
    const child = new EventEmitter();
    const parts = [];
    child.stdout = new PassThrough();
    child.stdin = new Writable({
      write(data, encoding, done) { parts.push(data); done(); },
      final(done) {
        const input = Buffer.concat(parts);
        seen.push({ command, args, options, input });
        const ok = input.equals(Buffer.concat([Buffer.from(pw + '\n'), file]));
        child.stdout.end(ok ? text : 'private PDF parser diagnostic');
        done();
        setImmediate(() => child.emit('close', ok ? 0 : 10));
      },
    });
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { spawnMock.mock.restore(); syncBuiltinESMExports(); });

  return seen;
}

test('Locked PDF retry uses private stdin and never echoes helper errors', async (t) => {
  const { dir, start } = await setup(t);
  const file = Buffer.from('%PDF-1.7\n/Encrypt 1 0 R');
  const pw = ' 6 digit 123456! ';
  const seen = mockHelper(t, file, pw, 'unlocked');
  let card;
  const inbox = start(async (data) => {
    try {
      await extractStatement(data);
    } catch (e) {
      card = { hash: hash(data), status: e.message };
    }
  });
  await writeFile(path.join(dir, 'locked.pdf'), file);
  await eventually(() => card);
  assert.deepEqual(card, { hash: hash(file), status: 'needs_password' });
  const bytes = await inbox.read(card.hash);
  await assert.rejects(extractStatement(bytes, 'wrong'), { message: 'needs_password' });
  assert.equal(await extractStatement(bytes, pw), 'unlocked');
  for (const { command, args, options } of seen) {
    const invocation = JSON.stringify([command, args, options]);
    assert.equal(invocation.includes(pw), false);
    assert.equal(invocation.includes('wrong'), false);
    assert.deepEqual(options.stdio, ['pipe', 'pipe', 'ignore']);
  }
});

test('createApp stages an inbox PDF only after unlock and shuts down cleanly', async (t) => {
  const { createApp } = await import('../server/index.mjs');
  const { dir } = await setup(t);
  const file = Buffer.from('%PDF-1.7\n/Encrypt 2 0 R');
  const pw = 'short custom!';
  const text = await readFile(new URL('./fixtures/bca-cc-pdf.txt', import.meta.url), 'utf8');
  mockHelper(t, file, pw, text);
  await writeFile(path.join(dir, 'sample.pdf'), file);
  const { app, db, stop } = createApp({ dbPath: ':memory:', inboxDir: dir });
  const server = app.listen(0, '127.0.0.1');
  try {
    const getImport = () => db.prepare('SELECT * FROM statement_imports').get();
    await eventually(() => getImport()?.status === 'needs_password');
    const card = getImport();
    assert.equal(card.origin, 'inbox');
    assert.equal(card.file_sha256, hash(file));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM statement_items').get().n, 0);

    const url = 'http://127.0.0.1:' + server.address().port + '/api/statements/imports/' + card.id + '/unlock';
    async function unlock(password) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const result = await response.text();
      assert.equal(result.includes(password), false);
      assert.equal(result.includes('private PDF parser diagnostic'), false);
      return response.ok;
    }
    await unlock('incorrect!');
    assert.equal(getImport().status, 'needs_password');
    assert.equal(await unlock(pw), true);
    assert.equal(getImport().status, 'staged');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM statement_imports').get().n, 1);
    assert.ok(db.prepare('SELECT COUNT(*) AS n FROM statement_items').get().n > 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM transactions').get().n, 0);
    for (const table of ['statement_imports', 'statement_items', 'settings']) {
      const data = JSON.stringify(db.prepare('SELECT * FROM ' + table).all());
      assert.equal(data.includes(pw), false);
      assert.equal(data.includes('incorrect!'), false);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await stop();
    await stop();
    db.close();
  }
});

test('SIGINT and SIGTERM close the live server with an active watcher', async (t) => {
  const { dir } = await setup(t);
  const entry = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
  await writeFile(path.join(dir, 'pending.csv'), 'pending');
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const child = childProcess.spawn(process.execPath, [entry], {
      env: { PORT: '0', HOST: '127.0.0.1', SAKU_INBOX_DIR: dir, SAKU_DB_PATH: ':memory:' },
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
      killSignal: 'SIGKILL',
    });
    // The startup log is emitted only inside the listen callback.
    child.stdout.once('data', () => child.kill(signal));
    assert.deepEqual(await once(child, 'exit'), [0, null]);
  }
});
