// Frame sizes: --size / --vertical / --formats parsing, output names, and the runtime's shape
// (?size=WxH, reel.portrait, the safe area, fit and camera.fit). The browser tests need Chrome,
// Edge, Chromium or Brave, and GSAP from its CDN.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findBrowser } from '../lib/browser.mjs';
import { parseSize, parseFormats, sizesFrom, withSuffix, sizeQuery } from '../lib/formats.mjs';
import { snap } from '../lib/render.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const hasBrowser = (() => { try { const b = findBrowser(); return !!b && (!isAbsolute(b) || existsSync(b)); } catch { return false; } })();

test('parseSize reads WxH, shapes and names', () => {
  assert.deepEqual(parseSize('1080x1920'), { width: 1080, height: 1920, suffix: 'vertical' });
  assert.deepEqual(parseSize('1080×1920'), { width: 1080, height: 1920, suffix: 'vertical' });
  assert.deepEqual(parseSize(' 1080 X 1080 '), { width: 1080, height: 1080, suffix: 'square' });
  assert.deepEqual(parseSize('9:16'), { width: 1080, height: 1920, suffix: 'vertical' });
  assert.deepEqual(parseSize('16:9'), { width: 1920, height: 1080, suffix: '' });
  assert.deepEqual(parseSize('1920x1080'), { width: 1920, height: 1080, suffix: '' });
  assert.deepEqual(parseSize('4:5'), { width: 1080, height: 1350, suffix: '4x5' });
  assert.deepEqual(parseSize('vertical'), parseSize('9:16'));
  assert.deepEqual(parseSize('Square'), parseSize('1:1'));
  assert.deepEqual(parseSize('1280x720'), { width: 1280, height: 720, suffix: '1280x720' });
});

test('parseSize rejects what H.264 or a page can\'t take', () => {
  assert.throws(() => parseSize('1081x1920'), /even/);
  assert.throws(() => parseSize('32x32'), /64-4096/);
  assert.throws(() => parseSize('8000x1080'), /64-4096/);
  assert.throws(() => parseSize('3:2'), /Not a frame size/);
  assert.throws(() => parseSize('big'), /Not a frame size/);
  assert.throws(() => parseSize(''), /Not a frame size/);
});

test('parseFormats and sizesFrom: one flag at a time, duplicates dropped', () => {
  assert.deepEqual(parseFormats('16:9, 9:16').map(sizeQuery), ['1920x1080', '1080x1920']);
  assert.deepEqual(parseFormats('9:16,1080x1920,vertical').map(sizeQuery), ['1080x1920']);
  assert.throws(() => parseFormats(' , '), /at least one/);
  assert.equal(sizesFrom({}), null, 'no flag: the page\'s own size, no ?size');
  assert.deepEqual(sizesFrom({ vertical: true }).map(sizeQuery), ['1080x1920']);
  assert.deepEqual(sizesFrom({ size: '1:1' }).map(sizeQuery), ['1080x1080']);
  assert.deepEqual(sizesFrom({ formats: '16:9,1:1' }).map((f) => f.suffix), ['', 'square']);
  assert.throws(() => sizesFrom({ vertical: true, size: '1:1' }), /one of/);
});

test('withSuffix names each shape\'s file next to the 16:9 one', () => {
  assert.equal(withSuffix('out/video.mp4', 'vertical'), 'out/video-vertical.mp4');
  assert.equal(withSuffix('out/video.mp4', ''), 'out/video.mp4');
  assert.equal(withSuffix('out/video.mp4', undefined), 'out/video.mp4');
  assert.equal(withSuffix('C:\\a.b\\video.mp4', 'square'), 'C:\\a.b\\video-square.mp4');
  assert.equal(withSuffix('out.d/sheet', 'vertical'), 'out.d/sheet-vertical');
});

test('the CLI rejects a bad size and more than one size flag before opening a browser', () => {
  const run = (...a) => spawnSync(process.execPath, [join(ROOT, 'bin', 'trailerkit.mjs'), ...a], { encoding: 'utf8' });
  const bad = run('render', 'nope.html', '--size', '1081x1920');
  assert.equal(bad.status, 1); assert.match(bad.stderr, /even/);
  const two = run('snap', 'nope.html', '1', '--vertical', '--formats', '16:9,9:16');
  assert.equal(two.status, 1); assert.match(two.stderr, /one of/);
  const hf = run('export', 'nope.html', '--hyperframes', 'x', '--vertical');
  assert.equal(hf.status, 1); assert.match(hf.stderr, /own size/);
});

