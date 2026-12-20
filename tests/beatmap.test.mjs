// Beat maps (lib/beatmap.mjs): the grid on the actual hits, drops on their impact, and the map a
// page reacts to. Fixtures are generated click tracks whose beats fall at exactly k * 60 / bpm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeMusic } from '../lib/musicref.mjs';
import { bandHits, refineGrid, analyzeTrack, beatMap, writeBeatMap, describeMap, gridFit, steadyBeat, tempoCheck } from '../lib/beatmap.mjs';
import { spawnSync } from 'node:child_process';
import { clickTrack, dropTrack, hasFfmpeg, ffmpeg } from './fixtures-gen/audio.mjs';

const skip = !hasFfmpeg && 'ffmpeg is not installed (npm ci --ignore-scripts)';
const dir = mkdtempSync(join(tmpdir(), 'tk-beatmap-'));
// distance from t to the nearest point of a grid with period P through `phase`
const off = (t, P, phase = 0) => { const d = (((t - phase) % P) + P) % P; return Math.min(d, P - d); };
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

test('beats land on the kicks to within a few milliseconds, over the whole track', { skip }, () => {
  for (const bpm of [96, 118.9, 140]) {
    const f = clickTrack(dir, bpm, 30), P = 60 / bpm;
    const t = analyzeTrack(f);
    assert.ok(Math.abs(t.bpm - bpm) < 0.05, `${bpm}: tempo ${t.bpm}`);
    const errs = t.beats.slice(2, -2).map((b) => off(b, P));
    assert.ok(median(errs) < 0.003, `${bpm}: median ${median(errs)}`);
    assert.ok(Math.max(...errs) < 0.012, `${bpm}: worst ${Math.max(...errs)}`);
    // and the hits themselves are read on time (the analysis latency is compensated); a hit's own
    // time wobbles by up to ±5 ms with the 23 ms analysis hop, a sixth of a video frame
    const hitErr = t.bands.hits.low.map((h) => off(h.t, P));
    assert.ok(median(hitErr) < 0.005 && Math.max(...hitErr) < 0.008, `${bpm}: kick hits ${median(hitErr)} ${Math.max(...hitErr)}`);
  }
});

test('a drop moves onto its first hit, which becomes a downbeat', { skip }, () => {
  // the loud section switches on at 8.0 s, but its first kick is the next beat: 17 * 60 / 124
  const f = dropTrack(dir), a = analyzeMusic(f), g = refineGrid(a, bandHits(f));
  const impact = 17 * 60 / 124;
  assert.equal(g.drops.length, 1);
  assert.ok(Math.abs(g.drops[0] - impact) < 0.01, `drop at ${g.drops[0]}, impact at ${impact}`);
  assert.ok(g.downbeats.some((d) => Math.abs(d - g.drops[0]) < 1e-9), 'the drop is a downbeat');
  // bars are four beats apart
  const bars = g.downbeats.filter((d) => d > 8);
  assert.ok(Math.abs(bars[1] - bars[0] - 4 * 60 / 124) < 0.01);
});

test('a beat map is in video time: windowed, with hits, levels per frame and phrases', { skip }, () => {
  const f = clickTrack(dir, 120, 30), m = beatMap(f, { start: 4.25, duration: 10, fps: 30 });
  assert.equal(m.start, 4.25); assert.equal(m.duration, 10); assert.equal(m.fps, 30);
  assert.ok(m.beats.every((t) => t >= 0 && t < 10));
  assert.ok(m.beats.every((t) => off(t + 4.25, 0.5) < 0.004), 'beats shifted by the window start');
  assert.equal(m.beats.length, 20);
  assert.ok(Math.abs(m.hits.low.length - 20) <= 1, `kicks: ${m.hits.low.length}`);
  for (const b of ['low', 'mid', 'high']) {
    assert.equal(m.env[b].length, 300);
    assert.ok(m.env[b].every((v) => v >= 0 && v <= 1));
    assert.ok(m.hits[b].every((h) => h.v > 0 && h.v <= 1 && h.t >= 0 && h.t < 10));
  }
  assert.ok(m.downbeats.length >= 4 && m.downbeats.every((d) => m.beats.includes(d)));
  assert.ok(m.phrases.every((p) => m.downbeats.includes(p)));
  assert.deepEqual(beatMap(f, { start: 4.25, duration: 10, fps: 30 }), m, 'deterministic');
  assert.match(describeMap(m), /120 bpm/);
});

