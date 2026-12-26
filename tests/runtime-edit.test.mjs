// The studio's edit in the runtime (studio/CONTRACT.md §2): window.TRAILERKIT_EDIT changes the
// video's length, what seek(T) shows, where the sound effects and the score land, the scenes, the
// cuts, the texts and the style; ?studio=1 adds api.studio. A page without an edit is unchanged.
// Needs Chrome, Edge, Chromium or Brave, and GSAP from its CDN (as pages load it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { isAbsolute, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findBrowser } from '../lib/browser.mjs';
import { validateEdit, warp, unwarp, clipCuts, editDuration, layout } from '../lib/edit.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = pathToFileURL(join(ROOT, 'tests', 'fixtures', 'edit-page.html')).href;
const hasBrowser = (() => { try { const b = findBrowser(); return !!b && (!isAbsolute(b) || existsSync(b)); } catch { return false; } })();
const skip = !hasBrowser && 'no Chrome/Edge/Chromium/Brave';
const NATIVE = 12;
// a real page that uses fx.js (its screen effects: glitch, shake, zoom, whip, slices, leak)
const HYPE = pathToFileURL(join(ROOT, 'examples', 'styles', 'hype', 'index.html')).href;

// end (page 8–10) first, then intro twice as fast, then part of middle at half speed: 2 + 2 + 4 = 8 s
const EDIT = validateEdit({
  clips: [{ scene: 'end', in: 8, out: 10, speed: 1 }, { scene: 'intro', in: 0, out: 4, speed: 2 }, { scene: 'middle', in: 5, out: 7, speed: 0.5 }],
  text: { '#title': 'Ship it', '[data-tk-text="tagline"]': 'Tiny', '.tk-world>div:nth-of-type(4)>h2:nth-of-type(1)': 'Second, edited' },
  style: 'keynote',
}, { native: NATIVE });

async function open(browser, { edit, studio = false, url = PAGE } = {}) {
  const page = await browser.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  if (edit) await page.evaluateOnNewDocument((e) => { window.TRAILERKIT_EDIT = e; }, edit);
  await page.goto(url + (studio ? '?studio=1' : ''), { waitUntil: 'load' });
  await page.waitForFunction(() => window.trailerkit?.ready, { timeout: 30000 });
  assert.deepEqual(errors, []);
  return page;
}
const near = (a, b, msg, eps = 1e-3) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

