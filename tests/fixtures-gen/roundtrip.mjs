// Round trip: render trailerkit's own score at a known tempo, key, scale and drop, then read it
// back with the reference-track analyser. Shows whether a score shaped on a song reads back as that
// song's structure. Hand-run (needs Chrome, Edge, Chromium or Brave, and ffmpeg-static):
//   node tests/fixtures-gen/roundtrip.mjs [--genre trap] [--keep out/roundtrip]
// The page is examples/starter, unchanged: the score goes in through window.__trailerkitScore, the
// same hook `render --music-ref` uses.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findBrowser } from '../../lib/browser.mjs';
import { analyzeMusic } from '../../lib/musicref.mjs';
import { pitchClass } from './audio.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PAGE = pathToFileURL(join(ROOT, 'examples', 'starter', 'index.html')).href + '?render=1';
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const GENRES = arg('--genre') ? [arg('--genre')] : ['pop', 'cinematic', 'lofi', 'trap', 'garage'];
const KEEP = arg('--keep');
const CASES = [
  { key: 'A', scale: 'minor', bpm: 85 },
  { key: 'C', scale: 'major', bpm: 124 },
  { key: 'F#', scale: 'minor', bpm: 96.4 },
  { key: 'Eb', scale: 'major', bpm: 140 },
];
const DROP = 8, BPM_TOL = 1.5, DROP_TOL = 0.5;
// four sections: a build to the drop, the drive after it, a lift, then the resolve
const sectionsFor = (D) => [{ at: 0, mood: 'build' }, { at: DROP, mood: 'drive' }, { at: 16, mood: 'lift' }, { at: D - 5.5, mood: 'resolve' }];

const dir = KEEP ? resolve(KEEP) : mkdtempSync(join(tmpdir(), 'trailerkit-roundtrip-'));
mkdirSync(dir, { recursive: true });
const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const rows = [];
let fails = 0;
try {
  for (const genre of GENRES) for (const c of CASES) {
    const page = await browser.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    const D = 26; // examples/starter's length
    const score = { bpm: c.bpm, key: c.key, scale: c.scale, genre, drop: DROP, sections: sectionsFor(D) };
    await page.evaluateOnNewDocument((s) => { window.__trailerkitScore = s; }, score);
    await page.goto(PAGE, { waitUntil: 'networkidle0' });
    await page.waitForFunction('window.trailerkit && window.trailerkit.ready', { timeout: 60000 });
    const t0 = Date.now();
    const b64 = await page.evaluate(() => window.trailerkit.stems.music());
    const ms = Date.now() - t0;
    await page.close();
    const name = `${genre}-${c.key.replace('#', 's')}-${c.scale}-${c.bpm}`;
    if (!b64) { rows.push({ case: name, error: errors[0] ?? 'no music stem' }); fails++; continue; }
    const wav = join(dir, `${name}.wav`); writeFileSync(wav, Buffer.from(b64, 'base64'));
    const a = analyzeMusic(wav);
    const drop = a.drops.reduce((best, t) => (Math.abs(t - DROP) < Math.abs(best - DROP) ? t : best), Infinity);
    const ok = {
      bpm: Math.abs(a.bpm - c.bpm) <= BPM_TOL,
      key: pitchClass(a.key) === pitchClass(c.key) && a.scale === c.scale,
      drop: Math.abs(drop - DROP) <= DROP_TOL,
    };
    if (!ok.bpm || !ok.key || !ok.drop) fails++;
    const mark = (b) => (b ? '✓' : '✗');
    rows.push({
      case: name,
      bpm: `${c.bpm} → ${a.bpm} ${mark(ok.bpm)} (${a.confidence.bpm})`,
      key: `${c.key} ${c.scale} → ${a.key} ${a.scale} ${mark(ok.key)} (${a.confidence.key})`,
      drop: `${DROP} → ${Number.isFinite(drop) ? drop : 'none'} ${mark(ok.drop)}${a.drops.length > 1 ? ` [${a.drops.join(', ')}]` : ''}`,
      sections: a.sections.map((s) => `${s.level[0]} ${Math.round(s.at)}`).join(' · '),
      render: `${(ms / 1000).toFixed(1)} s`,
    });
    process.stderr.write('.');
  }
} finally {
  await browser.close();
  if (!KEEP) rmSync(dir, { recursive: true, force: true });
}
process.stderr.write('\n');
console.table(rows);
console.log(`${rows.length - fails}/${rows.length} cases read back within ±${BPM_TOL} bpm, the right key and scale, and a drop within ±${DROP_TOL} s of ${DROP} s.` +
  `\nScore sections were: build 0 · drive ${DROP} · lift 16 · resolve 20.5 (levels shown as l/m/h and start second).` + (KEEP ? `\nStems kept in ${dir}` : ''));
process.exitCode = fails ? 1 : 0;
