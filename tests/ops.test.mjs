// The edit operations an agent uses (studio/ops.js): ops, clip references, the diff and the text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOps, diffEdits, describeTimeline, timelineRows, resolveClip, clipLabels, baseClips } from '../studio/ops.js';
import { emptyEdit, editDuration } from '../studio/edit.js';

const ctx = {
  native: 20,
  scenes: [{ id: 'hook', at: 0, end: 4 }, { id: 'demo', at: 4, end: 12 }, { id: 'proof', at: 12, end: 16 }, { id: 'end', at: 16, end: 20 }],
  texts: [{ key: '#title', text: 'Ship it', scene: 'hook' }, { key: '#cta', text: 'Try it free', scene: 'end' }],
};
const labels = (e) => clipLabels(baseClips(e, ctx));

test('ops start from one clip per scene when the edit has none', () => {
  const { edit, summaries } = applyOps(emptyEdit(), [{ op: 'speed', clip: 'demo', speed: 2 }], ctx);
  assert.deepEqual(labels(edit), ['hook', 'demo', 'proof', 'end']);
  assert.equal(edit.clips[1].speed, 2);
  assert.match(summaries[0], /Sped up demo to 2× \(8\.00 s → 4\.00 s\)/);
  assert.equal(editDuration(edit.clips, 20), 16);
});