test('an edit: duration, seek through the clips, sound effects, score, scenes, cuts, texts and style', { skip, timeout: 90000 }, async () => {
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await open(browser, { edit: EDIT, studio: true });
    const r = await page.evaluate(async () => {
      const tk = window.trailerkit, box = document.querySelector('#box'), world = document.querySelector('.tk-world');
      const state = () => ({ x: gsap.getProperty(box, 'x'), bg: getComputedStyle(document.querySelector('#bg')).backgroundColor, world: world.style.transform, card: getComputedStyle(document.querySelector('.card')).opacity });
      const Ts = [0, 0.5, 1, 1.999, 2, 2.5, 3, 3.999, 4, 5, 5.999, 6, 6.5, 7.5, 8];
      const seeks = [];
      for (const T of Ts) { await tk.seek(T); const v = state(); const p = tk.studio.warp(T); await tk.studio.seekNative(p); seeks.push({ T, p, v, n: state() }); }
      const words = (s) => document.querySelector(s).textContent.replace(/\u00a0/g, ' ');
      return {
        DURATION: tk.DURATION, dataDuration: document.querySelector('.tk-stage').getAttribute('data-duration'), seeks,
        unwarp: [0, 1, 4.5, 6, 8.5, 9.99, 10, 12].map((p) => tk.studio.unwarp(p)),
        scenes: tk.scenes(), cuts: tk.cuts(), score: tk.score, native: tk.studio.native,
        style: tk.style, styled: document.querySelector('.tk-stage').classList.contains('tk-style-keynote'),
        title: words('#title'), letters: document.querySelectorAll('#title .tk-ch').length, tagline: words('[data-tk-text="tagline"]'),
        second: words('.card:nth-of-type(4) h2'), first: words('.card:nth-of-type(3) h2'),
        tracks: tk.studio.tracks(), bar: !!document.querySelector('.tk-ui'), playing: tk.studio.playing(),
      };
    });
    // the length and the time maths, the same as lib/edit.mjs
    assert.equal(r.DURATION, 8); assert.equal(editDuration(EDIT.clips, NATIVE), 8);
    assert.equal(r.dataDuration, '8');
    for (const s of r.seeks) {
      near(s.p, warp(s.T, EDIT.clips, NATIVE), `warp(${s.T})`, 1e-9);
      near(s.v.x, 100 * s.p, `the box at video ${s.T} s shows page ${s.p} s`, 0.05);
      assert.deepEqual(s.v, s.n, `seek(${s.T}) draws the native frame at ${s.p} s`);
    }
    assert.deepEqual(r.unwarp, [0, 1, 4.5, 6, 8.5, 9.99, 10, 12].map((p) => unwarp(p, EDIT.clips, NATIVE)));
    // cuts: the clip boundaries (2, 4) and the page's own hard cut at 6 s, shown at 4 + (6 − 5) / 0.5
    assert.deepEqual(clipCuts(EDIT.clips, NATIVE), [2, 4]);
    assert.deepEqual(r.cuts, [2, 4, 6]);
    assert.deepEqual(r.scenes, [{ id: 'end', at: 0, end: 2 }, { id: 'intro', at: 2, end: 4 }, { id: 'middle', at: 4, end: 8 }]);
    assert.deepEqual(r.native, { duration: 12, scenes: [{ id: 'intro', at: 0, end: 4 }, { id: 'middle', at: 4, end: 8 }, { id: 'end', at: 8, end: 12 }] });
    // the score: each clip opens on the mood at its in (drive at 8, build at 0, build at 5: merged), drive at 6 inside the last
    assert.deepEqual(r.score.sections, [{ at: 0, mood: 'drive' }, { at: 2, mood: 'build' }, { at: 6, mood: 'drive' }]);
    assert.equal(r.score.drop, 6);
    // style and texts (applied before build, so the title is split into the new letters)
    assert.equal(r.style, 'keynote'); assert.ok(r.styled);
    assert.equal(r.title, 'Ship it'); assert.equal(r.letters, 7);
    assert.equal(r.tagline, 'Tiny'); assert.equal(r.second, 'Second, edited'); assert.equal(r.first, 'First card');
    // studio mode: no preview bar, nothing playing
    assert.equal(r.bar, false); assert.equal(r.playing, false);

    const t = r.tracks;
    assert.deepEqual(Object.keys(t).sort(), ['W', 'H', 'camera', 'captions', 'clips', 'cuts', 'duration', 'fx', 'media', 'scenes', 'score', 'sfx', 'shape', 'style', 'texts', 'voice'].sort());
    assert.deepEqual(t.fx, [], 'a page without fx.js has no effects');
    assert.equal(t.duration, 8); assert.equal(t.W, 1920); assert.equal(t.H, 1080); assert.equal(t.shape, 'landscape'); assert.equal(t.style, 'keynote');
    assert.deepEqual(t.scenes, [{ id: 'end', at: 0, end: 2, clip: 0 }, { id: 'intro', at: 2, end: 4, clip: 1 }, { id: 'middle', at: 4, end: 8, clip: 2 }]);
    assert.deepEqual(t.clips.map((c) => [c.scene, c.in, c.out, c.speed, c.start, c.len]), [['end', 8, 10, 1, 0, 2], ['intro', 0, 4, 2, 2, 2], ['middle', 5, 7, 0.5, 4, 4]]);
    // sound effects re-placed, one per showing, at their own length: chime 9 → 1, pop 1 → 2.5, whoosh 5 → 4
    assert.deepEqual(t.sfx, [{ at: 1, type: 'chime', dur: null }, { at: 2.5, type: 'pop', dur: null }, { at: 4, type: 'whoosh', dur: 0.5 }]);
    // camera moves where they were scheduled, their length through the clip's speed
    assert.deepEqual(t.camera.map((c) => [c.kind, c.at, c.dur, c.target]), [['reset', 0.5, 1, null], ['move', 2.5, 1, '#title'], ['punch', 6, 0.7, '#box']]);
    assert.equal(t.camera[1].zoom, 1.5);
    assert.ok(t.camera.every((c) => Number.isFinite(c.x) && Number.isFinite(c.y)));
    assert.deepEqual(t.cuts, [2, 4, 6]);
    assert.equal(t.score.drop, 6); assert.equal(t.score.bpm, 120); assert.equal(t.score.key, 'C');
    assert.deepEqual(t.score.sections.map((s) => s.mood), ['drive', 'build', 'drive']);
    assert.equal(t.score.sections.at(-1).end, 8);
    assert.equal(t.voice, null); assert.equal(t.captions, null); assert.deepEqual(t.media, []);
    // texts: keyed by id, data-tk-text, else a path; each with the scene that first animates it
    const tx = Object.fromEntries(t.texts.map((x) => [x.key, x]));
    assert.deepEqual(tx['#title'], { key: '#title', text: 'Ship it', original: 'Hello world', tag: 'h1', scene: 'intro' });
    assert.equal(tx['[data-tk-text="tagline"]'].scene, 'middle', 'a text takes the scene of its animated parent');
    assert.equal(tx['.tk-world>div:nth-of-type(3)>h2:nth-of-type(1)'].text, 'First card');
    assert.equal(tx['.tk-world>div:nth-of-type(4)>h2:nth-of-type(1)'].text, 'Second, edited');
    assert.equal(tx['.tk-hud>div:nth-of-type(1)>span:nth-of-type(1)'].scene, 'middle');
    assert.equal(t.texts.length, 5);
    await page.close();
  } finally { await browser.close(); }
});

