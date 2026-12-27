// The studio's edit as the renderer applies it (lib/applyedit.mjs): reading edit.json, the voice
// cut to the clips (filter graph and the audio it makes), the subtitles following them, the pack
// files an edit needs and their injection, and render/snap/export with an edit.json next to the
// page. Browser tests need Chrome, Edge, Chromium or Brave; audio tests need the ffmpeg binary.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';
import { findBrowser } from '../lib/browser.mjs';
import { validateEdit, editDuration } from '../lib/edit.mjs';
import { readEdit, describeEdit, editNeeds, atempoChain, voiceClipsFilter, remapVoiceMap, editedDrop, checkApplied, HYPERFRAMES_REFUSAL } from '../lib/applyedit.mjs';
import { srt } from '../lib/voice.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIX = join(ROOT, 'tests', 'fixtures', 'studio');
const CLI = join(ROOT, 'bin', 'trailerkit.mjs');
const hasBrowser = (() => { try { const b = findBrowser(); return !!b && (!isAbsolute(b) || existsSync(b)); } catch { return false; } })();
const ffmpeg = process.env.FFMPEG_PATH ?? ffmpegStatic;
const hasFfmpeg = !!ffmpeg && existsSync(ffmpeg);
const noBrowser = !hasBrowser && 'no Chrome/Edge/Chromium/Brave';
const noFfmpeg = !hasFfmpeg && 'no ffmpeg binary (installed with --ignore-scripts?)';
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

/** A copy of the fixture project in a temp folder, with `edit` as its edit.json (if given). */
function project(edit) {
  const dir = mkdtempSync(join(tmpdir(), 'tk-edit-'));
  cpSync(FIX, dir, { recursive: true });
  if (edit) writeFileSync(join(dir, 'edit.json'), JSON.stringify(edit));
  return dir;
}
/** Seconds of a media file, read from ffmpeg's banner. */
function seconds(file) {
  const err = String(spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr);
  const d = err.match(/Duration: (\d+):(\d+):([\d.]+)/);
  return d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : NaN;
}

test('readEdit: none, empty, next to the page, another file, and bad ones', () => {
  const dir = project();
  const page = join(dir, 'page.html');
  assert.equal(readEdit(page), null, 'no edit.json');
  writeFileSync(join(dir, 'edit.json'), JSON.stringify({ version: 1, clips: [] }));
  assert.equal(readEdit(page), null, 'an empty edit changes nothing');
  writeFileSync(join(dir, 'edit.json'), JSON.stringify({ clips: [{ scene: 'a', in: 0, out: 2 }, { in: 2, out: 3, speed: 2 }], mute: { voice: true } }));
  const E = readEdit(page);
  assert.equal(E.file, join(dir, 'edit.json'));
  assert.equal(E.edit.clips.length, 2);
  assert.match(describeEdit(E), /^applying .*edit\.json: 2 clips \(2\.50 s\), voice muted/);
  assert.equal(readEdit(page, false), null, '--no-edit');
  writeFileSync(join(dir, 'other.json'), JSON.stringify({ style: 'keynote' }));
  assert.equal(readEdit(page, join(dir, 'other.json')).edit.style, 'keynote', '--edit <file>');
  assert.throws(() => readEdit(page, join(dir, 'missing.json')), /not found/);
  writeFileSync(join(dir, 'edit.json'), '{ nope');
  assert.throws(() => readEdit(page), /not valid JSON/);
  writeFileSync(join(dir, 'edit.json'), JSON.stringify({ clips: [{ in: 0, out: 1, speed: 9 }] }));
  assert.throws(() => readEdit(page), /edit\.json: edit: clip 1: speed/);
});

test('atempo chains cover 0.25-4 with factors of 0.5-2 each', () => {
  assert.equal(atempoChain(1), '');
  assert.equal(atempoChain(1.25), 'atempo=1.25');
  assert.equal(atempoChain(4), 'atempo=2,atempo=2');
  assert.equal(atempoChain(3), 'atempo=2,atempo=1.5');
  assert.equal(atempoChain(0.25), 'atempo=0.5,atempo=0.5');
  assert.equal(atempoChain(0.3), 'atempo=0.5,atempo=0.6');
  for (const s of [0.25, 0.3, 0.5, 0.8, 1.5, 2, 2.5, 3.9, 4]) {
    const fs = atempoChain(s).split(',').map((x) => +x.split('=')[1]);
    assert.ok(fs.every((f) => f >= 0.5 && f <= 2), `${s}: ${fs}`);
    close(fs.reduce((a, b) => a * b, 1), s);
  }
  assert.throws(() => atempoChain(5), /0\.25-4/);
});

