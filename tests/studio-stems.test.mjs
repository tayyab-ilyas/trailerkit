// The studio UI's pure pieces: the stems' cache keys (studio/stems.js) and moving clips as a group
// (studio/edit.js). They run in the browser; here in Node, without one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonClips, stemEdit, stemSig, stemKey, hashHex, fallbackHash } from '../studio/stems.js';
import { moveItems, moveClips, moveClip, emptyEdit } from '../studio/edit.js';

const native = 20;
const tracks = { duration: 20, score: { bpm: 120, sections: [{ at: 0, end: 20, mood: 'drive' }] }, sfx: [{ at: 1, type: 'pop', dur: null }] };
const base = { kind: 'music', pageHash: 'aaaa', runtime: '0.12.0', native, edit: emptyEdit(), score: null, tracks };
const key = (o) => stemKey({ ...base, ...o });

test('the clips as the video they play: neighbours merged, none = the whole page', () => {
  assert.deepEqual(canonClips([], native), [[0, 20, 1]]);
  assert.deepEqual(canonClips([{ scene: 'a', in: 0, out: 5, speed: 1 }, { scene: 'b', in: 5, out: 20, speed: 1 }], native), [[0, 20, 1]]);
  assert.deepEqual(canonClips([{ in: 0, out: 5, speed: 1 }, { in: 5, out: 9, speed: 2 }, { in: 12, out: 14, speed: 1 }], native), [[0, 5, 1], [5, 9, 2], [12, 14, 1]]);
});

test('a stem\'s key changes with everything its sound depends on', async () => {
  const k0 = await key({});
  assert.match(k0, /^[0-9a-f]{40}$/);
  assert.equal(await key({}), k0, 'stable');
  const changed = {
    page: { pageHash: 'bbbb' },
    runtime: { runtime: '0.13.0' },
    clips: { edit: { ...emptyEdit(), clips: [{ scene: null, in: 0, out: 10, speed: 1 }] } },
    speed: { edit: { ...emptyEdit(), clips: [{ scene: null, in: 0, out: 20, speed: 1.5 }] } },
    style: { edit: { ...emptyEdit(), style: 'hype' } },
    score: { edit: { ...emptyEdit(), score: { genre: 'lofi' } } },
    mute: { edit: { ...emptyEdit(), mute: { music: true, sfx: false, voice: false } } },
    injected: { score: { genre: 'glow', bpm: 110 } },
    duration: { tracks: { ...tracks, duration: 19 } },
    timing: { tracks: { ...tracks, score: { ...tracks.score, drop: 8 } } },
  };
  for (const [what, o] of Object.entries(changed)) assert.notEqual(await key(o), k0, what);
});

test('…and not with what it does not: texts, scene labels, a split, the other stem\'s mute', async () => {
  const k0 = await key({});
  assert.equal(await key({ edit: { ...emptyEdit(), text: { '#t': 'new words' } } }), k0, 'texts reach the sound only through the timing');
  assert.equal(await key({ edit: { ...emptyEdit(), clips: [{ scene: 'a', in: 0, out: 7, speed: 1 }, { scene: 'b', in: 7, out: 20, speed: 1 }] } }), k0, 'a split plays the same video');
  assert.equal(await key({ edit: { ...emptyEdit(), mute: { music: false, sfx: true, voice: true } } }), k0, 'the effects\' and voice\'s mutes');
  // the effects: their own timing, never the score
  const s0 = await key({ kind: 'sfx' });
  assert.notEqual(s0, k0, 'each stem has its own key');
  assert.equal(await key({ kind: 'sfx', edit: { ...emptyEdit(), score: { genre: 'lofi' } } }), s0);
  assert.notEqual(await key({ kind: 'sfx', tracks: { ...tracks, sfx: [{ at: 1.5, type: 'pop', dur: null }] } }), s0, 'effects placed elsewhere');
});

test('the signature that silences a stem made for another edit', () => {
  const e = emptyEdit();
  assert.equal(stemSig(e, 'music', 'p', native), stemSig({ ...e, text: { a: 'b' } }, 'music', 'p', native));
  assert.notEqual(stemSig(e, 'music', 'p', native), stemSig(e, 'music', 'q', native), 'another page');
  assert.notEqual(stemSig(e, 'music', 'p', native), stemSig({ ...e, clips: [{ in: 0, out: 10, speed: 1 }] }, 'music', 'p', native));
  assert.deepEqual(stemEdit({ ...e, score: { genre: 'pop' } }, 'sfx', native), { clips: [[0, 20, 1]], style: null, mute: false });
});

test('hashes: Web Crypto SHA-1, and the fallback for an insecure context', async () => {
  assert.equal(await hashHex('abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  assert.match(fallbackHash('abc'), /^[0-9a-f]{32}$/);
  assert.notEqual(fallbackHash('abc'), fallbackHash('abd'));
});

test('moving clips as a group keeps their order and closes the gaps', () => {
  assert.deepEqual(moveItems([0, 1, 2, 3, 4, 5], [1, 3], 4), [0, 2, 4, 5, 1, 3], 'to the end');
  assert.deepEqual(moveItems([0, 1, 2, 3, 4, 5], [3, 1], 0), [1, 3, 0, 2, 4, 5], 'in list order, whatever the selection order');
  assert.deepEqual(moveItems([0, 1, 2, 3, 4, 5], [1, 3], 1), [0, 1, 3, 2, 4, 5], 'dropped in place: the gap closes');
  const clips = ['a', 'b', 'c', 'd'].map((scene, i) => ({ scene, in: i, out: i + 1, speed: 1 }));
  assert.deepEqual(moveClips(clips, [0, 2], 2).map((c) => c.scene), ['b', 'd', 'a', 'c']);
  assert.deepEqual(moveClip(clips, 3, 0).map((c) => c.scene), ['d', 'a', 'b', 'c'], 'one clip, as before');
  assert.notEqual(moveClips(clips, [0], 1)[1], clips[0], 'copies, never the same objects');
});