test('an edit\'s mutes drop the stems; text keys are stable across reloads', { skip, timeout: 90000 }, async () => {
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const muted = await open(browser, { edit: validateEdit({ clips: EDIT.clips, mute: { sfx: true, music: true } }, { native: NATIVE }), studio: true });
    const m = await muted.evaluate(async () => ({ sfx: await trailerkit.stems.sfx(), music: await trailerkit.stems.music(), keys: trailerkit.studio.tracks().texts.map((x) => x.key) }));
    assert.equal(m.sfx, null); assert.equal(m.music, null);
    const loud = await open(browser, { edit: validateEdit({ clips: EDIT.clips }, { native: NATIVE }), studio: true });
    const l = await loud.evaluate(async () => ({ sfx: (await trailerkit.stems.sfx())?.length ?? 0, keys: trailerkit.studio.tracks().texts.map((x) => x.key) }));
    // 8 s of 44.1 kHz stereo 16-bit WAV, base64
    near(l.sfx, Math.ceil(((44 + Math.ceil(44100 * 8) * 4) * 4) / 3), 'the effects stem is the edited length', 4);
    assert.deepEqual(m.keys, l.keys);
  } finally { await browser.close(); }
});

test('without an edit the page is as it was; ?studio=1 alone adds api.studio over the whole page', { skip, timeout: 90000 }, async () => {
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const plain = await open(browser);
    const p = await plain.evaluate(async () => {
      const tk = window.trailerkit; tk.seek(5); // no video on the page: the seek is done at once (before autoplay can move it)
      return { DURATION: tk.DURATION, x: gsap.getProperty('#box', 'x'), cuts: tk.cuts(), scenes: tk.scenes(), studio: 'studio' in tk, bar: !!document.querySelector('.tk-ui'),
        style: tk.style, title: document.querySelector('#title').textContent.replace(/\u00a0/g, ' '), score: tk.score };
    });
    assert.equal(p.DURATION, 12); near(p.x, 500, 'seek(5) is page time 5');
    assert.deepEqual(p.cuts, [6]);
    assert.deepEqual(p.scenes.map((s) => s.id), ['intro', 'middle', 'end']);
    assert.equal(p.studio, false); assert.equal(p.bar, true, 'the preview bar');
    assert.equal(p.style, 'classic'); assert.equal(p.title, 'Hello world');
    assert.deepEqual(p.score.sections, [{ at: 0, mood: 'build' }, { at: 6, mood: 'drive' }, { at: 10, mood: 'resolve' }]);

    const studio = await open(browser, { studio: true });
    const s = await studio.evaluate(async () => {
      const tk = window.trailerkit; await tk.seek(5); const x = gsap.getProperty('#box', 'x');
      await tk.studio.seekNative(7); const xn = gsap.getProperty('#box', 'x');
      return { DURATION: tk.DURATION, x, xn, tracks: tk.studio.tracks(), bar: !!document.querySelector('.tk-ui'), warp: tk.studio.warp(3) };
    });
    assert.equal(s.DURATION, 12); near(s.x, 500, 'seek'); near(s.xn, 700, 'seekNative');
    assert.equal(s.bar, false); assert.equal(s.warp, 3);
    assert.deepEqual(s.tracks.clips, [{ scene: null, in: 0, out: 12, speed: 1, start: 0, len: 12 }]);
    assert.deepEqual(s.tracks.scenes, [{ id: 'intro', at: 0, end: 4, clip: null }, { id: 'middle', at: 4, end: 8, clip: null }, { id: 'end', at: 8, end: 12, clip: null }]);
    assert.deepEqual(s.tracks.sfx.map((e) => [e.at, e.type]), [[1, 'pop'], [5, 'whoosh'], [9, 'chime']]);
    assert.deepEqual(s.tracks.cuts, [6]);
    assert.deepEqual(s.tracks.camera.map((c) => [c.kind, c.at, c.dur]), [['move', 1, 2], ['punch', 6, 0.35], ['reset', 8.5, 1]]);
    assert.equal(s.tracks.texts.find((x) => x.key === '#title').text, 'Hello world');
  } finally { await browser.close(); }
});

