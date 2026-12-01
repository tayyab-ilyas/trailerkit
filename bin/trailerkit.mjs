#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { render, snap } from '../lib/render.mjs';
import { init } from '../lib/init.mjs';
import { storyboardSnaps } from '../lib/storyboard.mjs';

const HELP = `trailerkit: launch videos from your codebase

Usage:
  trailerkit init   [project-dir] [--force]
      Installs the agent skill (.claude/skills/trailerkit) and the runtime (trailerkit/runtime).
      Then ask your coding agent: "make a launch video for this project".
  trailerkit mcp
      Runs the MCP server over stdio, for Claude Desktop, Claude Code, Cursor, VS Code and other MCP clients.
      Client config: { "command": "npx", "args": ["-y", "@txyyxb/trailerkit", "mcp"] }
  trailerkit render <page.html> [--out out/video.mp4] [--fps 30] [--frames N]
                    [--music generate|none|<file>] [--music-start S] [--music-gain X] [--no-sfx]
  trailerkit snap   <page.html> <seconds...> [--out-dir out]
  trailerkit snap   <page.html> --storyboard storyboard.json [--out-dir out]
      Stills at the start, middle and end of every beat, plus a contact sheet.

Music (default: whatever the page sets, usually generate):
  --music generate     the page's own score, no license needed
  --music none         effects only
  --music song.mp3     your own track; you need the rights to use it. It is level-matched,
                       faded, and ducked under the effects.
  --music-start 12.5   start the track 12.5 s in (skip a slow intro)
  --music-gain 0.8     music level relative to the default mix

Env: BROWSER_PATH (Chrome/Edge/Chromium binary), FFMPEG_PATH`;

let values, positionals;
try {
  ({ values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      'out-dir': { type: 'string', default: 'out' },
      fps: { type: 'string', default: '30' },
      frames: { type: 'string' },
      music: { type: 'string' },
      'music-start': { type: 'string' },
      'music-gain': { type: 'string' },
      'no-sfx': { type: 'boolean' },
      storyboard: { type: 'string' },
      force: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  }));
} catch (e) {
  console.error(e.message.split('\n')[0]);
  process.exit(1);
}

const [cmd, pagePath, ...rest] = positionals;
try {
  if (cmd === 'mcp' && !values.help) {
    const { serve } = await import('../lib/mcp.mjs');
    await serve();
  } else if (cmd === 'init' && !values.help) {
    const res = init(pagePath ?? '.', { force: values.force });
    for (const r of res) console.log(`${r.status.padEnd(9)} ${r.path}`);
    if (res.some((r) => r.status === 'skipped')) console.log('\nSome files already existed and differ; rerun with --force to update them.');
    console.log('\nNext: ask your coding agent to "make a launch video for this project".');
  } else if (values.help || !cmd || !pagePath) {
    console.log(HELP);
    process.exit(values.help ? 0 : 1);
  } else if (cmd === 'render') {
    const fps = Number(values.fps);
    const num = (k) => {
      if (values[k] == null) return undefined;
      const v = Number(values[k]);
      if (!Number.isFinite(v) || v < 0) throw new Error(`--${k} must be a non-negative number`);
      return v;
    };
    const m = values.music;
    const music = { start: num('music-start'), gain: num('music-gain') };
    if (m === 'generate' || m === 'none') music.mode = m;
    else if (m) Object.assign(music, { mode: 'track', src: m });
    const res = await render(pagePath, {
      music,
      sfx: !values['no-sfx'],
      out: values.out ?? 'out/video.mp4',
      fps,
      frames: values.frames ? Number(values.frames) : undefined,
      onProgress: (f, n) => {
        if (f % fps === 0 || f === n) process.stdout.write(`\rframe ${f}/${n}`);
      },
    });
    const what = res.music === 'track' ? `your track (${res.track})` : res.music === 'generate' ? 'generated music' : 'no music';
    console.log(`\nwrote ${res.out} with ${what}${res.sfx ? ' + effects' : ''}`);
  } else if (cmd === 'snap') {
    let times = rest;
    if (values.storyboard) {
      const sb = storyboardSnaps(values.storyboard);
      for (const w of sb.warnings) console.log(`storyboard: ${w}`);
      times = [...sb.times, ...rest.map(Number)];
    }
    if (!times.length) throw new Error('snap needs times in seconds (snap page.html 1 5 12) or --storyboard storyboard.json');
    const { sheet, errors } = await snap(pagePath, times, { outDir: values['out-dir'] });
    for (const e of [...new Set(errors)]) console.log(`page error: ${e}`);
    console.log(`wrote ${times.length} stills and ${sheet}`);
  } else {
    console.log(HELP);
    process.exit(1);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
