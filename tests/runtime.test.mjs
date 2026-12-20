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
