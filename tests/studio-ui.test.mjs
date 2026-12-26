// The studio's editor UI (studio/), loaded in headless Chrome against the mock server
// (studio/dev/mock-server.mjs, which serves a real example page and fakes the studio API).
// Skips without a browser.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findBrowser } from '../lib/browser.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const hasBrowser = (() => { try { const b = findBrowser(); return !!b && (!isAbsolute(b) || existsSync(b)); } catch { return false; } })();
const skip = !hasBrowser && 'no Chrome/Edge/Chromium/Brave';

let mock, base, browser, page;
const errors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  if (skip) return;
  mock = spawn(process.execPath, [join(ROOT, 'studio/dev/mock-server.mjs'), '--port', '0', '--example', 'keynote', '--no-thumbs'], { stdio: ['ignore', 'pipe', 'pipe'] });
  base = await new Promise((resolve, reject) => {
    let out = '';
    const t = setTimeout(() => reject(new Error(`the mock server did not start: ${out}`)), 15000);
    mock.stdout.on('data', (d) => { out += d; const m = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(out); if (m) { clearTimeout(t); resolve(m[0]); } });
    mock.stderr.on('data', (d) => (out += d));
    mock.on('exit', (c) => reject(new Error(`the mock server exited (${c}): ${out}`)));
  });
  browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__studio?.state.loaded && !document.body.classList.contains('is-loading'), { timeout: 90000 });
  await sleep(500);
});
after(async () => { await browser?.close(); mock?.kill(); });

const clipsDrawn = () => page.evaluate(() => (window.__studio.timeline.rects || []).length);
const editClips = () => page.evaluate(() => window.__studio.state.edit.clips);

test('the editor loads the page with no console errors and draws a clip per scene', { skip, timeout: 120000 }, async () => {
  const s = await page.evaluate(() => ({ scenes: window.__studio.view.lay.length, storyboard: window.__studio.state.project.storyboard.beats.length, title: document.querySelector('#proj-title').textContent }));
  assert.equal(s.scenes, s.storyboard, 'a clip for each storyboard beat');
  assert.ok(s.title.length > 0);
  assert.equal(await clipsDrawn(), s.scenes, 'the timeline draws every clip');
  assert.equal(await page.$$eval('#frame iframe', (f) => f.length), 1, 'one live preview frame');
  assert.deepEqual(errors, []);
});

test('the playhead seeks the page in the preview', { skip, timeout: 60000 }, async () => {
  const t = await page.evaluate(async () => {
    window.__studio.setTime(7.5);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    return document.querySelector('#frame iframe').contentWindow.trailerkit.tl.time();
  });
  assert.ok(Math.abs(t - 7.5) < 0.02, `the page is at ${t}`);
  assert.equal(await page.$eval('.tc-now', (e) => e.textContent), '00:07:15');
});

test('a trim with the mouse saves the edit through PUT /api/edit and changes the clip', { skip, timeout: 60000 }, async () => {
  const before = await page.evaluate(() => window.__studio.state.saved.revision);
  const r = await page.evaluate(() => { const tl = window.__studio.timeline, c = window.__studio.view.lay[2], rc = tl.over.getBoundingClientRect(), l = tl.lane('scenes'); return { x: rc.left + tl.X(c.start + c.len) - 2, y: rc.top + l.y + l.h / 2, out: c.out }; });
  await page.mouse.move(r.x, r.y); await page.mouse.down();
  await page.mouse.move(r.x - 30, r.y, { steps: 6 }); await page.mouse.up();
  await page.waitForFunction((rev) => window.__studio.state.saved.revision > rev, { timeout: 10000 }, before);
  const clips = await editClips();
  assert.equal(clips.length, 6);
  assert.ok(clips[2].out < r.out - 0.5, `the out point moved from ${r.out} to ${clips[2].out}`);
  const server = await page.evaluate(() => fetch('/api/edit').then((x) => x.json()));
  assert.deepEqual(server.edit.clips, clips, 'the server has the same clips');
  assert.equal(await clipsDrawn(), 6);
});

test('S splits at the playhead, undo restores it, and the preview reloads into a second frame without blanking', { skip, timeout: 60000 }, async () => {
  await page.evaluate(() => window.__studio.setTime(1.5));
  const rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await page.focus('#tl-focus'); await page.keyboard.press('s');
  await page.waitForFunction((r) => window.__studio.state.saved.revision > r, { timeout: 10000 }, rev);
  assert.equal((await editClips()).length, 7);
  assert.equal(await clipsDrawn(), 7);
  // the reload swaps a hidden frame in: there is always a frame on screen
  const frames = await page.evaluate(async () => { const seen = []; for (let i = 0; i < 40; i++) { seen.push(document.querySelectorAll('#frame iframe').length); await new Promise((r) => setTimeout(r, 50)); } return seen; });
  assert.ok(frames.every((n) => n >= 1), 'never blank');
  await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
  await page.waitForFunction(() => window.__studio.state.edit.clips.length === 6, { timeout: 10000 });
  assert.equal(await clipsDrawn(), 6);
});

test('a style from an uninstalled pack is an upsell, not an error', { skip, timeout: 30000 }, async () => {
  await page.click('.picker');
  const locked = await page.$$eval('.mi.locked', (els) => els.length);
  assert.ok(locked >= 5, 'the Pro styles are listed, locked');
  assert.ok(await page.$('a.upsell[href^="https://"]'), 'with a link to get them');
  await page.keyboard.press('Escape');
  const n = errors.length;
  const status = await page.evaluate(() => fetch('/api/edit', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ edit: { ...window.__studio.state.edit, style: 'phosphor' }, revision: window.__studio.state.saved.revision }) }).then(async (r) => ({ status: r.status, body: await r.json() })));
  assert.equal(status.status, 400);
  assert.match(status.body.buy, /^https:\/\//);
  errors.splice(n); // the browser logs the 400 asked for above
});

test('no console errors after editing', { skip }, () => assert.deepEqual(errors, []));
