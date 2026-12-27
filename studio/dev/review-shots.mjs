// Screenshots of the review (studio/review.js) against a running mock:
//   node studio/dev/review-shots.mjs [--port 4711] [--size 1440x900,1280x720] [--only suggestions,after,…]
// Each scene makes its proposals through the mock's POST /dev/propose, as an agent would, and writes
// studio/dev/shots/review-<scene>-<width>.jpg. Prints the UI's console errors.
import puppeteer from 'puppeteer-core';
import { mkdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const port = +arg('port', 4711), only = arg('only', null)?.split(','), sizes = arg('size', '1440x900,1280x720').split(',').map((s) => s.split('x').map(Number));
const base = `http://127.0.0.1:${port}`;
const out = join(dirname(fileURLToPath(import.meta.url)), 'shots');
mkdirSync(out, { recursive: true });
const exe = process.env.BROWSER_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = await puppeteer.launch({ executablePath: exe, headless: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }).then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(`${path}: ${j.error}`); return j; });

async function reset(page) {
  for (const p of await fetch(base + '/api/proposals').then((r) => r.json())) await fetch(`${base}/api/proposals/${p.id}`, { method: 'DELETE' });
  for (const r of await fetch(base + '/api/requests').then((r) => r.json())) await fetch(`${base}/api/requests/${r.id}`, { method: 'DELETE' });
  await page.evaluate(async () => {
    const s = window.__studio; s.review.close({ quiet: true });
    if (s.state.edit.clips.length || Object.keys(s.state.edit.text).length || s.state.edit.style) {
      const rev = s.state.saved.revision;
      s.commit({ version: 1, clips: [], text: {}, style: null, score: null, mute: { sfx: false, music: false, voice: false } });
      await new Promise((res) => { const t = setInterval(() => { if (s.state.saved.revision > rev && !document.querySelector('#frame iframe.next')) { clearInterval(t); res(); } }, 50); setTimeout(() => { clearInterval(t); res(); }, 8000); });
    }
  });
  await sleep(400);
}
/** The two suggestions most shots use: one with three steps, one group of three variants. */
async function propose(page, { request = true } = {}) {
  const key = await page.evaluate(() => window.__studio.state.loaded.tracks.texts.find((t) => (t.original ?? t.text) === 'a palette')?.key || window.__studio.state.loaded.tracks.texts[0].key);
  let rq = null;
  if (request) {
    rq = await post('/api/ask', { text: 'Make the hook punchier and get to the colours sooner', manual: true });
    await post('/api/ask', { text: 'Try a few endings: calmer, faster, or none at all', manual: true });
  }
  const reqs = request ? await fetch(base + '/api/requests').then((r) => r.json()) : [];
  await post('/dev/propose', { variants: [
    { title: 'Calmer end', note: 'Holds the logo a little longer so it can land.', ops: [{ op: 'length', clip: 'end', seconds: 6.5 }], ago: 300 },
    { title: 'Faster end', note: 'Cuts the second proof and speeds the outro up.', ops: [{ op: 'delete', clip: 'proof-2' }, { op: 'speed', clip: 'end', speed: 1.5 }], ago: 300 },
    { title: 'No outro', note: 'Ends on the site itself.', ops: [{ op: 'delete', clip: 'end' }], ago: 300 },
  ], request: reqs[1]?.id ?? null });
  await post('/dev/propose', { title: 'Tighter hook', note: 'The hook took 4.2 s to say one line. At 1.4× it lands in 3 s, the swatches come in before the first moment, and the headline says what the product does.',
    request: rq?.id ?? null, ops: [{ op: 'speed', clip: 'hook', speed: 1.4 }, { op: 'move', clip: 'proof', before: 'moment' }, { op: 'text', key, value: 'five colours' }], ago: 40 });
  await sleep(700);
  return { key, rq };
}
async function open(size) {
  const page = await browser.newPage();
  await page.setViewport({ width: size[0], height: size[1], deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error') console.log(`  [error] ${m.text()}`); });
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
  await page.goto(base + '/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.__studio?.state.loaded && !document.body.classList.contains('is-loading'), { timeout: 90000 });
  await sleep(1200);
  return page;
}
const shot = async (page, name, [w]) => {
  await page.evaluate(() => document.querySelectorAll(".toast").forEach((t) => { if (!t.closest("[data-keep]")) t.remove(); }));
  const f = join(out, `review-${name}-${w}.jpg`);
  await page.mouse.move(2, 300); await sleep(250);
  await page.screenshot({ path: f, type: 'jpeg', quality: 80 });
  console.log('wrote', f, Math.round(statSync(f).size / 1024) + ' KB');
};
const firstOpen = (page, title) => page.evaluate((t) => window.__studio.state.proposals.find((p) => p.title === t && p.state === 'open')?.id, title);
const settle = (page) => page.waitForFunction(() => !document.querySelector('#frame iframe.next'), { timeout: 30000 }).then(() => sleep(900));

const scenes = {
  async suggestions(page) { await propose(page); await page.evaluate(() => window.__studio.setTime(1.4)); await sleep(600); },
  async after(page) {
    await propose(page);
    await page.evaluate((id) => window.__studio.review.open(id), await firstOpen(page, 'Tighter hook'));
    await settle(page); await page.evaluate(() => window.__studio.setTime(1.2)); await sleep(800);
  },
  async before(page) {
    await propose(page);
    await page.evaluate((id) => window.__studio.review.open(id), await firstOpen(page, 'Faster end'));
    await settle(page); await page.keyboard.press('b'); await page.evaluate(() => window.__studio.setTime(24.4)); await sleep(800);
  },
  async variants(page) {
    await propose(page);
    await page.evaluate((id) => window.__studio.review.open(id), await firstOpen(page, 'Faster end'));
    await settle(page); await page.evaluate(() => window.__studio.setTime(22)); await sleep(800);
  },
  async partial(page) {
    await propose(page);
    await page.evaluate((id) => window.__studio.review.open(id), await firstOpen(page, 'Tighter hook'));
    await settle(page);
    const cbs = await page.$$('.rv-cb'); await cbs[1].click(); await sleep(300);
    await page.keyboard.press('ArrowDown'); await sleep(900);
  },
  async conflict(page) {
    await post('/dev/propose', { title: 'Slower proof', note: 'Gives the second proof room to breathe.', ops: [{ op: 'speed', clip: 'proof-2', speed: 0.8 }] });
    await sleep(400);
    // the timeline moves on: the clip it changes is gone
    await page.evaluate(async () => { const s = window.__studio, rev = s.state.saved.revision, cl = s.view.lay.map(({ scene, in: i, out, speed }) => ({ scene, in: i, out, speed })).filter((c) => c.scene !== 'proof-2'); s.commit({ ...s.state.edit, clips: cl }); await new Promise((r) => { const t = setInterval(() => { if (s.state.saved.revision > rev) { clearInterval(t); r(); } }, 50); }); });
    await settle(page);
    await page.evaluate((id) => window.__studio.review.open(id), await firstOpen(page, 'Slower proof'));
    await settle(page); await page.evaluate(() => window.__studio.setTime(window.__studio.view.lay[4].start + 1.2)); await page.keyboard.press('Enter'); await sleep(900);
  },
  async request(page) {
    const { rq } = await propose(page);
    // a request the agent is working on: its log shows what it proposed
    const started = new Date(Date.now() - 52000).toISOString();
    const reqs = await fetch(base + '/api/requests').then((r) => r.json()), other = reqs.find((r) => r.id !== rq.id);
    await post('/dev/emit', { event: 'request', data: { id: other.id, state: 'working', note: null, runner: { agent: 'claude', name: 'Claude Code', started, finished: null }, event: { kind: 'tool', text: 'Reading trailerkit/storyboard.json', t: started } } });
    await post('/dev/emit', { event: 'request', data: { id: other.id, state: 'working', note: null, runner: { agent: 'claude', name: 'Claude Code', started, finished: null }, event: { kind: 'tool', text: 'Running studio_look at 24.0, 28.5', t: started } } });
    await post('/dev/propose', { title: 'Hold on the logo', ops: [{ op: 'length', clip: 'end', seconds: 6 }], request: other.id });
    await post('/dev/emit', { event: 'request', data: { id: rq.id, state: 'done', note: 'Sped up the hook and moved the swatches forward; proposed it as “Tighter hook”.', runner: { agent: 'claude', name: 'Claude Code', started, finished: new Date().toISOString(), exit: 0 } } });
    await sleep(800);
    await page.evaluate(() => window.__studio.setTime(1.4));
    await page.evaluate(() => document.querySelector('.rv-sugg-t').click()); // fold the suggestions: the Ask header counts them
    await sleep(500);
  },
};

for (const size of sizes) {
  const page = await open(size);
  for (const [name, fn] of Object.entries(scenes)) {
    if (only && !only.includes(name)) continue;
    await reset(page);
    await page.evaluate(() => { localStorage.setItem('tk-studio-sugg', 'open'); });
    await page.evaluate(() => { const b = document.querySelector('.rv-sugg'); if (b?.classList.contains('collapsed') && !window.__studio.state.review) document.querySelector('.rv-sugg-t').click(); });
    await fn(page);
    await shot(page, name, size);
  }
  await reset(page);
  await page.close();
}
await browser.close();
