// Footage in the browser (studio/AGENTIC.md §6): the runtime's media layer (the right frame of the
// file at a seeked time, the page held under it, nothing new for pages without footage), a render
// of a page clip and a media clip (its length, the footage's frames and its sound in the mix), and
// the studio server's import, listing, filmstrip and validation. The videos are made at test time
// with ffmpeg (tests/fixtures-gen/footage.mjs). Needs Chrome, Edge, Chromium or Brave, and GSAP from
// its CDN (as pages load it); the server tests need only ffmpeg.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findBrowser } from '../lib/browser.mjs';
import { render } from '../lib/render.mjs';
import { startStudio } from '../lib/studio.mjs';
import { validateEdit, warp, unwarp, clipCuts } from '../lib/edit.mjs';
import { colourClip, pixel, meanVolume, lengthOf, hasFfmpeg } from './fixtures-gen/footage.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hasBrowser = (() => { try { const b = findBrowser(); return !!b && (!isAbsolute(b) || existsSync(b)); } catch { return false; } })();
const skipB = (!hasFfmpeg && 'no ffmpeg') || (!hasBrowser && 'no Chrome/Edge/Chromium/Brave');
const skipF = !hasFfmpeg && 'no ffmpeg';
const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-footage-'));
const PAGE_BG = [0x20, 0x30, 0x40];

/** A 4 s page: a solid background, a box that moves 100 px a second, and (unless `score: false`) a score. */
function writePage(dir, { score = true, served = false } = {}) {
  mkdirSync(join(dir, 'media'), { recursive: true });
  // opened as a file, the runtime by its file URL; served by the studio, from its /runtime/
  const rt = served ? '/runtime' : pathToFileURL(join(ROOT, 'runtime')).href;
  const file = join(dir, 'video.html');
  writeFileSync(file, `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="${rt}/trailerkit.css">
<script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>
<script src="${rt}/trailerkit.js"></script>
<style>#bg{position:absolute;inset:0;background:#203040}#box{position:absolute;left:100px;top:700px;width:200px;height:200px;background:#fff}</style>
</head><body><div class="tk-stage"><div class="tk-world"><div id="bg"></div><div id="box"></div></div></div>
<script>
const reel = Trailerkit.create({ duration: 4, ${score ? "score: { bpm: 120, key: 'C', sections: [{ at: 0, mood: 'build' }, { at: 2, mood: 'drive' }] }" : 'score: false, sfx: false'} });
reel.start(() => {
  reel.scene('one', 0, 2, () => { reel.tl.fromTo('#box', { x: 0 }, { x: 200, duration: 2, ease: 'none', immediateRender: false }, 0); });
  reel.scene('two', 2, 4, () => { reel.tl.to('#box', { x: 400, duration: 2, ease: 'none' }, 2); });
});
</script></body></html>`);
  return file;
}
const isRed = ([r, g, b]) => r > 180 && g < 70 && b < 70;
const isGreen = ([r, g, b]) => g > 180 && r < 70 && b < 70;
const isBlue = ([r, g, b]) => b > 180 && r < 70 && g < 70;
const isPage = (p) => p.every((v, i) => Math.abs(v - PAGE_BG[i]) < 14);
const isBlack = (p) => p.every((v) => v < 14);

let pageDir, pagePath, bars;
before(() => {
  if (!hasFfmpeg) return;
  pageDir = join(tmp, 'page');
  pagePath = writePage(pageDir);
  // red for the file's first second, green the second, blue the third; a 880 Hz tone
  bars = colourClip(join(pageDir, 'media', 'bars.mp4'), { colors: ['red', '0x00ff00', 'blue'] });
});
after(() => rmSync(tmp, { recursive: true, force: true }));

// page 0–2 · bars 0–2 (red, green) · page 2–4 · bars 2.5–3 at 2× (blue, 0.25 s, cover)
const EDIT = validateEdit({ clips: [
  { scene: 'one', in: 0, out: 2 },
  { media: 'media/bars.mp4', in: 0, out: 2 },
  { scene: 'two', in: 2, out: 4 },
  { media: 'media/bars.mp4', in: 2.25, out: 2.75, speed: 2, fit: 'cover' },
] }, { native: 4, media: { 'media/bars.mp4': 3 } });

