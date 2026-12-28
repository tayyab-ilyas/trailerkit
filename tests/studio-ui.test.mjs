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

test('on the first load the playhead starts in the middle of the first clip, not on a black first frame', { skip, timeout: 30000 }, async () => {
  const r = await page.evaluate(() => { const c = window.__studio.view.lay[0]; return { t: window.__studio.state.time, want: Math.round((c.start + c.len / 2) * 30) / 30 }; });
  assert.ok(Math.abs(r.t - r.want) < 1e-6, `the playhead is at ${r.t}, not ${r.want}`);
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
  await page.waitForFunction((r) => window.__studio.state.saved.revision > r, { timeout: 30000 }, rev);
  assert.equal((await editClips()).length, 7);
  assert.equal(await clipsDrawn(), 7);
  // the reload swaps a hidden frame in: there is always a frame on screen
  const frames = await page.evaluate(async () => { const seen = []; for (let i = 0; i < 40; i++) { seen.push(document.querySelectorAll('#frame iframe').length); await new Promise((r) => setTimeout(r, 50)); } return seen; });
  assert.ok(frames.every((n) => n >= 1), 'never blank');
  await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
  await page.waitForFunction(() => window.__studio.state.edit.clips.length === 6, { timeout: 30000 });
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

const inspector = () => page.evaluate(() => { const s = window.__studio, k = [...s.state.sel][0]; return { sel: [...s.state.sel], scene: s.view.lay[k]?.scene ?? null, title: document.querySelector('.insp-title')?.textContent, kicker: document.querySelector('.insp-kicker')?.textContent, caption: document.querySelector('.kv dd')?.textContent ?? null, beat: k != null ? s.timeline.hooks.beatOf(s.view.lay[k].scene)?.caption ?? null : null, tags: [...document.querySelectorAll('.insp-head .tags .tag')].map((t) => t.textContent) }; });
const ctrlZ = async () => { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control'); };
const flat = (v) => [].concat(v ?? []).join('');

test('the inspector shows the selected clip after a reorder and after an undo, tags included', { skip, timeout: 90000 }, async () => {
  await page.evaluate(() => { window.__studio.timeline.fit(false); window.__studio.timeline.hooks.select(new Set([1])); });
  const scene = (await inspector()).scene, n = (await sceneOrder()).length;
  let rev = await page.evaluate(() => window.__studio.state.saved.revision);
  // what a drag does: the new clips, and the moved clip selected where it landed
  await page.evaluate((n) => { const s = window.__studio, cl = s.view.lay.map(({ scene, in: i, out, speed }) => ({ scene, in: i, out, speed })); const [m] = cl.splice(1, 1); cl.push(m); s.timeline.hooks.commit(cl, { label: 'Moved', select: [n - 1] }); }, n);
  let i = await inspector();
  assert.deepEqual([i.sel, i.scene, i.title], [[n - 1], scene, scene], 'the clip that moved, at once');
  assert.match(i.kicker, new RegExp(`clip ${n} of ${n}`));
  if (i.beat) assert.ok(i.caption.includes(flat(i.beat).slice(0, 12)), `its storyboard (${i.caption})`);
  await settled(rev);
  rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await ctrlZ();
  await page.waitForFunction((r) => window.__studio.state.saved.revision > r, { timeout: 10000 }, rev);
  i = await inspector();
  assert.deepEqual([i.sel, i.scene, i.title], [[1], scene, scene], 'the selection follows the clip back');
  // a speed tag comes with a speed change and goes with its undo
  rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await page.evaluate(() => { const s = window.__studio, cl = s.view.lay.map(({ scene, in: i, out, speed }) => ({ scene, in: i, out, speed })); cl[1].speed = 2; s.commit({ ...s.state.edit, clips: cl }); });
  assert.ok((await inspector()).tags.includes('2×'));
  await settled(rev);
  rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await ctrlZ();
  await page.waitForFunction((r) => window.__studio.state.saved.revision > r, { timeout: 10000 }, rev);
  assert.ok(!(await inspector()).tags.includes('2×'), 'no speed tag after the undo');
});

test('text boxes show the text after an undo, focus and blur write nothing, and an empty text warns', { skip, timeout: 90000 }, async () => {
  await page.evaluate(() => window.__studio.timeline.hooks.select(new Set()));
  const box = async () => (await page.$$('.tx textarea'))[0];
  const orig = await page.$eval('.tx textarea', (t) => t.value);
  let rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await (await box()).focus();
  await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
  await page.keyboard.type('Shipkit'); await page.keyboard.press('Enter');
  await page.waitForFunction((r) => window.__studio.state.saved.revision > r, { timeout: 10000 }, rev);
  assert.ok(Object.values(await page.evaluate(() => window.__studio.state.edit.text)).includes('Shipkit'));
  rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await ctrlZ();
  await page.waitForFunction((r) => window.__studio.state.saved.revision > r, { timeout: 10000 }, rev);
  assert.equal(await page.$eval('.tx textarea', (t) => t.value), orig, 'the box shows the text the edit has now');
  rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await (await box()).focus(); await sleep(100); await page.evaluate(() => document.activeElement.blur()); await sleep(1200);
  assert.equal(await page.evaluate(() => window.__studio.state.saved.revision), rev, 'focus and blur saved nothing');
  assert.deepEqual(await page.evaluate(() => window.__studio.state.edit.text), {});
  await (await box()).focus();
  await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control'); await page.keyboard.press('Backspace');
  assert.match(await page.$eval('.tx-warn:not([hidden])', (w) => w.textContent), /Empty: this text will disappear/);
  await page.keyboard.press('Escape');
  assert.equal(await page.$eval('.tx textarea', (t) => t.value), orig, 'Escape puts back what it showed');
  assert.equal(await page.$('.tx-warn:not([hidden])'), null);
});

test('a render that ended never goes back to rendering', { skip, timeout: 20000 }, async () => {
  const r = await page.evaluate(() => {
    const s = window.__studio;
    s.upsertRender({ id: 'render-test-1', state: 'running', progress: 0.03, frame: 3, frames: 100, format: '16:9', at: Date.now() });
    s.upsertRender({ id: 'render-test-1', state: 'failed', cancelled: true, error: 'cancelled', progress: 0.03 });
    s.upsertRender({ id: 'render-test-1', state: 'running', progress: 0.04, frame: 4, frames: 100 }); // a late progress line
    return { state: s.state.renders.find((x) => x.id === 'render-test-1').state, btn: document.querySelector('.render-btn').textContent };
  });
  assert.equal(r.state, 'failed');
  assert.doesNotMatch(r.btn, /%|Starting/);
  assert.match(r.btn, /Render\s*16:9/, 'and the button says which format renders');
});

test('the same toast again counts up on it, and at most three are shown', { skip, timeout: 20000 }, async () => {
  const r = await page.evaluate(async () => {
    const s = window.__studio;
    for (let i = 0; i < 4; i++) s.toast('The page changed: reloading', { timeout: 5000 });
    const one = s.toasts().filter((t) => t.message === 'The page changed: reloading');
    for (let i = 0; i < 5; i++) s.toast(`Toast ${i}`, { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 300));
    return { one, shown: s.toasts().length, onScreen: document.querySelectorAll('#toasts .toast:not(.out)').length };
  });
  assert.deepEqual(r.one.map((t) => t.count), [4]);
  assert.ok(r.shown <= 3 && r.onScreen <= 3, `${r.shown} toasts shown`);
});

test('a genre from the Score menu plays at the bpm the menu shows', { skip, timeout: 90000 }, async () => {
  await page.click('button.picker[aria-label="Score"]');
  const shown = await page.evaluate(() => { const b = [...document.querySelectorAll('.mi')].find((x) => /Cinematic/.test(x.textContent)); return parseInt(b.querySelector('.mi-meta').textContent); });
  const rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await page.evaluate(() => [...document.querySelectorAll('.mi')].find((x) => /Cinematic/.test(x.textContent)).click());
  await settled(rev);
  await page.waitForFunction(() => window.__studio.state.loaded.tracks.score?.genre === 'cinematic', { timeout: 30000 });
  const r = await page.evaluate(() => ({ edit: window.__studio.state.edit.score, page: window.__studio.state.loaded.tracks.score.bpm, btn: document.querySelector('button.picker[aria-label="Score"]').textContent }));
  assert.deepEqual(r.edit, { genre: 'cinematic', bpm: shown });
  assert.equal(Math.round(r.page), shown, 'the page plays it at that bpm');
  assert.match(r.btn, new RegExp(`cinematic · ${shown}`));
  const rev2 = await page.evaluate(() => window.__studio.state.saved.revision);
  await page.evaluate(() => { const s = window.__studio; s.commit({ ...s.state.edit, score: null }); });
  await settled(rev2);
});

test('a broken edit.json shows a lasting warning until it is valid again', { skip, timeout: 20000 }, async () => {
  const emit = (event, data) => page.evaluate((b) => fetch('/dev/emit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }), { event, data });
  const rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await emit('edit', { revision: rev, by: 'file', error: 'C:\\proj\\edit.json: not valid JSON (Unexpected token o)' });
  await page.waitForFunction(() => !document.querySelector('#banner').hidden, { timeout: 5000 });
  const text = await page.$eval('#banner', (b) => b.textContent);
  assert.match(text, /edit\.json has an error: not valid JSON/);
  assert.match(text, /keeps your last good edit/);
  assert.ok(!/C:\\proj/.test(text), 'without the path');
  await sleep(4500);
  assert.equal(await page.$eval('#banner', (b) => b.hidden), false, 'it lasts');
  await emit('edit', { revision: rev, by: 'file', error: null, fixed: true });
  await page.waitForFunction(() => document.querySelector('#banner').hidden, { timeout: 5000 });
});

test('requests nobody is working on can be dismissed', { skip, timeout: 20000 }, async () => {
  const id = await page.evaluate(() => fetch('/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'An old request nobody will work', manual: true }) }).then((r) => r.json()).then((r) => r.id));
  await page.waitForFunction((id) => document.querySelector(`.req[data-id="${id}"] .req-x`), { timeout: 5000 }, id);
  await page.click(`.req[data-id="${id}"] .req-x`);
  await page.waitForFunction((id) => !document.querySelector(`.req[data-id="${id}"]`), { timeout: 5000 }, id);
  assert.ok(!(await page.evaluate(() => fetch('/api/requests').then((r) => r.json()))).some((r) => r.id === id));
});

test('Bake asks first, listing what it bakes, and is off when there is nothing to bake', { skip, timeout: 60000 }, async () => {
  await page.evaluate(() => window.__studio.timeline.hooks.select(new Set()));
  const bakeBtn = () => page.evaluate(() => { const b = [...document.querySelectorAll('.insp-scroll button')].find((x) => /Bake into page/.test(x.textContent)); return { disabled: b.disabled }; });
  if (!(await page.evaluate(() => JSON.stringify(window.__studio.state.edit) === JSON.stringify({ version: 1, clips: [], text: {}, style: null, score: null, mute: { sfx: false, music: false, voice: false } })))) {
    const rev = await page.evaluate(() => window.__studio.state.saved.revision);
    await page.evaluate(() => window.__studio.commit({ version: 1, clips: [], text: {}, style: null, score: null, mute: { sfx: false, music: false, voice: false } }));
    await settled(rev);
  }
  assert.equal((await bakeBtn()).disabled, true, 'an empty edit has nothing to bake');
  const rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await page.evaluate(() => { const s = window.__studio, key = s.state.loaded.tracks.texts[0].key; s.commit({ ...s.state.edit, style: 'pitch', text: { [key]: 'New words' } }); });
  await settled(rev);
  assert.equal((await bakeBtn()).disabled, false);
  await page.evaluate(() => [...document.querySelectorAll('.insp-scroll button')].find((x) => /Bake into page/.test(x.textContent)).click());
  await page.waitForSelector('.modal .bake-list');
  const list = await page.$$eval('.modal .bake-list li', (l) => l.map((x) => x.textContent));
  assert.deepEqual(list, ['Text1 text rewritten', 'Stylepitch']);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.modal'), { timeout: 5000 }).catch(() => {});
  assert.equal(await page.$('.modal'), null, 'Cancel asks nothing');
  const rev2 = await page.evaluate(() => window.__studio.state.saved.revision);
  await page.evaluate(() => window.__studio.commit({ version: 1, clips: [], text: {}, style: null, score: null, mute: { sfx: false, music: false, voice: false } }));
  await settled(rev2);
});

test('a double-click on a clip (real mouse events) zooms to it', { skip, timeout: 30000 }, async () => {
  await page.evaluate(() => window.__studio.timeline.fit(false));
  const k = await clipAt(2);
  await page.mouse.click(k.x, k.y, { count: 2 });
  await sleep(450); // the zoom eases in
  const r = await page.evaluate(() => { const tl = window.__studio.timeline, c = window.__studio.view.lay[2]; return { x0: tl.X(c.start), x1: tl.X(c.start + c.len), w: tl.w }; });
  assert.ok(r.x0 >= 0 && r.x0 < 80 && r.x1 <= r.w && r.x1 > r.w - 120, `the clip fills the view: ${r.x0.toFixed(0)}–${r.x1.toFixed(0)} of ${r.w}`);
  await page.evaluate(() => { window.__studio.timeline.fit(false); window.__studio.timeline.hooks.select(new Set()); });
});

test('the timeline fits again when an edit leaves the video filling less than half of it', { skip, timeout: 60000 }, async () => {
  const rev = await page.evaluate(async () => {
    const s = window.__studio, tl = s.timeline, rev = s.state.saved.revision;
    tl.zoomTo(tl.fitNow() * 1.25, 0, false);
    await new Promise((r) => setTimeout(r, 450)); // a zoom of the user's is left alone while it happens
    const l = s.view.lay, D = s.view.D; // one short clip: a fifth of the video
    s.commit({ ...s.state.edit, clips: [{ scene: l[0].scene, in: l[0].in, out: l[0].in + D / 5, speed: 1 }] });
    return rev;
  });
  const r = await page.evaluate(() => { const tl = window.__studio.timeline; return { fit: Math.abs(tl.pps - tl.fitNow()) < 1e-6, end: tl.X(window.__studio.view.D), w: tl.w }; });
  assert.ok(r.fit && Math.abs(r.end - (r.w - 40)) < 1, `fitted again: the video ends at ${r.end} of ${r.w}`);
  await settled(rev);
  await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
  await page.waitForFunction(() => window.__studio.view.lay.length > 1 && !document.querySelector('#frame iframe.next'), { timeout: 20000 });
});

test('the filmstrip keeps the previous frames while a new set fills, and never stretches a far one', { skip, timeout: 30000 }, async () => {
  const r = await page.evaluate(async () => {
    const tl = window.__studio.timeline, { state, emit } = await import('/studio/state.js');
    const saved = { thumbs: state.thumbs, ts: { ...tl.ts }, imgs: new Map(tl.imgs) };
    const set = (key, times) => times.map((t) => ({ t, url: `/thumbs/${key}/${t.toFixed(2)}.jpg` }));
    const fake = (list, ok) => { for (const x of list) tl.imgs.set(x.url, { img: new Image(), ok, t: 0 }); };
    const all = [...Array(21)].map((_, i) => i * 0.5), A = set('aaaa', all), B = set('bbbb', [0, 10]), C = set('cccc', [0]);
    // stand-ins for loaded (or loading) images, added as each set arrives (older sets are let go)
    const src = (list) => list.map((im) => [...tl.imgs].find(([, v]) => v === im)?.[0]);
    const out = {};
    try {
      fake(A, true); state.thumbs = A; emit('thumbs');
      out.a5 = src(tl.framesAt(5));
      fake(B, false); state.thumbs = B; emit('thumbs'); // a new look: two frames of it so far
      out.keys = [tl.ts.prev?.key, tl.ts.cur.key];
      out.b5 = src(tl.framesAt(5)); // nothing of the new set near 5 s: the old frame
      out.b0 = src(tl.framesAt(0)); // the new frame is not loaded yet: the old one
      tl.imgs.get(B[0].url).ok = true;
      out.b0loaded = src(tl.framesAt(0)); // loaded (no fade here): the new one alone
      state.thumbs = []; emit('thumbs'); fake(C, false); state.thumbs = C; emit('thumbs'); // another look while B was filling
      out.keys2 = [tl.ts.prev?.key, tl.ts.cur.key];
      out.c5 = src(tl.framesAt(5)); // B has nothing near 5 s and A is gone: a placeholder
      out.prunedA = A.every((x) => !tl.imgs.has(x.url));
    } finally {
      state.thumbs = saved.thumbs; tl.ts = saved.ts; tl.imgs = saved.imgs; tl.draw();
    }
    return out;
  });
  assert.deepEqual(r.a5, ['/thumbs/aaaa/5.00.jpg']);
  assert.deepEqual(r.keys, ['aaaa', 'bbbb']);
  assert.deepEqual(r.b5, ['/thumbs/aaaa/5.00.jpg'], 'the previous set fills the gap');
  assert.deepEqual(r.b0, ['/thumbs/aaaa/0.00.jpg']);
  assert.deepEqual(r.b0loaded, ['/thumbs/bbbb/0.00.jpg']);
  assert.deepEqual(r.keys2, ['bbbb', 'cccc']);
  assert.deepEqual(r.c5, [], 'no frame from 5 s away: a placeholder tile');
  assert.ok(r.prunedA, 'the images of older sets are let go');
});

test('the shortcut sheet focuses its close button, and the render player fits a 1280×720 window', { skip, timeout: 30000 }, async () => {
  await page.setViewport({ width: 1280, height: 720 });
  try {
    await page.focus('#tl-focus'); await page.keyboard.press('?'); await sleep(250);
    const sheet = await page.evaluate(() => ({ focus: document.activeElement?.getAttribute('aria-label'), rows: [...document.querySelectorAll('.key-row')].map((r) => r.textContent) }));
    assert.equal(sheet.focus, 'Close');
    assert.ok(sheet.rows.some((t) => /Select more clips/.test(t) && /⇧ click/.test(t)), 'it lists ⇧-click');
    for (const want of [/Reorder/, /Trim/, /Retime/, /Snap off/]) assert.ok(sheet.rows.some((t) => want.test(t)), `it lists ${want}`);
    await page.keyboard.press('Escape'); await sleep(250);
    const r = await page.evaluate(async () => {
      const { modal, h } = await import('/studio/ui.js');
      const v = h('video', { width: '1920', height: '1080' }); // a render: its own size before it loads
      const m = modal(h('div.player', h('div.modal-h', h('h2', 'studio-20261227-042920.mp4'), h('button.icon-btn', { type: 'button', 'aria-label': 'Close' })), v), { label: 'Play the render' });
      await new Promise((r) => setTimeout(r, 300));
      const box = m.box.getBoundingClientRect(), close = m.box.querySelector('[aria-label="Close"]').getBoundingClientRect(), vr = v.getBoundingClientRect();
      const out = { box: [box.left, box.top, box.right, box.bottom], close: [close.left, close.top, close.right, close.bottom], video: [vr.width, vr.height], scroll: [m.box.scrollWidth - m.box.clientWidth, m.box.scrollHeight - m.box.clientHeight] };
      m.close(); return out;
    });
    assert.ok(r.box[0] >= 0 && r.box[1] >= 0 && r.box[2] <= 1280 && r.box[3] <= 720, `the player is on screen: ${r.box}`);
    assert.ok(r.close[2] <= r.box[2] && r.close[3] <= r.box[3] && r.close[0] >= r.box[0], 'its Close button is inside it');
    assert.deepEqual(r.scroll, [0, 0], 'nothing overflows');
    assert.ok(Math.abs(r.video[0] / r.video[1] - 16 / 9) < 0.02, `the video keeps its shape: ${r.video}`);
  } finally { await page.setViewport({ width: 1440, height: 900 }); await sleep(300); }
});

test('a reload in a background tab still swaps the new page in (no animation frames there)', { skip, timeout: 30000 }, async () => {
  const r = await page.evaluate(async () => {
    const { painted } = await import('/studio/preview.js');
    const raf = window.requestAnimationFrame; window.requestAnimationFrame = () => 0; // a tab in the background
    try { const t0 = performance.now(); await painted(60); return performance.now() - t0; } finally { window.requestAnimationFrame = raf; }
  });
  assert.ok(r < 1000, `it went on after ${r} ms`);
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

test('the format, the playhead, the loop and the zoom are kept for the project across a reload', { skip, timeout: 120000 }, async () => {
  await page.click('.seg [data-f="9:16"]');
  await page.waitForFunction(() => !document.querySelector('#frame iframe.next') && window.__studio.state.loaded.H > window.__studio.state.loaded.W, { timeout: 60000 });
  await page.evaluate(() => { const s = window.__studio; s.setTime(3.3); s.state.loop = { on: true, in: 2, out: 5 }; s.timeline.zoomTo(s.timeline.pps * 3, 0, false, 120); s.persistNow(); });
  const want = await page.evaluate(() => ({ pps: Math.round(window.__studio.timeline.pps) }));
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => window.__studio?.state.loaded && !document.body.classList.contains('is-loading'), { timeout: 90000 });
  await sleep(500);
  const r = await page.evaluate(() => { const s = window.__studio; return { format: s.state.format, time: +s.state.time.toFixed(2), loop: s.state.loop, pps: Math.round(s.timeline.pps), btn: document.querySelector('.render-btn').textContent }; });
  assert.deepEqual([r.format, r.time, r.loop], ['9:16', 3.3, { on: true, in: 2, out: 5 }]);
  assert.equal(r.pps, want.pps, 'the zoom');
  assert.match(r.btn, /Render\s*9:16/, 'and Render says it renders 9:16');
  // back as it was
  await page.click('.seg [data-f="16:9"]');
  await page.evaluate(() => { const s = window.__studio; s.state.loop = { on: false, in: null, out: null }; s.setTime(0); s.persistNow(); });
  await page.waitForFunction(() => !document.querySelector('#frame iframe.next') && window.__studio.state.loaded.W > window.__studio.state.loaded.H, { timeout: 60000 });
});

test("the preview keeps the voice's pitch at another speed, as the render's atempo does", async () => {
  const { stretch } = await import('../studio/audio.js');
  const rate = 48000, n = rate * 3, x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / rate);
  for (const speed of [0.5, 1.5, 2]) {
    const [y] = stretch([x], rate, 0, n, speed);
    assert.ok(Math.abs(y.length - n / speed) <= 1, `${speed}×: ${y.length} samples`);
    let zc = 0; const a = Math.floor(y.length * 0.2), b = Math.floor(y.length * 0.8);
    for (let i = a + 1; i < b; i++) if (y[i - 1] < 0 && y[i] >= 0) zc++;
    const hz = zc / ((b - a) / rate);
    assert.ok(Math.abs(hz - 220) < 3, `${speed}×: ${hz.toFixed(1)} Hz, not 220`);
  }
});

// ---------------------------------------------------------------- the review (studio/review.js)
const devPost = (path, body) => page.evaluate((p, b) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b ?? {}) }).then(async (r) => ({ status: r.status, body: await r.json() })), path, body);
const devCalls = () => page.evaluate(() => fetch('/dev/calls').then((r) => r.json()));
const frameSettled = () => page.waitForFunction(() => !document.querySelector('#frame iframe.next'), { timeout: 30000, polling: 100 });
/** No proposals, no requests, the empty edit, out of the review. */
async function freshReview() {
  await page.evaluate(async () => {
    const s = window.__studio; s.review.flushRejects(); s.review.close({ quiet: true });
    for (const p of await fetch('/api/proposals').then((r) => r.json())) await fetch(`/api/proposals/${p.id}`, { method: 'DELETE' });
    for (const r of await fetch('/api/requests').then((r) => r.json())) await fetch(`/api/requests/${r.id}`, { method: 'DELETE' });
    const e = s.state.edit;
    if (e.clips.length || Object.keys(e.text).length || e.style || e.score || e.mute.sfx || e.mute.music || e.mute.voice) {
      const rev = s.state.saved.revision;
      s.commit({ version: 1, clips: [], text: {}, style: null, score: null, mute: { sfx: false, music: false, voice: false } });
      await new Promise((res) => { const t = setInterval(() => { if (s.state.saved.revision > rev) { clearInterval(t); res(); } }, 30); setTimeout(() => { clearInterval(t); res(); }, 8000); });
    }
  });
  await page.waitForFunction(() => window.__studio.state.proposals.every((p) => p.state !== 'open'), { timeout: 20000, polling: 100 });
  await frameSettled();
}
/** An agent's proposal through the mock, as the real server takes one; waits for the UI to have it. */
async function proposeOne(b) {
  const r = await devPost('/dev/propose', b);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ids = r.body.proposals.map((p) => p.id);
  await page.waitForFunction((ids) => ids.every((id) => window.__studio.state.proposals.some((p) => p.id === id)), { timeout: 5000, polling: 100 }, ids);
  return r.body.proposals;
}
const reviewState = () => page.evaluate(() => { const r = window.__studio.state.review; return r && { id: r.id, side: r.side, conflict: !!r.conflict, rows: r.rows.length, picks: r.picks && [...r.picks] }; });
const tighter = { title: 'Tighter hook', note: 'Faster in.', ops: [{ op: 'speed', clip: 'hook', speed: 1.4 }, { op: 'move', clip: 'proof', before: 'moment' }, { op: 'length', clip: 'end', seconds: 4 }] };

test('the native timeline the UI posts carries the page\'s own words for the agent', { skip, timeout: 20000 }, async () => {
  const n = (await devCalls()).native.at(-1);
  assert.ok(n, 'the UI posted /api/native');
  assert.ok(n.scenes.length > 1, 'the scenes the timeline shows');
  assert.ok(Array.isArray(n.texts) && n.texts.length > 0, 'the texts');
  for (const t of n.texts) { assert.equal(typeof t.key, 'string'); assert.equal(typeof t.text, 'string'); assert.ok('scene' in t); }
  assert.ok(n.texts.some((t) => t.text === 'a palette'), 'the page\'s own words, not an edited text');
});

test('proposals render as cards, a variant group as tabs, and the Ask header counts them', { skip, timeout: 30000 }, async () => {
  await freshReview();
  await proposeOne(tighter);
  await proposeOne({ variants: [{ title: 'Calmer end', ops: [{ op: 'length', clip: 'end', seconds: 6.5 }] }, { title: 'No outro', ops: [{ op: 'delete', clip: 'end' }] }] });
  await page.evaluate(() => { const b = document.querySelector('.rv-sugg'); if (b.classList.contains('collapsed')) document.querySelector('.rv-sugg-t').click(); });
  const v = await page.evaluate(() => ({
    cards: document.querySelectorAll('.rv-card').length,
    tabs: [...document.querySelectorAll('.rv-card .rv-tab')].map((t) => t.textContent),
    titles: [...document.querySelectorAll('.rv-card')].map((c) => c.textContent),
    badge: document.querySelector('.rv-badge')?.textContent,
  }));
  assert.equal(v.cards, 2, 'one card each, the variants in one');
  assert.equal(v.tabs.length, 2);
  assert.match(v.tabs.join(' '), /Calmer end/);
  assert.ok(v.titles.some((t) => /Tighter hook/.test(t) && /3 changes|Sped up hook/.test(t)), v.titles.join(' | '));
  assert.match(v.badge || '', /3/);
});

test('review mode: After loads the proposal\'s edit in the preview, B shows Before, the clips are marked and editing pauses', { skip, timeout: 60000 }, async () => {
  const id = await page.evaluate(() => window.__studio.state.proposals.find((p) => p.title === 'Tighter hook').id);
  const want = await page.evaluate((id) => window.__studio.state.proposals.find((p) => p.id === id).edit, id);
  await page.evaluate((id) => document.querySelector(`.rv-card[data-id="${id}"] .rv-review`)?.click() ?? window.__studio.review.open(id), id);
  await page.waitForFunction(() => window.__studio.state.review && document.body.classList.contains('reviewing') && document.querySelector('.rv-bar'), { timeout: 5000, polling: 100 });
  assert.equal((await reviewState()).side, 'after');
  // the second frame holds the proposal's edit, and is the one on screen
  await page.waitForFunction(() => { const f = document.querySelector('#frame iframe.alt'); return f && !f.classList.contains('behind') && window.__studio.altLoaded; }, { timeout: 30000, polling: 100 });
  const alt = await page.evaluate(() => { const f = document.querySelector('#frame iframe.alt'); return { src: f.src, edit: f.contentWindow.TRAILERKIT_EDIT }; });
  assert.match(alt.src, /[?&]edit=/);
  assert.deepEqual(alt.edit.clips, want.clips, 'the page in the preview plays the proposal');
  const lens = await page.evaluate(() => window.__studio.view.lay.map((c) => +c.len.toFixed(2)));
  assert.equal(lens[0], 3, 'the timeline shows After: the hook at 1.4×');
  assert.ok(await page.evaluate(() => !!window.__studio.review.mark(0)), 'the changed clip is marked');
  // B: the current edit, on the main frame, at once
  await page.keyboard.press('b');
  assert.equal((await reviewState()).side, 'before');
  assert.ok(await page.evaluate(() => document.querySelector('#frame iframe.alt').classList.contains('behind') && document.body.classList.contains('rv-before')));
  assert.equal(await page.evaluate(() => +window.__studio.view.lay[0].len.toFixed(2)), 4.2, 'Before: the hook as it is');
  await page.keyboard.press('b');
  assert.equal((await reviewState()).side, 'after');
  // edits wait while reviewing
  const rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await page.keyboard.press('Delete'); await sleep(300);
  assert.equal(await page.evaluate(() => window.__studio.state.saved.revision), rev, 'no edit while reviewing');
  // Esc leaves
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.__studio.state.review && !document.body.classList.contains('reviewing'), { timeout: 3000, polling: 100 });
  assert.equal(await page.evaluate(() => +window.__studio.view.lay[0].len.toFixed(2)), 4.2);
  assert.equal(await page.$$eval('#frame iframe.alt', (f) => f.length), 0, 'the second frame goes with the review');
});

test('Enter accepts the whole proposal with an empty body, leaves the review, and Undo is offered', { skip, timeout: 30000 }, async () => {
  const id = await page.evaluate(() => window.__studio.state.proposals.find((p) => p.title === 'Tighter hook').id);
  const rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await page.evaluate((id) => window.__studio.review.open(id), id);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Enter');
  await page.waitForFunction((r) => window.__studio.state.saved.revision > r && !window.__studio.state.review, { timeout: 20000, polling: 100 }, rev);
  const call = (await devCalls()).accept.at(-1);
  assert.equal(call.id, id); assert.deepEqual(call.body, {});
  assert.deepEqual(await page.evaluate(() => window.__studio.view.lay.map((c) => c.scene)), ['hook', 'proof', 'moment', 'moment-2', 'proof-2', 'end']);
  assert.equal(await page.evaluate((id) => window.__studio.state.proposals.find((p) => p.id === id).state, id), 'accepted');
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.toast')].some((t) => /Accepted/.test(t.textContent) && /Undo Tighter hook/.test(t.textContent))), 'Undo names the step');
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('button[data-tip]')].some((b) => b.dataset.tip === 'Undo Tighter hook')), 'and so does the Undo button');
});

