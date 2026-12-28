#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { render, snap, listBeats } from '../lib/render.mjs';
import { describeBeats } from '../lib/scenes.mjs';
import { exportHyperFrames } from '../lib/hyperframes.mjs';
import { init } from '../lib/init.mjs';
import { storyboardSnaps } from '../lib/storyboard.mjs';
import { RIGHTS_NOTICE } from '../lib/sync.mjs';
import { beatMap, describeMap, writeBeatMap } from '../lib/beatmap.mjs';
import { describeSync } from '../lib/syncscore.mjs';
import { basename, dirname, relative, resolve } from 'node:path';
import { analyzeMusic, scoreFromRef, describe } from '../lib/musicref.mjs';
import { generateVoice, writeVoice, describeVoice, providers as voiceProviders } from '../lib/voice.mjs';
import { readMotion, writeMotion, describeMotion } from '../lib/motion.mjs';
import { doctor, describeDoctor } from '../lib/doctor.mjs';
import { sizesFrom, withSuffix } from '../lib/formats.mjs';
import { addPack, removePack, listPacks, describePacks, findPreset, scoreFromPreset, packsDir } from '../lib/packs.mjs';
import { readEdit, describeEdit } from '../lib/applyedit.mjs';

const HELP = `trailerkit: launch videos from your codebase

Usage:
  trailerkit init   [project-dir] [--force]
      Installs the agent skill (.claude/skills/trailerkit) and the runtime (trailerkit/runtime).
      Then ask your coding agent: "make a launch video for this project".
  trailerkit doctor [project-dir] [--json]
      Checks Node, a browser, ffmpeg and the skill (and the optional voice pieces), with the fix for
      each one missing. Exits 1 if a required piece is missing.
  trailerkit mcp
      Runs the MCP server over stdio, for Claude Desktop, Claude Code, Cursor, VS Code and other MCP clients.
      Client config: { "command": "npx", "args": ["-y", "@txyyxb/trailerkit", "mcp"] }
  trailerkit render <page.html> [--out out/video.mp4] [--fps 30] [--frames N]
                    [--music generate|none|<file>] [--music-ref <song>] [--music-start S] [--music-gain X] [--no-sfx]
                    [--motion-blur N] [--shutter 0.5] [--voice <voice.wav>|none] [--voice-gain X]
                    [--captions|--no-captions] [--beat <id> [--storyboard storyboard.json]]
                    [--vertical | --size WxH | --formats 16:9,9:16] [--edit <edit.json> | --no-edit]
      --beat pricing renders just that beat, with its slice of the soundtrack, to <out>-pricing.mp4
      (out/video-pricing.mp4), for a quick look at one scene before the full render.
      --vertical renders the same page at 1080x1920 for TikTok, Reels and Shorts, to <out>-vertical.mp4.
      --size 1080x1080 (or 9:16, 1:1, 4:5) picks any frame; --formats 16:9,9:16 renders each in turn.
      The page lays itself out for the frame (reel.portrait); one that pins its width and height can't.
      --motion-blur 6 blends 6 sub-frames into each frame, like a camera's motion blur on fast
      moves (2-16; renders take about N times as long). --shutter is how much of a frame it spans.
      An edit.json next to the page (the studio's cuts, speeds, texts, style, score and mutes) is
      applied, the voice and subtitles following the clips; --no-edit ignores it, --edit <file>
      uses another. snap and beats apply it too. TRAILERKIT_PROGRESS=1 prints "progress <frame>
      <frames>" and "done <file>" lines for scripts.
  trailerkit music  <song> [--duration S] [--start S] [--style STYLE] [--genre GENRE] [--bpm N] [--json]
      Reads a song's tempo, beat grid, key, scale, energy and drops, and prints a score that follows
      them for a video --duration seconds long, the storyboard music block and the beats to cut on.
  trailerkit music  <song> --duration S [--start S] --map trailerkit/beatmap.js
      A beat map for a page that moves with your own track: beats on the actual hits, bar lines,
      4-bar phrases, drops on their impact, every kick, snare and hat with its strength, and each
      band's level per frame, in video time. Without --start, the first drop lands two bars in.
  trailerkit voice  <storyboard.json> [--provider elevenlabs|kokoro] [--voice NAME|ID] [--model ID]
                    [--speed X] [--dir DIR]
      Speaks every beat's "vo" line and writes voice.wav, voicemap.js (each line and word with its
      times, for reel.voice) and voice.srt next to the storyboard. Lines are cached, so only new or
      changed lines are generated again. ElevenLabs reads ELEVENLABS_API_KEY from the environment;
      kokoro is local and free (npm install kokoro-js).
  trailerkit voice  --list [--provider elevenlabs|kokoro]
      The voices you can use.
  trailerkit export <page.html> --hyperframes <dir> [--music generate|none|<file>] [--music-ref <song>]
                    [--music-start S] [--music-gain X] [--no-sfx] [--voice <voice.wav>|none] [--voice-gain X]
                    [--captions|--no-captions]
      Writes the page as a HyperFrames project: index.html, the runtime and the page's files, and
      the soundtrack mixed to WAV as <audio> clips. Open it with npx hyperframes preview or render
      it with npx hyperframes render. See docs/hyperframes.md. A page with a studio edit.json
      exports only with --no-edit (ask your agent to bake the edit into the page first).
  trailerkit motion <spec.md|inspect.json|rows.json|capture-dir> [--out trailerkit/motion.js] [--name NAME]
      Turns an animation captured from the product (reanimate's spec.md or inspect.json) into
      timeline rows: window.TRAILERKIT_MOTION.<name>, for reel.motion(rows, at) in the page.
      Other names already in the file are kept.
  trailerkit export <video.mp4> [--preset gif,ph-gif,x,linkedin,thumbnail | all] [--out-dir DIR]
                    [--at 12.5] [--seconds 10] [--max-mb 5]
      A render made ready for where it goes, next to it (or in --out-dir): gif (a README GIF under
      10 MB), ph-gif (a 1270x760 Product Hunt gallery GIF under 3 MB), x (an X post: H.264/AAC
      inside 1920x1200, 2:20 at most), linkedin (H.264/AAC at 30 fps), thumbnail (1280x720 and a
      1200x630 link preview). A GIF too big at 640 px gets shorter; --seconds and --max-mb set its
      length and budget. --at picks the thumbnail's frame (default: the most detailed one).
      render --export gif,x does the same right after a render. For LinkedIn's square feed or a
      story, render that shape (--formats 1:1,9:16) rather than cropping the 16:9 cut.
  trailerkit snap   <page.html> <seconds...> [--out-dir out] [--captions|--no-captions] [--vertical | --size WxH | --formats LIST]
  trailerkit snap   <page.html> --storyboard storyboard.json [--out-dir out]
      Stills at the start, middle and end of every beat, plus a contact sheet. Another shape's
      stills go next to them: snaps-vertical/ and sheet-vertical.png.
  trailerkit snap   <page.html> --beat <id> [--storyboard storyboard.json] [--out-dir out]
      Five stills across one beat (start, 1/4, middle, 3/4, end; three under a second) and its own
      sheet, sheet-<id>.png. A beat is named by its id, its number, or words from its caption or line.
  trailerkit beats  <page.html|storyboard.json> [--storyboard storyboard.json] [--json]
      Lists the beats: number, id, times, role, caption and spoken line. Given the page, it reads
      its reel.scene blocks too, and says where they and the storyboard disagree.
  trailerkit pack   add <zip|dir|https-url> [--key KEY] | list | remove <name>
      Premium style and score packs (optional; docs/packs.md). add checks a paid pack's license
      key once and installs it to ~/.trailerkit/packs (TRAILERKIT_PACKS); init then copies the
      installed packs into the project's trailerkit/packs/.
  trailerkit pack   score <preset> --duration S [--bpm N] [--key K] [--json]
      The score object and storyboard music block a score preset makes for a video S seconds long.
  trailerkit studio --demo [folder]
      The studio on a sample video (copied into ./trailerkit-demo, or the folder you name), with a few
      sample suggestions to review. Nothing of your own needed: try it, then ask your agent for real edits.
  trailerkit studio [page.html|dir] [--port 4600] [--host 127.0.0.1] [--no-open] [--agent claude|manual]
      Opens a local editor for the video: the page next to a timeline to trim, reorder and speed up
      scenes, change texts, the style and the score, render, and send requests to your coding agent.
      Edits go to edit.json next to the page (the page itself is never rewritten). Default page:
      trailerkit/video.html, then index.html. Serves 127.0.0.1 only unless --host is given.
      --agent claude (or codex, gemini, opencode, cursor-agent) runs that agent's own CLI on each
      request, with the sign-in it already has (no API key); manual (the default) leaves them for
      your agent to read over MCP. The choice can also be made in the studio.
  trailerkit studio requests [--dir DIR] [--json]
  trailerkit studio resolve <id> working|done|failed ["note"] [--dir DIR]
      The requests sent from the studio to your coding agent, and answering one (skill/studio.md).
      DIR is the project, the page's folder or the page (default: the current folder).
  trailerkit studio state [--dir DIR] [--json]
  trailerkit studio propose '<ops JSON>' --title "Tighter hook" [--note "why"] [--request r2] [--answers n1] [--replaces p1,p2] [--apply] [--dir DIR]
  trailerkit studio proposals [--dir DIR] [--json]
      The studio's timeline as an agent reads it, a proposal made of edit operations (a JSON list
      of ops, or {"variants":[{"title","ops"}, ...]}) that the user accepts or rejects in the
      studio, and the proposals with their states. --apply writes edit.json instead of proposing.

Music (default: whatever the page sets, usually generate):
  --music generate     the page's own score, no license needed
  --music none         effects only
  --music song.mp3     your own track; you need the rights to use it. It is level-matched,
                       faded, and ducked under the effects.
  --music-start 12.5   start the track 12.5 s in (skip a slow intro)
  --sync               with your own track: fit the video to it. The page plays a little faster or
                       slower so its beats land on the song's, and the song starts where the
                       page's drop lands on one of the song's drops.
  --music-gain 0.8     music level relative to the default mix
  --music-ref song.mp3 keep the generated score, re-shaped to the song's tempo, key, scale,
                       energy and drop; --music-start picks the part of the song. None of the
                       song's audio is used. --genre and --bpm override what it detects.

Voice (default: whatever the page sets with reel.voice):
  --voice none         leave the voiceover out
  --voice voice.wav    a different voice track (in video time)
  --voice-gain 1.2     voice level relative to the default mix
  A page with a voice gets subtitles too: video.srt next to video.mp4.

Captions (burned into the picture, from the voice map):
  --captions           add the spoken words on screen, a few at a time with the current word lit
                       (reel.captions with its defaults), to a page with a voice but no captions
                       of its own. Use it for social cuts and vertical videos, which play muted.
  --no-captions        leave the page's own captions out. video.srt is written either way.

trailerkit --version prints the version.
Env: BROWSER_PATH (Chrome/Edge/Chromium binary), FFMPEG_PATH, ELEVENLABS_API_KEY, TRAILERKIT_PACKS (packs folder)`;

