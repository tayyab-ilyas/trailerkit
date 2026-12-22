// The runtime in a real browser: a page built on a beat map counts beats on the song, not on a
// score it doesn't have. Needs Chrome, Edge, Chromium or Brave, and GSAP from its CDN (as pages load it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findBrowser } from '../lib/browser.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const hasBrowser = (() => { try { const b = findBrowser(); return !!b && (!isAbsolute(b) || existsSync(b)); } catch { return false; } })();

test('after react(map), beat(), bar() and kinetic() follow the song, not the 96 bpm fallback', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave', timeout: 60000 }, async () => {
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage();
    const runtime = pathToFileURL(join(ROOT, 'runtime', 'trailerkit.js')).href;
    const file = join(mkdtempSync(join(tmpdir(), 'tk-runtime-')), 'page.html');
    writeFileSync(file, `<!doctype html><html><head><script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>
      <script src="${runtime}"></script></head><body><div class="tk-stage"><div class="tk-world"></div><div class="tk-hud"><div id="k">one two three</div></div></div></body></html>`);
    await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
    const r = await page.evaluate(() => {
      // a played song at 119 bpm whose beats drift a few milliseconds around the grid
      const P = 60 / 119, beats = Array.from({ length: 40 }, (_, i) => +(i * P + (i % 3 === 1 ? 0.004 : 0)).toFixed(4));
      const map = { bpm: 119, fps: 30, beats, downbeats: beats.filter((_, i) => i % 4 === 0), phrases: [], drops: [], sections: [], hits: { low: [], mid: [], high: [] }, env: { low: [], mid: [], high: [] } };
      const reel = Trailerkit.create({ duration: 10, score: false, sfx: false });
      const before = reel.beat(1);
      reel.react(map);
      const out = { before, beat1: reel.beat(1), beat4from: reel.beat(4, beats[3]), half: reel.beat(2.5), bar2: reel.bar(2), want: beats };
      reel.kinetic('#k', 1, null);
      out.words = [...document.querySelectorAll('#k .tk-kw')].length;
      return out;
    });
    assert.ok(Math.abs(r.before - 60 / 96) < 1e-9, 'without a map, the fallback tempo');
    assert.equal(r.beat1, r.want[1]);
    assert.equal(r.beat4from, r.want[7]);
    assert.ok(Math.abs(r.half - (r.want[2] + r.want[3]) / 2) < 1e-9);
    assert.equal(r.bar2, r.want[8]);
    assert.equal(r.words, 3);
  } finally { await browser.close(); }
});

test('screen effects: the same frame at the same time, and nothing left on the frame after them', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave', timeout: 60000 }, async () => {
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage();
    const src = (f) => pathToFileURL(join(ROOT, 'runtime', f)).href;
    const file = join(mkdtempSync(join(tmpdir(), 'tk-fx-')), 'page.html');
    writeFileSync(file, `<!doctype html><html><head><script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>
      <script src="${src('trailerkit.js')}"></script><script src="${src('fx.js')}"></script></head>
      <body><div class="tk-stage"><div class="tk-world"><div id="a">a</div></div><div class="tk-hud"></div></div></body></html>`);
    await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
    const r = await page.evaluate(() => {
      const reel = Trailerkit.create({ duration: 6, score: false, sfx: false }), fx = TrailerkitFX.install(reel);
      const w = fx.whip(null, { mid: 1, dir: 'left' }), z = fx.zoom(2), g = fx.glitch(3.5, { dur: 0.4 }); fx.shake(4.5); fx.invert(5.5);
      const stage = document.querySelector('.tk-stage'), world = reel.world, hud = reel.hud;
      const snap = (t) => { trailerkit.seek(t); const d = [...document.querySelectorAll('.tkfx-post filter *')].map((n) => [...n.attributes].map((a) => a.value).join(' ')).join('|');
        return { filter: stage.style.filter, translate: world.style.translate, hud: hud.style.translate, rotate: world.style.rotate, scale: world.style.scale, d }; };
      return { w, z, before: snap(0.5), out: snap(0.95), cut: snap(1), into: snap(1.05), after: snap(1.6), zoomed: snap(2.2),
        g1: snap(3.6), elsewhere: snap(5), g2: snap(3.6), shaken: snap(4.55), inverted: snap(5.52), end: snap(5.9) };
    });
    assert.deepEqual([r.w.at, r.w.mid], [1 - 0.21, 1], 'whip centred on mid');
    assert.equal(r.before.filter + r.before.translate, '', 'nothing before an effect');
    assert.match(r.out.filter, /url\("?#tkfxp\d+"?\)/, 'the whip blurs as it leaves');
    assert.ok(parseFloat(r.out.translate) < -100, 'the outgoing frame moves left: ' + r.out.translate);
    assert.ok(parseFloat(r.into.translate) > 100, 'the incoming frame arrives from the right: ' + r.into.translate);
    assert.equal(r.out.translate, r.out.hud, 'world and hud move together');
    assert.equal(r.after.filter + r.after.translate, '', 'nothing left after the whip');
    assert.ok(parseFloat(r.zoomed.scale) > 1, 'zoom scales the frame');
    assert.deepEqual(r.g2, r.g1, 'a glitch frame is the same every time it is drawn');
    assert.ok(r.shaken.translate && r.shaken.rotate, 'shake moves and turns the frame');
    assert.match(r.inverted.filter, /invert\(1\)/);
    assert.equal(r.end.filter + r.end.translate + r.end.rotate + r.end.scale, '', 'a clean frame at the end');
  } finally { await browser.close(); }
});

