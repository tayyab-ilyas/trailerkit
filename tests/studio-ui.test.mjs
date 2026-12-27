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

const tc = (t) => { const f = Math.round(Math.max(0, t) * 30), sec = Math.floor(f / 30); return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}:${String(f - sec * 30).padStart(2, '0')}`; };
const settled = (rev) => page.waitForFunction((r) => window.__studio.state.saved.revision > r && !document.querySelector('#frame iframe.next') && window.__studio.state.loaded, { timeout: 30000 }, rev);

test('an edit that changes the length: the total, the ruler, the navigator, the fit and the loop follow', { skip, timeout: 60000 }, async () => {
  const rev = await page.evaluate(() => {
    const s = window.__studio, rev = s.state.saved.revision;
    s.timeline.fit(false);
    const cl = s.view.lay.map(({ scene, in: i, out, speed }) => ({ scene, in: i, out, speed }));
    cl[1] = { ...cl[1], speed: 2 };
    s.state.loop = { on: true, in: 1, out: s.view.D }; // a loop to the end, which moves in
    s.commit({ ...s.state.edit, clips: cl });
    return rev;
  });
  await settled(rev);
  // the reload starts a moment after the save: wait for the page that plays the new edit
  await page.waitForFunction(() => { const f = document.querySelector('#frame iframe.live'); return !document.querySelector('#frame iframe.next') && Math.abs(f.contentWindow.trailerkit.DURATION - window.__studio.view.D) < 1e-3; }, { timeout: 30000 });
  await sleep(300);
  const r = await page.evaluate(() => {
    const s = window.__studio, tl = s.timeline;
    return { D: s.view.D, page: document.querySelector('#frame iframe.live').contentWindow.trailerkit.DURATION, tlD: tl.D, dur: document.querySelector('.tc-dur').textContent,
      fit: Math.abs(tl.pps - tl.fitNow()) < 1e-6, zoom: document.querySelector('.zoom-label').textContent, end: tl.X(s.view.D), w: tl.w, loop: { ...s.state.loop }, nav: tl.navThumb.classList.contains('full') };
  });
  assert.ok(Math.abs(r.D - r.page) < 1e-3, `the timeline (${r.D}) and the page (${r.page}) agree`);
  assert.equal(r.tlD, r.D);
  assert.equal(r.dur, `/ ${tc(r.D)}`, 'the transport shows the edited length');
  assert.ok(r.fit && r.zoom === 'fit', 'still zoomed to fit');
  assert.ok(Math.abs(r.end - (r.w - 40)) < 1, `the ruler ends where the fit puts it (${r.end} of ${r.w})`);
  assert.ok(r.loop.out <= r.D + 1e-9, `the loop ends inside the video (${r.loop.out} > ${r.D})`);
  assert.ok(r.nav, 'the navigator shows all of it on screen');
  await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
  await page.waitForFunction((d) => Math.abs(window.__studio.view.D - d) > 0.1, { timeout: 10000 }, r.D);
  await page.waitForFunction(() => document.querySelector('.tc-dur').textContent === '/ ' + (() => { const t = window.__studio.view.D, f = Math.round(t * 30), s = Math.floor(f / 30); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}:${String(f - s * 30).padStart(2, '0')}`; })(), { timeout: 5000 });
  await page.evaluate(() => { window.__studio.state.loop = { on: false, in: null, out: null }; });
});

const sceneOrder = () => page.evaluate(() => window.__studio.view.lay.map((c) => c.scene));
const clipAt = (k) => page.evaluate((k) => { const tl = window.__studio.timeline, c = window.__studio.view.lay[k], r = tl.over.getBoundingClientRect(), l = tl.lane('scenes'); return { x: r.left + tl.X(c.start + c.len / 2), y: r.top + l.y + l.h / 2, x0: r.left + tl.X(c.start), x1: r.left + tl.X(c.start + c.len), end: r.left + tl.X(window.__studio.view.D) }; }, k);