test('the runtime shows the media clip\'s frame at a seeked time, over a page that holds still', { skip: skipB, timeout: 120000 }, async () => {
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1920, height: 1080 });
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.evaluateOnNewDocument((e) => { window.TRAILERKIT_EDIT = e; }, EDIT);
    await page.goto(pathToFileURL(pagePath).href + '?studio=1', { waitUntil: 'load' });
    await page.waitForFunction(() => window.trailerkit?.ready, { timeout: 60000 });
    assert.deepEqual(errors, []);
    const shot = join(tmp, 'shot.png');
    const at = async (T) => {
      const info = await page.evaluate(async (T) => {
        await window.trailerkit.seek(T);
        const layer = document.querySelector('.tk-footage'), v = [...layer.querySelectorAll('video')].find((x) => x.style.display !== 'none');
        return { layer: layer.style.display, z: +getComputedStyle(layer).zIndex, t: v ? v.currentTime : null, fit: v ? getComputedStyle(v).objectFit : null, x: gsap.getProperty('#box', 'x') };
      }, T);
      await page.screenshot({ path: shot });
      return { ...info, px: pixel(shot, { x: 1800, y: 60 }) };
    };
    const tk = await page.evaluate(() => { const s = window.trailerkit.studio; return { D: window.trailerkit.DURATION, cuts: window.trailerkit.cuts(), scenes: window.trailerkit.scenes(), tracks: s.tracks(), w: [1, 3, 4.5, 6.1].map((T) => s.warp(T)), u: [1, 2.5].map((p) => s.unwarp(p)) }; });
    assert.equal(tk.D, 6.25);
    assert.deepEqual(tk.w, [1, 3, 4.5, 6.1].map((T) => warp(T, EDIT.clips, 4)));
    assert.deepEqual(tk.w, [1, 2, 2.5, 4]); // under footage the page holds where the clip before it ended
    assert.deepEqual(tk.u, [1, 2.5].map((p) => unwarp(p, EDIT.clips, 4)));
    assert.deepEqual(tk.cuts, clipCuts(EDIT.clips, 4));
    assert.deepEqual(tk.cuts, [2, 4, 6]);
    assert.deepEqual(tk.scenes, [{ id: 'one', at: 0, end: 2 }, { id: 'two', at: 4, end: 6 }]);
    assert.deepEqual(tk.tracks.clips[1], { scene: null, in: 0, out: 2, speed: 1, start: 2, len: 2, media: 'media/bars.mp4', fit: 'contain' });
    // the beat goes on under the footage: the score's mood holds (build, then drive from the held 2 s on)
    assert.deepEqual(tk.tracks.score.sections.map((s) => [s.at, s.mood]), [[0, 'build'], [2, 'drive']]);

    let s = await at(1);
    assert.equal(s.layer, 'none'); assert.ok(isPage(s.px), `page at 1 s: ${s.px}`);
    s = await at(2.5); // 0.5 s into the file: red
    assert.equal(s.layer, 'block'); assert.ok(s.z > 1e6); assert.ok(isRed(s.px), `red at 2.5 s: ${s.px}`);
    assert.ok(Math.abs(s.t - 0.501) < 1e-6, `file time ${s.t}`);
    assert.ok(Math.abs(s.x - 200) < 0.5, `the page holds at 2 s under the footage (box x ${s.x})`);
    s = await at(3.5); // 1.5 s into the file: green
    assert.ok(isGreen(s.px), `green at 3.5 s: ${s.px}`);
    s = await at(4.5); // the page again, at 2.5
    assert.equal(s.layer, 'none'); assert.ok(isPage(s.px)); assert.ok(Math.abs(s.x - 250) < 0.5);
    s = await at(6.1); // the 2× clip: 2.25 + 0.1 · 2 = 2.45 s into the file, blue, covered
    assert.ok(isBlue(s.px), `blue at 6.1 s: ${s.px}`); assert.equal(s.fit, 'cover');
    s = await at(2.9); // back again: red (a seek backwards)
    assert.ok(isRed(s.px), `red at 2.9 s: ${s.px}`);
    // seekNative shows the page itself; showMedia a frame of a file (a trim); live() lets it play
    await page.evaluate(() => window.trailerkit.studio.seekNative(1));
    await page.screenshot({ path: shot });
    assert.ok(isPage(pixel(shot, { x: 1800, y: 60 })));
    await page.evaluate(() => window.trailerkit.studio.showMedia('media/bars.mp4', 1.2, 'contain'));
    await page.screenshot({ path: shot });
    assert.ok(isGreen(pixel(shot, { x: 1800, y: 60 })));
    const played = await page.evaluate(async () => {
      const s = window.trailerkit.studio; s.live(true); await window.trailerkit.seek(2.2);
      // playing, not a fixed wait: under a loaded machine the video takes a moment to start moving
      const v = document.querySelector('.tk-footage video');
      for (let i = 0; i < 50 && v.currentTime <= 0.25; i++) await new Promise((r) => setTimeout(r, 100));
      const out = { paused: v.paused, t: v.currentTime };
      s.live(false); return { ...out, after: v.paused };
    });
    assert.equal(played.paused, false); assert.ok(played.t > 0.25, `it played (${played.t})`); assert.equal(played.after, true);

    // a page without footage gets no layer, and its frames are as they were
    const plain = await browser.newPage();
    await plain.setViewport({ width: 1920, height: 1080 });
    await plain.goto(pathToFileURL(pagePath).href + '?render=1', { waitUntil: 'load' });
    await plain.waitForFunction(() => window.trailerkit?.ready, { timeout: 60000 });
    const p = await plain.evaluate(async () => { await window.trailerkit.seek(1.5); return { layer: !!document.querySelector('.tk-footage, video'), D: window.trailerkit.DURATION, x: gsap.getProperty('#box', 'x') }; });
    assert.deepEqual(p, { layer: false, D: 4, x: 150 });
  } finally {
    await browser.close();
  }
});