test('a partial accept sends the ticked steps\' indexes', { skip, timeout: 30000 }, async () => {
  await freshReview();
  const [p] = await proposeOne(tighter);
  await page.evaluate((id) => window.__studio.review.open(id), p.id);
  await page.waitForSelector('.rv-cb');
  await page.$$eval('.rv-cb', (c) => c[1].click()); // leave out the move
  assert.deepEqual((await reviewState()).picks, [0, 2]);
  assert.match(await page.$eval('.rv-bar .rv-accept', (b) => b.textContent), /Accept 2 of 3/);
  const rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await page.evaluate(() => document.querySelector('.rv-bar .rv-accept').click());
  await page.waitForFunction((r) => window.__studio.state.saved.revision > r && !window.__studio.state.review, { timeout: 20000, polling: 100 }, rev);
  assert.deepEqual((await devCalls()).accept.at(-1).body, { ops: [0, 2] });
  const lay = await page.evaluate(() => window.__studio.view.lay.map((c) => [c.scene, +c.len.toFixed(2)]));
  assert.deepEqual(lay.map((c) => c[0]), ['hook', 'moment', 'proof', 'moment-2', 'proof-2', 'end'], 'not moved');
  assert.equal(lay[0][1], 3); assert.equal(lay.at(-1)[1], 4);
});