test('an injected score (made for the page\'s own length) follows the clips; ?render=1 with an edit without clips applies text, style and score', { skip, timeout: 90000 }, async () => {
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument((e) => { window.TRAILERKIT_EDIT = e; window.__trailerkitScore = { bpm: 100, genre: 'lofi', drop: 9, sections: [{ at: 0, mood: 'air' }, { at: 9, mood: 'drive' }] }; },
      validateEdit({ clips: EDIT.clips, score: { preset: 'x' } }, { native: NATIVE }));
    await page.goto(PAGE + '?render=1', { waitUntil: 'load' });
    await page.waitForFunction(() => window.trailerkit?.ready, { timeout: 30000 });
    const s = await page.evaluate(() => window.trailerkit.score);
    // end (8–10) opens on air with drive at 9 → 1; intro (0–4) air at 2; middle (5–7) air, merged
    assert.deepEqual(s.sections, [{ at: 0, mood: 'air' }, { at: 1, mood: 'drive' }, { at: 2, mood: 'air' }]);
    assert.equal(s.drop, 1); assert.equal(s.bpm, 100);

    const strip = await browser.newPage();
    await strip.evaluateOnNewDocument((e) => { window.TRAILERKIT_EDIT = e; },
      validateEdit({ text: { '#title': 'Ship it' }, style: 'keynote', score: { bpm: 90, drop: 3 } }, { native: NATIVE }));
    await strip.goto(PAGE + '?render=1', { waitUntil: 'load' });
    await strip.waitForFunction(() => window.trailerkit?.ready, { timeout: 30000 });
    const r = await strip.evaluate(() => ({ D: trailerkit.DURATION, style: trailerkit.style, score: trailerkit.score, title: document.querySelector('#title').textContent.replace(/\u00a0/g, ' '), x: (trailerkit.seek(5), gsap.getProperty('#box', 'x')), cuts: trailerkit.cuts() }));
    assert.equal(r.D, 12); assert.equal(r.style, 'keynote'); assert.equal(r.title, 'Ship it');
    assert.equal(r.score.bpm, 90); assert.equal(r.score.drop, 3, 'the edit\'s drop, in video time');
    assert.deepEqual(r.score.sections, [{ at: 0, mood: 'build' }, { at: 6, mood: 'drive' }, { at: 10, mood: 'resolve' }]);
    near(r.x, 500, 'no clips: seek is page time'); assert.deepEqual(r.cuts, [6]);
  } finally { await browser.close(); }
});

