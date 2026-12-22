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
    const threshold = size >= 24 || (size >= 56/3 && +style.fontWeight >= 700) ? 3 : 4.5;
    for (const bg of surfaces(el)) {
      const fg = luminance(over(rgba(style.color), bg));
      const base = luminance(bg);
      const contrast = (Math.max(fg,base)+0.05)/(Math.min(fg,base)+0.05);
      if (contrast < threshold) {
        issues.add(describe(el) + ' ' + style.color + ' contrast ' + contrast.toFixed(2) + ' < ' + threshold);
      }
    }
    textChecks++;
  }
  return { targets, textChecks, issues: [...issues] };
}

async function scenario(browser, width, height) {
  const mobile = width === 390;
  const context = await browser.newContext({
    viewport: { width, height }, isMobile: mobile, hasTouch: mobile,
    locale: 'id-ID', reducedMotion: 'reduce',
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
    context.on('console', message => { if (message.type() === 'error') errors++; });
    context.on('weberror', () => errors++);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const inspect = async name => {
      // Let state and CSS transitions settle before measuring target bounds.
      await page.evaluate(() => Promise.all(document.getAnimations()
        .filter(a => Number.isFinite(a.effect.getTiming().iterations))
        .map(a => a.finished.catch(() => {}))));
      const result = await page.evaluate(inspectScreen, { width, height });
      assert.ok(result.targets && result.textChecks, name + ' contained no measurable controls or text');
      for (const problem of result.issues) issues.add(name + ' / ' + problem);
      screens++;
    };
    const nav = page.locator(mobile ? '.mobile-tabbar' : '.desktop-rail');
    const button = (scope, name) => scope.getByRole('button', { name, exact: true });
    const home = () => button(nav, 'Ringkasan').click();
    const openStatements = () => mobile ? page.locator('.statement-pill').click()
      : nav.getByRole('button', { name: /Statement BCA/ }).click();
    const count = n => page.locator(mobile ? '.statement-pill .statement-count' : '.desktop-rail .statement-count')
      .filter({ hasText: new RegExp('^' + n + '$') }).waitFor();
    const merchant = page.locator('.review-item').filter({ hasText: /Lumina Senja/i });
    const upload = async (day, amount, replay = false) => {
      const now = new Date();
      const period = String(now.getMonth() + 1).padStart(2, '0') + '/' + now.getFullYear();
      const csv = [
        'Tanggal,Keterangan,Cabang,Jumlah,,Saldo',
        day + '/' + period + ',QRIS 1234567890 LUMINA SENJA,0000,' + amount + ',DB,500000',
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
    await upload('02', 185000);
    await merchant.waitFor();
    await count(1);
    assert.equal(db.prepare('SELECT count(*) n FROM transactions').get().n, 0);
    await home();
    await page.locator('.statement-pending').filter({ hasText: '1 perlu diperiksa' }).click();
    await button(merchant, 'Keterangan asli').click();
    await merchant.locator('.statement-raw').filter({ hasText: 'QRIS' }).waitFor();
    await inspect('Raw detail');
    await button(merchant, 'Tutup keterangan').click();
    await button(merchant, 'Food').click();
    await merchant.getByLabel('Pos kedua', { exact: true }).selectOption({ label: 'Shopping' });
    await merchant.getByLabel('Nominal pos kedua').fill('35000');
    await merchant.getByLabel('Impulsif', { exact: true }).check();
    await merchant.getByLabel('Ingat merchant ini').check();
    await inspect('Revised');
    await button(merchant, 'Setujui').click();
    await merchant.waitFor({ state: 'hidden' });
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
  for (const [width, height] of [[390,844], [1280,800]]) await scenario(browser, width, height);
} finally {
  await browser.close();
}
