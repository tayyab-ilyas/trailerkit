// planSync: fitting a page built on its own beat grid to the user's track (render --music song --sync).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSync, pageDrop } from '../lib/sync.mjs';

// a steady song: `bpm`, `len` seconds, downbeats every bar from `offset`, drops at `drops`
const song = (bpm, len, drops, offset = 0.5) => {
  const beat = 60 / bpm, beats = [];
  for (let t = offset; t < len; t += beat) beats.push(+t.toFixed(3));
  return { bpm, duration: len, beats, downbeats: beats.filter((_, i) => i % 4 === 0), drops, confidence: { bpm: 0.4 } };
};

test('pageDrop reads score.drop, else the first build to drive change', () => {
  assert.equal(pageDrop({ bpm: 120, drop: 4, sections: [] }), 4);
  assert.equal(pageDrop({ bpm: 120, sections: [{ at: 0, mood: 'build' }, { at: 3.9, mood: 'drive' }] }), 3.9);
  assert.equal(pageDrop({ bpm: 96, sections: [{ at: 0, mood: 'lift' }] }), null);
  assert.equal(pageDrop(null), null);
});

test('the page plays at the song\'s tempo and its drop lands on the song\'s first drop that leaves room', () => {
  const s = song(118.9, 240, [15.68, 56.56, 107]);
  const p = planSync({ bpm: 120, drop: 4, duration: 41 }, s);
  assert.ok(Math.abs(p.rate - 118.9 / 120) < 1e-9);
  assert.ok(Math.abs(p.duration - 41 / p.rate) < 1e-9);
  assert.equal(p.songDrop, 15.68);
  assert.ok(Math.abs(p.start + p.dropAt - 15.68) < 0.002, 'the page drop meets the song drop');
  assert.deepEqual(p.notes, []);
});

test('a half-time reading of the song is matched at the page\'s octave', () => {
  const p = planSync({ bpm: 140, drop: 3.43, duration: 25 }, song(70, 200, [30]));
  assert.equal(p.songBpm, 140);
  assert.equal(p.rate, 1);
});

test('a song far from the page\'s tempo keeps the page\'s clock and only lines up the drop', () => {
  const p = planSync({ bpm: 120, drop: 4, duration: 30 }, song(85, 200, [20]));
  assert.equal(p.rate, 1);
  assert.equal(p.songDrop, 20);
  assert.equal(p.start, 16);
  assert.match(p.notes.join(' '), /too far/);
});

test('a drop too early or too late for the whole video is skipped for one that fits', () => {
  // the first drop at 2 s would need the song to start before 0; the last leaves no room after it
  const p = planSync({ bpm: 120, drop: 8, duration: 40 }, song(120, 100, [2, 30, 90]));
  assert.equal(p.songDrop, 30);
  assert.equal(p.start, 22);
});

test('without a usable drop the song starts on a downbeat with room for the video', () => {
  const p = planSync({ bpm: 120, drop: null, duration: 30 }, song(120, 100, []));
  assert.ok(p.start >= 0 && p.start + p.duration <= 100);
  assert.ok(song(120, 100, []).downbeats.some((d) => Math.abs(d - p.start) < 0.002), 'starts on a downbeat');
});

test('a given start is snapped to the nearest downbeat', () => {
  const s = song(120, 200, []);
  const p = planSync({ bpm: 120, drop: null, duration: 20 }, s, { start: 12.3 });
  assert.equal(p.start, 12.5);
});
