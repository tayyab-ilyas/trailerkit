import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateEdit, warp, unwarp, editDuration, clipCuts, clipsFromScenes, isEmptyEdit, layout } from '../lib/edit.mjs';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test('an empty edit is the page as it is', () => {
  const e = validateEdit({});
  assert.ok(isEmptyEdit(e));
  close(editDuration(e.clips, 24), 24);
  close(warp(7.5, e.clips, 24), 7.5);
  assert.deepEqual(unwarp(7.5, e.clips, 24), [7.5]);
  assert.deepEqual(clipCuts(e.clips, 24), []);
});

test('reordered, trimmed and sped-up clips map both ways', () => {
  const clips = [
    { scene: 'end', in: 19, out: 24, speed: 1 },
    { scene: 'hook', in: 0, out: 4, speed: 2 },
    { scene: 'product', in: 5, out: 19, speed: 0.5 },
  ];
  const e = validateEdit({ clips }, { native: 24 });
  close(editDuration(e.clips, 24), 5 + 2 + 28);
  close(warp(0, e.clips, 24), 19);
  close(warp(4.99, e.clips, 24), 23.99);
  close(warp(5, e.clips, 24), 0);           // a boundary belongs to the clip that starts there
  close(warp(6, e.clips, 24), 2);           // 1 s into the 2x clip = 2 s of page
  close(warp(7, e.clips, 24), 5);
  close(warp(35, e.clips, 24), 19);
  close(warp(99, e.clips, 24), 19);
  assert.deepEqual(unwarp(4.5, e.clips, 24), []); // cut out
  assert.deepEqual(unwarp(2, e.clips, 24), [6]);
  assert.deepEqual(unwarp(19, e.clips, 24), [0]);
  assert.deepEqual(clipCuts(e.clips, 24), [5, 7]);
});

test('a range used twice shows twice; continuous clips are not a cut', () => {
  const clips = [{ in: 0, out: 3 }, { in: 3, out: 6 }, { in: 0, out: 3 }];
  const e = validateEdit({ clips });
  assert.deepEqual(unwarp(1, e.clips, 6), [1, 7]);
  assert.deepEqual(clipCuts(e.clips, 6), [6]);
});

test('clips from scenes cover the page without gaps', () => {
  const c = clipsFromScenes([{ id: 'b', at: 5, end: 19 }, { id: 'a', at: 0.5, end: 5 }, { id: 'c', at: 20, end: 24 }], 24);
  assert.deepEqual(c.map((x) => [x.scene, x.in, x.out]), [[null, 0, 0.5], ['a', 0.5, 5], ['b', 5, 20], ['c', 20, 24]]);
  close(layout(c, 24).at(-1).start + layout(c, 24).at(-1).len, 24);
});

test('bad edits say what is wrong', () => {
  assert.throws(() => validateEdit({ clips: [{ in: 3, out: 2 }] }), /at least one frame/);
  assert.throws(() => validateEdit({ clips: [{ in: 0, out: 30 }] }, { native: 24 }), /past the page's end/);
  assert.throws(() => validateEdit({ clips: [{ in: 0, out: 2, speed: 9 }] }), /speed/);
  assert.throws(() => validateEdit({ text: { a: 3 } }), /must be a string/);
  assert.throws(() => validateEdit({ style: 'Bad Name' }), /not a style name/);
  assert.throws(() => validateEdit({ score: { bpm: 300 } }), /bpm/);
  assert.throws(() => validateEdit({ version: 2 }), /version 2/);
});
