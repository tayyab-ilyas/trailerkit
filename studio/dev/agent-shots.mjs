// Screenshots of the agent runner against the real studio server: node studio/dev/agent-shots.mjs
// A copy of examples/styles/keynote, the real agent detection for the picker and the consent
// dialog (only `--version` and `auth status` run; no agent is ever started), and the fake agent
// (tests/fixtures/fake-agent.mjs, shown under the name "Claude Code") for the running request.
// Writes studio/dev/shots/agent-*.jpg.
import puppeteer from 'puppeteer-core';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStudio } from '../../lib/studio.mjs';
import { PROVIDERS, fakeProvider } from '../../lib/agentrun.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = join(ROOT, 'studio', 'dev', 'shots');
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exe = process.env.BROWSER_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const [W, H] = [1440, 900];

const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-agent-shots-'));
const env = {
  ...process.env, TRAILERKIT_PACKS: join(tmp, 'no-packs'),
  TRAILERKIT_FAKE_SLOW_ON: 'punchier', TRAILERKIT_FAKE_FAIL_ON: 'dark mode',
  TRAILERKIT_FAKE_SUMMARY: 'Beat 1 (hook): the line now lands on the first downbeat at 1.1 s and the light grows 30% faster, so the hook reads in 3.2 s instead of 4.2 s. Moved the later clips in edit.json by −1.0 s (trailerkit/index.html, storyboard.json).',
};
const FAKE = join(ROOT, 'tests', 'fixtures', 'fake-agent.mjs');

const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
async function session(name, providers, fn) {
  const dir = join(tmp, name, 'trailerkit');
  cpSync(join(ROOT, 'examples', 'styles', 'keynote'), dir, { recursive: true });
  const studio = await startStudio({ page: join(dir, 'index.html'), port: 0, env, agents: { providers } });
  const page = await browser.newPage();
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.type() === 'error') console.log(`  [console] ${m.text()}`); });
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message));
  try {
    await page.goto(studio.url, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__studio?.state.loaded && !document.body.classList.contains('is-loading'), { timeout: 90000 });
    await page.evaluate(() => window.__studio.setTime(2.4));
    await page.waitForSelector('.agent-pick');
    await sleep(1200);
    await fn(page, studio);
  } finally { await page.close(); await studio.close(); }
}
const shot = async (page, name) => { const f = join(out, `agent-${name}.jpg`); await page.screenshot({ path: f, type: 'jpeg', quality: 84 }); console.log('wrote', f); };
const detail = async (page, name) => {
  const r = await page.evaluate(() => { const b = document.querySelector('#inspector').getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; });
  const f = join(out, `agent-${name}.jpg`);
  await page.screenshot({ path: f, type: 'jpeg', quality: 88, clip: { x: r.x - 380, y: r.y + r.height - 520, width: r.width + 380, height: 520 } });
  console.log('wrote', f);
};

try {
  // the picker and the consent dialog: the agents really installed here
  await session('real', PROVIDERS, async (page) => {
    await page.click('.agent-pick');
    await page.waitForSelector('.ap-menu .ap-mi');
    await sleep(500);
    await shot(page, 'picker');
    await page.click('.ap-mi[aria-checked="false"]:not([aria-disabled="true"])'); // the first installed agent
    await page.waitForSelector('.consent');
    await sleep(500);
    await shot(page, 'consent');
    await page.click('.cs-foot .btn.ghost'); // Cancel: nothing is enabled
  });
  // a run in progress, with the fake agent
  const fake = { ...fakeProvider(FAKE, { name: 'Claude Code' }), detect: async () => ({ version: '2.1.358', signedIn: true }) };
  await session('run', [fake, ...PROVIDERS.slice(1)], async (page, studio) => {
    const put = (body) => page.evaluate((b) => fetch('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json()), body);
    await put({ agent: 'fake', autoRun: true });
    await page.evaluate(() => location.reload());
    await page.waitForFunction(() => window.__studio?.state.loaded && !document.body.classList.contains('is-loading'), { timeout: 90000 });
    await page.evaluate(() => window.__studio.setTime(2.4));
    await sleep(800);
    const ask = async (text) => { await page.click('.ask-box textarea'); await page.keyboard.type(text); await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control'); };
    await ask('Use the dark mode screenshot in the hero');
    await page.waitForFunction(() => window.__studio.state.requests.some((r) => r.state === 'failed'), { timeout: 20000 });
    await ask('Tighten the hook to under 3.5 seconds');
    await page.waitForFunction(() => window.__studio.state.requests.some((r) => r.state === 'done'), { timeout: 20000 });
    await sleep(400);
    await ask('Make the doorway scene punchier: closer on the light, a hard cut on the beat');
    await page.waitForFunction(() => window.__studio.state.requests.some((r) => r.state === 'working' && (r.runner?.log?.length ?? 0) >= 5), { timeout: 20000 });
    await page.evaluate(() => { document.activeElement?.blur(); document.querySelectorAll('.toast-x').forEach((b) => b.click()); });
    await page.mouse.move(700, 300);
    await sleep(5200);
    await shot(page, 'running');
    await detail(page, 'running-detail');
    // Stop it: the history shows the stopped, finished and failed runs
    await page.click('.ar-stop');
    await page.waitForFunction(() => window.__studio.state.requests.some((r) => r.runner?.cancelled && r.runner?.finished), { timeout: 20000 });
    await sleep(600);
    await page.evaluate(() => { document.querySelectorAll('.toast-x').forEach((b) => b.click()); document.querySelector('.reqs').scrollTop = 1e4; });
    await sleep(400);
    await detail(page, 'history');
    void studio;
  });
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
