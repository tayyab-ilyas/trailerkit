// Drives `trailerkit mcp` over stdio with the official MCP client, the way Claude Desktop or
// Cursor would. snap/render tests need Chrome, Edge, Chromium or Brave and are skipped without one.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import ffmpegStatic from 'ffmpeg-static';
import { findBrowser } from '../lib/browser.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-mcp-'));
let client;

const hasBrowser = (() => { try { const b = findBrowser(); return !!b && (!isAbsolute(b) || existsSync(b)); } catch { return false; } })();
const ffmpeg = process.env.FFMPEG_PATH ?? ffmpegStatic;
const hasFfmpeg = !!ffmpeg && existsSync(ffmpeg); // missing after npm ci --ignore-scripts
const textOf = (res) => res.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');

// A one-second page that implements the page contract without the runtime or any network.
const TINY = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0}#s{width:640px;height:360px;background:#141414;position:relative;overflow:hidden}
#b{position:absolute;top:150px;left:0;width:60px;height:60px;background:#ff5a1f}</style></head>
<body><div id="s"><div id="b"></div></div><script>
window.trailerkit = { W: 640, H: 360, DURATION: 1, ready: false,
  seek(t) { document.getElementById('b').style.left = Math.round(t * 580) + 'px'; } };
window.trailerkit.seek(0); window.trailerkit.ready = true;
</script></body></html>`;

before(async () => {
  client = new Client({ name: 'trailerkit-tests', version: '0.0.0' });
  // an empty packs folder, so packs installed on this machine don't change what init installs
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(ROOT, 'bin', 'trailerkit.mjs'), 'mcp'], cwd: tmp, stderr: 'ignore', env: { ...process.env, TRAILERKIT_PACKS: join(tmp, 'no-packs') } }));
});

after(async () => {
  await client?.close();
  rmSync(tmp, { recursive: true, force: true });
});

test('identifies itself and lists its tools, resources and prompt', async () => {
  assert.equal(client.getServerVersion().name, 'trailerkit');
  assert.equal(client.getServerVersion().version, PKG.version);
  assert.match(client.getInstructions() ?? '', /launch videos/);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['analyze_music', 'check_storyboard', 'doctor', 'generate_voice', 'guide', 'init', 'list_beats', 'list_packs', 'preview_beat', 'render', 'render_status', 'snap', 'studio_edit', 'studio_look', 'studio_proposals', 'studio_requests', 'studio_resolve', 'studio_state', 'studio_withdraw']);
  const { resources } = await client.listResources();
  assert.ok(resources.some((r) => r.uri === 'trailerkit://docs/SKILL.md'));
  const { prompts } = await client.listPrompts();
  assert.deepEqual(prompts.map((p) => p.name), ['launch_video']);
});

test('the studio tools, on a page the studio has not shown yet, say to open it there first', async () => {
  const d = join(tmp, 'never-opened');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'index.html'), TINY);
  const st = await client.callTool({ name: 'studio_state', arguments: { dir: d } });
  assert.ok(!st.isError, textOf(st));
  assert.match(textOf(st), /open it in trailerkit studio once[\s\S]*Open requests: none\nOpen proposals: none/);
  const ed = await client.callTool({ name: 'studio_edit', arguments: { dir: d, title: 'x', ops: [{ op: 'delete', clip: 1 }] } });
  assert.ok(ed.isError && /open it in trailerkit studio once/.test(textOf(ed)), textOf(ed));
  assert.match(textOf(await client.callTool({ name: 'studio_proposals', arguments: { dir: d } })), /No proposals/);
  const look = await client.callTool({ name: 'studio_look', arguments: { dir: d } });
  assert.ok(look.isError && /Pass at \(video seconds\)/.test(textOf(look)), textOf(look));
  const { tools } = await client.listTools();
  const edit = tools.find((t) => t.name === 'studio_edit');
  assert.match(edit.description, /PROPOSAL[\s\S]*variants[\s\S]*\{"op":"trim","clip":3/, 'an ops cheat sheet, so it can be used cold');
  assert.match(client.getInstructions(), /studio_state[\s\S]*studio_edit[\s\S]*studio_look/);
  assert.match(textOf(await client.callTool({ name: 'guide', arguments: { topic: 'studio' } })), /## Propose on the timeline[\s\S]*\| `trim` \|/);
});

test('init installs the skill and runtime, and is idempotent', async () => {
  const res = await client.callTool({ name: 'init', arguments: { project_dir: 'proj' } }).catch((e) => e);
  assert.ok(res.isError, 'a missing directory is an error');
  const proj = join(tmp, 'proj');
  (await import('node:fs')).mkdirSync(proj);
  const ok = await client.callTool({ name: 'init', arguments: { project_dir: 'proj' } });
  assert.ok(!ok.isError, textOf(ok));
  assert.ok(existsSync(join(proj, '.claude', 'skills', 'trailerkit', 'SKILL.md')));
  assert.ok(existsSync(join(proj, 'trailerkit', 'runtime', 'trailerkit.js')));
  const again = await client.callTool({ name: 'init', arguments: { project_dir: proj } });
  assert.match(textOf(again), /unchanged\s+\.claude\/skills\/trailerkit\/SKILL\.md/);
});

test('doctor lists each check and finds the skill init installed', async () => {
  const res = await client.callTool({ name: 'doctor', arguments: { project_dir: 'proj' } });
  assert.ok(!res.isError, textOf(res));
  for (const label of ['Node', 'Browser', 'ffmpeg', 'Skill', 'kokoro-js', 'ELEVENLABS_API_KEY']) assert.match(textOf(res), new RegExp(`^(ok|missing) +${label} `, 'm'));
  assert.match(textOf(res), /^ok +Skill /m);
});

test('init explains a symlink that git checked out as a file, and writes nothing', async () => {
  const { mkdirSync } = await import('node:fs');
  const proj = join(tmp, 'stub');
  mkdirSync(join(proj, '.claude'), { recursive: true });
  writeFileSync(join(proj, '.claude', 'skills'), '../agents/skills'); // what git writes with core.symlinks=false
  const res = await client.callTool({ name: 'init', arguments: { project_dir: proj } });
  assert.ok(res.isError, textOf(res));
  assert.match(textOf(res), /\.claude\/skills is a file, not a folder\. It holds "\.\.\/agents\/skills"/);
  assert.match(textOf(res), /git config core\.symlinks true/);
  assert.ok(!existsSync(join(proj, 'trailerkit')), 'nothing is installed');

  const other = join(tmp, 'plainfile');
  mkdirSync(other);
  writeFileSync(join(other, 'trailerkit'), 'not a folder\n');
  const res2 = await client.callTool({ name: 'init', arguments: { project_dir: other } });
  assert.ok(res2.isError);
  assert.match(textOf(res2), /^trailerkit is a file, not a folder, so trailerkit cannot install into trailerkit\/runtime\/\./m);
  assert.ok(!existsSync(join(other, '.claude')), 'nothing is installed');
});

test('guide returns the workflow with the MCP substitutions, and every reference', async () => {
  const wf = textOf(await client.callTool({ name: 'guide', arguments: { topic: 'workflow' } }));
  assert.match(wf, /through its MCP server/);
  assert.match(wf, /## Workflow/);
  assert.doesNotMatch(wf, /^---\nname: trailerkit/, 'frontmatter is stripped');
  for (const topic of ['style', 'styles', 'storyboard', 'review', 'music', 'revise', 'studio', 'components', 'page-contract', 'template', 'example']) {
    const res = await client.callTool({ name: 'guide', arguments: { topic } });
    assert.ok(!res.isError && textOf(res).length > 500, topic);
  }
  const bad = await client.callTool({ name: 'guide', arguments: { topic: 'nope' } }).catch((e) => ({ isError: true, e }));
  assert.ok(bad.isError, 'unknown topics are rejected');
});

test('resources serve the same docs', async () => {
  const { contents } = await client.readResource({ uri: 'trailerkit://docs/style.md' });
  assert.equal(contents[0].mimeType, 'text/markdown');
  assert.match(contents[0].text, /# What makes a launch video good/);
});

test('check_storyboard passes a real storyboard and catches a bad one', async () => {
  const good = textOf(await client.callTool({ name: 'check_storyboard', arguments: { storyboard: join(ROOT, 'examples', 'fzf', 'storyboard.json') } }));
  assert.match(good, /No problems found/);
  assert.match(good, /snap will capture 15 moments/);
  const bad = join(tmp, 'bad.json');
  writeFileSync(bad, JSON.stringify({ format: { duration: 10 }, beats: [
    { at: 0, end: 4, role: 'hook', mood: 'tense', caption: 'Introducing the most revolutionary seamless thing ever made' },
    { at: 5, end: 7, role: 'end', mood: 'happy' },
  ] }));
  const out = textOf(await client.callTool({ name: 'check_storyboard', arguments: { storyboard: bad } }));
  for (const w of [/words/, /Introducing/, /starts at 5s/, /mood should be/, /format.duration is 10s/, /end card holds/]) assert.match(out, w);
});

test('check_storyboard applies the style\'s lengths', async () => {
  const sb = (style, beats) => { const f = join(tmp, `sb-${style}.json`); writeFileSync(f, JSON.stringify({ style, format: { duration: beats.at(-1).end }, beats })); return f; };
  const hype = sb('hype', [
    { at: 0, end: 2, role: 'hook', mood: 'build', caption: 'Ship it' },
    { at: 2, end: 8, role: 'moment', mood: 'drive', caption: 'Release notes written from every commit' },
    { at: 8, end: 12, role: 'end', mood: 'resolve' },
  ]);
  const out = textOf(await client.callTool({ name: 'check_storyboard', arguments: { storyboard: hype } }));
  for (const w of [/lasts 6s \(hype beats run 0\.9-4s\)/, /6 words \(hype: at most 4\)/, /the video is 12s \(hype videos run 15-25s\)/]) assert.match(out, w);
  const bad = textOf(await client.callTool({ name: 'check_storyboard', arguments: { storyboard: sb('cinematic', [{ at: 0, end: 25, role: 'moment', mood: 'air', shows: 'x' }]) } }));
  assert.match(bad, /style "cinematic" is not one of classic, keynote, pitch, hype, studio/);
  assert.doesNotMatch(bad, /mood should be/, 'air is a mood');
});

test('check_storyboard catches slideshow habits', async () => {
  const f = join(tmp, 'slides.json');
  writeFileSync(f, JSON.stringify({ format: { duration: 26 }, music: { mode: 'generate', genre: 'polka' }, beats: [
    { at: 0, end: 4, role: 'hook', mood: 'tense', caption: 'You shipped 48 commits.' },
    { at: 4, end: 9, role: 'moment', mood: 'lift', caption: 'One command' },
    { at: 9, end: 14, role: 'moment', mood: 'lift', caption: 'One command', camera: 'zoom 1.8 on the title' },
    { at: 14, end: 22, role: 'end', mood: 'resolve' },
    { at: 22, end: 26, role: 'end', mood: 'resolve' },
  ] }));
  const out = textOf(await client.callTool({ name: 'check_storyboard', arguments: { storyboard: f } }));
  for (const w of [/music.genre "polka"/, /ends in a full stop/, /repeats the previous beat's/, /beat 2 \(moment\): no "camera" note/]) assert.match(out, w);
  assert.doesNotMatch(out, /beat 3 \(moment\): no "camera" note/);
  for (const s of ['keynote', 'pitch', 'hype', 'studio']) {
    const ok = textOf(await client.callTool({ name: 'check_storyboard', arguments: { storyboard: join(ROOT, 'examples', 'styles', s, 'storyboard.json') } }));
    assert.match(ok, /No problems found/, s);
  }
});

// the tiny page in two scenes, with a storyboard next to it whose second beat the page has moved
const TINY_SCENES = TINY.replace('DURATION: 1, ready: false,', "DURATION: 1, ready: false, scenes: () => [{ id: 'left', at: 0, end: 0.5 }, { id: 'right', at: 0.5, end: 1 }],");
async function scenesPage() {
  const { mkdirSync } = await import('node:fs');
  const dir = join(tmp, 'scenes');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'video.html'), TINY_SCENES);
  writeFileSync(join(dir, 'storyboard.json'), JSON.stringify({ format: { duration: 1 }, beats: [
    { id: 'left', at: 0, end: 0.5, role: 'hook', caption: 'Starts on the left' },
    { id: 'right', at: 0.6, end: 1, role: 'end', caption: 'Ends on the right', vo: 'And it lands on the right.' },
  ] }));
  return join(dir, 'video.html');
}
test('list_beats lists a storyboard\'s beats by number and id', async () => {
  const out = textOf(await client.callTool({ name: 'list_beats', arguments: { path: join(ROOT, 'examples', 'hero', 'storyboard.json') } }));
  assert.match(out, /^ 3 {2}repo +4\.46–7\.54 +moment/m);
  assert.match(out, /caption: It reads your repo/);
  assert.match(out, /vo: It reads your repo, colours and all\./);
  const bad = await client.callTool({ name: 'list_beats', arguments: { path: join(tmp, 'nope.json') } });
  assert.ok(bad.isError);
});

test('list_beats reads the page\'s scenes and says where they and the storyboard disagree', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave' }, async () => {
  const res = await client.callTool({ name: 'list_beats', arguments: { path: await scenesPage() } });
  assert.ok(!res.isError, textOf(res));
  assert.match(textOf(res), /^ 2 {2}right +0\.50–1\.00/m);
  assert.match(textOf(res), /note: scene "right" runs 0\.50–1\.00 s in the page, but the storyboard has 0\.60–1\.00 s/);
});

test('preview_beat snaps one beat and returns its sheet', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave' }, async () => {
  const page = await scenesPage();
  const res = await client.callTool({ name: 'preview_beat', arguments: { page, beat: 'ends on the right' } });
  assert.ok(!res.isError, textOf(res));
  assert.match(textOf(res), /Beat 2 "right": 0\.50–1\.00 s \(end\)/);
  assert.match(textOf(res), /Line: And it lands on the right\./);
  assert.match(textOf(res), /3 stills/, 'a beat under a second: start, middle and end');
  assert.ok(existsSync(join(dirname(page), 'out', 'sheet-right.png')));
  assert.ok(res.content.some((c) => c.type === 'image' && c.data.length > 1000));
  const miss = await client.callTool({ name: 'preview_beat', arguments: { page, beat: 'pricing' } });
  assert.ok(miss.isError && /No beat matches "pricing"\. Beats: 1 left/.test(textOf(miss)), textOf(miss));
});

test('render with beat renders just that beat', { skip: (!hasBrowser && 'no Chrome/Edge/Chromium/Brave') || (!hasFfmpeg && 'no ffmpeg binary (installed with --ignore-scripts?)'), timeout: 120000 }, async () => {
  const page = await scenesPage();
  const started = textOf(await client.callTool({ name: 'render', arguments: { page, out: join(dirname(page), 'out', 'video.mp4'), fps: 12, beat: 'right' } }));
  const id = started.match(/render-\d+/)[0];
  let status;
  for (let i = 0; i < 4; i++) {
    status = await client.callTool({ name: 'render_status', arguments: { job_id: id, wait_seconds: 30 } });
    if (!/is (starting|running)/.test(textOf(status))) break;
  }
  assert.ok(!status.isError, textOf(status));
  assert.match(textOf(status), /Rendered .*video-right\.mp4/);
  assert.match(textOf(status), /0\.5 s/);
  assert.match(textOf(status), /beat 2 "right" alone \(0\.50–1\.00 s of the video\)/);
  assert.ok(existsSync(join(dirname(page), 'out', 'video-right.mp4')));
});

test('launch_video prompt walks through the workflow', async () => {
  const p = await client.getPrompt({ name: 'launch_video', arguments: { project_dir: '/work/app' } });
  const t = p.messages[0].content.text;
  assert.match(t, /\/work\/app/);
  for (const step of ['init', 'guide', 'check_storyboard', 'approval', 'snap', 'render_status']) assert.match(t, new RegExp(step));
  const k = await client.getPrompt({ name: 'launch_video', arguments: { style: 'keynote' } });
  assert.match(k.messages[0].content.text, /in the keynote style/);
});

test('snap returns the contact sheet as an image', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave' }, async () => {
  const page = join(tmp, 'tiny.html');
  writeFileSync(page, TINY);
  const res = await client.callTool({ name: 'snap', arguments: { page, times: [0, 0.5, 0.9] } });
  assert.ok(!res.isError, textOf(res));
  const img = res.content.find((c) => c.type === 'image');
  assert.ok(img && img.data.length > 1000, 'has an image');
  assert.ok(['image/jpeg', 'image/png'].includes(img.mimeType));
  assert.ok(existsSync(join(tmp, 'out', 'sheet.png')));
  assert.match(textOf(res), /3 stills/);
});

test('snap and render take a size, and say so when the page pins its own', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave' }, async () => {
  const page = join(tmp, 'tiny.html');
  writeFileSync(page, TINY);
  const res = await client.callTool({ name: 'snap', arguments: { page, times: [0.5], size: '9:16' } });
  assert.ok(res.isError, 'the tiny page sets W and H itself');
  assert.match(textOf(res), /pins its size/);
  const bad = await client.callTool({ name: 'render', arguments: { page, size: '1081x1920' } });
  assert.ok(bad.isError); assert.match(textOf(bad), /even/);
});

test('render runs as a job and reports the finished MP4', { skip: (!hasBrowser && 'no Chrome/Edge/Chromium/Brave') || (!hasFfmpeg && 'no ffmpeg binary (installed with --ignore-scripts?)'), timeout: 120000 }, async () => {
  const page = join(tmp, 'tiny.html');
  writeFileSync(page, TINY);
  const started = textOf(await client.callTool({ name: 'render', arguments: { page, out: 'out/tiny.mp4', fps: 12 } }));
  const id = started.match(/render-\d+/)[0];
  const busy = await client.callTool({ name: 'render', arguments: { page } });
  assert.ok(busy.isError, 'one render at a time');
  let status;
  for (let i = 0; i < 4; i++) {
    status = await client.callTool({ name: 'render_status', arguments: { job_id: id, wait_seconds: 30 } });
    if (!/is (starting|running)/.test(textOf(status))) break;
  }
  assert.ok(!status.isError, textOf(status));
  assert.match(textOf(status), /Rendered .*tiny\.mp4/);
  assert.match(textOf(status), /1\.0 s/);
  assert.ok(existsSync(join(tmp, 'out', 'tiny.mp4')));
  const unknown = await client.callTool({ name: 'render_status', arguments: { job_id: 'render-99' } });
  assert.ok(unknown.isError);
});

test('render with motion blur blends sub-frames and keeps the length', { skip: (!hasBrowser && 'no Chrome/Edge/Chromium/Brave') || (!hasFfmpeg && 'no ffmpeg binary (installed with --ignore-scripts?)'), timeout: 120000 }, async () => {
  const page = join(tmp, 'tiny.html');
  writeFileSync(page, TINY);
  const started = textOf(await client.callTool({ name: 'render', arguments: { page, out: 'out/tiny-blur.mp4', fps: 12, motion_blur: 3 } }));
  const id = started.match(/render-\d+/)[0];
  let status;
  for (let i = 0; i < 4; i++) {
    status = await client.callTool({ name: 'render_status', arguments: { job_id: id, wait_seconds: 30 } });
    if (!/is (starting|running)/.test(textOf(status))) break;
  }
  assert.ok(!status.isError, textOf(status));
  assert.match(textOf(status), /Rendered .*tiny-blur\.mp4/);
  assert.match(textOf(status), /1\.0 s/);
});

test('render fits the page to the user\'s track with sync, and passes on the rights notice', { skip: (!hasBrowser && 'no Chrome/Edge/Chromium/Brave') || (!hasFfmpeg && 'no ffmpeg binary (installed with --ignore-scripts?)'), timeout: 120000 }, async () => {
  const { clickTrack } = await import('./fixtures-gen/audio.mjs');
  const song = clickTrack(tmp, 100, 20);
  const page = join(tmp, 'tiny-score.html');
  // the tiny page, built on a 120 bpm grid: at 100 bpm it plays at 100/120 speed, so 1 s becomes 1.2 s
  writeFileSync(page, TINY.replace('DURATION: 1, ready: false,', 'DURATION: 1, ready: false, score: { bpm: 120, drop: null, sections: [] },'));
  const started = textOf(await client.callTool({ name: 'render', arguments: { page, out: 'out/tiny-sync.mp4', fps: 12, music: song, sync: true } }));
  const id = started.match(/render-\d+/)[0];
  let status;
  for (let i = 0; i < 4; i++) {
    status = await client.callTool({ name: 'render_status', arguments: { job_id: id, wait_seconds: 30 } });
    if (!/is (starting|running)/.test(textOf(status))) break;
  }
  assert.ok(!status.isError, textOf(status));
  assert.match(textOf(status), /1\.2 s/);
  assert.match(textOf(status), /Synced to the track: the page plays at 100 bpm \(x0\.833\)/);
  assert.match(textOf(status), /need the rights/);
  const bad = await client.callTool({ name: 'render', arguments: { page, sync: true } });
  assert.ok(bad.isError, 'sync needs a track');
});

test('the runtime reports the package version', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const m = readFileSync(join(ROOT, 'runtime', 'trailerkit.js'), 'utf8').match(/version: '([^']+)'/);
  assert.equal(m?.[1], pkg.version, 'bump runtime/trailerkit.js with package.json');
});

test('analyze_music reads a song and returns a score shaped on it', async () => {
  const { clickTrack } = await import('./fixtures-gen/audio.mjs');
  const song = clickTrack(tmp, 100, 20);
  const out = textOf(await client.callTool({ name: 'analyze_music', arguments: { file: song, duration: 16, style: 'pitch' } }));
  assert.match(out, /tempo {2}100 bpm/);
  assert.match(out, /storyboard "music": \{"mode":"generate","bpm":100/);
  assert.match(out, /Pass score: \{"bpm":100/);
  const bad = await client.callTool({ name: 'analyze_music', arguments: { file: join(tmp, 'nope.mp3') } });
  assert.equal(bad.isError, true);
});

test('analyze_music writes a beat map for a page cut to the user\'s own track', async () => {
  const { clickTrack } = await import('./fixtures-gen/audio.mjs');
  const song = clickTrack(tmp, 120, 20);
  const out = textOf(await client.callTool({ name: 'analyze_music', arguments: { file: song, start: 2, duration: 8, map: 'maps/beatmap.js' } }));
  assert.match(out, /beat map: 8 s .* from 2 s, 120 bpm/);
  assert.match(out, /reel\.react\(window\.TRAILERKIT_BEATMAP\)/);
  assert.match(out, /need the rights/);
  const window = {};
  new Function('window', readFileSync(join(tmp, 'maps', 'beatmap.js'), 'utf8'))(window);
  const m = window.TRAILERKIT_BEATMAP;
  assert.equal(m.beats.length, 16);
  assert.equal(m.env.low.length, 240);
  assert.ok(m.hits.low.length >= 15);
});

test('motion blur never blends across a hard cut the page reports', { skip: (!hasBrowser && 'no Chrome/Edge/Chromium/Brave') || (!hasFfmpeg && 'no ffmpeg binary (installed with --ignore-scripts?)'), timeout: 120000 }, async () => {
  // black until 0.52 s, then white: at 12 fps the frame at 0.5 s has a shutter of 0.479-0.521 s,
  // which spans the cut; without cuts() it would blend to grey
  const page = join(tmp, 'tiny-cut.html');
  writeFileSync(page, TINY.replace("seek(t) { document.getElementById('b').style.left = Math.round(t * 580) + 'px'; } };",
    "cuts: () => [0.52], seek(t) { document.getElementById('s').style.background = t >= 0.52 ? '#fff' : '#000'; } };"));
  const started = textOf(await client.callTool({ name: 'render', arguments: { page, out: 'out/tiny-cut.mp4', fps: 12, motion_blur: 4, music: 'none' } }));
  const id = started.match(/render-\d+/)[0];
  let status;
  for (let i = 0; i < 4; i++) {
    status = await client.callTool({ name: 'render_status', arguments: { job_id: id, wait_seconds: 30 } });
    if (!/is (starting|running)/.test(textOf(status))) break;
  }
  assert.ok(!status.isError, textOf(status));
  const { spawnSync } = await import('node:child_process');
  const raw = spawnSync(ffmpeg, ['-v', 'error', '-i', join(tmp, 'out', 'tiny-cut.mp4'), '-vf', 'scale=16:9,format=gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 }).stdout;
  const means = []; for (let o = 0; o + 144 <= raw.length; o += 144) means.push(raw.subarray(o, o + 144).reduce((s, v) => s + v, 0) / 144);
  assert.equal(means.length, 12);
  assert.ok(means.every((m) => m < 30 || m > 225), `a frame blends the cut: ${means.map((m) => Math.round(m)).join(' ')}`);
  assert.equal(means.filter((m) => m < 30).length, 7, 'frames 0-6 are before the cut');
});

test('render with hyperframes exports a HyperFrames project as a job', { skip: (!hasBrowser && 'no Chrome/Edge/Chromium/Brave') || (!hasFfmpeg && 'no ffmpeg binary (installed with --ignore-scripts?)'), timeout: 120000 }, async () => {
  // a runtime page (GSAP from its CDN, as pages load it) with a click, an image next to it and the runtime outside its folder
  const { mkdirSync } = await import('node:fs');
  const { pathToFileURL } = await import('node:url');
  const dir = join(tmp, 'hf-page');
  mkdirSync(join(dir, 'img'), { recursive: true });
  writeFileSync(join(dir, 'img', 'dot.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><circle cx="5" cy="5" r="5"/></svg>');
  const runtime = (f) => pathToFileURL(join(ROOT, 'runtime', f)).href;
  writeFileSync(join(dir, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${runtime('trailerkit.css')}">
<script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script><script src="${runtime('trailerkit.js')}"></script></head>
<body><div class="tk-stage"><div class="tk-world"><img id="d" src="img/dot.svg" style="position:absolute;left:100px;top:100px;width:80px"></div><div class="tk-hud"></div></div>
<script>const reel = Trailerkit.create({ width: 640, height: 360, duration: 1.5, score: false });
reel.start(() => { reel.tl.to('#d', { x: 300, duration: 1 }, 0); reel.sfx('click', 0.5); });</script></body></html>`);
  const wrong = await client.callTool({ name: 'render', arguments: { page: join(dir, 'index.html'), hyperframes: 'hf-out', fps: 60 } });
  assert.ok(wrong.isError && /fps doesn't apply/.test(textOf(wrong)), textOf(wrong));
  const started = textOf(await client.callTool({ name: 'render', arguments: { page: join(dir, 'index.html'), hyperframes: 'hf-out' } }));
  assert.match(started, /exporting .* as a HyperFrames project/);
  const id = started.match(/render-\d+/)[0];
  let status;
  for (let i = 0; i < 4; i++) {
    status = await client.callTool({ name: 'render_status', arguments: { job_id: id, wait_seconds: 30 } });
    if (!/is (starting|running)/.test(textOf(status))) break;
  }
  assert.ok(!status.isError, textOf(status));
  assert.match(textOf(status), /Exported a HyperFrames project .*640×360, 1\.5 s, no music; audio: audio\/soundtrack\.wav/);
  assert.match(textOf(status), /npx hyperframes preview/);
  const out = join(tmp, 'hf-out');
  const html = readFileSync(join(out, 'index.html'), 'utf8');
  assert.match(html, /<div class="tk-stage" id="tk-root" data-composition-id="trailerkit" data-start="0" data-duration="1\.5" data-width="640" data-height="360">/);
  assert.match(html, /<audio id="tk-soundtrack" src="audio\/soundtrack\.wav" data-start="0" data-duration="1\.5" data-track-index="0" data-volume="1"><\/audio>/);
  assert.match(html, /<style data-trailerkit-from="vendor\/trailerkit\.css">/, 'the runtime moves into the project, its stylesheet inlined in place');
  assert.doesNotMatch(html, /<link[^>]*trailerkit\.css/);
  assert.match(html, /src="vendor\/trailerkit\.js"/);
  assert.match(html, /src="img\/dot\.svg"/, 'files next to the page keep their place');
  for (const f of ['vendor/trailerkit.js', 'vendor/trailerkit.css', 'img/dot.svg', 'hyperframes.json', 'meta.json']) assert.ok(existsSync(join(out, f)), f);
  // 1.5 s of 48 kHz 16-bit stereo, the effects stem mixed as render mixes it
  const wav = readFileSync(join(out, 'audio', 'soundtrack.wav'));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.ok(Math.abs(wav.length - 44 - 1.5 * 48000 * 4) < 4800, `soundtrack is ${wav.length} bytes`);
});

