// Beat maps (lib/beatmap.mjs): the grid on the actual hits, drops on their impact, and the map a
// page reacts to. Fixtures are generated click tracks whose beats fall at exactly k * 60 / bpm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzeMusic } from '../lib/musicref.mjs';
import { bandHits, refineGrid, analyzeTrack, beatMap, writeBeatMap, describeMap } from '../lib/beatmap.mjs';
import { clickTrack, dropTrack, hasFfmpeg } from './fixtures-gen/audio.mjs';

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
