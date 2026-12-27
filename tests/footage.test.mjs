// Footage (studio/AGENTIC.md §6): media clips that play a video file on the edit's timeline. The
// time maths and validation (lib/edit.mjs and its browser copy), the ops, the voice and the footage's
// own sound in the render's mix. The browser and server parts are in footage-browser.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as N from '../lib/edit.mjs';
import * as B from '../studio/edit.js';
import { applyOps, diffEdits, clipLabels, describeTimeline, timelineRows } from '../studio/ops.js';
import { voiceClipsFilter, remapVoiceMap, editSummary } from '../lib/applyedit.mjs';
import { mixPlan } from '../lib/audio.mjs';
import { mediaAudioPlan, safeMediaName } from '../lib/media.mjs';
import { canonClips } from '../studio/stems.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const NATIVE = 12;
// page 0–4 (hook), footage 2–9.5 of demo.mp4 (7.5 s), page 4–8 (middle), footage again at 2× (1–3: 1 s)
const CLIPS = [
  { scene: 'hook', in: 0, out: 4, speed: 1 },
  { media: 'media/demo.mp4', in: 2, out: 9.5, speed: 1, scene: null, fit: 'contain' },
  { scene: 'middle', in: 4, out: 8, speed: 1 },
  { media: 'media/demo.mp4', in: 1, out: 3, speed: 2, scene: null, fit: 'cover' },
];