test('render and snap apply the studio\'s edit.json unless edit is false; an export refuses it', { skip: (!hasBrowser && 'no Chrome/Edge/Chromium/Brave') || (!hasFfmpeg && 'no ffmpeg binary (installed with --ignore-scripts?)'), timeout: 120000 }, async () => {
  const { cpSync, mkdirSync } = await import('node:fs');
  const dir = join(tmp, 'studio-edit');
  mkdirSync(dir);
  cpSync(join(ROOT, 'tests', 'fixtures', 'studio'), dir, { recursive: true });
  writeFileSync(join(dir, 'edit.json'), JSON.stringify({ clips: [{ in: 2, out: 3 }, { in: 0, out: 1, speed: 2 }] }));
  const page = join(dir, 'page.html');
  (await import('node:child_process')).spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=220:d=3:sample_rate=48000', join(dir, 'voice.wav')]);
  const snapped = await client.callTool({ name: 'snap', arguments: { page, times: [0.5] } });
  assert.ok(!snapped.isError, textOf(snapped));
  assert.match(textOf(snapped), /The studio's edit .* is applied: 2 clips \(1\.50 s\)\. Pass edit: false/);
  const plain = await client.callTool({ name: 'snap', arguments: { page, times: [0.5], edit: false } });
  assert.doesNotMatch(textOf(plain), /studio's edit/);
  const hf = await client.callTool({ name: 'render', arguments: { page, hyperframes: 'hf-edit' } });
  assert.ok(hf.isError && /isn't baked into the page.*edit: false/.test(textOf(hf)), textOf(hf));
  const started = textOf(await client.callTool({ name: 'render', arguments: { page, out: join(dir, 'out', 'e.mp4'), fps: 12 } }));
  assert.match(started, /render-\d+/, started);
  const id = started.match(/render-\d+/)[0];
  let status;
  for (let i = 0; i < 4; i++) {
    status = await client.callTool({ name: 'render_status', arguments: { job_id: id, wait_seconds: 30 } });
    if (!/is (starting|running)/.test(textOf(status))) break;
  }
  assert.ok(!status.isError, textOf(status));
  assert.match(textOf(status), /1\.5 s/);
  assert.match(textOf(status), /The studio's edit was applied \(2 clips \(1\.50 s\)\)/);
});
