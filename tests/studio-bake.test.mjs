// The studio server bakes the page's stems in its own headless tab (lib/studio.mjs, "the stems, baked
// ahead of time"), so the editor never synthesises the music on its own thread. Needs a browser.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startStudio } from '../lib/studio.mjs';
import { findBrowser } from '../lib/browser.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const hasBrowser = (() => { try { const b = findBrowser(); return !!b && (!isAbsolute(b) || existsSync(b)); } catch { return false; } })();
const skip = !hasBrowser && 'no Chrome/Edge/Chromium/Brave';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let dir, studio, base;
before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'tk-bake-'));
  cpSync(join(ROOT, 'examples/starter'), dir, { recursive: true });
  studio = await startStudio({ page: dir, port: 0 });
  base = studio.url.replace(/\/$/, '');
});
after(async () => { await studio?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

const get = (p) => fetch(base + p);
const getJson = async (p) => (await get(p)).json();
async function until(fn, ms = 120000) {
  const t = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > t) throw new Error('timed out'); await sleep(250); }
}

test('the saved edit is baked when the studio starts: both stems end up in the cache', { skip }, async () => {
  const b = await until(async () => (await getJson('/api/stems/bakes')).bakes.find((x) => x.state === 'ready' || x.state === 'failed'));
  assert.equal(b.state, 'ready', b.error ?? '');
  assert.match(b.keys.music, /^[0-9a-f]{40}$/);
  const res = await get(`/api/stems/music?key=${b.keys.music}`);
  assert.equal(res.status, 200);
  const head = Buffer.from(await res.arrayBuffer()).subarray(0, 12).toString('latin1');
  assert.equal(head.slice(0, 4) + head.slice(8), 'RIFFWAVE');
});

test('POST /api/stems/bake bakes another edit; a muted stem is answered "none", and GET can wait for a bake', { skip }, async () => {
  const r = await fetch(base + '/api/stems/bake', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ edit: { mute: { music: true } } }) });
  assert.equal(r.status, 202);
  const job = await r.json();
  assert.match(job.id, /^[0-9a-f]{16}$/);
  const known = await until(async () => { const j = await getJson(`/api/stems/bake/${job.id}`); return j.keys?.music ? j : null; });
  // waits for the bake rather than answering "miss" while it runs
  const music = await get(`/api/stems/music?key=${known.keys.music}&wait=60`);
  assert.equal(music.status, 204);
  assert.equal(music.headers.get('x-trailerkit-stem'), 'none');
  assert.equal((await getJson(`/api/stems/bake/${job.id}`)).state, 'ready');
  const again = await fetch(base + '/api/stems/bake', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ edit: { mute: { music: true } } }) });
  assert.equal((await again.json()).id, job.id, 'the same edit is the same bake');
});

test('a bad bake request is refused, and an unknown key is a plain miss', { skip }, async () => {
  const r = await fetch(base + '/api/stems/bake', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ size: 'huge' }) });
  assert.equal(r.status, 400);
  const miss = await get(`/api/stems/music?key=${'f'.repeat(40)}&wait=1`);
  assert.equal(miss.status, 204);
  assert.equal(miss.headers.get('x-trailerkit-stem'), 'miss');
});

test('the editor plays the server\'s bake: its keys match, so it never synthesises the music itself', { skip }, async () => {
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(base + '/', { waitUntil: 'load' });
    await page.waitForFunction(() => window.__studio?.state.loaded && window.__studio.state.stemSource, { timeout: 120000 });
    assert.equal(await page.evaluate(() => window.__studio.state.stemSource), 'cache');
  } finally { await browser.close(); }
});