let values, positionals;
try {
  ({ values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      'out-dir': { type: 'string', default: 'out' },
      hyperframes: { type: 'string' },
      fps: { type: 'string', default: '30' },
      frames: { type: 'string' },
      'motion-blur': { type: 'string' },
      map: { type: 'string' },
      sync: { type: 'boolean' },
      shutter: { type: 'string' },
      music: { type: 'string' },
      'music-start': { type: 'string' },
      'music-gain': { type: 'string' },
      'music-ref': { type: 'string' },
      duration: { type: 'string' },
      start: { type: 'string' },
      style: { type: 'string' },
      genre: { type: 'string' },
      bpm: { type: 'string' },
      json: { type: 'boolean' },
      'no-sfx': { type: 'boolean' },
      edit: { type: 'string' },
      'no-edit': { type: 'boolean' },
      captions: { type: 'boolean' },
      'no-captions': { type: 'boolean' },
      storyboard: { type: 'string' },
      beat: { type: 'string' },
      provider: { type: 'string' },
      voice: { type: 'string' },
      'voice-gain': { type: 'string' },
      model: { type: 'string' },
      speed: { type: 'string' },
      dir: { type: 'string' },
      name: { type: 'string' },
      list: { type: 'boolean' },
      force: { type: 'boolean' },
      vertical: { type: 'boolean' },
      size: { type: 'string' },
      formats: { type: 'string' },
      key: { type: 'string' },
      port: { type: 'string' },
      host: { type: 'string' },
      'no-open': { type: 'boolean' },
      demo: { type: 'boolean' },
      answers: { type: 'string' },
      preset: { type: 'string' },
      export: { type: 'string' },
      at: { type: 'string' },
      seconds: { type: 'string' },
      'max-mb': { type: 'string' },
      agent: { type: 'string' },
      title: { type: 'string' },
      note: { type: 'string' },
      request: { type: 'string' },
      apply: { type: 'boolean' },
      replaces: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  }));
} catch (e) {
  console.error(e.message.split('\n')[0]);
  process.exit(1);
}

