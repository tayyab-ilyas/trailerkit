// Screenshots of the studio UI against a running mock: node studio/dev/shots.mjs [--port 4610] [--only name] [--size 1440x900]
// Writes JPEGs to studio/dev/shots/. Prints console errors from the UI.
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const port = +arg('port', 4610), only = arg('only', null), sizes = (arg('size', '1440x900,1920x1080')).split(',').map((s) => s.split('x').map(Number));
const tag = arg('tag', '');
const out = join(dirname(fileURLToPath(import.meta.url)), 'shots');
mkdirSync(out, { recursive: true });
const exe = process.env.BROWSER_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const STATE = arg('state', null); // empty | broken | loading | offline: shoot the state, no editing
async function open([w, hh]) {
  const page = await browser.newPage();
  await page.setViewport({ width: w, height: hh, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`  [${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: STATE === 'loading' ? 'domcontentloaded' : 'load' });
  if (STATE) { await sleep(STATE === 'loading' ? 700 : 6000); return page; }
  await page.waitForFunction(() => window.__studio?.state.loaded && !document.body.classList.contains('is-loading'), { timeout: 90000 });
  await page.evaluate(() => window.__studio.setTime(5.5));
  await sleep(1500);
  return page;
}
const shot = async (page, name, [w, hh]) => { const f = join(out, `${name}-${w}${tag}.jpg`); await page.screenshot({ path: f, type: 'jpeg', quality: 86 }); console.log('wrote', f); };
const clipRect = (page, k) => page.evaluate((k) => { const tl = window.__studio.timeline, c = window.__studio.view.lay[k], r = tl.over.getBoundingClientRect(), l = tl.lane('scenes'); return { x: r.left + tl.X(c.start), x2: r.left + tl.X(c.start + c.len), y: r.top + l.y + l.h / 2 }; }, k);

const scenes = {
  async selected(page) {
    const r = await clipRect(page, 2);
    await page.mouse.click((r.x + r.x2) / 2, r.y);
    await page.evaluate(() => window.__studio.setTime(window.__studio.view.lay[2].start + 0.6));
    await sleep(700);
  },
  async trim(page) {
    const r = await clipRect(page, 3);
    await page.mouse.move(r.x2 - 2, r.y); await page.mouse.down();
    await page.mouse.move(r.x2 - 30, r.y, { steps: 6 }); await page.mouse.move(r.x2 - 60, r.y, { steps: 6 });
    await sleep(500);
    return async () => { await page.keyboard.press('Escape'); await page.mouse.up(); };
  },
  async zoomed(page) {
    await page.evaluate(() => { const s = window.__studio; s.setTime(s.view.lay[4]?.start ?? 2); s.timeline.zoomTo(s.timeline.pps * 5, null, false); s.timeline.reveal(s.state.time); });
    const r = await clipRect(page, 4); await page.mouse.move(r.x + 40, r.y);
    await sleep(800);
  },
  async style(page) { await page.click('.picker'); await sleep(400); },
  async score(page) { const b = await page.$$('.picker'); await b[1].click(); await sleep(400); },
  async render(page) {
    await page.keyboard.down('Control'); await page.keyboard.press('e'); await page.keyboard.up('Control');
    await sleep(2600); await page.click('[aria-label="Renders"]'); await sleep(500);
  },
  async portrait(page) {
    await page.click('[data-f="9:16"]');
    await page.waitForFunction(() => window.__studio.preview.H > window.__studio.preview.W, { timeout: 60000 });
    await page.click('[aria-label="Safe area"]');
    const r = await clipRect(page, 1); await page.mouse.click((r.x + r.x2) / 2, r.y);
    await sleep(1500);
  },
  async edited(page) {
    // a text changed in the inspector: the row shows what it was
    const r = await clipRect(page, 2); await page.mouse.click((r.x + r.x2) / 2, r.y); await sleep(300);
    const ta = await page.$('.tx textarea'); await ta.click(); await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await page.keyboard.type('Reads every file'); await page.keyboard.press('Enter');
    await sleep(2500);
  },
  async keys(page) { await page.keyboard.press('?'); await sleep(400); },
};

if (STATE) {
  for (const size of sizes) { const page = await open(size); await shot(page, 'state-' + STATE, size); await page.close(); }
  await browser.close(); process.exit(0);
}
for (const size of sizes) {
  for (const [name, fn] of Object.entries(scenes)) {
    if (only && !only.split(',').includes(name)) continue;
    console.log(name, size.join('x'));
    const page = await open(size);
    const after = await fn(page);
    await shot(page, name, size);
    if (after) await after();
    await page.close();
  }
}
await browser.close();