test('shift-click selects clips, and dragging one moves them all together as one edit', { skip, timeout: 60000 }, async () => {
  await page.evaluate(() => window.__studio.timeline.fit(false));
  const before = await sceneOrder();
  const a = await clipAt(1), b = await clipAt(3), last = await clipAt(before.length - 1);
  await page.mouse.click(a.x, a.y);
  await page.keyboard.down('Shift'); await page.mouse.click(b.x, b.y); await page.keyboard.up('Shift');
  assert.deepEqual(await page.evaluate(() => [...window.__studio.state.sel].sort()), [1, 3]);
  const rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  await page.mouse.move(a.x + 30, a.y, { steps: 4 });
  const mid = await page.evaluate(() => ({ mode: window.__studio.timeline.drag?.mode, group: window.__studio.timeline.drag?.group }));
  assert.deepEqual(mid, { mode: 'move', group: [1, 3] }, 'the press kept the selection and the drag moves both');
  await page.mouse.move(last.x1 - 2, a.y, { steps: 10 }); await page.mouse.up();
  await settled(rev);
  const expect = [...before.filter((_, i) => i !== 1 && i !== 3), before[1], before[3]];
  assert.deepEqual(await sceneOrder(), expect, 'together, in their order, the gap closed');
  assert.equal(await page.evaluate(() => window.__studio.state.saved.revision), rev + 1, 'one edit');
  assert.deepEqual(await page.evaluate(() => [...window.__studio.state.sel].sort((x, y) => x - y)), [before.length - 2, before.length - 1], 'still selected where they landed');
  // one undo puts both back
  await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
  await page.waitForFunction((o) => JSON.stringify(window.__studio.view.lay.map((c) => c.scene)) === o, { timeout: 10000 }, JSON.stringify(before));
  // a click (no drag) on a clip of the selection selects that clip alone
  await page.evaluate(() => window.__studio.timeline.hooks.select(new Set([0, 2])));
  const c = await clipAt(2); await page.mouse.click(c.x, c.y);
  assert.deepEqual(await page.evaluate(() => [...window.__studio.state.sel]), [2]);
});

test('a box dragged on empty Scenes space selects the clips it touches', { skip, timeout: 30000 }, async () => {
  await page.evaluate(() => { window.__studio.timeline.fit(false); window.__studio.timeline.hooks.select(new Set()); });
  const n = (await sceneOrder()).length, k = await clipAt(n - 2);
  await page.mouse.move(k.end + 18, k.y); await page.mouse.down();
  await page.mouse.move(k.x, k.y + 4, { steps: 8 });
  assert.equal(await page.evaluate(() => window.__studio.timeline.drag?.mode), 'marquee');
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => [...window.__studio.state.sel].sort((x, y) => x - y)), [n - 2, n - 1]);
  await page.keyboard.press('Escape');
});

test('the stems: cached on the server, never the old sound after an edit, the cache on the next load', { skip, timeout: 240000 }, async () => {
  // the first load synthesised them in the page and kept them on the server
  await page.waitForFunction(() => window.__studio.state.stemSource && window.__studio.mixer.key.music, { timeout: 120000 });
  const k0 = await page.evaluate(() => window.__studio.mixer.key.music);
  assert.equal(await page.evaluate((k) => fetch(`/api/stems/music?key=${k}`).then((r) => r.status), k0), 200);
  // a split plays the same video: the same sound, kept
  await page.evaluate(() => window.__studio.setTime(2.2));
  let rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await page.focus('#tl-focus'); await page.keyboard.press('s');
  await settled(rev); await sleep(500);
  assert.equal(await page.evaluate(() => window.__studio.mixer.key.music), k0, 'a split changes nothing it hears');
  assert.ok(await page.evaluate(() => !!window.__studio.mixer.live('music')));
  // a speed change: the old music is silenced at once, and new music made for it
  rev = await page.evaluate(() => window.__studio.state.saved.revision);
  const silent = await page.evaluate(() => {
    const s = window.__studio, cl = s.view.lay.map(({ scene, in: i, out, speed }) => ({ scene, in: i, out, speed }));
    cl[0] = { ...cl[0], speed: 1.5 };
    s.commit({ ...s.state.edit, clips: cl });
    return !s.mixer.live('music');
  });
  assert.ok(silent, 'the music made for the old edit does not play');
  await page.waitForFunction((k) => window.__studio.mixer.key.music && window.__studio.mixer.key.music !== k && window.__studio.mixer.live('music'), { timeout: 120000 }, k0);
  // undo: back to the first sound, from the cache
  await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.press('z'); await page.keyboard.up('Control');
  await page.waitForFunction((k) => window.__studio.mixer.key.music === k && window.__studio.mixer.live('music'), { timeout: 30000 }, k0);
  // a new tab on the same page: the music comes from the cache, at once
  await page.reload({ waitUntil: 'load' });
  const t0 = Date.now();
  await page.waitForFunction(() => window.__studio?.mixer?.live('music'), { timeout: 60000, polling: 50 });
  assert.equal(await page.evaluate(() => window.__studio.state.stemSource), 'cache');
  assert.ok(Date.now() - t0 < 15000, `music after ${Date.now() - t0} ms`);
});

test('no console errors after editing', { skip }, () => assert.deepEqual(errors, []));