test('a render of a page clip and a media clip: its length, the footage\'s frames and its sound in the mix', { skip: skipB, timeout: 240000 }, async () => {
  const dir = join(tmp, 'render');
  const file = writePage(dir, { score: false });
  colourClip(join(dir, 'media', 'bars.mp4'), { colors: ['red', '0x00ff00'] });
  const edit = validateEdit({ clips: [{ scene: 'one', in: 0, out: 1 }, { media: 'media/bars.mp4', in: 0.5, out: 2 }] }, { native: 4 });
  writeFileSync(join(dir, 'edit.json'), JSON.stringify(edit));
  const out = join(dir, 'out', 'video.mp4');
  const r = await render(file, { out });
  assert.equal(r.edit.footage, 1); assert.equal(r.edit.footageSound, true);
  assert.ok(Math.abs(lengthOf(out) - 2.5) < 0.08, `length ${lengthOf(out)}`);
  assert.ok(isPage(pixel(out, { x: 1800, y: 60, t: 0.5 })), 'the page first');
  assert.ok(isRed(pixel(out, { x: 1800, y: 60, t: 1.25 })), 'then the file at 0.75 s: red');
  assert.ok(isGreen(pixel(out, { x: 1800, y: 60, t: 2.2 })), 'then at 1.7 s: green');
  // the footage's tone is in the mix where it plays, silence before it (the page has no sound)
  assert.ok(meanVolume(out, 0.1, 0.9) < -60, `silent under the page: ${meanVolume(out, 0.1, 0.9)} dB`);
  assert.ok(meanVolume(out, 1.2, 2.3) > -30, `the tone under the footage: ${meanVolume(out, 1.2, 2.3)} dB`);
  // mute.media leaves it out; a clip past the file's end is refused
  writeFileSync(join(dir, 'edit.json'), JSON.stringify({ ...edit, mute: { media: true } }));
  const muted = await render(file, { out: join(dir, 'out', 'muted.mp4'), frames: 3 });
  assert.equal(muted.edit.footageSound, false);
  writeFileSync(join(dir, 'edit.json'), JSON.stringify({ clips: [{ media: 'media/bars.mp4', in: 0, out: 5 }] }));
  await assert.rejects(render(file, { out: join(dir, 'out', 'bad.mp4'), frames: 1 }), /past its end \(2 s\)/);
  writeFileSync(join(dir, 'edit.json'), JSON.stringify({ clips: [{ media: 'media/none.mp4', in: 0, out: 1 }] }));
  await assert.rejects(render(file, { out: join(dir, 'out', 'bad.mp4'), frames: 1 }), /media\/none\.mp4, which is not in the page's folder/);
});

test('the studio imports footage, lists it, makes its filmstrip and checks clips against it', { skip: skipF, timeout: 120000 }, async () => {
  const dir = join(tmp, 'studio');
  const file = writePage(dir);
  const studio = await startStudio({ page: file, port: 0, env: { ...process.env, TRAILERKIT_PACKS: join(tmp, 'no-packs') } });
  try {
    const base = studio.url.replace(/\/$/, '');
    const src = colourClip(join(tmp, 'My Recording.mp4'), { colors: ['red', '0x00ff00'] });
    const body = readFileSync(src);
    const put = (name, b = body, type = 'video/mp4') => fetch(`${base}/api/media?name=${encodeURIComponent(name)}`, { method: 'PUT', headers: { 'Content-Type': type }, body: b });
    let res = await put('My Recording.mp4');
    const up = await res.json();
    assert.equal(res.status, 200, JSON.stringify(up));
    assert.equal(up.path, 'media/My-Recording.mp4');
    assert.equal(up.duration, 2); assert.equal(up.width, 320); assert.equal(up.height, 180); assert.equal(up.hasAudio, true);
    assert.ok(existsSync(join(dir, 'media', 'My-Recording.mp4')));
    // the same name again gets a number; silent footage says so
    res = await put('My Recording.mp4', readFileSync(colourClip(join(tmp, 'quiet.mp4'), { tone: 0 })));
    const again = await res.json();
    assert.equal(again.path, 'media/My-Recording-2.mp4'); assert.equal(again.hasAudio, false);
    // refused: not a video name, not a video, the wrong content type, no name
    assert.equal((await put('notes.txt')).status, 400);
    assert.match((await (await put('fake.mp4', Buffer.from('not a video at all'))).json()).error, /not a video ffmpeg can read/);
    assert.equal((await put('x.mp4', body, 'application/json')).status, 415);
    assert.equal((await fetch(`${base}/api/media`, { method: 'PUT', headers: { 'Content-Type': 'video/mp4' }, body })).status, 400);
    assert.ok(!existsSync(join(dir, 'media', 'fake.mp4')));
    // the list
    const list = await (await fetch(`${base}/api/media`)).json();
    assert.deepEqual(list.files.map((f) => [f.path, f.duration, f.hasAudio]), [['media/My-Recording-2.mp4', 2, false], ['media/My-Recording.mp4', 2, true]]);
    // served from the page's folder with ranges, so the video element can seek
    res = await fetch(`${base}${up.url}`, { headers: { Range: 'bytes=0-99' } });
    assert.equal(res.status, 206); assert.equal((await res.arrayBuffer()).byteLength, 100);
    // its filmstrip: a frame every half second, red then green
    const th = await (await fetch(`${base}/api/media/thumbs?path=${encodeURIComponent(up.path)}&every=0.5&w=96`)).json();
    assert.deepEqual(th.urls.map((u) => u.t), [0.25, 0.75, 1.25, 1.75]);
    const img = join(tmp, 'frame.jpg');
    writeFileSync(img, Buffer.from(await (await fetch(base + th.urls[3].url)).arrayBuffer()));
    assert.ok(isGreen(pixel(img, { x: 40, y: 20, w: 8, h: 8 })));
    assert.equal((await fetch(`${base}/api/media/thumbs?path=../x.mp4`)).status, 400);
    // an edit's media clips are checked against the files
    const save = async (clips) => { const rev = (await (await fetch(`${base}/api/edit`)).json()).revision; return fetch(`${base}/api/edit`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: rev, edit: { clips } }) }); };
    res = await save([{ scene: 'one', in: 0, out: 2 }, { media: up.path, in: 0.5, out: 2 }]);
    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'edit.json'), 'utf8')).clips[1], { media: 'media/My-Recording.mp4', scene: null, in: 0.5, out: 2, speed: 1, fit: 'contain' });
    res = await save([{ media: up.path, in: 0, out: 3 }]);
    assert.equal(res.status, 400); assert.match((await res.json()).error, /past the end of media\/My-Recording\.mp4 \(2 s\)/);
    res = await save([{ media: 'media/missing.mp4', in: 0, out: 1 }]);
    assert.equal(res.status, 400); assert.match((await res.json()).error, /not in the page's folder/);
  } finally {
    await studio.close();
  }
});

