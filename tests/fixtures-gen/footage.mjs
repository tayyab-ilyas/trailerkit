// Synthetic footage for the footage tests, made at test time with ffmpeg (no video is checked in):
// solid colour segments, so a pixel says which second of the file is on screen, with or without a
// sine tone, so the render's mix can be checked for the footage's own sound.
import { spawnSync } from 'node:child_process';
import { ffmpeg } from './audio.mjs';

export { ffmpeg, hasFfmpeg } from './audio.mjs';

/**
 * Writes an H.264 MP4 of `colors` (one per second, e.g. ['red', '0x00ff00']) at `size`, 30 fps,
 * with a `tone` Hz sine (0: no audio track). Returns `file`.
 */
export function colourClip(file, { colors = ['red', '0x00ff00'], size = '320x180', tone = 880, seg = 1 } = {}) {
  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  for (const c of colors) args.push('-f', 'lavfi', '-i', `color=c=${c}:s=${size}:r=30:d=${seg}`);
  const n = colors.length;
  let filter = `${colors.map((_, i) => `[${i}:v]`).join('')}concat=n=${n}:v=1:a=0,format=yuv420p[v]`;
  if (tone) args.push('-f', 'lavfi', '-i', `sine=frequency=${tone}:sample_rate=48000:duration=${n * seg}`);
  args.push('-filter_complex', filter, '-map', '[v]');
  if (tone) args.push('-map', `${n}:a`, '-c:a', 'aac', '-b:a', '96k');
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-g', '15', '-movflags', '+faststart', file);
  const r = spawnSync(ffmpeg, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg failed for ${file}: ${r.stderr || r.error}`);
  return file;
}

/** The mean colour [r, g, b] of a region of an image or of a video's frame at `t` (ffmpeg crop + scale to 1×1). */
export function pixel(file, { x = 0, y = 0, w = 8, h = 8, t = null } = {}) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...(t != null ? ['-ss', String(t)] : []), '-i', file, '-frames:v', '1',
    '-vf', `crop=${w}:${h}:${x}:${y},scale=1:1:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 20 });
  if (r.status !== 0 || r.stdout.length < 3) throw new Error(`could not read a pixel of ${file}: ${r.stderr}`);
  return [...r.stdout.subarray(0, 3)];
}

/** The mean volume (dB) of an audio file's range [a, b) (ffmpeg volumedetect); -91 for silence. */
export function meanVolume(file, a, b) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-ss', String(a), '-t', String(b - a), '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  const m = String(r.stderr).match(/mean_volume:\s*(-?[\d.]+|-inf) dB/);
  return m ? (m[1] === '-inf' ? -91 : +m[1]) : -91;
}

/** The video's length in seconds (ffmpeg -i). */
export function lengthOf(file) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' });
  const d = String(r.stderr).match(/Duration: (\d+):(\d+):([\d.]+)/);
  return d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : null;
}