test('reject hides it at once and is sent when its Undo runs out', { skip, timeout: 30000 }, async () => {
  await freshReview();
  const [p] = await proposeOne({ title: 'Slower end', ops: [{ op: 'speed', clip: 'end', speed: 0.8 }] });
  await page.evaluate((id) => window.__studio.review.open(id), p.id);
  // the click and the checks in one go: the Undo window is 5 s, and a loaded machine can spend that on round trips
  const now = await page.evaluate(async (id) => {
    document.querySelector('.rv-bar .rv-reject').click();
    const state = (await fetch('/api/proposals').then((r) => r.json())).find((x) => x.id === id).state;
    return { state, cards: document.querySelectorAll(`.rv-card[data-id="${id}"]`).length };
  }, p.id);
  assert.equal(now.state, 'open', 'not yet sent');
  assert.equal(now.cards, 0, 'its card goes');
  assert.equal(await reviewState(), null, 'out of the review');
  await page.evaluate(() => window.__studio.review.flushRejects());
  await page.waitForFunction(async (id) => (await fetch('/api/proposals').then((r) => r.json())).find((x) => x.id === id).state === 'rejected', { timeout: 5000, polling: 100 }, p.id);
});

test('a suggestion that answers a note names that note, on its card and in its review', { skip, timeout: 60000 }, async () => {
  await freshReview();
  await page.evaluate(() => window.__studio.setTime(1));
  await page.focus('#tl-focus'); await page.keyboard.press('m');
  await page.keyboard.type('The logo lands late'); await page.keyboard.press('Enter'); await page.keyboard.press('Escape');
  const note = await page.waitForFunction(async () => (await fetch('/api/notes').then((r) => r.json())).notes.find((n) => n.text === 'The logo lands late'), { timeout: 10000, polling: 100 }).then((h) => h.jsonValue());
  try {
    const [p] = await proposeOne({ title: 'Logo on the beat', answers: note.id, ops: [{ op: 'speed', clip: 1, speed: 1.25 }] });
    const cardSays = await page.waitForFunction((id) => document.querySelector(`.rv-card[data-id="${id}"] .rv-req`)?.textContent || null, { timeout: 10000, polling: 100 }, p.id).then((h) => h.jsonValue());
    assert.match(cardSays, /The logo lands late/, 'the card names the note, not the request');
    await page.evaluate((id) => window.__studio.review.open(id), p.id);
    const asked = await page.$eval('.rv-asked', (e) => e.textContent);
    assert.match(asked, /^Your note at 00:01:00/); assert.match(asked, /The logo lands late/);
    await page.evaluate(() => window.__studio.review.close({ quiet: true }));
  } finally {
    await page.evaluate((id) => fetch(`/api/notes/${id}`, { method: 'DELETE' }), note.id);
  }
});