test('voice(map): lines, words, pauses, captions and the report all read from the map', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave', timeout: 60000 }, async () => {
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage();
    const runtime = pathToFileURL(join(ROOT, 'runtime', 'trailerkit.js')).href, css = pathToFileURL(join(ROOT, 'runtime', 'trailerkit.css')).href;
    const file = join(mkdtempSync(join(tmpdir(), 'tk-voice-')), 'page.html');
    writeFileSync(file, `<!doctype html><html><head><link rel="stylesheet" href="${css}"><script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>
      <script src="${runtime}"></script></head><body><div class="tk-stage"><div class="tk-world"><div id="big" style="position:absolute;left:0;top:0;width:1920px;height:1080px"></div></div><div class="tk-hud"></div></div></body></html>`);
    await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
    const r = await page.evaluate(() => {
      const W = (w, at, end) => ({ w, at, end });
      const map = { version: 1, src: 'voice.wav', duration: 12, style: 'classic', pauses: [], lines: [
        { i: 0, beat: 0, role: 'hook', text: 'Describe the form needed.', at: 0.4, end: 2.05,
          words: [W('Describe', 0.4, 0.86), W('the', 0.86, 0.97), W('form', 0.97, 1.5), W('needed', 1.5, 2.05)] },
        // six words in 0.96 s: 6.25 words/s, faster than classic allows
        { i: 1, beat: 1, role: 'reveal', text: 'One click, it exports right now.', at: 4.8, end: 5.76,
          words: [W('One', 4.8, 4.95), W('click', 4.95, 5.15), W('it', 5.15, 5.25), W('exports', 5.25, 5.45), W('right', 5.45, 5.6), W('now', 5.6, 5.76)] },
        { i: 2, beat: 2, role: 'cta', text: 'Try it today.', at: 8, end: 9.5,
          words: [W('Try', 8, 8.4), W('it', 8.4, 8.6), W('today', 8.6, 9.5)] },
      ] };
      const reel = Trailerkit.create({ duration: 12, score: { drop: 8.5 }, sfx: false });
      const vo = reel.voice(map, { gain: 0.8 });
      vo.captions({ mode: 'words' });
      reel.tl.set('#big', { opacity: 0 }, 1.1);   // a hard cut inside "form"
      reel.tl.set('#big', { opacity: 1 }, 3);     // and one in a pause: fine
      reel.tl.to({}, { duration: 0.01 }, 11.99);
      const cap = (t) => { trailerkit.seek(t); const box = document.querySelector('.tk-vo'), row = [...box.querySelectorAll('.tk-vo-line')].find((x) => x.style.display === 'block');
        return { text: row ? row.textContent : null, now: row ? [...row.querySelectorAll('.w.now')].map((s) => s.textContent) : [], on: row ? row.querySelectorAll('.w.on').length : 0, opacity: +box.style.opacity }; };
      const empty = reel.voice({ lines: [] });
      return {
        contract: trailerkit.voice, hasMap: trailerkit.voiceMap === map,
        line1: vo.line(1).text, hook: vo.line('hook').i, words: vo.words.length, wordLine: vo.words[4].line,
        exportWord: vo.word('Exports.'), it2: vo.word('it', { nth: 1 }), itIn2: vo.word('it', { line: 2 }),
        pause0: vo.pause(0), pause2: vo.pause(2), sp: [vo.speaking(0.2), vo.speaking(0.36), vo.speaking(1), vo.speaking(3), vo.speaking(5), vo.speaking(9.53)],
        missing: (() => { try { vo.word('nope'); return null; } catch (e) { return e.message; } })(),
        bad: (() => { try { reel.voice({}); return null; } catch (e) { return e.message; } })(),
        caps: { before: cap(0.1), form: cap(1.1), need: cap(1.8), gap: cap(3.5), click: cap(5.0), cta: cap(8.7), late: cap(10.5) },
        notes: trailerkit.voiceReport().notes, emptyNotes: empty.report().notes, emptyLine: (() => { try { empty.line(0); return null; } catch (e) { return e.message; } })(),
      };
    });
    assert.deepEqual(r.contract, { src: 'voice.wav', gain: 0.8, duck: 0.35 }, 'the renderer finds the voice on window.trailerkit');
    assert.ok(r.hasMap);
    assert.equal(r.line1, 'One click, it exports right now.');
    assert.equal(r.hook, 0);
    assert.equal(r.words, 13);
    assert.equal(r.wordLine, 1);
    assert.deepEqual(r.exportWord, { w: 'exports', at: 5.25, end: 5.45, line: 1 }, 'case and punctuation are ignored');
    assert.equal(r.it2.line, 2);
    assert.equal(r.itIn2.at, 8.4);
    assert.deepEqual(r.pause0, { at: 2.05, end: 4.8, mid: (2.05 + 4.8) / 2 });
    assert.deepEqual(r.pause2, { at: 9.5, end: 12, mid: 10.75 }, 'the last pause runs to the end of the video');
    assert.deepEqual(r.sp, [-1, 0, 0, -1, 1, 2], 'speaking() allows 0.05 s either side');
    assert.match(r.missing, /no word "nope"/);
    assert.match(r.bad, /voice\(\) needs a voice map/);

    assert.equal(r.caps.before.text, null, 'nothing before the first line');
    assert.equal(r.caps.form.text, 'Describe the form needed.');
    assert.deepEqual(r.caps.form.now, ['form']);
    assert.equal(r.caps.form.on, 2, 'Describe and the are spoken');
    assert.deepEqual(r.caps.need.now, ['needed.']);
    assert.equal(r.caps.need.opacity, 1);
    assert.equal(r.caps.gap.text, null, 'nothing in the pause');
    assert.equal(r.caps.click.text, 'One click, it exports right now.');
    assert.deepEqual(r.caps.click.now, ['click,']);
    assert.deepEqual(r.caps.cta.now, ['today.']);
    assert.equal(r.caps.late.text, null);

    const has = (re) => r.notes.some((n) => re.test(n));
    assert.ok(has(/^cut at 1\.10 s lands inside “form” \(line 0\); move it to a pause \(vo\.pause\(0\) is 2\.05–4\.80 s\)$/), r.notes.join('\n'));
    assert.ok(!has(/cut at 3\.00/), 'a cut in a pause is fine');
    assert.ok(has(/^line 1 is spoken at 6\.3 words\/s \(classic: at most 4\.3\); cut words or slow the voice$/), r.notes.join('\n'));
    assert.ok(!has(/^line [02] is spoken/), 'lines inside the limit pass (lines 0 and 2 are under six words)');
    assert.ok(has(/^the drop at 8\.50 s lands while line 2 is spoken; put it in a pause/), r.notes.join('\n'));
    assert.deepEqual(r.emptyNotes, []);
    assert.match(r.emptyLine, /no voice line 0/);
  } finally { await browser.close(); }
});