test('fx.js effects are on the studio timeline: frame moves with the camera, the rest as effects, through the edit', { skip, timeout: 120000 }, async () => {
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    // the page's own timeline (no edit): every effect where the page schedules it
    const whole = await open(browser, { url: HYPE, studio: true });
    const n = await whole.evaluate(() => { const t = trailerkit.studio.tracks(); return { duration: t.duration, camera: t.camera, fx: t.fx }; });
    const B = 60 / 132, BAR = 4 * B, r6 = (x) => Math.round(x * 1e6) / 1e6;
    const fxNative = n.camera.filter((c) => c.kind.startsWith('fx.'));
    assert.deepEqual(fxNative.map((c) => [c.kind, c.at, c.dur]), [
      ['fx.shake', r6(2 * BAR), 0.6], ['fx.zoom', r6(3 * BAR - 0.25), 0.5], ['fx.whip', r6(5 * BAR - 0.21), 0.42],
      ['fx.shake', r6(5 * BAR + 2 * B), 0.35], ['fx.whip', r6(7 * BAR - 0.21), 0.42], ['fx.shake', r6(9 * BAR), 0.5],
    ]);
    const z = fxNative.find((c) => c.kind === 'fx.zoom');
    assert.deepEqual([z.zoom, z.x, z.y, z.target], [3.4, 960, 560, null], 'a zoom through carries its depth and point');
    assert.ok(fxNative.filter((c) => c.kind !== 'fx.zoom').every((c) => c.zoom === null && c.x === null && c.y === null), 'a whip or a shake has no zoom');
    assert.deepEqual(n.fx.map((e) => [e.kind, e.at, e.dur]), [
      ['glitch', r6(5 * B), 0.3], ['glitch', r6(3 * BAR + 7 * B), 0.3], ['slices', r6(6 * BAR - 0.25), 0.5],
      ['glitch', r6(8 * BAR), 0.32], ['leak', r6(9 * BAR + 3 * B), 2.2],
    ]);
    assert.ok(n.fx.every((e) => e.target === null));
    // the camera's own moves are still there, before and after the effects
    assert.deepEqual(n.camera.filter((c) => !c.kind.startsWith('fx.')).map((c) => c.kind), ['set', 'move', 'move', 'move', 'punch', 'punch', 'move', 'punch', 'move']);

    // an edit: 8–11 first, then 2–6 twice as fast, then 2–3 again (a range used twice); 0–2, 6–8 and 11–20 cut
    const clips = [{ scene: null, in: 8, out: 11, speed: 1 }, { scene: null, in: 2, out: 6, speed: 2 }, { scene: null, in: 2, out: 3, speed: 1 }];
    const edit = validateEdit({ clips }, { native: n.duration });
    const page = await open(browser, { url: HYPE, studio: true, edit });
    const t = await page.evaluate(() => trailerkit.studio.tracks());
    assert.equal(t.duration, 6);
    const lay = layout(edit.clips, n.duration);
    // every native record, through the edit as lib/edit.mjs maps it: once per showing, its length over the clip's speed
    const expect = (list) => list.flatMap((e) => unwarp(e.at, edit.clips, n.duration).map((at) => {
      const c = lay.find((q) => at >= q.start - 1e-9 && at < q.start + q.len + 1e-9 && e.at >= q.in - 1e-9 && e.at <= q.out + 1e-9);
      return [e.kind, r6(at), r6(e.dur / c.speed)];
    })).sort((a, b) => a[1] - b[1]);
    const got = (list) => list.map((e) => [e.kind, e.at, e.dur]);
    assert.deepEqual(got(t.fx), expect(n.fx));
    assert.deepEqual(got(t.camera.filter((c) => c.kind.startsWith('fx.'))), expect(fxNative));
    // by hand: the glitch at 5 beats (2.27 s) shows in the 2× clip and again in the last; slices land at 10.66 → 2.66
    assert.deepEqual(got(t.fx), [
      ['glitch', r6(3 * BAR + 7 * B - 8), 0.3], ['slices', r6(6 * BAR - 0.25 - 8), 0.5],
      ['glitch', r6(3 + (5 * B - 2) / 2), 0.15], ['glitch', r6(5 + 5 * B - 2), 0.3],
    ]);
    // the zoom through at 5.20 s is in the 2× clip: at 3 + 3.20 / 2, half as long; the shake at 2 bars likewise; the whip at 8.88 → 0.88
    assert.deepEqual(got(t.camera.filter((c) => c.kind.startsWith('fx.'))), [
      ['fx.whip', r6(5 * BAR - 0.21 - 8), 0.42], ['fx.shake', r6(5 * BAR + 2 * B - 8), 0.35],
      ['fx.shake', r6(3 + (2 * BAR - 2) / 2), 0.3], ['fx.zoom', r6(3 + (3 * BAR - 0.25 - 2) / 2), 0.25],
    ]);
    assert.equal(t.camera.find((c) => c.kind === 'fx.zoom').zoom, 3.4);

    // outside the studio the hook does nothing and there is no api.studio
    const plain = await open(browser, { url: HYPE });
    assert.deepEqual(await plain.evaluate(() => ({ studio: 'studio' in trailerkit })), { studio: false });
  } finally { await browser.close(); }
});
