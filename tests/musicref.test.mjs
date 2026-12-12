// Accuracy tests for the reference-track analyser (lib/musicref.mjs). The fixtures are synthesised at
// test time by tests/fixtures-gen/audio.mjs with ffmpeg; no audio is checked in. Skipped when
// ffmpeg-static was not downloaded (npm ci --ignore-scripts) or lib/musicref.mjs is not there yet.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as F from './fixtures-gen/audio.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LIB = join(ROOT, 'lib', 'musicref.mjs');
const ref = existsSync(LIB) ? await import(pathToFileURL(LIB).href) : null;
const skip = !F.hasFfmpeg ? 'ffmpeg-static binary is missing' : !ref ? 'lib/musicref.mjs is not there yet' : false;

const BPMS = [72, 85, 100, 124, 140];
const BPM_TOL = 1.5;   // bpm; an octave error (×2 or ×½) is a failure, the fixtures have one clear pulse
const DROP_TOL = 0.5;  // s
const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-musicref-'));
const files = {};
const cache = new Map();
/** Analyse each fixture once per option set; the tests below share results. */
async function analysis(file, opts = {}) {
  const k = file + JSON.stringify(opts);
  if (!cache.has(k)) cache.set(k, await ref.analyzeMusic(file, opts));
  return cache.get(k);
}
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

before(() => {
  if (skip) return;
  for (const b of BPMS) files[`click-${b}`] = F.clickTrack(tmp, b);
  for (const k of Object.keys(F.KEYS)) files[k] = F.chordTrack(tmp, k);
  files.drop = F.dropTrack(tmp);
  files.two = F.twoSectionTrack(tmp);
});
after(() => rmSync(tmp, { recursive: true, force: true }));

/* ---- shape ---- */

test('analyzeMusic returns the documented shape', { skip }, async () => {
  const a = await analysis(files['click-124']);
  assert.ok(Math.abs(a.duration - 16) < 0.05, `duration ${a.duration}, expected 16`);
  for (const k of ['bpm', 'duration']) assert.equal(typeof a[k], 'number', k);
  for (const k of ['beats', 'downbeats', 'energy', 'sections', 'drops']) assert.ok(Array.isArray(a[k]), `${k} is an array`);
  assert.ok(['major', 'minor'].includes(a.scale), `scale ${a.scale}`);
  assert.notEqual(F.pitchClass(a.key), undefined, `key ${a.key} is a pitch class name`);
  assert.equal(typeof a.confidence?.bpm, 'number'); assert.equal(typeof a.confidence?.key, 'number');
  for (const e of a.energy) { assert.equal(typeof e.t, 'number'); assert.equal(typeof e.level, 'number'); }
  for (const s of a.sections) { assert.ok(s.end > s.at, `section ${s.at}-${s.end}`); assert.ok(['low', 'mid', 'high'].includes(s.level), s.level); }
  const sorted = (xs) => xs.every((x, i) => i === 0 || x > xs[i - 1]);
  assert.ok(sorted(a.beats) && sorted(a.downbeats), 'beats and downbeats ascend');
  assert.ok(a.downbeats.every((d) => a.beats.some((b) => Math.abs(b - d) < 1e-6)), 'every downbeat is a beat');
});

test('the same file analysed twice gives the identical result', { skip }, async () => {
  const one = await ref.analyzeMusic(files.drop), two = await ref.analyzeMusic(files.drop);
  assert.deepStrictEqual(two, one);
});

/* ---- tempo and beats ---- */

for (const bpm of BPMS) {
  test(`bpm ${bpm}: tempo within ±${BPM_TOL}, beats on the kicks`, { skip }, async () => {
    const a = await analysis(files[`click-${bpm}`]), P = 60 / bpm;
    const ratio = a.bpm / bpm;
    assert.ok(Math.abs(a.bpm - bpm) <= BPM_TOL,
      `detected ${a.bpm} bpm, expected ${bpm}${Math.abs(ratio - 2) < 0.05 ? ' (double: octave error)' : Math.abs(ratio - 0.5) < 0.03 ? ' (half: octave error)' : ''}`);
    // beats: the median spacing is one period, and they sit on the kicks (k * P) within 40 ms
    const gaps = a.beats.slice(1).map((b, i) => b - a.beats[i]);
    assert.ok(Math.abs(median(gaps) - P) < P * 0.03, `median beat gap ${median(gaps).toFixed(3)} s, expected ${P.toFixed(3)} s`);
    const phase = a.beats.map((b) => { const r = b % P; return Math.min(r, P - r); });
    assert.ok(median(phase) < 0.04, `median beat offset from the kicks ${(median(phase) * 1000).toFixed(0)} ms`);
  });
}