test('in HyperFrames: the stage is the composition root, the timeline is registered, and seeking it directly draws the frame', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave', timeout: 60000 }, async () => {
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage();
    const runtime = pathToFileURL(join(ROOT, 'runtime', 'trailerkit.js')).href;
    const file = join(mkdtempSync(join(tmpdir(), 'tk-hf-')), 'page.html');
    // HyperFrames' runtime makes window.__timelines before the page's scripts run
    writeFileSync(file, `<!doctype html><html><head><script>window.__timelines = {};</script><script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>
      <script src="${runtime}"></script></head><body><div class="tk-stage"><div class="tk-world"><div id="a" style="position:absolute;left:100px;top:100px;width:50px;height:50px"></div></div><div class="tk-hud"></div></div>
      <script>const reel = Trailerkit.create({ width: 800, height: 450, duration: 4, score: false, sfx: false });
      window.seen = []; reel.onFrame((t) => window.seen.push(+t.toFixed(3)));
      reel.start(() => { reel.camera.move(1, 2, { x: 600, y: 300 }, { zoom: 2 }); reel.tl.to('#a', { x: 200, duration: 4, ease: 'none' }, 0); });</script></body></html>`);
    await page.goto(pathToFileURL(file).href, { waitUntil: 'load' });
    await page.waitForFunction(() => !!(window.trailerkit?.ready && window.__timelines.trailerkit), { polling: 100 });
    const r = await page.evaluate(async () => {
      const tl = window.__timelines.trailerkit, stage = document.querySelector('.tk-stage'), world = document.querySelector('.tk-world');
      const attrs = Object.fromEntries(['data-composition-id', 'data-start', 'data-duration', 'data-width', 'data-height'].map((k) => [k, stage.getAttribute(k)]));
      const paused = tl.paused();
      await new Promise((r) => setTimeout(r, 300)); // no preview: nothing plays by itself
      const still = tl.time();
      // an eventful seek, as HyperFrames' render makes
      window.seen = []; tl.totalTime(3, false);
      const eventful = { seen: window.seen.at(-1), world: world.style.transform };
      // a silent seek, then the hf-seek event HyperFrames dispatches once the timeline is on the frame
      window.seen = []; tl.totalTime(2, true);
      const silentSeen = window.seen.length;
      let waited = null;
      window.dispatchEvent(new CustomEvent('hf-seek', { detail: { time: 2, waitUntil: (p) => { waited = p; } } }));
      const viaEvent = { seen: window.seen.at(-1), world: world.style.transform };
      // the event can arrive before the timeline has moved
      window.dispatchEvent(new CustomEvent('hf-seek', { detail: { time: 0.5, waitUntil: () => {} } }));
      return { attrs, isTl: tl === window.trailerkit.tl, paused, still, eventful, silentSeen, viaEvent, waited, early: { time: tl.time(), seen: window.seen.at(-1) }, ui: !!document.querySelector('.tk-ui') };
    });
    assert.deepEqual(r.attrs, { 'data-composition-id': 'trailerkit', 'data-start': '0', 'data-duration': '4', 'data-width': '800', 'data-height': '450' });
    assert.ok(r.isTl && r.paused, 'the paused master timeline is on window.__timelines under the composition id');
    assert.equal(r.still, 0, 'the page does not play itself');
    assert.equal(r.ui, false, 'no preview controls');
    assert.equal(r.eventful.seen, 3, 'onFrame follows an eventful seek');
    assert.match(r.eventful.world, /scale\(2/, 'the camera has zoomed in by 3 s');
    assert.equal(r.silentSeen, 0, 'a silent seek fires no callbacks');
    assert.equal(r.viaEvent.seen, 2, 'hf-seek draws the frame');
    assert.notEqual(r.viaEvent.world, r.eventful.world, 'the camera is mid-move at 2 s');
    assert.equal(r.waited, null, 'nothing to wait for without video clips');
    assert.deepEqual(r.early, { time: 0.5, seen: 0.5 });
  } finally { await browser.close(); }
});

