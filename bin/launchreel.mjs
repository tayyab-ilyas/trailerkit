#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { render, snap } from '../lib/render.mjs';

const HELP = `launchreel: render a launchreel page to video

Usage:
  launchreel render <page.html> [--out out/video.mp4] [--fps 30] [--frames N]
                    [--music generate|none|<file>] [--music-start S] [--music-gain X] [--no-sfx]
  launchreel snap   <page.html> <seconds...> [--out-dir out]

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
      help: { type: 'boolean', short: 'h' },
    },
  }));
} catch (e) {
  console.error(e.message.split('\n')[0]);
  process.exit(1);
}

const [cmd, pagePath, ...rest] = positionals;
try {
  if (values.help || !cmd || !pagePath) {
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
    if (!rest.length) throw new Error('snap needs at least one time in seconds, e.g. snap page.html 1 5 12');
    console.log(`wrote ${await snap(pagePath, rest, { outDir: values['out-dir'] })}`);
  } else {
    console.log(HELP);
    process.exit(1);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