test('the voice filter cuts each clip, retimes it and joins them in order', () => {
  const f = voiceClipsFilter([{ in: 2, out: 3, speed: 1 }, { in: 0, out: 1, speed: 2 }]);
  assert.match(f, /^\[0:a\]aresample=48000,apad=whole_dur=4\.000000,asplit=2\[s0\]\[s1\];/);
  assert.match(f, /\[s0\]atrim=start=2\.000000:end=3\.000000,asetpts=PTS-STARTPTS,apad=whole_dur=1\.000000,atrim=end=1\.000000/);
  assert.match(f, /\[s1\]atrim=start=0\.000000:end=1\.000000,asetpts=PTS-STARTPTS,atempo=2,apad=whole_dur=0\.500000,atrim=end=0\.500000/);
  assert.match(f, /\[c0\]\[c1\]concat=n=2:v=0:a=1\[vo\]$/);
  const one = voiceClipsFilter([{ in: 1, out: 2, speed: 1 }], { input: '3:a', label: 'v' });
  assert.ok(!one.includes('asplit') && !one.includes('concat'), one);
  assert.match(one, /^\[3:a\].*\[c0\]anull\[v\]$/);
});

test('the voice filter makes audio of exactly the edited length, each clip from its range', { skip: noFfmpeg }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'tk-vo-'));
  // a ramp: the sample at page time p is p/10, so where a sample came from can be read off it
  const ramp = join(dir, 'ramp.wav');
  assert.equal(spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'aevalsrc=t/10:s=48000:d=4', '-c:a', 'pcm_f32le', ramp]).status, 0);
  const clips = [{ in: 2, out: 3, speed: 1 }, { in: 0, out: 1, speed: 2 }, { in: 3.5, out: 5, speed: 0.5 }];
  const r = spawnSync(ffmpeg, ['-loglevel', 'error', '-i', ramp, '-filter_complex', voiceClipsFilter(clips), '-map', '[vo]', '-f', 'f32le', '-ac', '1', '-'], { maxBuffer: 1 << 26 });
  assert.equal(r.status, 0, String(r.stderr));
  const a = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, r.stdout.length / 4);
  assert.equal(a.length, Math.round(editDuration(clips) * 48000), 'the edited length to the sample');
  const at = (t) => a[Math.round(t * 48000)];
  close(at(0.01), 0.201, 0.003);   // clip 1 starts at page 2 s
  close(at(0.99), 0.299, 0.003);
  close(at(1.01), 0.002, 0.003);   // clip 2: page 0 s, twice as fast
  close(at(1.25), 0.05, 0.005);
  close(at(1.6), 0.355, 0.005);    // clip 3: page 3.5 s at half speed
  assert.equal(at(2.5), 0, 'past the end of the voice is silence, not a short track');
});