test('outside HyperFrames the timeline is registered too, and render mode is unchanged', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave', timeout: 60000 }, async () => {
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage();
    const runtime = pathToFileURL(join(ROOT, 'runtime', 'trailerkit.js')).href;
    const file = join(mkdtempSync(join(tmpdir(), 'tk-hf-')), 'page.html');
    writeFileSync(file, `<!doctype html><html><head><script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>
      <script src="${runtime}"></script></head><body><div class="tk-stage" data-composition-id="intro"><div class="tk-world"></div><div class="tk-hud"></div></div>
      <script>const reel = Trailerkit.create({ duration: 2, score: false, sfx: false }); reel.start(() => {});</script></body></html>`);
    await page.goto(pathToFileURL(file).href + '?render=1', { waitUntil: 'load' });
    await page.waitForFunction(() => window.trailerkit?.ready);
    const r = await page.evaluate(() => ({ ids: Object.keys(window.__timelines ?? {}), same: window.__timelines?.intro === window.trailerkit.tl, onUpdate: !!window.trailerkit.tl.eventCallback('onUpdate') }));
    assert.deepEqual(r.ids, ['intro'], 'an id the page set is kept');
    assert.ok(r.same);
    assert.equal(r.onUpdate, false, 'trailerkit\'s own renderer still draws through seek()');
  } finally { await browser.close(); }
});
