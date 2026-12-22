// export --hyperframes: the parts that need no browser
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timeVideos, bakeClipArgs } from '../lib/hyperframes.mjs';

test('timeVideos: a baked clip plays its own file over the whole timeline, found by id', () => {
  const html = '<div><video id="a" src="a.mp4" muted playsinline></video><video id="b" src="b.mp4"></video><video src="c.mp4"></video></div>';
  const notes = [];
  const out = timeVideos(html, [
    { id: 'a', src: 'a.mp4', at: 21.408, from: 0, dur: 0.768, rate: 1, baked: 'tk-clips/a.mp4' },
    { id: 'b', src: 'b.mp4', at: 3, from: 1.5, dur: 2, rate: 2 },
    { id: null, src: 'c.mp4', at: 5, from: 0, dur: 1, rate: 1 },
    { id: 'gone', src: 'x.mp4', at: 0, from: 0, dur: 1, rate: 1 },
  ], notes, { duration: 44.5 });
  assert.match(out, /<video id="a" src="tk-clips\/a.mp4" muted playsinline data-start="0" data-duration="44.5" data-media-start="0">/);
  // not baked: timed to its clip; a timed video must be muted (or declare audio) for HyperFrames
  assert.match(out, /<video id="b" src="b.mp4" muted data-start="3" data-duration="2" data-media-start="1.5" data-playback-rate="2">/);
  assert.match(out, /<video src="c.mp4"><\/video>/);
  assert.equal(notes.length, 2);
  assert.match(notes[0], /c\.mp4 has no id/);
  assert.match(notes[1], /#gone isn't written in the page/);
});

test('timeVideos: a video already timed is left alone, and one played twice keeps its first clip', () => {
  const notes = [];
  const done = '<video id="a" src="a.mp4" muted data-start="1"></video>';
  assert.equal(timeVideos(done, [{ id: 'a', src: 'a.mp4', at: 4, from: 0, dur: 1, rate: 1 }], notes), done);
  const twice = timeVideos('<video id="a" src="a.mp4" muted></video>', [
    { id: 'a', src: 'a.mp4', at: 2, from: 0, dur: 1, rate: 1 },
    { id: 'a', src: 'a.mp4', at: 8, from: 0, dur: 1, rate: 1 },
  ], notes);
  assert.match(twice, /data-start="2"/);
  assert.match(notes.at(-1), /played by 2 clips/);
});

test('bakeClipArgs: holds the first frame until the clip, plays it at its rate, holds the last to the end', () => {
  const args = bakeClipArgs('in.mp4', 'out.mp4', { at: 10, from: 1.5, dur: 2, rate: 2 }, 30);
  const at = (flag, i = 0) => args[args.indexOf(flag, i) + 1];
  assert.equal(at('-ss'), '1.5');
  assert.equal(at('-t'), '4');                       // 2 s of timeline at 2x reads 4 s of the file
  assert.equal(at('-vf'), 'setpts=(PTS-STARTPTS)/2,tpad=start_mode=clone:start_duration=10:stop_mode=clone:stop_duration=18.5');
  assert.equal(at('-t', args.indexOf('-vf')), '30'); // cut to the timeline
  assert.ok(args.includes('-an'));
  assert.equal(args.at(-1), 'out.mp4');
});