if (values.version) {
  const { readFileSync } = await import('node:fs');
  console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  process.exit(0);
}

const [cmd, pagePath, ...rest] = positionals;

/** trailerkit export, and render --export: each preset's file, one line each. */
async function runExport(video, spec) {
  const { exportVideo, parsePresets, describeExport } = await import('../lib/export.mjs');
  const presets = parsePresets(spec);
  const n = (k) => { if (values[k] == null) return undefined; const x = Number(values[k]); if (!(x > 0)) throw new Error(`--${k} must be a positive number`); return x; };
  const at = values.at != null ? Number(values.at) : undefined;
  if (at != null && !(at >= 0)) throw new Error('--at is a time in seconds');
  const files = await exportVideo(video, presets, { outDir: cmd === 'export' && process.argv.some((x) => x === '--out-dir' || x.startsWith('--out-dir=')) ? values['out-dir'] : undefined, at, seconds: n('seconds'), maxMB: n('max-mb'),
    onProgress: process.stdout.isTTY ? (p, k) => process.stdout.write(`\r${p} ${Math.round(k * 100)}%   `) : null });
  if (process.stdout.isTTY) process.stdout.write('\r' + ' '.repeat(30) + '\r');
  for (const f of files) console.log(describeExport(f));
  return files;
}
const num = (k) => {
  if (values[k] == null) return undefined;
  const v = Number(values[k]);
  if (!Number.isFinite(v) || v < 0) throw new Error(`--${k} must be a non-negative number`);
  return v;
};
// --music, --music-ref, --music-start, --music-gain, --no-sfx, --voice and --voice-gain, as render() and export take them
function soundOptions() {
  const m = values.music, ref = values['music-ref'];
  if (ref && m && m !== 'generate') throw new Error('--music-ref re-shapes the generated score, so it can\'t be used with --music none or a track');
  const music = { start: ref ? undefined : num('music-start'), gain: num('music-gain') };
  if (m === 'generate' || m === 'none') music.mode = m;
  else if (m) Object.assign(music, { mode: 'track', src: m });
  if (ref) music.mode = 'generate';
  return {
    music,
    musicRef: ref ? { src: ref, start: num('music-start'), genre: values.genre, bpm: num('bpm') } : undefined,
    sfx: !values['no-sfx'],
    voice: values.voice === 'none' ? false : values.voice || values['voice-gain'] ? { src: values.voice, gain: num('voice-gain') } : undefined,
  };
}