test('subtitles follow the clips: cut lines dropped, clipped lines keep their words, repeats show twice', () => {
  const map = { duration: 6, lines: [
    { text: 'Hello there, big world.', at: 0.5, end: 2.5, words: [{ w: 'Hello', at: 0.5, end: 0.9 }, { w: 'there', at: 1.0, end: 1.4 }, { w: 'big', at: 1.6, end: 1.9 }, { w: 'world', at: 2.0, end: 2.5 }] },
    { text: 'Cut me.', at: 3.2, end: 3.8, words: [{ w: 'Cut', at: 3.2, end: 3.4 }, { w: 'me', at: 3.5, end: 3.8 }] },
    { text: 'The end.', at: 4.5, end: 5.5, words: [{ w: 'The', at: 4.5, end: 4.8 }, { w: 'end', at: 5.0, end: 5.5 }] },
  ] };
  const clips = validateEdit({ clips: [{ in: 0, out: 1.5 }, { in: 1.5, out: 3 }, { in: 4, out: 6 }, { in: 1, out: 2, speed: 2 }] }).clips;
  const m = remapVoiceMap(map, clips, 6);
  close(m.duration, 5.5);
  assert.deepEqual(m.lines.map((l) => [l.text, l.at, l.end]), [
    ['Hello there, big world.', 0.5, 2.5], // two continuing clips: one line again
    ['The end.', 3.5, 4.5],                // page 4.5-5.5 → the clip at 3 s
    ['there, big', 5, 5.5],                // page 1-2 again at 2x: the words whose middle plays, with the script's punctuation
  ]);
  assert.ok(!m.lines.some((l) => l.text === 'Cut me.'), 'a line in a cut range is dropped');
  assert.deepEqual(m.lines[2].words.map((w) => [w.w, w.at, w.end]), [['there', 5, 5.2], ['big', 5.3, 5.45]]);
  // clipped at a boundary: the line starts where its clip starts
  const trimmed = remapVoiceMap(map, validateEdit({ clips: [{ in: 1.2, out: 2.2 }] }).clips, 6);
  assert.deepEqual(trimmed.lines.map((l) => [l.text, l.at, l.end]), [['there, big', 0, 1]]);
  assert.deepEqual(trimmed.lines[0].words.map((w) => [w.w, w.at, w.end]), [['there', 0, 0.2], ['big', 0.4, 0.7]]);
  // and srt() writes them in video time
  const s = srt(m);
  assert.match(s, /^1\n00:00:00,500 --> 00:00:02,900\nHello there, big world\.\n/);
  assert.match(s, /3\n00:00:05,000 --> 00:00:05,900\nthere, big\n/);
  assert.ok(!s.includes('Cut me'));
});

test('the drop for --sync: the edit\'s own, else the page\'s at its first showing', () => {
  const clips = validateEdit({ clips: [{ in: 10, out: 20 }, { in: 0, out: 10 }] }).clips;
  assert.equal(editedDrop(12, { clips }, 20), 2);
  assert.equal(editedDrop(3, { clips }, 20), 13);
  assert.equal(editedDrop(3, { clips: [{ in: 5, out: 20, speed: 1 }] }, 20), null, 'cut out');
  assert.equal(editedDrop(3, { clips, score: { drop: 7 } }, 20), 7);
  assert.equal(editedDrop(null, { clips }, 20), null);
});

test('an edit the page did not apply is an error that says what to do', () => {
  const E = { edit: validateEdit({ clips: [{ in: 0, out: 2 }] }), file: '/x/edit.json' };
  assert.doesNotThrow(() => checkApplied(E, 2));
  assert.throws(() => checkApplied(E, 3), /edit\.json makes the video 2\.00 s long, but the page reports 3\.00 s.*--no-edit/);
  assert.doesNotThrow(() => checkApplied({ edit: validateEdit({ style: 'keynote' }), file: 'e' }, 9), 'no clips: nothing to check');
});

