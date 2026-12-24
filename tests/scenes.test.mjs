// Finding one beat of a video: the storyboard's beats, the page's reel.scene blocks merged onto
// them, the beat a user's words name, and the stills that preview it. No browser needed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { storyboardBeats, mergeBeats, findBeat, beatShots, describeBeats } from '../lib/scenes.mjs';
import { beatOut } from '../lib/render.mjs';
import { storyboardSnaps } from '../lib/storyboard.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HERO = join(ROOT, 'examples', 'hero', 'storyboard.json');
const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-scenes-'));
const sb = (beats) => { const f = join(tmp, `sb-${Math.random().toString(36).slice(2)}.json`); writeFileSync(f, JSON.stringify({ format: { duration: beats.at(-1).end }, beats })); return f; };

test('storyboard beats are numbered from 1 and go by their id, or by number without one', () => {
  const hero = storyboardBeats(HERO);
  assert.equal(hero.length, 13);
  assert.deepEqual(hero.slice(0, 3).map((b) => [b.n, b.id]), [[1, 'prompt'], [2, 'name'], [3, 'repo']]);
  assert.deepEqual(hero[4].vo, ['It rebuilds your UI in HTML.', 'With the real motion from your site.']);
  const old = storyboardBeats(sb([{ at: 0, end: 2, role: 'hook' }, { at: 2, end: 5, role: 'end' }]));
  assert.deepEqual(old.map((b) => b.id), ['1', '2']);
});

test('a beat is found by its id, its number, its role or its words, and a miss lists the beats', () => {
  const beats = storyboardBeats(sb([
    { id: 'hook', at: 0, end: 3, role: 'hook', caption: 'You shipped 48 commits' },
    { id: 'command', at: 3, end: 7, role: 'moment', caption: 'One command', vo: 'Install it with one command.' },
    { id: 'pricing', at: 7, end: 11, role: 'moment', caption: 'Free for open source', shows: 'the pricing table' },
    { id: 'end', at: 11, end: 15, role: 'end' },
  ]));
  assert.equal(findBeat(beats, 'pricing').id, 'pricing');
  assert.equal(findBeat(beats, 'PRICING').id, 'pricing');
  assert.equal(findBeat(beats, '2').id, 'command');
  assert.equal(findBeat(beats, 'hook').id, 'hook');
  assert.equal(findBeat(beats, 'one command').id, 'command');
  assert.equal(findBeat(beats, 'pricing table').id, 'pricing');
  assert.throws(() => findBeat(beats, 'moment'), /"moment" matches 2 beats by role: 2 command .*; 3 pricing .*Use the id or the number/);
  assert.throws(() => findBeat(beats, '9'), /There is no beat 9 \(the video has 4\)/);
  assert.throws(() => findBeat(beats, 'dark mode'), /No beat matches "dark mode"\. Beats: 1 hook \(0\.00–3\.00 s, hook\); 2 command/);
});

test('the page\'s scenes give the beats their rendered times, and every disagreement is a note', () => {
  const beats = storyboardBeats(sb([
    { id: 'hook', at: 0, end: 3, role: 'hook' },
    { id: 'demo', at: 3, end: 8, role: 'moment' },
    { at: 8, end: 10, role: 'proof' },
    { id: 'end', at: 10, end: 14, role: 'end' },
  ]));
  const { beats: merged, notes } = mergeBeats(beats, [
    { id: 'hook', at: 0, end: 3.004 },
    { id: 'demo', at: 3, end: 7.5 },
    { id: 'proof', at: 8, end: 10 },
    { id: 'extra', at: 14, end: 15 },
  ]);
  assert.deepEqual(merged.map((b) => [b.id, b.end, b.scene]), [['hook', 3.004, true], ['demo', 7.5, true], ['proof', 10, true], ['end', 14, false], ['extra', 15, true]]);
  assert.equal(notes.length, 4, notes.join('\n'));
  assert.match(notes.join('\n'), /scene "demo" runs 3\.00–7\.50 s in the page, but the storyboard has 3\.00–8\.00 s/);
  assert.match(notes.join('\n'), /beat 3 has no id in the storyboard; the page calls it "proof"/);
  assert.match(notes.join('\n'), /beat 4 "end" has no reel\.scene\('end', …\) block in the page/);
  assert.match(notes.join('\n'), /the page's scene "extra" \(14\.00–15\.00 s\) is not in the storyboard/);
  assert.match(describeBeats(merged, notes), / 4 {2}end .*\(no scene block\)/);
  // a page without scenes: the storyboard as it is, no notes
  assert.deepEqual(mergeBeats(beats, []).notes, []);
});

test('a beat is previewed across its length, and its render goes next to the full video', () => {
  const shots = beatShots({ id: 'demo', at: 3, end: 7 });
  assert.deepEqual(shots.map((s) => s.t), [3.1, 4, 5, 6, 6.9]);
  assert.equal(shots[2].label, '5s · demo middle');
  assert.deepEqual(beatShots({ id: 'name', at: 2, end: 2.8 }).map((s) => s.t), [2.1, 2.4, 2.7]);
  assert.deepEqual(beatShots({ id: 'flash', at: 2, end: 2.2 }).map((s) => s.t), [2.1]);
  assert.equal(beatShots({ id: 'end', at: 10, end: 14 }, 13).at(-1).t, 12.99, 'never past the video');
  assert.equal(beatOut('out/video.mp4', 'pricing'), 'out/video-pricing.mp4');
  assert.equal(beatOut('out.d/video', '3'), 'out.d/video-3.mp4');
});

test('the storyboard check labels stills by beat id and flags bad or repeated ids', () => {
  const { times, warnings } = storyboardSnaps(sb([
    { id: 'hook', at: 0, end: 3, role: 'hook', mood: 'tense' },
    { id: 'hook', at: 3, end: 8, role: 'moment', mood: 'lift', camera: 'zoom' },
    { id: 'big scene', at: 8, end: 12, role: 'moment', mood: 'lift', camera: 'zoom' },
    { id: '4', at: 12, end: 22, role: 'end', mood: 'resolve' },
  ]));
  assert.match(times[0].label, /· hook$/);
  assert.match(warnings.join('\n'), /beat 2: id "hook" is used by an earlier beat too/);
  assert.match(warnings.join('\n'), /beat 3: id "big scene" should be a short name/);
  assert.match(warnings.join('\n'), /beat 4: id "4" is a number/);
});

test('trailerkit beats lists a storyboard\'s beats', () => {
  const r = spawnSync(process.execPath, [join(ROOT, 'bin', 'trailerkit.mjs'), 'beats', HERO], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ 1 {2}prompt +0\.00–2\.92 +hook/m);
  assert.match(r.stdout, /^ 8 {2}effects +25\.24–27\.55 +moment/m);
  assert.match(r.stdout, /vo: Five styles, and effects on the beat\./);
  const j = spawnSync(process.execPath, [join(ROOT, 'bin', 'trailerkit.mjs'), 'beats', HERO, '--json'], { encoding: 'utf8' });
  assert.equal(JSON.parse(j.stdout).beats.length, 13);
});