test('accepting one variant marks the others rejected', { skip, timeout: 30000 }, async () => {
  await freshReview();
  const ps = await proposeOne({ variants: [{ title: 'Calmer end', ops: [{ op: 'length', clip: 'end', seconds: 6.5 }] }, { title: 'Faster end', ops: [{ op: 'speed', clip: 'end', speed: 1.5 }] }, { title: 'No outro', ops: [{ op: 'delete', clip: 'end' }] }] });
  await page.evaluate((id) => window.__studio.review.open(id), ps[0].id);
  await page.keyboard.press('2'); // the second variant
  assert.equal((await reviewState()).id, ps[1].id);
  const rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await page.evaluate(() => document.querySelector('.rv-bar .rv-accept').click());
  await page.waitForFunction((r) => window.__studio.state.saved.revision > r, { timeout: 20000, polling: 100 }, rev);
  const st = await page.evaluate((ids) => ids.map((id) => window.__studio.state.proposals.find((p) => p.id === id).state), ps.map((p) => p.id));
  assert.deepEqual(st, ['rejected', 'accepted', 'rejected']);
  assert.equal(await page.$$eval('.rv-card', (c) => c.length), 0, 'no card left');
});

test('a proposal the timeline moved past: 409, then "Review against the current edit" takes the steps that still apply', { skip, timeout: 60000 }, async () => {
  await freshReview();
  const [p] = await proposeOne({ title: 'Slower proof', ops: [{ op: 'speed', clip: 'proof-2', speed: 0.8 }, { op: 'length', clip: 'end', seconds: 4 }] });
  // the timeline moves on: the clip it changes is gone
  await page.evaluate(async () => { const s = window.__studio, rev = s.state.saved.revision; s.commit({ ...s.state.edit, clips: s.view.lay.filter((c) => c.scene !== 'proof-2').map(({ scene, in: i, out, speed }) => ({ scene, in: i, out, speed })) }); await new Promise((r) => { const t = setInterval(() => { if (s.state.saved.revision > rev) { clearInterval(t); r(); } }, 30); }); });
  await frameSettled();
  await page.evaluate((id) => window.__studio.review.open(id), p.id);
  await page.evaluate(() => document.querySelector('.rv-bar .rv-accept').click());
  await page.waitForFunction(() => window.__studio.state.review?.conflict, { timeout: 5000, polling: 100 });
  assert.match(await page.$eval('.rv-panel', (e) => e.textContent), /The timeline changed since this was proposed/);
  const btn = await page.$$eval('button', (b) => b.filter((x) => /Review against the current edit/.test(x.textContent)).length);
  assert.ok(btn >= 1);
  await page.evaluate(() => [...document.querySelectorAll('button')].find((x) => /Review against the current edit/.test(x.textContent)).click());
  const r = await reviewState();
  assert.equal(r.conflict, false); assert.equal(r.rows, 2); assert.deepEqual(r.picks, [1], 'only the step that still applies');
  assert.match(await page.$eval('.rv-row.dead', (e) => e.textContent), /no longer applies/);
  await page.waitForFunction(() => { const b = document.querySelector('.rv-bar .rv-accept'); return b && !b.disabled; }, { timeout: 5000, polling: 100 });
  const rev = await page.evaluate(() => window.__studio.state.saved.revision);
  await page.evaluate(() => document.querySelector('.rv-bar .rv-accept').click());
  await page.waitForFunction((r) => window.__studio.state.saved.revision > r && !window.__studio.state.review, { timeout: 20000, polling: 100 }, rev).catch(async (e) => { throw new Error(e.message + ' ' + JSON.stringify({ calls: (await devCalls()).accept.slice(-2), rev, now: await page.evaluate(() => [window.__studio.state.saved.revision, !!window.__studio.state.review, window.__studio.view.lay.map((c) => c.scene + ':' + c.len.toFixed(2)).join(' '), [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ')]) })); });
  assert.deepEqual((await devCalls()).accept.at(-1).body, { ops: [1] }, 'the steps that apply, as the contract has it');
  const lay = await page.evaluate(() => window.__studio.view.lay.map((c) => [c.scene, +c.len.toFixed(2)]));
  assert.ok(!lay.some((c) => c[0] === 'proof-2')); assert.equal(lay.at(-1)[1], 4);
  // the 409 the browser logs for the first accept is the test, not an error
  for (let i = errors.length - 1; i >= 0; i--) if (/409/.test(errors[i])) errors.splice(i, 1);
});

test('a request links to its proposals, and a running one\'s log says what it proposed', { skip, timeout: 30000 }, async () => {
  await freshReview();
  const rq = await page.evaluate(() => fetch('/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Try two endings', manual: true }) }).then((r) => r.json()));
  await page.waitForSelector(`.req[data-id="${rq.id}"]`);
  const started = new Date().toISOString();
  await devPost('/dev/emit', { event: 'request', data: { id: rq.id, state: 'working', note: null, runner: { agent: 'claude', name: 'Claude Code', started, finished: null }, event: { kind: 'tool', text: 'Reading the storyboard', t: started } } });
  await proposeOne({ variants: [{ title: 'Calmer end', ops: [{ op: 'length', clip: 'end', seconds: 6.5 }] }, { title: 'No outro', ops: [{ op: 'delete', clip: 'end' }] }], request: rq.id });
  await page.waitForFunction((id) => /2 suggestions/.test(document.querySelector(`.req[data-id="${id}"] .rv-reqp`)?.textContent || ''), { timeout: 5000, polling: 100 }, rq.id);
  assert.match(await page.$eval(`.req[data-id="${rq.id}"]`, (e) => e.textContent), /Proposed “(Calmer end|No outro)”/);
  await page.click(`.req[data-id="${rq.id}"] .rv-reqp`);
  await page.waitForFunction(() => window.__studio.state.review, { timeout: 3000, polling: 100 });
  await page.keyboard.press('Escape');
  await freshReview();
});

test('no console errors after editing', { skip }, () => assert.deepEqual(errors, []));