test('downbeats land on the accented first beat of each bar', { skip }, async () => {
  const bpm = 124, a = await analysis(files[`click-${bpm}`]), bar = 4 * 60 / bpm;
  assert.ok(a.downbeats.length >= 3, `${a.downbeats.length} downbeats`);
  const off = a.downbeats.map((d) => { const r = d % bar; return Math.min(r, bar - r); });
  const hits = off.filter((o) => o < 0.06).length;
  assert.ok(hits / off.length >= 0.75, `${hits}/${off.length} downbeats within 60 ms of a bar start`);
});

test('start and duration analyse only that window', { skip }, async () => {
  const a = await analysis(files['click-100'], { start: 4, duration: 8 });
  assert.ok(Math.abs(a.duration - 8) < 0.05, `duration ${a.duration}, expected 8`);
  assert.ok(Math.abs(a.bpm - 100) <= BPM_TOL, `detected ${a.bpm} bpm in the window, expected 100`);
  assert.ok(a.beats.every((b) => b >= 0 && b <= 8), 'beat times are relative to the window');
});

/* ---- key and scale ---- */

for (const [name, want] of Object.entries(F.KEYS)) {
  test(`key: ${name}`, { skip }, async () => {
    const a = await analysis(files[name]);
    assert.equal(F.pitchClass(a.key), F.pitchClass(want.key), `detected ${a.key} ${a.scale}, expected ${name}`);
    assert.equal(a.scale, want.mode, `detected ${a.key} ${a.scale}, expected ${name}`);
  });
}

/* ---- energy, sections and drops ---- */

test(`drop at 8 s detected within ±${DROP_TOL} s`, { skip }, async () => {
  const a = await analysis(files.drop);
  assert.ok(a.drops.length >= 1, 'no drop detected');
  const near = a.drops.filter((d) => Math.abs(d - 8) <= DROP_TOL);
  assert.equal(near.length, 1, `drops at [${a.drops.map((d) => d.toFixed(2))}], expected one at 8.0`);
  assert.ok(a.drops.every((d) => Math.abs(d - 8) <= DROP_TOL), `extra drops at [${a.drops.map((d) => d.toFixed(2))}]`);
});

test('energy rises at the drop', { skip }, async () => {
  const a = await analysis(files.drop);
  const mean = (lo, hi) => { const e = a.energy.filter((x) => x.t >= lo && x.t < hi); return e.reduce((s, x) => s + x.level, 0) / e.length; };
  assert.ok(mean(1, 7) < mean(9, 15), `energy before ${mean(1, 7).toFixed(3)}, after ${mean(9, 15).toFixed(3)}`);
});

test('two-section track: sections ordered low → high, split near 15 s', { skip }, async () => {
  const a = await analysis(files.two), S = a.sections;
  const desc = S.map((s) => `${s.at.toFixed(1)}-${s.end.toFixed(1)} ${s.level}`).join(', ');
  assert.ok(S.length >= 2, `sections: ${desc}`);
  assert.ok(Math.abs(S[0].at) < 0.5 && Math.abs(S.at(-1).end - 30) < 0.5, `sections cover the track: ${desc}`);
  S.slice(1).forEach((s, i) => assert.ok(Math.abs(s.at - S[i].end) < 0.05, `sections are contiguous: ${desc}`));
  assert.equal(S[0].level, 'low', `first section: ${desc}`);
  assert.equal(S.at(-1).level, 'high', `last section: ${desc}`);
  const rank = { low: 0, mid: 1, high: 2 };
  assert.ok(S.every((s, i) => i === 0 || rank[s.level] >= rank[S[i - 1].level]), `levels never fall: ${desc}`);
  const firstHigh = S.find((s) => s.level === 'high');
  assert.ok(Math.abs(firstHigh.at - 15) <= 1, `high starts at ${firstHigh.at.toFixed(2)} s, expected 15`);
});

/* ---- scoreFromRef ---- */