test('editNeeds finds a pack style and a score preset\'s band in the project\'s packs', () => {
  const dir = project();
  const page = join(dir, 'page.html');
  const n = editNeeds(page, validateEdit({ style: 'demo-look', score: { preset: 'orbit', drop: 1 } }));
  assert.deepEqual(n.assets.map((a) => [a.kind, a.suffix]), [['js', 'packs/demo-score/band.js'], ['css', 'packs/demo-look/demo.css'], ['js', 'packs/demo-look/demo.js']]);
  assert.match(n.assets[0].code, /defineBand\('orbit-band'/);
  const s = n.scoreFor(8).score;
  assert.equal(s.genre, 'orbit-band'); assert.equal(s.bpm, 180);
  assert.equal(s.drop, 4, 'the preset\'s own drop, for the page\'s length: the edit\'s drop (edited seconds) is the runtime\'s to apply');
  assert.deepEqual(editNeeds(page, validateEdit({ score: { genre: 'lofi', drop: 2 } })).score, { genre: 'lofi' }, 'a built-in score is a genre; no drop in the score');
  writeFileSync(join(dir, 'own.html'), '<script src="stub.js"></script><script src="packs/demo-look/demo.js"></script>');
  assert.deepEqual(editNeeds(join(dir, 'own.html'), validateEdit({ style: 'demo-look' })).assets.map((a) => a.suffix), ['packs/demo-look/demo.css'], 'what the page loads itself is left out');
  assert.equal(editNeeds(page, validateEdit({ style: 'keynote' })).assets.length, 0, 'built-in styles need nothing');
  assert.match(editNeeds(page, validateEdit({ style: 'nowhere' })).notes[0], /not a built-in style or in an installed pack/);
  assert.throws(() => editNeeds(page, validateEdit({ score: { preset: 'nope' } })), /score preset "nope" is not installed/);
  const fields = editNeeds(page, validateEdit({ score: { bpm: 100, genre: 'orbit-band' } }));
  assert.deepEqual(fields.score, { genre: 'orbit-band', bpm: 100 });
  assert.deepEqual(fields.assets.map((a) => a.suffix), ['packs/demo-score/band.js'], 'a band named as the genre loads too');
});

test('export --hyperframes refuses an unbaked edit unless --no-edit', () => {
  const dir = project({ clips: [{ in: 0, out: 2 }] });
  const r = spawnSync(process.execPath, [CLI, 'export', join(dir, 'page.html'), '--hyperframes', join(dir, 'hf')], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(r.stderr.trim(), HYPERFRAMES_REFUSAL);
  const both = spawnSync(process.execPath, [CLI, 'render', join(dir, 'page.html'), '--edit', 'x.json', '--no-edit'], { encoding: 'utf8' });
  assert.equal(both.status, 1); assert.match(both.stderr, /pick one/);
});

test('the edit, its score and its pack files reach the page before create()', { skip: noBrowser, timeout: 180000 }, async () => {
  const { openPage } = await import('../lib/render.mjs');
  const dir = project({ clips: [{ in: 1, out: 3 }, { in: 0, out: 1, speed: 2 }], style: 'demo-look', score: { preset: 'orbit' } });
  const look = async (page) => {
    const { browser, page: p, DURATION } = await openPage(join(dir, page), [], {});
    try {
      return { DURATION, ...(await p.evaluate(() => ({
        edit: window.TRAILERKIT_EDIT ?? null, created: window.__created,
        css: getComputedStyle(document.documentElement).getPropertyValue('--demo-look').trim(),
        injected: [...document.querySelectorAll('[data-trailerkit-edit]')].length,
        order: [...document.querySelectorAll('script[src],[data-trailerkit-edit]')].slice(0, 4).map((n) => n.dataset.trailerkitEdit ?? n.getAttribute('src')),
      }))) };
    } finally { await browser.close(); }
  };
  const r = await look('page.html');
  assert.equal(r.edit.clips.length, 2);
  close(r.DURATION, 2.5);
  assert.equal(r.created.style, 'demo-look');
  assert.ok(r.created.styleDefined, 'the pack style registered before create()');
  assert.deepEqual(r.created.bands, ['orbit-band'], 'the preset\'s band too');
  assert.equal(r.created.score.genre, 'orbit-band');
  assert.equal(r.created.score.bpm, 180);
  close(r.created.score.drop, 1.333, 1e-3); // made for the page's own 3 s (2.5 s would have no room for a drop)
  assert.deepEqual(r.order, ['stub.js', 'packs/demo-score/band.js', 'packs/demo-look/demo.css', 'packs/demo-look/demo.js'], 'right after the runtime\'s tag');
  assert.equal(r.css, 'loaded', 'the style sheet applies');
  assert.equal(r.injected, 3);
  // a page that loads the style itself doesn't get it twice
  writeFileSync(join(dir, 'own.html'), readFileSync(join(dir, 'page.html'), 'utf8').replace('<script src="stub.js"></script>', '<script src="stub.js"></script><link rel="stylesheet" href="packs/demo-look/demo.css"><script src="packs/demo-look/demo.js"></script>'));
  const own = await look('own.html');
  assert.ok(own.created.styleDefined);
  assert.equal(own.injected, 1, 'only the band is added');
  // --no-edit
  const { browser, DURATION } = await openPage(join(dir, 'page.html'), [], { edit: false });
  await browser.close();
  close(DURATION, 3);
});

test('render with an edit.json: the edited length, the voice and subtitles on the clips, progress lines', { skip: noBrowser || noFfmpeg, timeout: 120000 }, () => {
  // clips: the last second, then the first second at 2x (1.5 s); the line at 1.2-1.6 s is cut
  const dir = project({ clips: [{ in: 2, out: 3 }, { in: 0, out: 1, speed: 2 }] });
  // the voice: a tone the page's length (its lines are at 0.2-0.9 and 2.1-2.8 s)
  assert.equal(spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=220:d=3:sample_rate=48000', join(dir, 'voice.wav')]).status, 0);
  const out = join(dir, 'out', 'v.mp4');
  const r = spawnSync(process.execPath, [CLI, 'render', join(dir, 'page.html'), '--out', out, '--fps', '10'], { encoding: 'utf8', env: { ...process.env, TRAILERKIT_PROGRESS: '1' } });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /^applying .*edit\.json: 2 clips \(1\.50 s\)/m);
  const prog = [...r.stdout.matchAll(/^progress (\d+) (\d+)$/gm)].map((m) => [+m[1], +m[2]]);
  assert.deepEqual(prog.at(-1), [15, 15], 'one line per frame step, ending on the last frame');
  assert.ok(prog.length >= 2 && prog.every(([, n]) => n === 15));
  assert.ok(!r.stdout.includes('\rframe'), 'the frame counter gives way to progress lines');
  assert.match(r.stdout, new RegExp(`^done ${out.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}$`, 'm'));
  close(seconds(out), 1.5, 0.07);
  const subs = readFileSync(out.replace(/\.mp4$/, '.srt'), 'utf8');
  assert.match(subs, /^1\n00:00:00,100 --> .*\nLast words\./, 'page 2.1 s plays at 0.1 s');
  assert.match(subs, /2\n00:00:01,100 --> .*\nOne two\./, 'page 0.2 s at 2x plays at 1.1 s');
  assert.ok(!subs.includes('Gone'), 'the cut line is gone');
  // --no-edit renders the page as it is, without machine lines
  const plain = spawnSync(process.execPath, [CLI, 'render', join(dir, 'page.html'), '--out', join(dir, 'out', 'p.mp4'), '--fps', '10', '--no-edit'], { encoding: 'utf8' });
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(!/applying|^progress|^done/m.test(plain.stdout), plain.stdout);
  close(seconds(join(dir, 'out', 'p.mp4')), 3, 0.07);
});

test('render with a muted voice leaves it and its subtitles out', { skip: noBrowser || noFfmpeg, timeout: 120000 }, async () => {
  const { render } = await import('../lib/render.mjs');
  const dir = project({ clips: [{ in: 0, out: 1 }], mute: { voice: true, sfx: true, music: true } });
  assert.equal(spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=220:d=3:sample_rate=48000', join(dir, 'voice.wav')]).status, 0);
  const res = await render(join(dir, 'page.html'), { out: join(dir, 'out', 'm.mp4'), fps: 10 });
  assert.equal(res.voice, null); assert.equal(res.subtitles, null); assert.equal(res.sfx, false); assert.equal(res.music, 'none');
  assert.equal(res.edit.clips, 1);
  close(seconds(res.out), 1, 0.07);
});

// The whole path with the real runtime: it applies the clips itself (runtime/trailerkit.js reads
// window.TRAILERKIT_EDIT). Skipped until the runtime has the studio's edit.
const runtimeHasEdit = readFileSync(join(ROOT, 'runtime', 'trailerkit.js'), 'utf8').includes('TRAILERKIT_EDIT');
test('render applies an edit through the runtime: the video is the clips\' length', { skip: noBrowser || noFfmpeg || (!runtimeHasEdit && 'the runtime does not apply TRAILERKIT_EDIT yet'), timeout: 120000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'tk-edit-rt-'));
  const rt = (f) => pathToFileURL(join(ROOT, 'runtime', f)).href;
  writeFileSync(join(dir, 'video.html'), `<!doctype html><html><head><link rel="stylesheet" href="${rt('trailerkit.css')}">
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script><script src="${rt('trailerkit.js')}"></script></head>
    <body><div class="tk-stage"><div class="tk-world"><h1 id="t" style="position:absolute;left:100px;top:100px">Hi</h1></div></div>
    <script>const reel = Trailerkit.create({ duration: 4, width: 320, height: 180, score: false, sfx: false });
    reel.start(() => { reel.scene('a', 0, 2, () => {}); reel.scene('b', 2, 4, () => {}); });</script></body></html>`);
  writeFileSync(join(dir, 'edit.json'), JSON.stringify({ clips: [{ scene: 'b', in: 2, out: 4 }, { scene: 'a', in: 0, out: 1, speed: 2 }] }));
  const out = join(dir, 'out', 'e.mp4');
  const r = spawnSync(process.execPath, [CLI, 'render', join(dir, 'video.html'), '--out', out, '--fps', '10'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  close(seconds(out), 2.5, 0.07);
});
