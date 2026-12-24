// Burned-in captions from the voice map: the chunking (a pure function of the map, no browser) and
// reel.captions() on a page (needs Chrome, Edge, Chromium or Brave, and GSAP from its CDN).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import puppeteer from 'puppeteer-core';
import { findBrowser } from '../lib/browser.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const hasBrowser = (() => { try { const b = findBrowser(); return !!b && (!isAbsolute(b) || existsSync(b)); } catch { return false; } })();

// the runtime defines its blocks without touching the page until create(), so it loads in a bare context
const win = {};
vm.runInNewContext(readFileSync(join(ROOT, 'runtime', 'trailerkit.js'), 'utf8'), { window: win });
// (through JSON, so arrays from the other context compare as plain values)
const captionChunks = (...a) => JSON.parse(JSON.stringify(win.Trailerkit.captionChunks(...a)));
const hero = (() => { const w = {}; vm.runInNewContext(readFileSync(join(ROOT, 'examples', 'hero', 'voicemap.js'), 'utf8'), { window: w }); return JSON.parse(JSON.stringify(w.TRAILERKIT_VOICEMAP)); })();
const text = (c) => c.words.map((w) => w.text).join(' ');
const rows = (c) => (c.br == null ? [text(c)] : [c.words.slice(0, c.br), c.words.slice(c.br)].map((ws) => ws.map((w) => w.text).join(' ')));
/** A line whose words are spoken 0.3 s apart. */
const line = (sentence, at = 0, gap = 0.3) => { const ws = sentence.split(' '); return { text: sentence, at, end: at + ws.length * gap, words: ws.map((w, i) => ({ w: w.replace(/[^\w']/g, ''), at: at + i * gap, end: at + i * gap + gap * 0.8 })) }; };

test('captionChunks: a short line is one chunk, with the script\'s own punctuation', () => {
  const [c, ...rest] = captionChunks([line('Ask your agent for a launch video.', 1)]);
  assert.equal(rest.length, 0);
  assert.equal(text(c), 'Ask your agent for a launch video.');
  assert.equal(c.br, null, 'one row');
  assert.ok(Math.abs(c.in - 0.88) < 1e-9, 'on screen a little before the first word');
  assert.ok(Math.abs(c.out - (1 + 6 * 0.3 + 0.24 + 0.5)) < 1e-9, 'and held a little after the last');
  assert.equal(c.joined, false);
});

test('captionChunks: long lines split balanced, at phrase boundaries, never after "the"', () => {
  const cs = captionChunks([line('Ask your agent for a launch video, and it plans the whole thing for you.')], { maxWords: 5 });
  assert.ok(cs.every((c) => c.words.length <= 5), cs.map(text).join(' | '));
  assert.equal(text(cs[0]), 'Ask your agent');
  assert.equal(text(cs[1]), 'for a launch video,', 'cut before "for" and after the comma');
  for (const c of cs.slice(0, -1)) assert.doesNotMatch(text(c), /\b(the|a|to|of|your)$/i, `"${text(c)}" ends on a weak word`);
  // chunks of one line follow straight on: no flash of nothing between them
  for (const c of cs.slice(0, -1)) assert.ok(c.joined, `${text(c)} hands over`);
  for (let i = 1; i < cs.length; i++) assert.ok(cs[i].in >= cs[i - 1].out - 1e-9, 'never two at once');
});

test('captionChunks: a sentence end and a pause start a new chunk', () => {
  const cs = captionChunks([line('Done. Ship it now.', 0)]);
  assert.deepEqual(cs.map(text), ['Done.', 'Ship it now.']);
  const paused = line('Wait for it now', 0);
  for (const w of paused.words.slice(2)) { w.at += 1; w.end += 1; }
  assert.deepEqual(captionChunks([paused]).map(text), ['Wait for', 'it now']);
});

test('captionChunks: two rows at most, broken near the middle', () => {
  const [c] = captionChunks([line('It reads your repo, colours and all.')], { rowChars: 20 });
  assert.deepEqual(rows(c), ['It reads your repo,', 'colours and all.']);
  const narrow = captionChunks([line('Launch videos straight from your codebase today')], { rowChars: 12, maxWords: 8 });
  for (const c of narrow) assert.ok(rows(c).length <= 2 && rows(c).every((r) => r.length <= 24), rows(c).join(' / '));
});

test('captionChunks: the hero\'s voice map, every word once, in order, inside its chunk\'s time', () => {
  for (const opts of [{}, { maxWords: 3, rowChars: 18 }]) {
    const cs = captionChunks(hero.lines, opts);
    const all = cs.flatMap((c) => c.words.map((w) => w.at));
    assert.deepEqual(all, hero.lines.flatMap((l) => l.words.map((w) => w.at)), 'every word, once, in order');
    for (const c of cs) {
      assert.ok(c.words.length <= (opts.maxWords ?? 7));
      assert.ok(c.in <= c.words[0].at && c.out >= c.words.at(-1).end - 1e-9 || c.joined, `${text(c)} is up while it is said`);
    }
    for (let i = 1; i < cs.length; i++) assert.ok(cs[i].in >= cs[i - 1].out - 1e-9);
    assert.deepEqual(captionChunks(hero.lines, opts), cs, 'the same map gives the same chunks');
  }
});

async function withPage(body, query = '', fn) {
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true });
  try {
    const page = await browser.newPage();
    const src = (f) => pathToFileURL(join(ROOT, f)).href;
    const file = join(mkdtempSync(join(tmpdir(), 'tk-cc-')), 'page.html');
    writeFileSync(file, `<!doctype html><html><head><link rel="stylesheet" href="${src('runtime/trailerkit.css')}"><script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>
      <script src="${src('runtime/trailerkit.js')}"></script><script src="${src('examples/hero/voicemap.js')}"></script></head>
      <body><div class="tk-stage"><div class="tk-world"></div><div class="tk-hud"></div></div><script>${body}</script></body></html>`);
    await page.goto(pathToFileURL(file).href + query, { waitUntil: 'load' });
    await page.waitForFunction(() => window.trailerkit?.ready, { timeout: 30000 });
    return await page.evaluate(fn);
  } finally { await browser.close(); }
}
const shown = () => {
  const at = (t) => { trailerkit.seek(t); const box = document.querySelector('.tk-cc'); if (!box) return null; const c = [...box.querySelectorAll('.tk-cc-chunk')].find((x) => x.style.display === 'block');
    return { text: c ? c.textContent : null, now: c ? [...c.querySelectorAll('.w.now')].map((s) => s.textContent) : [], opacity: +box.style.opacity, rows: c ? c.querySelectorAll('.tk-cc-row').length : 0 }; };
  const box = () => { const b = document.querySelector('.tk-cc'); if (!b) return null; // in stage pixels (the stage is scaled to the window)
    return { top: b.offsetTop, bottom: trailerkit.H - b.offsetTop - b.offsetHeight, font: parseFloat(b.style.fontSize), cls: b.className }; };
  return { first: at(1.2), mid: at(5.2), gap: at(3), late: at(43), box: (at(5.2), box()), info: trailerkit.captions ?? null, count: document.querySelectorAll('.tk-cc').length };
};

test('reel.captions: the spoken chunk on the hud, the current word lit, nothing in the pauses', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave', timeout: 60000 }, async () => {
  const r = await withPage(`const reel = Trailerkit.create({ duration: 44.5, style: 'hype', score: false, sfx: false });
    const vo = reel.voice(window.TRAILERKIT_VOICEMAP); reel.start(() => { window.ctl = reel.captions(); });`, '', shown);
  assert.equal(r.first.text, 'Ask your agent for a launch video.');
  assert.deepEqual(r.first.now, ['launch'], '"launch" is being said at 1.2 s');
  assert.equal(r.first.opacity, 1);
  assert.equal(r.gap.text, null, 'nothing in the pause after the first line');
  assert.equal(r.gap.opacity, 0);
  assert.equal(r.mid.text, 'It reads your repo, colours and all.');
  assert.ok(r.box.font >= 56, 'readable on a phone: ' + r.box.font);
  assert.ok(r.box.bottom >= 0.08 * 1080, 'inside the title-safe area: ' + r.box.bottom);
  assert.match(r.box.cls, /tk-cc-hl/);
  assert.equal(r.info.portrait, false);
});

test('reel.captions on a vertical video: bigger type, short chunks, in the lower third', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave', timeout: 60000 }, async () => {
  const r = await withPage(`const reel = Trailerkit.create({ width: 1080, height: 1920, duration: 44.5, score: false, sfx: false });
    reel.voice(window.TRAILERKIT_VOICEMAP); reel.start(() => { reel.captions({ highlight: false }); });`, '', shown);
  assert.equal(r.info.portrait, true);
  assert.ok(r.box.font >= 72, 'phone-sized on a vertical video: ' + r.box.font);
  assert.ok(r.box.bottom > 0.2 * 1920 && r.box.bottom < 0.34 * 1920, 'in the lower third, above the feed\'s buttons: ' + r.box.bottom);
  assert.ok(r.first.text.split(' ').length <= 5, r.first.text);
  assert.deepEqual(r.first.now, [], 'highlight: false lights no word');
  assert.doesNotMatch(r.box.cls, /tk-cc-hl/);
});

test('?captions=1 adds captions to a page with a voice; ?captions=0 removes the page\'s own', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave', timeout: 90000 }, async () => {
  const plain = `const reel = Trailerkit.create({ duration: 44.5, score: false, sfx: false }); reel.voice(window.TRAILERKIT_VOICEMAP); reel.start(() => {});`;
  const own = `const reel = Trailerkit.create({ duration: 44.5, score: false, sfx: false }); reel.voice(window.TRAILERKIT_VOICEMAP); reel.start(() => { reel.captions({ position: 'top' }); });`;
  const old = `const reel = Trailerkit.create({ duration: 44.5, score: false, sfx: false }); const vo = reel.voice(window.TRAILERKIT_VOICEMAP); reel.start(() => { vo.captions(); });`;
  const none = await withPage(plain, '?render=1', shown);
  assert.equal(none.count, 0, 'no captions unless asked');
  const forced = await withPage(plain, '?render=1&captions=1', shown);
  assert.equal(forced.count, 1);
  assert.equal(forced.first.text, 'Ask your agent for a launch video.');
  const kept = await withPage(own, '?render=1&captions=1', shown);
  assert.equal(kept.count, 1, 'the page\'s own captions, not a second set');
  assert.ok(kept.box.top < 200, 'with the page\'s options');
  const oldKept = await withPage(old, '?render=1&captions=1', () => ({ cc: document.querySelectorAll('.tk-cc').length, vo: document.querySelectorAll('.tk-vo').length }));
  assert.deepEqual(oldKept, { cc: 0, vo: 1 }, 'vo.captions counts as the page\'s own');
  const off = await withPage(own, '?render=1&captions=0', shown);
  assert.equal(off.count, 0, '--no-captions');
  const oldOff = await withPage(old, '?render=1&captions=0', () => document.querySelectorAll('.tk-vo').length);
  assert.equal(oldOff, 0, '--no-captions covers vo.captions too');
  const noVoice = await withPage(`const reel = Trailerkit.create({ duration: 4, score: false, sfx: false }); reel.start(() => {});`, '?render=1&captions=1', () => ({ n: document.querySelectorAll('.tk-cc').length, info: window.trailerkit.captions ?? null }));
  assert.deepEqual(noVoice, { n: 0, info: null }, 'nothing to caption without a voice map');
});
