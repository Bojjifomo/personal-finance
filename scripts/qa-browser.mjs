// Run after npm run build, with Playwright installed as developer tooling.
// The browser and app use a disposable origin, a synthetic CSV and an in-memory DB.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createApp } from '../server/index.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
assert.ok(existsSync(new URL('../dist/index.html', import.meta.url)), 'Run npm run build first');

process.env.APP_PIN = '1749';
process.env.AI_PROVIDER = 'local';
process.env.SAKU_INBOX_DIR = '';

// Evaluate inside Chromium. Use rendered control bounds and WCAG sRGB luminance.
// Saku uses solid backgrounds and light gradients. Check every gradient stop.
function inspectScreen(viewport) {
  const mobile = viewport.width === 390;
  const issues = new Set();
  let targets = 0;
  let textChecks = 0;
  const visible = el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const describe = el => el.localName + (el.classList.length ? '.' + el.classList[0] : '');
  if (document.documentElement.clientWidth !== viewport.width || innerHeight !== viewport.height) {
    issues.add('Unexpected viewport ' + innerWidth + '×' + innerHeight);
  }
  const overflow = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - viewport.width;
  if (overflow > 0) issues.add('Horizontal overflow ' + overflow + 'px');
  for (const el of document.querySelectorAll('a[href],button,input,textarea,select,summary,[role=button]')) {
    if (!visible(el) || el.disabled) continue;
    const target = el.matches('input[type=checkbox],input[type=radio]') ? el.closest('label') || el : el;
    const { width, height } = target.getBoundingClientRect();
    if (mobile && (width < 44 || height < 44)) {
      issues.add(describe(target) + ' target ' + width + '×' + height);
    }
    targets++;
  }

  const rgba = color => color.match(/[\d.]+/g).map(Number);
  const over = ([r,g,b,a=1], bg) => [r,g,b].map((v,i) => v*a + bg[i]*(1-a));
  const luminance = rgb => rgb.reduce((sum, v, i) => {
    const c = v / 255;
    const linear = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    return sum + linear * [0.2126,0.7152,0.0722][i];
  }, 0);
  const backgrounds = new Map();
  function surfaces(el) {
    if (!el) return [[255,255,255]];
    if (backgrounds.has(el)) return backgrounds.get(el);
    const style = getComputedStyle(el);
    const stops = style.backgroundImage.match(/rgba?\([^)]+\)/g);
    const colors = surfaces(el.parentElement).flatMap(parent => {
      const base = over(rgba(style.backgroundColor), parent);
      return stops ? stops.map(stop => over(rgba(stop), base)) : [base];
    });
    backgrounds.set(el, colors);
    return colors;
  }
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el) || el.closest(':disabled')) continue;
    const placeholder = el.matches(':placeholder-shown');
    if (!(placeholder || el.matches('select') || el.matches('input') && el.value ||
        [...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim()))) continue;
    if (el.matches('input[type=checkbox],input[type=radio],input[type=file],option')) continue;
    const style = getComputedStyle(el, placeholder ? '::placeholder' : null);
    const size = parseFloat(style.fontSize);
    // SVG text is painted with fill, not color.
    const ink = el.namespaceURI === 'http://www.w3.org/2000/svg' ? style.fill : style.color;
    const threshold = size >= 24 || (size >= 56/3 && +style.fontWeight >= 700) ? 3 : 4.5;
    for (const bg of surfaces(el)) {
      const fg = luminance(over(rgba(ink), bg));
      const base = luminance(bg);
      const contrast = (Math.max(fg,base)+0.05)/(Math.min(fg,base)+0.05);
      if (contrast < threshold) {
        issues.add(describe(el) + ' ' + ink + ' contrast ' + contrast.toFixed(2) + ' < ' + threshold);
      }
    }
    if (ink !== style.color && el.getScreenCTM) {
      const drawn = size * el.getScreenCTM().a;
      if (drawn < 10) issues.add(describe(el) + ' SVG text drawn at ' + drawn.toFixed(1) + 'px');
    }
    textChecks++;
  }
  return { targets, textChecks, issues: [...issues] };
}