test('the studio UI: a video dropped on the timeline goes in at the playhead; the timeline and the inspector show it', { skip: skipB, timeout: 180000 }, async () => {
  const dir = join(tmp, 'ui');
  const file = writePage(dir, { served: true });
  const studio = await startStudio({ page: file, port: 0, env: { ...process.env, TRAILERKIT_PACKS: join(tmp, 'no-packs') } });
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(studio.url, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__studio?.state.loaded && !document.body.classList.contains('is-loading'), { timeout: 90000 });
    assert.ok(await page.$('#import-footage'), 'the toolbar has Import footage');
    // the playhead inside the first scene (1 s): dropping a 3 s clip splits it there
    const b64 = readFileSync(colourClip(join(tmp, 'drop.mp4'), { colors: ['red', '0x00ff00', 'blue'] })).toString('base64');
    await page.evaluate(async (b64) => {
      window.__studio.setTime(1);
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), f = new File([bytes], 'Screen Recording.mp4', { type: 'video/mp4' });
      const dt = new DataTransfer(); dt.items.add(f);
      const host = document.getElementById('timeline') || document.getElementById('tl-host');
      for (const type of ['dragenter', 'dragover', 'drop']) host.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, b64);
    await page.waitForFunction(() => window.__studio.state.saved.edit.clips.some((c) => c.media), { timeout: 30000 });
    const clips = await page.evaluate(() => window.__studio.state.saved.edit.clips);
    assert.deepEqual(clips.map((c) => [c.media ?? c.scene, c.in, c.out]), [['one', 0, 1], ['media/Screen-Recording.mp4', 0, 3], ['one', 1, 2], ['two', 2, 4]]);
    // the reload: the page plays the footage; the timeline draws it in its colour; the inspector shows the file
    await page.waitForFunction(() => window.__studio.state.loaded?.clips.some((c) => c.media), { timeout: 60000 });
    const ui = await page.evaluate(async () => {
      const S = window.__studio;
      S.setTime(2.5); // 1.5 s into the file: green
      await new Promise((r) => setTimeout(r, 600));
      const w = document.querySelector('#frame iframe.live').contentWindow, layer = w.document.querySelector('.tk-footage');
      const rect = S.timeline.rects.find((r) => r.c.media);
      return { D: S.view.D, layer: layer?.style.display, t: layer?.querySelector('video').currentTime, kicker: document.querySelector('.insp-kicker')?.textContent, title: document.querySelector('.insp-title')?.textContent, rect: !!rect, sel: [...S.state.sel] };
    });
    assert.equal(ui.D, 7); assert.equal(ui.layer, 'block'); assert.ok(Math.abs(ui.t - 1.501) < 1e-3, `file time ${ui.t}`);
    assert.ok(ui.rect, 'the timeline draws the media clip');
    assert.deepEqual(ui.sel, [1]); assert.match(ui.kicker, /footage/); assert.equal(ui.title, 'Screen-Recording.mp4');
    // the inspector's Fill and a trim past the file's end keep the file, clamped to its length
    await page.click('.chips.fit button[data-fit="cover"]');
    await page.waitForFunction(() => window.__studio.state.saved.edit.clips[1]?.fit === 'cover', { timeout: 15000 });
    await page.evaluate(() => { const S = window.__studio; S.timeline.hooks.commit(S.timeline.hooks.clips().map((c, i) => (i === 1 ? { ...c, in: 0.5 } : c)), { label: 'trim' }); });
    await page.waitForFunction(() => window.__studio.state.saved.edit.clips[1]?.in === 0.5, { timeout: 15000 });
    const saved = await page.evaluate(() => window.__studio.state.saved.edit.clips[1]);
    assert.deepEqual(saved, { media: 'media/Screen-Recording.mp4', scene: null, in: 0.5, out: 3, speed: 1, fit: 'cover' });
    assert.deepEqual(errors.filter((e) => !/favicon/.test(e)), []);
  } finally {
    await browser.close();
    await studio.close();
  }
});