const page = (dir, create) => {
  const runtime = pathToFileURL(join(ROOT, 'runtime', 'trailerkit.js')).href, css = pathToFileURL(join(ROOT, 'runtime', 'trailerkit.css')).href;
  const file = join(dir, 'page.html');
  writeFileSync(file, `<!doctype html><html><head><link rel="stylesheet" href="${css}"><script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>
    <script src="${runtime}"></script></head><body><div class="tk-stage"><div class="tk-world">
    <div class="tk-browser" id="win" data-url="x.example" style="left:200px;top:130px;width:1520px;height:830px"></div>
    <div id="box" style="position:absolute;left:100px;top:600px;width:400px;height:200px"></div></div>
    <div class="tk-hud"><div class="tk-caption center" id="c"><span class="txt">A caption long enough to need two lines on a phone</span></div></div></div>
    <script>const reel = Trailerkit.create(${create}); window.out = {};
    reel.start(() => { out.win = reel.rect('#win'); out.zoom = reel.camera.fit(0.5, 0, '#box'); reel.caption('#c', 0.2, null); });</script></body></html>`);
  return file;
};

test('?size= sets the frame and its shape unless the page pins one; frames fit a tall frame', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave', timeout: 60000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tk-size-'));
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const p = await browser.newPage();
    const open = async (file, q) => {
      await p.goto(pathToFileURL(file).href + '?render=1' + q, { waitUntil: 'load' });
      await p.waitForFunction(() => window.trailerkit?.ready, { timeout: 30000 });
      return p.evaluate(() => {
        window.trailerkit.seek(1);
        const st = document.querySelector('.tk-stage'), c = document.querySelector('#c').getBoundingClientRect(), k = st.getBoundingClientRect().width / window.trailerkit.W;
        return { W: reel.W, H: reel.H, portrait: reel.portrait, square: reel.square, shape: reel.shape, aspect: reel.aspect, safe: reel.safe, cls: [...st.classList], top: st.style.getPropertyValue('--tk-safe-top'),
          pick: reel.pick('l', 'p'), pickSq: reel.pick('l', 'p', 's'), out: window.out, cw: c.width / k, cl: (c.left - st.getBoundingClientRect().left) / k, ch: c.height / k };
      });
    };
    const free = page(dir, '{ duration: 2, score: false, sfx: false }');
    const wide = await open(free, '');
    assert.equal(wide.W, 1920); assert.equal(wide.H, 1080); assert.equal(wide.portrait, false); assert.equal(wide.shape, 'landscape');
    assert.ok(wide.cls.includes('tk-landscape')); assert.equal(wide.pick, 'l');
    assert.ok(Math.abs(wide.out.win.w - 1520) < 0.5, 'a 16:9 frame leaves the layout alone');

    const tall = await open(free, '&size=1080x1920');
    assert.equal(tall.W, 1080); assert.equal(tall.H, 1920); assert.equal(tall.portrait, true); assert.equal(tall.shape, 'portrait');
    assert.ok(tall.cls.includes('tk-portrait')); assert.equal(tall.pick, 'p'); assert.equal(tall.top, '230px');
    assert.deepEqual([tall.safe.top, tall.safe.bottom, tall.safe.left], [230, 384, 65]);
    assert.ok(Math.abs(tall.out.win.w - tall.safe.w) < 1, `the browser frame fits the safe width (${tall.out.win.w})`);
    assert.ok(tall.out.win.x >= tall.safe.left - 1 && tall.out.win.x + tall.out.win.w <= 1080 - tall.safe.right + 1);
    assert.ok(Math.abs(tall.out.zoom - tall.safe.w * 0.92 / 400) < 1e-6, 'camera.fit fills the safe width');
    assert.ok(tall.cw <= tall.safe.w + 1 && tall.cl >= tall.safe.left - 1, `the caption wraps inside the safe area (${tall.cl}+${tall.cw})`);
    assert.ok(tall.ch > 150, 'on two lines');

    const sq = await open(free, '&size=1080x1080');
    assert.equal(sq.shape, 'square'); assert.equal(sq.pickSq, 's'); assert.ok(sq.cls.includes('tk-square'));

    const pinned = await open(page(dir, '{ duration: 2, width: 1920, height: 1080, score: false, sfx: false }'), '&size=1080x1920');
    assert.equal(pinned.W, 1920, 'a page that pins its size keeps it');
  } finally { await browser.close(); }
});

test('snap with a size writes its own stills and sheet, and refuses a page that pins its size', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave', timeout: 90000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tk-size-snap-'));
  const free = page(dir, '{ duration: 2, score: false, sfx: false }');
  const res = await snap(free, [0.5, 1], { outDir: join(dir, 'out'), size: parseSize('9:16') });
  assert.equal(res.width, 1080); assert.equal(res.height, 1920);
  assert.ok(existsSync(join(dir, 'out', 'sheet-vertical.png')));
  assert.ok(existsSync(join(dir, 'out', 'snaps-vertical', 't0_50.png')));
  const pinned = page(mkdtempSync(join(tmpdir(), 'tk-size-pin-')), '{ duration: 2, width: 1920, height: 1080, score: false, sfx: false }');
  await assert.rejects(snap(pinned, [0.5], { outDir: join(dir, 'out2'), size: parseSize('9:16') }), /pins its size/);
});
