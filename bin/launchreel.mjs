#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { render, snap } from '../lib/render.mjs';

const HELP = `launchreel: render a launchreel page to video

Usage:
  launchreel render <page.html> [--out out/video.mp4] [--fps 30] [--frames N]
  launchreel snap   <page.html> <seconds...> [--out-dir out]

Env: BROWSER_PATH (Chrome/Edge/Chromium binary), FFMPEG_PATH`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    'out-dir': { type: 'string', default: 'out' },
    fps: { type: 'string', default: '30' },
    frames: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});

const [cmd, pagePath, ...rest] = positionals;
try {
  if (values.help || !cmd || !pagePath) {
    console.log(HELP);
    process.exit(values.help ? 0 : 1);
  } else if (cmd === 'render') {
    const fps = Number(values.fps);
    const out = await render(pagePath, {
      out: values.out ?? 'out/video.mp4',
      fps,
      frames: values.frames ? Number(values.frames) : undefined,
      onProgress: (f, n) => {
        if (f % fps === 0 || f === n) process.stdout.write(`\rframe ${f}/${n}`);
      },
    });
    console.log(`\nwrote ${out}`);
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