test('clip references: positions from 1, scene ids, #n for repeats, and readable errors', () => {
  const clips = [{ scene: 'hook', in: 0, out: 4 }, { scene: 'demo', in: 4, out: 8 }, { scene: 'demo', in: 8, out: 12 }];
  assert.equal(resolveClip(clips, 1), 0);
  assert.equal(resolveClip(clips, 'demo'), 1);
  assert.equal(resolveClip(clips, 'demo#2'), 2);
  assert.equal(resolveClip(clips, { scene: 'demo', n: 2 }), 2);
  assert.equal(resolveClip(clips, '3'), 2);
  assert.deepEqual(clipLabels(clips), ['hook', 'demo#1', 'demo#2']);
  assert.throws(() => resolveClip(clips, 0), /numbered 1 to 3/);
  assert.throws(() => resolveClip(clips, 'nope'), /no clip of scene "nope" \(clips: 1 hook, 2 demo#1, 3 demo#2\)/);
  assert.throws(() => resolveClip(clips, 'demo#3'), /has 2 clips, not 3/);
});

test('every op: trim, length, move, split, delete, duplicate, insert, text, style, score, mute, replace', () => {
  let { edit } = applyOps(emptyEdit(), [
    { op: 'trim', clip: 'hook', in: 1 },
    { op: 'length', clip: 'proof', seconds: 2 },
    { op: 'move', clip: 'end', to: 1 },
    { op: 'split', at: 9 },
    { op: 'duplicate', clip: 'hook' },
    { op: 'delete', clip: 'proof' },
    { op: 'insert', scene: 'proof', position: 2, speed: 1.5 },
    { op: 'insert', in: 13, out: 14 },
    { op: 'text', key: '#title', value: 'Ship faster' },
    { op: 'style', name: 'keynote' },
    { op: 'score', score: { genre: 'lofi', bpm: 90 } },
    { op: 'mute', track: 'sfx' },
  ], ctx);
  assert.deepEqual(labels(edit), ['end', 'proof#1', 'hook#1', 'hook#2', 'demo#1', 'demo#2', 'proof#2']);
  assert.deepEqual(edit.clips.map((c) => [c.in, c.out, c.speed]), [[16, 20, 1], [12, 16, 1.5], [1, 4, 1], [1, 4, 1], [4, 6, 1], [6, 12, 1], [13, 14, 1]]);
  assert.deepEqual([edit.text['#title'], edit.style, edit.score.bpm, edit.mute.sfx, edit.mute.music], ['Ship faster', 'keynote', 90, true, false]);
  ({ edit } = applyOps(edit, [{ op: 'move', clip: 'proof#2', before: 'end' }, { op: 'text', key: '#title', value: null }, { op: 'style', name: null }, { op: 'mute', track: 'sfx', on: false }], ctx));
  assert.deepEqual(labels(edit).slice(0, 2), ['proof#1', 'end']);
  assert.equal(edit.clips[0].in, 13);
  assert.deepEqual([edit.text, edit.style, edit.mute.sfx], [{}, null, false]);
  ({ edit } = applyOps(edit, [{ op: 'move', clip: 1, after: 'demo#2' }], ctx));
  assert.deepEqual(labels(edit), ['end', 'proof#1', 'hook#1', 'hook#2', 'demo#1', 'demo#2', 'proof#2']);
  ({ edit } = applyOps(edit, [{ op: 'replace', edit: { clips: [{ scene: 'demo', in: 4, out: 12 }] } }], ctx));
  assert.deepEqual(labels(edit), ['demo']);
});

test('all or nothing: a failing op names itself and changes nothing', () => {
  const start = applyOps(emptyEdit(), [{ op: 'speed', clip: 1, speed: 2 }], ctx).edit;
  assert.throws(() => applyOps(start, [{ op: 'speed', clip: 2, speed: 3 }, { op: 'delete', clip: 'nope' }], ctx), /^Error: op 2 \(delete\): no clip of scene "nope"/);
  assert.equal(start.clips[1].speed, 1);
  assert.throws(() => applyOps(start, [{ op: 'speed', clip: 1, speed: 9 }], ctx), /speed is 0\.25 to 4/);
  assert.throws(() => applyOps(start, [{ op: 'split', at: 2 }], ctx), /on a cut/);
  assert.throws(() => applyOps(start, [{ op: 'text', key: '#nope', value: 'x' }], ctx), /no text "#nope" on the page \(keys: #title, #cta\)/);
  assert.throws(() => applyOps(start, [{ op: 'insert', in: 18, out: 25 }], ctx), /inside the page/);
  assert.throws(() => applyOps(start, [{ op: 'warp' }], ctx), /unknown op "warp" \(ops: trim, speed/);
  assert.throws(() => applyOps(start, [], ctx), /non-empty list/);
  assert.throws(() => applyOps(start, [{ op: 'style', name: 'x' }], { native: 0 }), /length is not known/);
  const one = applyOps(emptyEdit(), [{ op: 'delete', clip: 1 }, { op: 'delete', clip: 1 }, { op: 'delete', clip: 1 }], ctx).edit;
  assert.throws(() => applyOps(one, [{ op: 'delete', clip: 1 }], ctx), /last clip/);
});

test('the diff says what changed in words, and the lengths before and after', () => {
  const a = emptyEdit();
  const { edit: b } = applyOps(a, [
    { op: 'move', clip: 'end', to: 1 }, { op: 'speed', clip: 'demo', speed: 2 }, { op: 'trim', clip: 'hook', out: 3 },
    { op: 'delete', clip: 'proof' }, { op: 'insert', in: 13, out: 14, position: 4 },
    { op: 'text', key: '#cta', value: 'Start now' }, { op: 'style', name: 'hype' }, { op: 'score', score: { preset: 'low-orbit' } }, { op: 'mute', track: 'voice' },
  ], ctx);
  const d = diffEdits(a, b, ctx);
  // deleting proof and inserting part of it back reads as a trim of proof
  assert.deepEqual(d.changes.map((c) => c.kind), ['moved', 'trimmed', 'speed', 'trimmed', 'text', 'style', 'score', 'mute']);
  const s = d.changes.map((c) => c.summary).join('\n');
  assert.match(s, /Moved end from position 4 to 1/);
  assert.match(s, /Sped up demo: 1× → 2×/);
  assert.match(s, /Trimmed hook: page 0–4 → 0–3/);
  assert.match(s, /Text #cta: “Try it free” → “Start now”/);
  assert.match(s, /Style: the page's own → hype/);
  assert.match(s, /Score: the page's own → low-orbit/);
  assert.match(s, /Muted the voice/);
  assert.match(s, /Trimmed proof: page 12–16 → 13–14/);
  const { edit: gone } = applyOps(a, [{ op: 'delete', clip: 'proof' }, { op: 'insert', in: 0.5, out: 1, position: 1 }], ctx);
  assert.deepEqual(diffEdits(a, gone, ctx).changes.map((x) => x.kind).sort(), ['removed', 'split']);
  assert.equal(d.before, 20);
  assert.equal(d.after, editDuration(b.clips, 20));
  // a split reads as a split, and no change reads as none
  const { edit: c } = applyOps(a, [{ op: 'split', at: 6 }], ctx);
  assert.deepEqual(diffEdits(a, c, ctx).changes.map((x) => x.kind), ['split']);
  assert.deepEqual(diffEdits(c, c, ctx).changes, []);
});

test('the timeline as text and rows, for an agent', () => {
  const { edit } = applyOps(emptyEdit(), [{ op: 'speed', clip: 'demo', speed: 2 }, { op: 'text', key: '#title', value: 'Ship faster' }], ctx);
  const rows = timelineRows(edit, ctx);
  assert.deepEqual(rows[1], { n: 2, label: 'demo', scene: 'demo', start: 4, end: 8, in: 4, out: 12, speed: 2 });
  const t = describeTimeline(edit, ctx);
  assert.match(t, /^Video: 16\.00 s \(the page alone is 20\.00 s\), 4 clips/);
  assert.match(t, / 2\. demo\s+4\.00–8\.00\s+video · page 4–12 · 2×/);
  assert.match(t, /#title \[hook\]: “Ship faster” \(edited\)/);
  assert.match(t, /#cta \[end\]: “Try it free”$/m);
  assert.match(describeTimeline(emptyEdit(), ctx), /the page as it is/);
});

test('texts read by where they are when their key is a generated CSS path', () => {
  const c = { ...ctx, texts: [...ctx.texts, { key: '.tk-hud>div:nth-of-type(13)>span:nth-of-type(1)', text: 'Five styles', scene: 'proof' }, { key: 'body>p', text: 'Loose' }] };
  const { edit, summaries } = applyOps(emptyEdit(), [{ op: 'text', key: '.tk-hud>div:nth-of-type(13)>span:nth-of-type(1)', value: 'All code' }, { op: 'text', key: 'body>p', value: 'Tight' }, { op: 'text', key: '#cta', value: 'Go' }], c);
  assert.deepEqual(summaries, ['Text in proof: “All code”', 'Text on screen: “Tight”', 'Text #cta: “Go”']);
  const d = diffEdits(emptyEdit(), edit, c).changes.map((x) => x.summary);
  assert.deepEqual(d, ['Text in proof: “Five styles” → “All code”', 'Text on screen: “Loose” → “Tight”', 'Text #cta: “Try it free” → “Go”']);
});