test('without a start, the window puts the first drop two bars in', { skip }, () => {
  const f = dropTrack(dir), m = beatMap(f, { duration: 6 });
  assert.equal(m.drops.length, 1);
  assert.ok(Math.abs(m.drops[0] - 2 * 240 / m.bpm) < 0.02, `drop at ${m.drops[0]} in the video`);
  assert.equal(m.phrases[0], m.drops[0], 'phrases count from the drop');
});

test('a beat map is written as a script for the page, or as JSON', { skip }, () => {
  const m = beatMap(clickTrack(dir, 120, 30), { start: 0, duration: 4 });
  const js = join(dir, 'map.js'), json = join(dir, 'map.json');
  writeBeatMap(js, m); writeBeatMap(json, m);
  const window = {};
  new Function('window', readFileSync(js, 'utf8'))(window);
  assert.deepEqual(window.TRAILERKIT_BEATMAP, m);
  assert.deepEqual(JSON.parse(readFileSync(json, 'utf8')), m);
});

test('the sync score finds a picture that flashes on the beat, and one that misses it', { skip }, async () => {
  const { spawnSync } = await import('node:child_process');
  const { ffmpeg } = await import('./fixtures-gen/audio.mjs');
  const { syncScore } = await import('../lib/syncscore.mjs');
  const video = join(dir, 'flashes.mp4');
  // a one-frame white flash every half second, on a black frame
  const r = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', "color=black:s=160x90:r=30:d=6,format=gray,geq=lum='if(lt(mod(N,15),1),255,0)'", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const grid = (phase) => { const beats = []; for (let t = phase; t < 6; t += 0.5) beats.push(+t.toFixed(3)); return { beats, hits: { low: [], mid: [], high: [] } }; };
  const on = syncScore(video, grid(0));
  assert.ok(on.accents >= 10, `accents: ${on.accents}`);
  assert.equal(on.share, 1);
  assert.equal(on.bigOnBeat, on.bigAccents);
  const off = syncScore(video, grid(0.15)); // clear of the beats and the half-beats
  assert.ok(off.share < 0.5, `a grid 0.15 s late still scores ${off.share}`);
});

// The phase decision on its own, on synthetic hits: the tracker's beats are handed in on the
// wrong side (the off-beats, as with loud eighth-note hats or bass), or on the right side over a
// syncopated 2-step pattern whose kicks and bass fall off the beat. The grid must end on the beat.
test('the grid takes the side of the beat the kick and snare are on, not the tracker\'s', () => {
  const bpm = 120, P = 60 / bpm, dur = 32, bars = dur / (4 * P);
  const hit = (t, v) => ({ t, v });
  const backbeat = { low: [], mid: [], high: [] }, twoStep = { low: [], mid: [], high: [] };
  for (let b = 0; b < bars; b++) {
    const t = b * 4 * P;
    backbeat.low.push(hit(t, 1), hit(t + 2 * P, 0.9));
    backbeat.mid.push(hit(t + P, 1), hit(t + 3 * P, 1));
    for (let q = 0; q < 8; q++) backbeat.high.push(hit(t + (q * P) / 2, q % 2 ? 1 : 0.6));
    twoStep.low.push(hit(t, 1), hit(t + 1.5 * P, 0.8), hit(t + 2.5 * P, 0.9), hit(t + 3.5 * P, 0.7));
    twoStep.mid.push(hit(t + P, 1), hit(t + 3 * P, 1));
    for (let q = 1; q < 16; q += 2) twoStep.high.push(hit(t + (q * P) / 4, 0.7));
  }
  const tracker = (offset) => { const beats = []; for (let t = offset; t < dur; t += P) beats.push(t); return { bpm, beats, downbeats: beats.filter((_, i) => i % 4 === 0), drops: [] }; };
  const err = (beats) => { const e = beats.map((b) => { const d = ((b % P) + P) % P; return Math.min(d, P - d); }).sort((x, y) => x - y); return e[e.length >> 1]; };
  const isOne = (t) => { const d = ((t % (4 * P)) + 4 * P) % (4 * P); return Math.min(d, 4 * P - d) < 0.01; };
  for (const [name, hits, offset] of [['backbeat, tracker on the off-beats', backbeat, P / 2 - 0.02], ['2-step, tracker on the beat', twoStep, -0.02]]) {
    const g = refineGrid(tracker(offset), { duration: dur, hits });
    assert.ok(err(g.beats) < 0.005, `${name}: beats ${Math.round(err(g.beats) * 1000)} ms from the beat`);
    assert.ok(g.downbeats.slice(1, -1).every(isOne), `${name}: downbeats are not on "one"`);
  }
});