for (const [name, E] of [['lib/edit.mjs', N], ['studio/edit.js', B]]) {
  test(`${name}: media clips take their span; the page holds under them`, () => {
    const e = E.validateEdit({ clips: CLIPS }, { native: NATIVE, media: { 'media/demo.mp4': 10 } });
    assert.deepEqual(e.clips[1], { media: 'media/demo.mp4', scene: null, in: 2, out: 9.5, speed: 1, fit: 'contain' });
    assert.deepEqual(e.clips[0], { scene: 'hook', in: 0, out: 4, speed: 1 }); // page clips are as they were
    const l = E.layout(e.clips, NATIVE);
    assert.deepEqual(l.map((c) => [c.start, c.len]), [[0, 4], [4, 7.5], [11.5, 4], [15.5, 1]]);
    close(E.editDuration(e.clips, NATIVE), 16.5);
    // warp: the page clip before the footage ends at 4, so the page holds 4 under the first; 8 under the last
    close(E.warp(3.9, e.clips, NATIVE), 3.9);
    close(E.warp(4, e.clips, NATIVE), 4);
    close(E.warp(9, e.clips, NATIVE), 4);
    close(E.warp(11.5, e.clips, NATIVE), 4);
    close(E.warp(12, e.clips, NATIVE), 4.5);
    close(E.warp(16, e.clips, NATIVE), 8);
    close(E.warp(99, e.clips, NATIVE), 8);
    // mediaAt: the file and its time
    assert.equal(E.mediaAt(3, e.clips, NATIVE), null);
    assert.deepEqual(E.mediaAt(5, e.clips, NATIVE), { k: 1, media: 'media/demo.mp4', t: 3, fit: 'contain', speed: 1 });
    assert.deepEqual(E.mediaAt(16, e.clips, NATIVE), { k: 3, media: 'media/demo.mp4', t: 2, fit: 'cover', speed: 2 });
    // unwarp never lands in footage: page 2 shows once (hook), page 4.5 once (middle), page 9 never
    assert.deepEqual(E.unwarp(2, e.clips, NATIVE), [2]);
    assert.deepEqual(E.unwarp(4.5, e.clips, NATIVE), [12]);
    assert.deepEqual(E.unwarp(9, e.clips, NATIVE), []);
    // every boundary is a cut, the footage's too
    assert.deepEqual(E.clipCuts(e.clips, NATIVE), [4, 11.5, 15.5]);
  });

  test(`${name}: footage first or alone; continuing footage is no cut, page and footage always are`, () => {
    const first = [{ media: 'a.webm', in: 0, out: 2 }, { scene: 'x', in: 3, out: 5 }];
    close(E.warp(1, first, NATIVE), 3); // before any page clip: the next page clip's in
    close(E.warp(0, first, NATIVE), 3);
    const alone = [{ media: 'a.webm', in: 0, out: 2 }];
    close(E.warp(1, alone, NATIVE), 0);
    assert.deepEqual(E.unwarp(0, alone, NATIVE), []);
    assert.deepEqual(E.clipCuts([{ media: 'a.mp4', in: 0, out: 2 }, { media: 'a.mp4', in: 2, out: 4 }], NATIVE), []);
    assert.deepEqual(E.clipCuts([{ media: 'a.mp4', in: 0, out: 2 }, { media: 'b.mp4', in: 2, out: 4 }], NATIVE), [2]);
    assert.deepEqual(E.clipCuts([{ in: 0, out: 2 }, { media: 'a.mp4', in: 2, out: 4 }], NATIVE), [2]);
    // the page's very end maps to the last page clip's end, footage after it or not
    assert.deepEqual(E.unwarp(12, [{ in: 10, out: 12 }, { media: 'a.mp4', in: 0, out: 1 }], NATIVE), [2]);
  });

  test(`${name}: bad media clips say what is wrong`, () => {
    const bad = (c, re, o) => assert.throws(() => E.validateEdit({ clips: [c] }, o), re);
    bad({ media: '../secret.mp4', in: 0, out: 1 }, /inside the page's folder/);
    bad({ media: 'media/../../x.mp4', in: 0, out: 1 }, /no "\.\."/);
    bad({ media: '/etc/x.mp4', in: 0, out: 1 }, /relative path/);
    bad({ media: 'C:/x.mp4', in: 0, out: 1 }, /relative path/);
    bad({ media: 'https://x.test/a.mp4', in: 0, out: 1 }, /relative path/);
    bad({ media: 'media/a.gif', in: 0, out: 1 }, /must be a video file/);
    bad({ media: '', in: 0, out: 1 }, /video file's path/);
    bad({ media: 'a.mp4', in: 0, out: 11 }, /past the end of a\.mp4 \(10 s\)/, { media: { 'a.mp4': 10 } });
    bad({ media: 'a.mp4', in: -1, out: 1 }, /before the start/);
    bad({ media: 'a.mp4', in: 1, out: 1 }, /at least one frame/);
    bad({ media: 'a.mp4', in: 0, out: 1, speed: 5 }, /speed/);
    bad({ media: 'a.mp4', in: 0, out: 1, fit: 'fill' }, /"fit" must be contain or cover/);
    bad({ media: 'a.mp4', in: 0, out: 1, scene: 'hook' }, /no scene/);
    // a page's own length doesn't bound footage, and a Windows path is normalised
    assert.equal(E.validateEdit({ clips: [{ media: 'media\\a.MOV', in: 0, out: 40 }] }, { native: 12 }).clips[0].media, 'media/a.MOV');
    // mute.media is written only when on
    assert.deepEqual(E.validateEdit({ mute: { media: false } }).mute, { sfx: false, music: false, voice: false });
    assert.deepEqual(E.validateEdit({ mute: { media: true } }).mute, { sfx: false, music: false, voice: false, media: true });
    assert.ok(!E.isEmptyEdit(E.validateEdit({ mute: { media: true } })));
  });
}

test('the editor operations keep a media clip\'s file; trims of footage stay inside the file', () => {
  const clips = B.validateEdit({ clips: CLIPS }).clips;
  const s = B.splitAt(clips, NATIVE, 6);
  assert.deepEqual(s.clips.slice(1, 3), [{ media: 'media/demo.mp4', scene: null, in: 2, out: 4, speed: 1, fit: 'contain' }, { media: 'media/demo.mp4', scene: null, in: 4, out: 9.5, speed: 1, fit: 'contain' }]);
  assert.deepEqual(B.clipCuts(s.clips, NATIVE), [4, 11.5, 15.5]); // a split is no cut
  assert.equal(B.moveClips(clips, [1], 0)[0].media, 'media/demo.mp4');
  assert.equal(B.duplicateClip(clips, 1)[2].fit, 'contain');
  // trims: in seconds of the file, clamped to its length (passed, known, or not clamped)
  assert.equal(B.trimOut(clips[1], 40, NATIVE, 10).out, 10);
  B.mediaDurations.set('media/demo.mp4', 9.75);
  assert.equal(B.trimOut(clips[1], 40, NATIVE).out, 9.75);
  B.mediaDurations.clear();
  assert.equal(B.trimOut(clips[1], 40, NATIVE).out, 40);
  assert.equal(B.trimOut(clips[0], 40, NATIVE).out, 12); // page clips: the page
  // videoToNative / nativeToVideo: footage shows no page time
  assert.deepEqual(B.videoToNative(4, 11.5, clips, NATIVE), []);
  assert.deepEqual(B.nativeToVideo(0, 12, clips, NATIVE).map((r) => [r.a, r.b]), [[0, 4], [11.5, 15.5]]);
  assert.ok(!B.sameClips(clips, clips.map((c) => ({ ...c, media: undefined }))));
});

test('ops: insert footage (the whole file by default), trim, speed, move, labels and the diff', () => {
  const ctx = { native: NATIVE, scenes: [{ id: 'hook', at: 0, end: 4 }, { id: 'middle', at: 4, end: 8 }, { id: 'end', at: 8, end: 12 }], texts: [], media: { 'media/demo.mp4': 10, 'media/b.webm': 3 } };
  const r = applyOps(null, [{ op: 'insert', media: 'media/demo.mp4', position: 2 }], ctx);
  assert.deepEqual(r.edit.clips[1], { media: 'media/demo.mp4', scene: null, in: 0, out: 10, speed: 1, fit: 'contain' });
  assert.match(r.summaries[0], /Inserted demo\.mp4 \(demo\.mp4 0–10\) at position 2/);
  const r2 = applyOps(r.edit, [
    { op: 'trim', clip: 'demo.mp4', in: 2, out: 40 },
    { op: 'speed', clip: 2, speed: 2 },
    { op: 'insert', media: 'media/b.webm', in: 0, out: 1, fit: 'cover' },
  ], ctx);
  assert.deepEqual(r2.edit.clips[1], { media: 'media/demo.mp4', scene: null, in: 2, out: 10, speed: 2, fit: 'contain' }); // the trim stops at the file's end
  assert.match(r2.summaries[0], /Trimmed demo\.mp4: demo\.mp4 0–10 → 2–10/);
  assert.deepEqual(clipLabels(r2.edit.clips), ['hook', 'demo.mp4', 'middle', 'end', 'b.webm']);
  assert.deepEqual(clipLabels(applyOps(r2.edit, [{ op: 'duplicate', clip: 2 }], ctx).edit.clips).slice(1, 3), ['demo.mp4#1', 'demo.mp4#2']);
  assert.equal(applyOps(r2.edit, [{ op: 'move', clip: 'b.webm', to: 1 }], ctx).edit.clips[0].fit, 'cover');
  // the diff names footage by its file
  const d = diffEdits(r.edit, r2.edit, ctx);
  assert.deepEqual(d.changes.map((c) => c.kind), ['trimmed', 'speed', 'added']);
  assert.match(d.changes[2].summary, /Added b\.webm \(b\.webm 0–1\) at position 5/);
  const text = describeTimeline(r2.edit, ctx);
  assert.match(text, /demo\.mp4 .* video · footage media\/demo\.mp4 2–10 · 2×/);
  assert.equal(timelineRows(r2.edit, ctx)[4].fit, 'cover');
  assert.match(applyOps(r2.edit, [{ op: 'mute', track: 'media' }], ctx).summaries[0], /Muted the footage's sound/);
  // errors
  assert.throws(() => applyOps(null, [{ op: 'insert', media: 'media/demo.mp4', out: 12 }], ctx), /past the end of media\/demo\.mp4/);
  assert.throws(() => applyOps(null, [{ op: 'insert', media: 'media/other.mp4' }], ctx), /not in the page's media\/ folder \(it has media\/demo\.mp4, media\/b\.webm/);
  assert.throws(() => applyOps(null, [{ op: 'insert', media: 'media/other.mp4' }], { ...ctx, media: undefined }), /needs "out".*its length is not known/);
  assert.throws(() => applyOps(null, [{ op: 'insert', media: '../x.mp4', in: 0, out: 1 }], ctx), /inside the page's folder/);
});

test('the voice is silent under footage; its map and the stems\' key follow', () => {
  const clips = N.validateEdit({ clips: CLIPS }).clips;
  const f = voiceClipsFilter(clips, { native: NATIVE });
  assert.match(f, /\[s1\]atrim=end=7\.500000,asetpts=PTS-STARTPTS,volume=0,apad=whole_dur=7\.500000/);
  assert.match(f, /\[s0\]atrim=start=0\.000000:end=4\.000000/);
  assert.match(f, /apad=whole_dur=9\.000000/); // padded past the last page clip's out (8), not the file's
  const map = { duration: 12, lines: [{ text: 'one two', at: 1, end: 2, words: [{ w: 'one', at: 1, end: 1.4 }, { w: 'two', at: 1.5, end: 2 }] }, { text: 'three', at: 5, end: 6, words: [{ w: 'three', at: 5, end: 6 }] }, { text: 'gone', at: 9, end: 10, words: [{ w: 'gone', at: 9, end: 10 }] }] };
  const m = remapVoiceMap(map, clips, NATIVE);
  assert.deepEqual(m.lines.map((l) => [l.text, l.at, l.end]), [['one two', 1, 2], ['three', 12.5, 13.5]]);
  assert.equal(m.duration, 16.5);
  assert.match(editSummary({ edit: N.validateEdit({ clips: CLIPS, mute: { media: true } }) }), /4 clips \(16\.50 s, 2 of footage\), media muted/);
  // the stems' key: page-only edits as before, footage in it
  assert.deepEqual(canonClips([{ in: 0, out: 2, speed: 1 }, { in: 2, out: 4, speed: 1 }], NATIVE), [[0, 4, 1]]);
  assert.deepEqual(canonClips(clips, NATIVE), [[0, 4, 1], ['media/demo.mp4', 2, 9.5, 1], [4, 8, 1], ['media/demo.mp4', 1, 3, 2]]);
});

test('the footage\'s own sound: each clip\'s range, at its speed, at its start; mixed under a duck', () => {
  const clips = N.validateEdit({ clips: CLIPS }).clips;
  const p = mediaAudioPlan(clips, { 'media/demo.mp4': { file: 'demo.mp4', hasAudio: true } }, { duration: 16.5 });
  assert.deepEqual(p.args, ['-ss', '2.000000', '-t', '7.500000', '-i', 'demo.mp4', '-ss', '1.000000', '-t', '2.000000', '-i', 'demo.mp4']);
  assert.match(p.filter, /\[0:a\]asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=7\.500000,atrim=end=7\.500000,asetpts=PTS-STARTPTS,adelay=delays=4000:all=1,asetpts=N\/SR\/TB\[m0\]/);
  assert.match(p.filter, /\[1:a\].*atempo=2,apad=whole_dur=1\.000000.*adelay=delays=15500:all=1,asetpts=N\/SR\/TB\[m1\]/);
  assert.match(p.filter, /\[m0\]\[m1\]amix=inputs=2:normalize=0:duration=longest,asetpts=N\/SR\/TB,apad=whole_dur=16\.500000,atrim=end=16\.500000\[media\]$/);
  assert.equal(mediaAudioPlan(clips, { 'media/demo.mp4': { file: 'demo.mp4', hasAudio: false } }, { duration: 16.5 }), null);
  const mix = mixPlan({ duration: 16.5, firstInput: 1, sfxWav: null, music: { mode: 'generate', wav: 'm.wav' }, media: { wav: 'media.wav', gainDb: -3 } });
  assert.deepEqual(mix.args, ['-i', 'm.wav', '-i', 'media.wav']);
  assert.match(mix.filter, /\[2:a\]aresample=48000,aformat=channel_layouts=stereo,volume=-3\.00dB,apad,atrim=0:16\.500\[med\]/);
  assert.match(mix.filter, /\[mus\]\[medkey\]sidechaincompress=[^;]*\[musm\]/);
  assert.match(mix.filter, /\[musm\]\[medmix\]amix=inputs=2/);
  assert.ok(mix.measurable);
  // without media the mix is exactly as before
  const before = mixPlan({ duration: 10, firstInput: 1, sfxWav: 's.wav', music: { mode: 'none' } });
  assert.equal(before.filter, '[1:a]aresample=48000,aformat=channel_layouts=stereo,apad,atrim=0:10.000[sfx];[sfx]volume=2.5dB,alimiter=limit=0.84:level=false,aresample=48000[aout]');
});

test('imported names are made safe', () => {
  assert.equal(safeMediaName('My Demo (final).MP4'), 'My-Demo-final.mp4');
  assert.equal(safeMediaName('C:\\Users\\x\\screen recording.webm'), 'screen-recording.webm');
  assert.equal(safeMediaName('...mov'), 'footage.mov');
  assert.throws(() => safeMediaName('notes.txt'), /not a video/);
});

test('proposals: an agent\'s footage ops survive buildProposal, accept and rebase; the changes name the file', async () => {
  const { buildProposal, acceptedEdit, ctxFor, editHash } = await import('../lib/proposals.mjs');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const NAT = { duration: 12, scenes: [{ id: 'hook', at: 0, end: 4 }, { id: 'demo', at: 4, end: 8 }, { id: 'end', at: 8, end: 12 }], texts: [] };
  const ctx = { native: 12, scenes: NAT.scenes, texts: [], media: { 'media/demo.mp4': 10 } };
  const empty = N.emptyEdit(), base = { edit: empty, revision: 0, hash: editHash(empty) };
  const p = buildProposal({ base, ctx, title: 'Show the real app', ops: [{ op: 'insert', media: 'media/demo.mp4', in: 2, out: 6, position: 3 }, { op: 'speed', clip: 'demo.mp4', speed: 2 }] });
  assert.deepEqual(p.edit.clips[2], { media: 'media/demo.mp4', scene: null, in: 2, out: 6, speed: 2, fit: 'contain' });
  assert.ok(p.changes.some((c) => /demo\.mp4/.test(c.summary)), JSON.stringify(p.changes));
  assert.ok(!p.changes.some((c) => /undefined|null/.test(c.summary)), JSON.stringify(p.changes));
  // as made
  const prop = { ...p, id: 'p1', state: 'open', base: 0 };
  assert.deepEqual(acceptedEdit(prop, { edit: empty, revision: 0, ctx }).edit.clips[2].media, 'media/demo.mp4');
  // rebased on a timeline that moved on (the end trimmed): the footage op applies again
  const moved = N.validateEdit({ clips: [{ scene: 'hook', in: 0, out: 4 }, { scene: 'demo', in: 4, out: 8 }, { scene: 'end', in: 8, out: 10 }] }, { native: 12 });
  const r = acceptedEdit(prop, { edit: moved, revision: 3, ctx });
  assert.equal(r.rebased, true);
  assert.deepEqual(r.edit.clips.map((c) => c.media ?? c.scene), ['hook', 'demo', 'media/demo.mp4', 'end']);
  // a whole insert with no in/out takes the file's length; a file that isn't there, or past its end, is a 400
  assert.equal(buildProposal({ base, ctx, title: 'All of it', ops: [{ op: 'insert', media: 'media/demo.mp4' }] }).edit.clips.at(-1).out, 10);
  assert.throws(() => buildProposal({ base, ctx, title: 'Nope', ops: [{ op: 'insert', media: 'media/other.mp4', out: 2 }] }), (e) => e.status === 400 && /not in the page's media\/ folder.*media\/demo\.mp4/.test(e.message));
  assert.throws(() => buildProposal({ base, ctx, title: 'Long', edit: { clips: [{ media: 'media/demo.mp4', in: 0, out: 12 }] } }), (e) => e.status === 400 && /past the end/.test(e.message));
  // ctxFor reads the page folder's media/ (an unreadable file is left out)
  const dir = mkdtempSync(join(tmpdir(), 'trailerkit-footctx-'));
  try {
    mkdirSync(join(dir, 'media'));
    writeFileSync(join(dir, 'media', 'junk.mp4'), 'not a video');
    const c = ctxFor(dir, NAT);
    assert.equal(c.native, 12); assert.deepEqual(c.media, {});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