// --captions / --no-captions: true, false, or undefined for whatever the page does
function captionsOption() {
  if (values.captions && values['no-captions']) throw new Error('--captions and --no-captions: pick one');
  return values.captions ? true : values['no-captions'] ? false : undefined;
}

// --edit <file> / --no-edit: the studio's edit to apply (default: edit.json next to the page)
function editOption() {
  if (values.edit && values['no-edit']) throw new Error('--edit and --no-edit: pick one');
  return values['no-edit'] ? false : values.edit;
}
// the edit as read once for the whole command, after saying what it does
function announceEdit() {
  const E = readEdit(pagePath, editOption());
  if (E) console.log(describeEdit(E));
  return E ?? false;
}
// TRAILERKIT_PROGRESS=1: machine-readable lines on stdout for the studio's server, in place of the frame counter
const PROGRESS = process.env.TRAILERKIT_PROGRESS === '1';

try {
  if (cmd === 'mcp' && !values.help) {
    const { serve } = await import('../lib/mcp.mjs');
    await serve();
  } else if (cmd === 'init' && !values.help) {
    const res = init(pagePath ?? '.', { force: values.force });
    for (const r of res) console.log(`${r.status.padEnd(9)} ${r.path}`);
    if (res.some((r) => r.status === 'skipped')) console.log('\nSome files already existed and differ; rerun with --force to update them.');
    console.log('\nNext: ask your coding agent to "make a launch video for this project".');
  } else if (cmd === 'doctor' && !values.help) {
    const res = doctor({ dir: pagePath ?? '.' });
    console.log(values.json ? JSON.stringify(res, null, 2) : describeDoctor(res));
    process.exitCode = res.ok ? 0 : 1;
  } else if (cmd === 'voice' && values.list && !values.help) {
    const P = voiceProviders[values.provider ?? 'elevenlabs'];
    if (!P) throw new Error(`Unknown voice provider "${values.provider}". Use ${Object.keys(voiceProviders).join(' or ')}.`);
    const vs = await P.voices();
    for (const v of vs) console.log(`${v.id.padEnd(22)} ${v.name}${Object.values(v.labels ?? {}).filter(Boolean).length ? '  (' + Object.values(v.labels).filter(Boolean).join(', ') + ')' : ''}`);
    console.log(`\n${vs.length} voices. Use one with: trailerkit voice storyboard.json --provider ${P.name} --voice <name or id>`);
  } else if (cmd === 'pack' && !values.help && pagePath) {
    const [arg] = rest;
    if (pagePath === 'list') {
      console.log(describePacks(listPacks()));
      console.log(`\npacks folder: ${packsDir()}`);
    } else if (pagePath === 'add') {
      if (!arg) throw new Error('pack add needs a pack: a .zip, a folder or an https URL');
      const r = await addPack(arg, { key: values.key });
      console.log(`${r.replaced ? 'updated' : 'installed'} ${r.name} ${r.version} (${r.title}) in ${r.dir}`);
      if (r.license) console.log(`license: activated with ${r.license.provider}, key ${r.license.key}${r.license.product ? ` (${r.license.product})` : ''}`);
      for (const w of r.warnings) console.log(`warning: ${w}`);
      console.log(`\nNext: in each project, run init again (trailerkit init, or npx @txyyxb/trailerkit init).\nIt copies ${r.name} into trailerkit/packs/ and tells your agent about its ${r.kind === 'score' ? 'presets' : 'styles'}.`);
    } else if (pagePath === 'remove') {
      if (!arg) throw new Error('pack remove needs the pack\'s name (see trailerkit pack list)');
      const r = await removePack(arg);
      console.log(`removed ${r.name}${r.deactivated ? '; its license activation was released' : ''}`);
      if (r.note) console.log(`note: ${r.note}`);
      console.log('Projects keep their copy in trailerkit/packs/ until you delete it.');
    } else if (pagePath === 'score') {
      if (!arg) throw new Error('pack score needs a preset name (see trailerkit pack list)');
      const duration = num('duration');
      if (!duration) throw new Error('pack score needs --duration <video seconds>');
      const preset = findPreset(arg), s = scoreFromPreset(preset, { duration, bpm: num('bpm'), key: values.key });
      if (values.json) console.log(JSON.stringify(s, null, 2));
      else {
        console.log(`${arg}: ${s.score.genre}, ${s.score.bpm} bpm, ${s.score.key} ${s.score.scale ?? 'major'}${s.score.drop != null ? `, drop at ${s.score.drop} s` : ''}`);
        console.log(`sections: ${s.score.sections.map((x) => `${x.at} s ${x.mood}`).join(' → ')}`);
        console.log(`\nstoryboard "music": ${JSON.stringify(s.music)}`);
        if (s.music.script) console.log(`\nIn the page's head, after trailerkit.js (the preset's own band): <script src="${s.music.script}"></script>`);
        console.log(`\nIn the page: Trailerkit.create({ …, score: ${JSON.stringify(s.score)} })`);
      }
    } else throw new Error(`Unknown pack command "${pagePath}" (use add, list, remove or score)`);
  } else if (cmd === 'studio' && !values.help && ['state', 'propose', 'proposals'].includes(pagePath)) {
    const { studioState, studioEdit } = await import('../lib/mcp.mjs');
    const dir = values.dir ?? '.';
    if (pagePath === 'state') {
      const r = studioState(dir);
      console.log(values.json ? JSON.stringify(r.data, null, 2) : r.text);
    } else if (pagePath === 'propose') {
      if (!rest.length) throw new Error('studio propose needs the ops as JSON: trailerkit studio propose \'[{"op":"speed","clip":1,"speed":1.5}]\' --title "Faster open"');
      let body;
      try { body = JSON.parse(rest.join(' ')); } catch (e) { throw new Error(`the ops are not JSON: ${e.message}`); }
      const args = Array.isArray(body) ? { ops: body } : body;
      const r = studioEdit(dir, { ...args, title: values.title ?? args.title, note: values.note ?? args.note, request: values.request ?? args.request, answers: values.answers ?? args.answers, apply: values.apply ?? args.apply, replaces: values.replaces ? values.replaces.split(',').map((x) => x.trim()).filter(Boolean) : args.replaces, author: process.env.TRAILERKIT_AUTHOR || 'agent (CLI)' });
      console.log(values.json && r.data ? JSON.stringify(r.data, null, 2) : r.text);
    } else {
      const { findPageDir } = await import('../lib/studio.mjs');
      const { readProposals } = await import('../lib/proposals.mjs');
      const list = readProposals(findPageDir(dir));
      if (values.json) console.log(JSON.stringify(list, null, 2));
      else if (!list.length) console.log('No proposals.');
      else for (const p of list) console.log(`${p.id}${p.group ? ` (${p.group})` : ''}  [${p.state}]  ${p.title}: ${p.before.toFixed(2)} s → ${p.after.toFixed(2)} s\n${p.changes.map((c) => `     - ${c.summary}`).join('\n')}`);
    }
  } else if (cmd === 'studio' && !values.help && (pagePath === 'requests' || pagePath === 'resolve')) {
    const { findPageDir, readRequests, resolveRequest } = await import('../lib/studio.mjs');
    const dir = findPageDir(values.dir ?? '.');
    if (pagePath === 'resolve') {
      const [id, state, ...note] = rest;
      if (!id || !state) throw new Error('studio resolve needs a request id and a state: trailerkit studio resolve r3 done "what changed"');
      const r = resolveRequest(dir, id, state, note.length ? note.join(' ') : undefined);
      console.log(`${r.id} is ${r.state}${r.note ? `: ${r.note}` : ''}`);
    } else {
      const list = readRequests(dir).filter((r) => values.json || r.state === 'pending' || r.state === 'working');
      if (values.json) console.log(JSON.stringify(list, null, 2));
      else if (!list.length) console.log(`No open studio requests in ${dir}.`);
      else for (const r of list) {
        console.log(`${r.id}  [${r.state}${r.kind === 'bake' ? ', bake' : ''}]  ${r.text}`);
        const where = [r.scene && `scene ${r.scene}`, r.at != null && `at ${r.at} s${r.pageAt != null ? ` (page ${r.pageAt} s)` : ''}`, r.selection && `selection ${JSON.stringify(r.selection)}`].filter(Boolean);
        if (where.length) console.log(`     ${where.join(' · ')}`);
      }
    }
  } else if (cmd === 'studio' && !values.help) {
    const { startStudio } = await import('../lib/studio.mjs');
    const port = values.port == null ? 4600 : Number(values.port);
    if (!(Number.isInteger(port) && port >= 0 && port <= 65535)) throw new Error('--port must be a port number (0-65535)');
    const host = values.host ?? '127.0.0.1';
    let demo = null;
    if (values.demo) { const { prepareDemo } = await import('../lib/demo.mjs'); demo = prepareDemo(pagePath ?? 'trailerkit-demo'); }
    const studio = await startStudio({ page: demo ? demo.page : pagePath ?? '.', port, host, open: !values['no-open'], ...(values.agent ? { agent: values.agent } : {}) });
    console.log(`trailerkit studio: ${studio.url}\npage: ${studio.page}`);
    if (demo) {
      console.log(`\nThis is the demo: a sample video in ${demo.dir}${demo.fresh ? '' : ' (reused)'}.\n  - Press Review on a suggestion, B flips Before and After, 1-3 switch the variants.\n  - Ask the agent box: "make the opening faster, give me two versions" (needs Claude Code signed in).\n  - Your own video: run \`npx @txyyxb/trailerkit init\` in your project and ask your agent for one.`);
      const { demoReady, seedDemo } = await import('../lib/demo.mjs');
      (async () => {
        for (let i = 0; i < 180 && !demoReady(demo.dir); i++) await new Promise((r) => setTimeout(r, 500));
        try { const made = seedDemo(demo.dir); if (made.length) console.log(`  ${made.length} sample suggestions are on the timeline.`); } catch (e) { console.error(`could not add the sample suggestions: ${e.message}`); }
      })();
    }
    if (values.agent && values.agent !== 'manual') console.log(`requests run with: ${values.agent} (its own sign-in; stop a run from the studio)`);
    if (!['127.0.0.1', 'localhost', '::1'].includes(host)) console.log(`warning: --host ${host} lets anyone who can reach this machine on the network open and change this video`);
    console.log('Ctrl+C stops it.');
    let stopping = false;
    const stop = async () => { if (stopping) process.exit(1); stopping = true; await studio.close(); process.exit(0); };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  } else if (values.help || !cmd || !pagePath) {
    console.log(HELP);
    process.exit(values.help ? 0 : 1);
  } else if (cmd === 'beats') {
    const edit = /\.json$/i.test(pagePath) ? false : announceEdit();
    const res = await listBeats(pagePath, { storyboard: values.storyboard, edit });
    if (values.json) console.log(JSON.stringify({ beats: res.beats, notes: res.notes, storyboard: res.storyboard ?? null }, null, 2));
    else {
      console.log(describeBeats(res.beats, res.notes));
      for (const e of [...new Set(res.errors ?? [])]) console.log(`page error: ${e}`);
    }
  } else if (cmd === 'music' && values.map) {
    // a beat map for a page that moves with the user's own track (reel.react)
    const m = beatMap(pagePath, { start: num('start'), duration: num('duration') });
    writeBeatMap(values.map, m);
    console.log(describeMap(m));
    console.log(`\nwrote ${values.map}. In the page: <script src="${basename(values.map)}"></script>, then const rx = reel.react(window.TRAILERKIT_BEATMAP);`);
    // the page sits next to its map (it loads it by name), so the song's path is given from there
    const songFromPage = relative(dirname(resolve(values.map)), resolve(pagePath)).replace(/\\/g, '/');
    console.log(`Play the song from ${m.start} s: Trailerkit.create({ duration: ${m.duration}, score: false, sfx: false, music: { mode: 'track', src: '${songFromPage}', start: ${m.start} } }) (from a page next to ${basename(values.map)}).`);
    console.log(`\nNote: ${RIGHTS_NOTICE}`);
  } else if (cmd === 'music') {
    // the whole song is analysed, as render --music-ref does, so the same --start picks the same window
    const a = analyzeMusic(pagePath);
    const duration = num('duration');
    const s = duration ? scoreFromRef(a, { duration, start: num('start'), style: values.style, genre: values.genre, bpm: num('bpm') }) : null;
    if (values.json) console.log(JSON.stringify({ analysis: a, ...(s ?? {}) }, null, 2));
    else {
      console.log(describe(a, s));
      if (s) {
        const block = { mode: 'generate', bpm: s.score.bpm, key: s.score.key, scale: s.score.scale, genre: s.score.genre, ...(s.score.drop != null ? { drop: s.score.drop } : {}), ref: { src: pagePath, start: s.start } };
        console.log(`\nstoryboard "music": ${JSON.stringify(block)}`);
        console.log(`\nIn the page: Trailerkit.create({ …, score: ${JSON.stringify(s.score)} })`);
      } else console.log('\nAdd --duration <video seconds> for a score, the storyboard music block and cut points.');
    }
  } else if (cmd === 'motion') {
    const out = values.out ?? 'trailerkit/motion.js';
    const { motions, warnings } = readMotion(pagePath, { name: values.name });
    writeMotion(out, motions);
    console.log(describeMotion(motions));
    for (const w of warnings) console.log(`motion: ${w}`);
    const name = Object.keys(motions)[0];
    console.log(`\nwrote ${out}. In the page: <script src="${basename(out)}"></script>, then reel.motion(window.TRAILERKIT_MOTION['${name}'], at, { map: { /* product selector: page selector */ } });`);
  } else if (cmd === 'voice') {
    let generated = 0, cached = 0;
    const speed = values.speed != null ? num('speed') : undefined;
    const res = await generateVoice(pagePath, {
      provider: values.provider, voice: values.voice, model: values.model, outDir: values.dir,
      speed,
      onLine: (i, n, hit) => { hit ? cached++ : generated++; process.stdout.write(`\rline ${i}/${n}`); },
    });
    process.stdout.write('\r');
    const files = writeVoice(res);
    console.log(describeVoice(res.map, files, { generated, cached }));
    for (const n of res.notes) console.log(`voice: ${n}`);
    const mapFromPage = 'voicemap.js';
    console.log(`\nIn the page (next to ${mapFromPage}): <script src="${mapFromPage}"></script>, then const vo = reel.voice(window.TRAILERKIT_VOICEMAP);` +
      `\nCut in vo.pause(k), land moments on vo.word('…').at, and reel.captions() to burn in captions of the spoken words.`);
  } else if (cmd === 'export' && (values.hyperframes || !(values.preset || /\.(mp4|mov|m4v|webm|mkv)$/i.test(pagePath ?? '')))) {
    if (!values.hyperframes) throw new Error('export needs --hyperframes <dir>: the folder to write the HyperFrames project to');
    for (const k of ['sync', 'motion-blur', 'shutter', 'frames']) if (values[k] != null) throw new Error(`--${k} doesn't carry over to HyperFrames (see docs/hyperframes.md)`);
    for (const k of ['vertical', 'size', 'formats']) if (values[k] != null) throw new Error(`--${k}: export writes the page at its own size (see docs/hyperframes.md)`);
    const res = await exportHyperFrames(pagePath, { dir: values.hyperframes, ...soundOptions(), captions: captionsOption(), edit: editOption() });
    const what = res.music === 'track' ? 'your track' : res.music === 'generate' ? 'generated music' : 'no music';
    console.log(`wrote a HyperFrames project to ${res.dir} (${res.width}×${res.height}, ${res.duration} s, ${what}):`);
    for (const f of res.files) console.log(`  ${f}`);
    for (const n of res.notes) console.log(`note: ${n}`);
    const where = relative(process.cwd(), res.dir);
    console.log(`\nPreview it: cd "${!where || where.startsWith('..') ? res.dir : where}" && npx hyperframes preview\nRender it:  npx hyperframes render --output video.mp4`);
    if (res.music === 'track') console.log(`\nNote: ${RIGHTS_NOTICE}`);
  } else if (cmd === 'render') {
    const fps = Number(values.fps);
    const ref = values['music-ref'];
    const sizes = sizesFrom(values) ?? [null];
    const edit = announceEdit();
    for (const size of sizes) {
      if (sizes.length > 1) console.log(`${size.width}×${size.height}:`);
      const { music, musicRef, sfx, voice } = soundOptions();
      const res = await render(pagePath, {
        music,
        musicRef,
        sfx,
        voice,
        size: size ?? undefined,
        // --out names the 16:9 cut; other shapes get a suffix (video-vertical.mp4)
        out: withSuffix(values.out ?? 'out/video.mp4', size?.suffix),
        fps,
        frames: values.frames ? Number(values.frames) : undefined,
        motionBlur: num('motion-blur') ?? 0,
        shutter: num('shutter') ?? 0.5,
        sync: !!values.sync,
        captions: captionsOption(),
        beat: values.beat,
        storyboard: values.storyboard,
        edit,
        onProgress: (f, n) => {
          if (PROGRESS) { if (f % Math.max(1, Math.ceil(n / 100)) === 0 || f === n) process.stdout.write(`progress ${f} ${n}\n`); }
          else if (f % fps === 0 || f === n) process.stdout.write(`\rframe ${f}/${n}`);
        },
      });
      const what = res.music === 'track' ? `your track (${res.track})` : res.music === 'generate' ? (res.ref ? `generated music shaped on ${ref} (${res.ref.score.bpm} bpm, ${res.ref.score.key} ${res.ref.score.scale}, ${res.ref.score.genre})` : 'generated music') : 'no music';
      console.log(`\nwrote ${res.out} with ${what}${res.sfx ? ' + effects' : ''}`);
      if (res.beat) console.log(`beat ${res.beat.n} "${res.beat.id}": ${res.beat.at.toFixed(2)}–${res.beat.end.toFixed(2)} s of the video (${res.beat.seconds.toFixed(2)} s). Render the whole video once you're done with the scene.`);
      if (res.sync) {
        const s = res.sync;
        console.log(`synced: the page plays at ${s.songBpm} bpm (${s.rate === 1 ? 'unchanged' : `×${s.rate.toFixed(3)}`}), ${s.duration.toFixed(2)} s long; the song starts at ${s.start} s` +
          (s.songDrop != null ? `, so the page's drop (${s.dropAt} s) lands on the song's drop at ${s.songDrop} s` : ''));
        for (const n of s.notes) console.log(`sync: ${n}`);
      }
      if (res.voice) console.log(`voice: ${res.voice}${res.subtitles ? `; subtitles in ${res.subtitles}` : ''}`);
      for (const n of res.voiceNotes ?? []) console.log(`voice: ${n}`);
      if (res.captions) console.log(`captions: ${res.captions.chunks} burned in (${res.captions.size} px, ${res.captions.position}${res.captions.portrait ? ', vertical' : ''})`);
      if (res.captionNote) console.log(`captions: ${res.captionNote}`);
      if (res.beatSync) console.log(describeSync(res.beatSync));
      for (const n of res.edit?.notes ?? []) console.log(`edit: ${n}`);
      if (res.music === 'track' && size === sizes.at(-1)) console.log(`\nNote: ${RIGHTS_NOTICE}`);
      if (PROGRESS) console.log(`done ${resolve(res.out)}`);
      if (values.export) await runExport(res.out, values.export);
    }
  } else if (cmd === 'export') {
    if (!pagePath) throw new Error('export needs a video: trailerkit export out/video.mp4 --preset gif,x');
    await runExport(pagePath, values.preset ?? 'all');
  } else if (cmd === 'snap') {
    let times = rest;
    if (values.storyboard && !values.beat) {
      const sb = storyboardSnaps(values.storyboard);
      for (const w of sb.warnings) console.log(`storyboard: ${w}`);
      times = [...sb.times, ...rest.map(Number)];
    }
    if (!times.length && !values.beat) throw new Error('snap needs times in seconds (snap page.html 1 5 12), --storyboard storyboard.json or --beat <id>');
    const edit = announceEdit();
    if (edit && edit.edit.clips.length && values.storyboard && !values.beat) console.log('edit: the storyboard\'s times are the page\'s own; the edit\'s clips move them (snap --beat <id>, or --no-edit for the page as it is)');
    for (const size of sizesFrom(values) ?? [null]) {
      const { sheet, errors, voiceNotes, stills, beat, beatNotes, width, height } = await snap(pagePath, times, { outDir: values['out-dir'], captions: captionsOption(), beat: values.beat, storyboard: values.beat ? values.storyboard : undefined, size: size ?? undefined, edit });
      for (const e of [...new Set(errors)]) console.log(`page error: ${e}`);
      for (const n of voiceNotes) console.log(`voice: ${n}`);
      if (beat) {
        console.log(`beat ${beat.n} "${beat.id}": ${beat.at.toFixed(2)}–${beat.end.toFixed(2)} s${beat.caption?.length ? ` · ${beat.caption.join(' / ')}` : ''}`);
        for (const n of beatNotes) console.log(`note: ${n}`);
      }
      console.log(`wrote ${stills.length} stills (${width}×${height}) and ${sheet}`);
    }
  } else {
    console.log(HELP);
    process.exit(1);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