test('scoreFromRef keeps the tempo and key, maps the drop', { skip }, async () => {
  const a = await analysis(files.drop);
  const { score: s, start, cuts } = ref.scoreFromRef(a, { duration: a.duration, style: 'hype' });
  assert.ok(Math.abs(s.bpm - a.bpm) <= 0.5, `score bpm ${s.bpm}, analysis ${a.bpm}`);
  assert.equal(F.pitchClass(s.key), F.pitchClass(a.key), `score key ${s.key}, analysis ${a.key}`);
  assert.equal(typeof s.genre, 'string');
  assert.equal(typeof s.drop, 'number', `score.drop is ${s.drop}`);
  // score times are video times: the song's 8 s drop sits at 8 - start in the video
  assert.ok(Math.abs(s.drop + start - 8) <= DROP_TOL, `score drop at ${s.drop} s with the song starting at ${start} s, expected the song's 8 s`);
  assert.ok(cuts.some((c) => c === s.drop), `the drop is one of the cuts: [${cuts.slice(0, 12)}]`);
  const at = s.sections.map((x) => x.at);
  assert.equal(at[0], 0, 'first section starts at 0');
  assert.ok(at.every((t, i) => i === 0 || t > at[i - 1]) && at.at(-1) < a.duration, `section starts [${at}]`);
  assert.ok(s.sections.every((x) => typeof x.mood === 'string' && x.mood), 'every section has a mood');
});

test('scoreFromRef returns scale minor for minor input and major for major', { skip }, async () => {
  for (const [name, want] of Object.entries(F.KEYS)) {
    const a = await analysis(files[name]);
    const { score: s } = ref.scoreFromRef(a, { duration: 12, style: 'classic' });
    assert.equal(s.scale, a.scale, `${name}: score scale ${s.scale}, analysis ${a.scale}`);
    assert.equal(s.scale, want.mode, `${name}: score scale ${s.scale}, expected ${want.mode}`);
  }
});

test('scoreFromRef fits a different video length: drop and sections stay inside it', { skip }, async () => {
  const a = await analysis(files.drop);
  for (const duration of [10, 30]) {
    const { score: s, cuts } = ref.scoreFromRef(a, { duration, style: 'hype' });
    if (s.drop != null) assert.ok(s.drop > 0 && s.drop < duration, `${duration} s video: drop at ${s.drop}`);
    assert.ok(s.sections.every((x) => x.at >= 0 && x.at < duration), `${duration} s video: sections [${s.sections.map((x) => x.at)}]`);
    assert.ok(cuts.every((c, i) => c > 0 && c < duration && (i === 0 || c > cuts[i - 1])), `${duration} s video: cuts [${cuts}]`);
  }
});

test('scoreFromRef picks the window: a drop into the loudest part, else the first rise to it', { skip: !ref }, () => {
  const bar = 240 / 90;
  const downbeats = [...Array(120)].map((_, i) => +(i * bar).toFixed(3));
  const sections = [{ at: 0, end: 17, level: 'low' }, { at: 17, end: 36, level: 'mid' }, { at: 36, end: 160, level: 'high' }, { at: 160, end: 177, level: 'mid' }, { at: 177, end: 300, level: 'high' }];
  const a = { duration: 300, bpm: 90, confidence: { bpm: 0.4, pulse: 0.7, key: 0.5 }, key: 'A', scale: 'minor', downbeats, beats: downbeats, sections, energy: [], drops: [17, 177], tone: { bright: 0.4, lows: 0.3 } };
  // the drop at 17 s only reaches a mid section: the one at 177 s into the loudest part wins
  const one = ref.scoreFromRef(a, { duration: 30 });
  assert.equal(one.score.drop, +(177 - one.start).toFixed(3));
  assert.ok(Math.abs(one.score.drop - 10) < bar, `drop ${one.score.drop} s in, expected about a third of the way`);
  // without drops, the first rise to the loudest level, not the quiet intro
  const two = ref.scoreFromRef({ ...a, drops: [] }, { duration: 30 });
  assert.ok(two.start > 20 && two.start <= 26, `starts at ${two.start} s`);
  assert.equal(two.score.drop, undefined);
  // an explicit start always wins
  assert.equal(ref.scoreFromRef(a, { duration: 30, start: 28 }).start, 28);
});