async function scenario(browser, width, height) {
  const mobile = width === 390;
  const context = await browser.newContext({
    viewport: { width, height }, isMobile: mobile, hasTouch: mobile,
    locale: 'id-ID', reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'],
  });
  const { app, db, stop } = createApp({ dbPath: ':memory:', inboxDir: '' });
  const server = app.listen(0, '127.0.0.1');
  const issues = new Set();
  let external = 0;
  let errors = 0;
  let screens = 0;
  try {
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    // Block and count attempted egress without logging URLs, console text or request data.
    await context.route('**/*', route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      return route.abort();
    });
    await context.routeWebSocket('**/*', socket => { external++; return socket.close(); });
    context.on('request', request => { if (new URL(request.url()).origin !== origin) external++; });
    // Chromium logs the one deliberate 409 as a console error. Nothing else is excused.
    let conflictExpected = false;
    context.on('console', message => {
      if (message.type() !== 'error') return;
      if (conflictExpected && /status of 409/.test(message.text())) conflictExpected = false;
      else errors++;
    });
    // One deliberate page error proves that the backlog catches it.
    let faultExpected = false;
    context.on('weberror', () => { if (faultExpected) faultExpected = false; else errors++; });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const inspect = async name => {
      // Let state and CSS transitions settle before measuring target bounds.
      await page.evaluate(() => Promise.all(document.getAnimations()
        .filter(a => Number.isFinite(a.effect.getTiming().iterations))
        .map(a => a.finished.catch(() => {}))));
      const result = await page.evaluate(inspectScreen, { width, height });
      assert.ok(result.targets && result.textChecks, name + ' contained no measurable controls or text');
      for (const problem of result.issues) issues.add(name + ' / ' + problem);
      screens++;
      if (process.env.QA_SHOTS) {
        await page.screenshot({ fullPage: true, path: `${process.env.QA_SHOTS}/${width}-${name.replaceAll(' ', '-')}.png` });
      }
    };
    const nav = page.locator(mobile ? '.mobile-tabbar' : '.desktop-rail');
    const button = (scope, name) => scope.getByRole('button', { name, exact: true });
    const home = () => button(nav, 'Ringkasan').click();
    const openStatements = () => mobile ? page.locator('.statement-pill').click()
      : nav.getByRole('button', { name: /Statement BCA/ }).click();
    const count = n => page.locator(mobile ? '.statement-pill .statement-count' : '.desktop-rail .statement-count')
      .filter({ hasText: new RegExp('^' + n + '$') }).waitFor();
    const merchant = page.locator('.review-item, .review-group').filter({ hasText: /Lumina Senja/i });
    const upload = (day, amount, replay) => uploadRows([[day, 'QRIS 1234567890 LUMINA SENJA', amount]], replay);
    const uploadRows = async (rows, replay = false) => {
      const now = new Date();
      const period = String(now.getMonth() + 1).padStart(2, '0') + '/' + now.getFullYear();
      const csv = [
        'Tanggal,Keterangan,Cabang,Jumlah,,Saldo',
        ...rows.map(([day, text, amount]) => day + '/' + period + ',' + text + ',0000,' + amount + ',DB,500000'),
      ].join('\r\n');
      const response = page.waitForResponse(r => r.url() === origin + '/api/statements/import');
      const chooser = page.waitForEvent('filechooser');
      await button(page, 'Pilih berkas').click();
      await (await chooser).setFiles({
        name: 'synthetic.csv', mimeType: 'text/csv', buffer: Buffer.from(csv),
      });
      const result = await response;
      assert.equal(result.status(), 200, 'Statement upload failed');
      const data = await result.json();
      assert.equal(data.import.status, 'staged');
      assert.equal(data.duplicate, replay);
    };
    await page.goto(origin);
    await page.locator('.keypad').waitFor();
    await inspect('PIN');
    for (const digit of process.env.APP_PIN) await button(page, digit).click();
    await button(page, 'Buka').click();
    await page.locator('.hero-amount').waitFor();
    if (mobile) {
      assert.equal(await nav.locator('button').count(), 5);
      assert.equal(await nav.locator('.tab-fab').count(), 1);
    }
    await inspect('Overview');
    await openStatements();
    await page.locator('input[type=file]').waitFor({ state: 'attached' });
    await inspect('Upload');
    // A file without any year is the only case that still asks for the month.
    const unclear = page.waitForEvent('filechooser');
    await button(page, 'Pilih berkas').click();
    await (await unclear).setFiles({ name: 'unclear.csv', mimeType: 'text/csv',
      buffer: Buffer.from('Tanggal,Keterangan,Jumlah,DB/CR,Saldo\n02/11,QRIS ANGKASA,5000,DB,0') });
    const month = page.getByLabel('Bulan statement');
    assert.equal(await page.locator('.toast').count(), 0, 'The question is asked once, beside its field');
    await month.waitFor();
    const spill = await month.evaluate((el) => el.getBoundingClientRect().right - el.closest('.dual-split-box').getBoundingClientRect().right);
    assert.ok(spill <= 0, 'The month field must stay inside its card');
    await inspect('Unclear period');
    await month.fill('2026-11');
    await button(page, 'Buka & proses').click();
    await month.waitFor({ state: 'detached' });
    assert.equal(db.prepare("SELECT count(*) n FROM statement_items WHERE tx_date='2026-11-02'").get().n, 1);
    db.exec('DELETE FROM statement_items');
    db.exec('DELETE FROM statement_imports');
    await upload('02', 185000);
    await merchant.waitFor();
    await count(1);
    assert.equal(db.prepare('SELECT count(*) n FROM transactions').get().n, 0);
    await home();
    await page.locator('.statement-pending').filter({ hasText: '1 perlu diperiksa' }).click();
    const review = page.locator('.review-group');
    await button(review, 'Pos lain & opsi').click();
    await button(review, 'Keterangan asli').click();
    await merchant.locator('.statement-raw').filter({ hasText: 'QRIS' }).waitFor();
    await inspect('Raw detail');
    await button(review, 'Tutup keterangan').click();
    await button(review, 'Food').click();
    await review.getByLabel('Pos kedua', { exact: true }).selectOption({ label: 'Shopping' });
    await review.getByLabel('Nominal pos kedua').fill('35000');
    await review.getByLabel('Impulsif', { exact: true }).check();
    await review.getByLabel('Ingat merchant ini').check();
    await inspect('Revised');
    await button(review, 'Setujui').click();
    await page.getByText('1/1 selesai').waitFor();
    assert.equal(db.prepare('SELECT count(*) n FROM transactions').get().n, 0, 'A draft must not record anything');
    await button(page, 'Catat 1 transaksi').click();
    await page.getByText('Tidak ada transaksi di bagian ini.').waitFor();
    const tx = db.prepare(`
      SELECT c.name AS primaryName, s.name AS secondaryName, t.amount, t.secondary_amount, t.is_impulsive
      FROM transactions t JOIN categories c ON t.category_id=c.id JOIN categories s ON t.secondary_category_id=s.id
    `).get();
    assert.deepEqual({ ...tx }, {
      primaryName: 'Food', secondaryName: 'Shopping', amount: 185000, secondary_amount: 35000, is_impulsive: 1,
    });
    assert.equal(db.prepare("SELECT count(*) n FROM merchant_rules WHERE action='assign_category'").get().n, 1);
    await home();
    await page.locator('.hero-amount').filter({ hasText: '185.000' }).waitFor();
    await inspect('Committed overview');
    await button(nav, 'Catat').click();
    await page.locator('.tx-row').filter({ hasText: /Lumina Senja/i }).waitFor();
    await inspect('Ledger');

    await openStatements();
    await upload('12', 191000);
    await page.getByRole('button', { name: /Siap\s*\(1\)/ }).click();
    await merchant.waitFor();
    await merchant.getByText('Food', { exact: true }).waitFor();
    await merchant.getByText('100% yakin').waitFor();
    await inspect('Auto ready');
    await page.getByRole('button', { name: /Setujui semua/i }).click();
    await merchant.waitFor({ state: 'hidden' });
    await upload('02', 185000, true);
    assert.equal(db.prepare('SELECT count(*) n FROM statement_items').get().n, 2);
    assert.equal(db.prepare('SELECT count(*) n FROM transactions').get().n, 2);
    await home();
    await page.locator('.hero-amount').filter({ hasText: '376.000' }).waitFor();
    await inspect('Re-upload');

    // Batch review: one merchant three times, a wallet top-up and one more row.
    const saved = () => db.prepare('SELECT count(*) n FROM transactions').get().n;
    const press = (key) => page.keyboard.press(key);
    await openStatements();
    await uploadRows([
      ['03', 'QRIS 1234567890 LEMBAYUNG BIRU', 25000], ['05', 'QRIS 1234567890 LEMBAYUNG BIRU', 27000],
      ['08', 'QRIS 1234567890 LEMBAYUNG BIRU', 31000], ['09', 'TOPUP GOPAY 08123456789', 100000],
      ['10', 'QRIS 1234567890 RIMBA KELANA', 90000],
    ]);
    const group = (name) => page.locator('.review-group').filter({ hasText: name });
    await group(/Lembayung Biru.*×3/i).waitFor();
    await group('Isi saldo').waitFor();
    await page.getByText('0/5 selesai').waitFor();
    await inspect('Speed review');
    if (mobile) {
      await group(/Lembayung Biru/i).locator('.chip').first().tap();
      await page.getByText('3/5 selesai').waitFor();
      await button(page, 'Urungkan').tap();
      await page.getByText('0/5 selesai').waitFor();
      await group(/Lembayung Biru/i).locator('.chip').first().tap();
      await button(group('Isi saldo'), 'Bukan Living Cost').tap();
    } else {
      await press('j');
      await press('1');
      await page.getByText('3/5 selesai').waitFor();
      await press('u');
      await page.getByText('0/5 selesai').waitFor();
      await press('k');
      await press('s');
      const second = page.getByLabel('Pos kedua grup');
      await second.waitFor();
      await inspect('Group options');
      // Shortcuts stay off while a form control has focus.
      await second.focus();
      await press('i');
      await page.getByText('0/5 selesai').waitFor();
      await button(group(/Lembayung Biru/i), 'Tutup opsi').click();
      await press('1');
      await group('Isi saldo').getByRole('button', { name: 'Bukan Living Cost' }).click();
    }
    await page.getByText('4/5 selesai').waitFor();
    await inspect('Drafts');
    assert.equal(saved(), 2, 'Drafts must not record anything');
    await button(page, 'Catat 3 transaksi').click();
    await page.getByText('0/1 selesai').waitFor();
    assert.equal(saved(), 5);
    await page.getByRole('button', { name: /Diabaikan\s*\(1\)/ }).click();
    await button(page, 'Kembalikan').click();
    await page.getByRole('button', { name: /Revised\s*\(2\)/ }).click();
    await group('Isi saldo').waitFor();

    // A matching manual entry that appears during review stops the commit and marks the row.
    await group('RIMBA KELANA').locator('.chip').first().click();
    await page.getByText('1/2 selesai').waitFor();
    const { tx_date: date } = db.prepare("SELECT tx_date FROM statement_items WHERE merchant_key='RIMBA KELANA'").get();
    db.prepare("INSERT INTO transactions (date, description, category_id, amount) VALUES (?, 'Catatan manual', 1, 90000)").run(date);
    conflictExpected = true;
    await button(page, 'Catat 1 transaksi').click();
    await button(group('RIMBA KELANA'), 'Periksa duplikat').waitFor();
    await page.getByText('0/2 selesai').waitFor();
    assert.equal(saved(), 6, 'A conflict must not record anything');
    await inspect('Conflict');
    conflictExpected = false;

    // Cashflow lab on three earlier months of synthetic spending (5+ rows make a month complete).
    const cat = (name) => db.prepare('SELECT id FROM categories WHERE name=?').get(name).id;
    const add = db.prepare("INSERT INTO transactions (date, time, description, category_id, amount) VALUES (?, '20:00', ?, ?, ?)");
    const local = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
    const now = new Date();
    const ago = (days) => local(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
    for (const back of [1, 2, 3]) {
      add.run(local(new Date(now.getFullYear(), now.getMonth() - back, 5)), 'Sepatu lari', cat('Shopping'), 900000);
      for (const day of [6, 12, 18, 24]) {
        add.run(local(new Date(now.getFullYear(), now.getMonth() - back, day)), 'Belanja dapur ' + day, cat('Food'), 200000 + day * 5000);
      }
    }
    for (const days of [0, 0, 0, 0, 0, 0, 10, 20, 30]) add.run(ago(days), 'Kopi Tuku', cat('Shopping'), 35000);
    for (const days of [50, 62, 74, 86, 98, 110]) add.run(ago(days), 'Kopi Tuku', cat('Shopping'), 25000);
    await page.reload();
    await page.locator('.hero-amount').waitFor();
    await button(nav, 'Analitik').click();
    await page.locator('.lab-flow .flow-bar').first().waitFor();
    await page.locator('.lab-leaks').getByText('+40%').waitFor();
    await inspect('Analytics');
    for (const summary of await page.locator('.lab-details > summary').all()) await summary.click();
    await inspect('Analytics details');

    const nextMonth = local(new Date(now.getFullYear(), now.getMonth() + 1, 1)).slice(0, 7);
    const override = () => db.prepare('SELECT allocated_amount a FROM monthly_budgets WHERE month_key=? AND category_id=?')
      .get(nextMonth, cat('Shopping'))?.a;
    const digits = async (selector) => Number((await page.locator(selector).evaluate((el) => el.firstChild.textContent)).replace(/\D/g, ''));
    const daily = await digits('.plan-daily');
    const slider = page.getByLabel('Target Shopping');
    await page.getByText(/Dibanding pengeluaran nyata/).waitFor();
    await slider.fill('500000');
    const monthly = await digits('.plan-monthly');
    assert.ok(monthly > 0, 'Savings must follow the slider');
    assert.ok(await digits('.plan-daily') <= daily, 'Saving more must never raise the daily allowance');
    const apply = button(page, 'Terapkan ke Budget Bulan Depan');
    await apply.click();
    await page.locator('dialog[open]').waitFor();
    await inspect('Budget preview');
    await press('Escape');
    await page.locator('dialog').waitFor({ state: 'detached' });
    assert.equal(override(), undefined, 'Closing the preview must not write');
    await apply.click();
    await page.locator('dialog').getByRole('button', { name: 'Terapkan', exact: true }).click();
    await page.getByText(/sudah diperbarui/).waitFor();
    assert.equal(override(), 500000);
    await button(page.locator('.lab-plan'), 'Urungkan').click();
    await page.getByText(/sudah diperbarui/).waitFor({ state: 'hidden' });
    assert.equal(override(), undefined, 'Undo must remove the override');

    await button(nav, 'AI Coach').click();
    await page.locator('.score-ring-wrap').waitFor();
    await inspect('AI Coach');
    await button(page, 'Atur Pos dan Pengaturan').click();
    await page.getByLabel('Tgl Gajian').waitFor();
    await inspect('Settings');

    // Quick Add, the most used sheet on iPhone.
    await button(nav, 'Ringkasan').click();
    await page.locator(mobile ? '.tab-fab' : '.desktop-rail .btn-primary').click();
    await page.locator('.sheet-panel').waitFor();
    await inspect('Quick add');
    await button(page.locator('.sheet-panel'), 'Tutup').click();

    // An error in real use: banner, note, then a report ready to paste.
    faultExpected = true;
    await page.evaluate(() => { setTimeout(() => { throw new TypeError("Cannot read properties of undefined (reading 'contoh')"); }); });
    await button(page.locator('.problem-banner'), 'Lapor').waitFor();
    await inspect('Problem banner');
    await button(page.locator('.problem-banner'), 'Lapor').click();
    const backlog = page.locator('.backlog');
    await backlog.getByText('1 error').waitFor();
    await backlog.getByLabel('Catatan masalah').fill('Layar ringkasan berhenti');
    await button(backlog, 'Salin laporan').click();
    await backlog.getByText('Laporan disalin.').waitFor();
    await backlog.locator('summary').click();
    await inspect('Backlog');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(copied, /\(overview\) Layar ringkasan berhenti/);
    assert.match(copied, /reading 'contoh'/);
    assert.match(copied, /POST \/api\/statements\/commit .*status=409/);
    assert.doesNotMatch(copied, /lumina|lembayung|rimba|185[.]?000|1749|1234567890/i);
    assert.deepEqual([...issues], []);
    assert.equal(external, 0, 'External browser requests');
    assert.equal(errors, 0, 'Console or page errors');
    console.log(width + '×' + height + ': PASS (' + screens +
      ' screens, 0px overflow, AA text contrast' + (mobile ? ', targets ≥44×44' : '') +
      ', 0 console/page errors, 0 external requests, split, rule, commit and replay)');
  } finally {
    await context.close();
    await new Promise(resolve => server.close(resolve));
    await stop();
    db.close();
  }
}

const executablePath = process.env.CHROMIUM_PATH ||
  (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined);
const browser = await chromium.launch({ executablePath });
try {
  // Each size has its own server, database and browser context.
  const results = await Promise.allSettled([[390,844], [1280,800]].map(([width, height]) => scenario(browser, width, height)));
  const failed = results.filter(result => result.status === 'rejected');
  for (const { reason } of failed) console.error(reason);
  if (failed.length) process.exitCode = 1;
} finally {
  await browser.close();
}