test('a track without a groove is flagged: syllables do not fall on a grid', () => {
  const P = 0.5, beats = Array.from({ length: 60 }, (_, i) => i * P);
  const onGrid = { low: beats.map((t) => ({ t, v: 1 })), mid: beats.map((t) => ({ t: t + P / 2, v: 0.8 })), high: [] };
  // a deterministic scatter, like speech: irregular gaps of 90-410 ms
  const scatter = { low: [], mid: [], high: [] };
  for (let t = 0.1, i = 0; t < 30; i++) { scatter.mid.push({ t, v: 0.4 + ((i * 37) % 60) / 100 }); t += 0.09 + ((i * 7919) % 320) / 1000; }
  assert.ok(gridFit(beats, onGrid) > 0.95);
  assert.ok(gridFit(beats, scatter) < 0.12, `speech-like hits fit ${gridFit(beats, scatter)}`);
  assert.equal(steadyBeat({ fit: 0.9, confidence: { bpm: 0.5 } }), true);
  assert.equal(steadyBeat({ fit: 0.05, confidence: { bpm: 0.5 } }), false);
  assert.equal(steadyBeat({ fit: 0.9, confidence: { bpm: 0.05 } }), false);
});

test('a map of a click track is steady; a video with no sound says so', { skip }, () => {
  const m = beatMap(clickTrack(dir, 120, 20), { start: 0, duration: 8 });
  assert.equal(m.steady, true);
  assert.ok(!describeMap(m).includes('WARNING'));
  const silent = join(dir, 'silent.mp4');
  spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=1', silent]);
  assert.throws(() => analyzeTrack(silent), /has no audio track/);
});

test('an accent\'s settling tail is not a second accent; a cut right after it is', async () => {
  const { accents } = await import('../lib/syncscore.mjs');
  const flat = Array(40).fill(0.1);
  const tail = [...flat]; [100, 30, 34, 25, 12, 4].forEach((v, i) => { tail[10 + i] = v; });
  assert.deepEqual(accents(tail).map((a) => Math.round(a.t * 30)), [10]);
  const cut = [...tail]; cut[13] = 90; // a hard cut three frames after the flash
  assert.deepEqual(accents(cut).map((a) => Math.round(a.t * 30)), [10, 13]);
});

test('a tempo read at 2/3 of the beat is corrected; a right one is kept', () => {
  // a 156 bpm beat: kick on 1 and 3, snare on 2 and 4, hats in dotted eighths (every 1.5 beats,
  // which is what pulls a tracker to 104 bpm)
  const P = 60 / 156, dur = 40, hits = { low: [], mid: [], high: [] };
  for (let k = 0; k * P < dur; k++) {
    const t = k * P;
    if (k % 2 === 0) hits.low.push({ t, v: 1 }); else hits.mid.push({ t, v: 0.9 });
    if (k % 3 === 0) hits.high.push({ t, v: 0.8 });
  }
  const track = (bpm) => { const beats = []; for (let t = 0; t < dur; t += 60 / bpm) beats.push(t); return { bpm, beats, downbeats: beats.filter((_, i) => i % 4 === 0), drops: [] }; };
  const fixed = tempoCheck(track(104), { duration: dur, hits });
  assert.ok(fixed && Math.abs(fixed.bpm - 156) < 0.5, `read ${fixed?.bpm}`);
  assert.equal(tempoCheck(track(156), { duration: dur, hits }), null);
  const g = refineGrid(track(104), { duration: dur, hits });
  assert.ok(Math.abs(g.bpm - 156) < 0.5 && g.fit > 0.5, `grid ${g.bpm} bpm, fit ${g.fit}`);
});
