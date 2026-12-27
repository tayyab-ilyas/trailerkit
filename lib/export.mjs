// Export presets: a rendered MP4 made ready for where it is posted (`trailerkit export`, and the
// studio's Export menu on a finished render). Each is a re-encode with ffmpeg, next to the video:
//   gif        a README GIF: up to 960 px wide, under GitHub's 10 MB for an image
//   ph-gif     a Product Hunt gallery GIF: 1270x760, under 3 MB (shorter or smaller until it fits)
//   x          an X (Twitter) post: H.264/AAC MP4, inside 1920x1200, 140 s at most, 512 MB at most
//   linkedin   a LinkedIn post: H.264/AAC MP4 at 30 fps, landscape up to 1920x1080, 3 s to 30 min
//   thumbnail  a 1280x720 JPG (a video thumbnail) and a 1200x630 JPG (a link preview's image)
// The limits are the platforms' published ones where they agree, else the stricter. A shape the
// platform shows better (1:1 or 4:5 on LinkedIn, 9:16 for a story) is a render of its own
// (`trailerkit render --formats 1:1`): cropping a 16:9 video would cut off the product's UI.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { ffmpegBin, probeMedia } from './media.mjs';

const MB = 1024 * 1024;
export const PRESETS = {
  gif: { title: 'README GIF', kind: 'gif', budget: 10 * MB, widths: [960, 800, 720, 640], minWidth: 640, fps: [15, 12, 10], ext: '.gif', note: 'under 10 MB, for a GitHub README' },
  'ph-gif': { title: 'Product Hunt GIF', kind: 'gif', budget: 3 * MB, box: [1270, 760], widths: [1270, 1016, 846, 720, 640], minWidth: 640, fps: [12, 10, 8], maxSeconds: 30, ext: '.gif', note: '1270x760, under 3 MB, for the Product Hunt gallery' },
  x: { title: 'X post', kind: 'mp4', fit: [1920, 1200], maxSeconds: 140, budget: 512 * MB, fps: 30, maxrate: '8M', ext: '.mp4', note: 'H.264/AAC, inside 1920x1200, 2:20 at most' },
  linkedin: { title: 'LinkedIn post', kind: 'mp4', fit: [1920, 1080], fitSquare: 1920, minSeconds: 3, maxSeconds: 1800, budget: 500 * MB, fps: 30, maxrate: '10M', ext: '.mp4', note: 'H.264/AAC at 30 fps, up to 1920x1080' },
  thumbnail: { title: 'Thumbnail', kind: 'jpg', sizes: [[1280, 720, ''], [1200, 630, '-share']], ext: '.jpg', note: '1280x720, and 1200x630 for link previews' },
};
export const PRESET_NAMES = Object.keys(PRESETS);

/** --preset gif,x or all → the preset names, checked. */
export function parsePresets(spec) {
  const list = String(spec ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!list.length) throw new Error(`--preset is one or more of ${PRESET_NAMES.join(', ')} (or all)`);
  const out = list.includes('all') ? PRESET_NAMES : list;
  const bad = out.filter((p) => !PRESETS[p]);
  if (bad.length) throw new Error(`No export preset ${bad.join(', ')}: use ${PRESET_NAMES.join(', ')} or all`);
  return [...new Set(out)];
}

const even = (n) => Math.max(2, Math.round(n / 2) * 2);
/** The largest size inside box [W, H] with the video's aspect, even numbers, never upscaled. */
export function fitInside(w, h, [W, H]) {
  const k = Math.min(1, W / w, H / h);
  return [even(w * k), even(h * k)];
}

function ff(args, { onProgress, duration } = {}) {
  return new Promise((ok, no) => {
    const p = spawn(ffmpegBin(), ['-hide_banner', '-y', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats', ...args], { windowsHide: true });
    let err = '', out = '';
    p.stdout.on('data', (d) => {
      out += d;
      const m = /out_time_ms=(\d+)\s*$/m.exec(out.slice(-200));
      if (m && duration && onProgress) onProgress(Math.min(1, +m[1] / 1e6 / duration));
      if (out.length > 4096) out = out.slice(-512);
    });
    p.stderr.on('data', (d) => (err += d));
    p.on('error', no);
    p.on('close', (code) => (code === 0 ? ok() : no(new Error(`ffmpeg failed (${code}): ${err.trim().split('\n').slice(-3).join(' ')}`))));
  });
}

/** Where a preset's file goes: <dir>/<video name>-<preset><suffix><ext>. */
export const exportPath = (video, preset, outDir = dirname(resolve(video)), suffix = '') =>
  join(outDir, `${basename(video, extname(video))}-${preset}${suffix}${PRESETS[preset].ext}`);

async function gif(video, info, P, out, opt) {
  const tmp = `${out}.part.gif`;
  const [boxW, boxH] = P.box ?? [Math.min(info.width, P.widths[0]), null];
  const crop = P.box ? (() => { const a = boxW / boxH; return info.width / info.height > a ? `crop=${even(info.height * a)}:${info.height},` : `crop=${info.width}:${even(info.width / a)},`; })() : '';
  const full = Math.min(info.duration - (opt.from ?? 0), opt.seconds ?? P.maxSeconds ?? Infinity);
  // a launch video's UI moves in small regions: a palette from the changes, and frames that only redraw what changed
  const encode = async (w, fps, seconds) => {
    const vf = `${crop}fps=${fps},scale=${w}:-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff:max_colors=${P.budget <= 3 * MB ? 96 : 160}[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`;
    await ff(['-ss', String(opt.from ?? 0), '-t', seconds.toFixed(3), '-i', video, '-filter_complex', vf, '-loop', '0', tmp], { onProgress: opt.onProgress, duration: seconds });
    return statSync(tmp).size;
  };
  // the best looking first: the widest, then the most frames, then the whole video; shortened last
  const widths = P.widths.filter((w) => w <= boxW + 1), cands = [];
  for (const w of widths) for (const fps of P.fps) cands.push({ w, fps });
  // one measurement, then the bytes scale with the area, the frame rate and the length
  let ref = { ...cands[Math.min(cands.length - 1, Math.floor(cands.length / 2))], seconds: Math.min(full, 6) };
  ref.bytes = await encode(ref.w, ref.fps, ref.seconds);
  const est = (c, sec) => ref.bytes * (c.w / ref.w) ** 2 * (c.fps / ref.fps) * (sec / ref.seconds);
  const tried = [];
  let pick = cands.find((c) => est(c, full) <= P.budget * 0.85), seconds = full;
  if (!pick) { pick = cands.filter((c) => c.w >= (P.minWidth ?? 0)).at(-1) ?? cands.at(-1); seconds = Math.max(3, Math.min(full, full * (P.budget * 0.85) / est(pick, full))); }
  for (let i = 0; i < 6; i++) {
    const bytes = await encode(pick.w, pick.fps, seconds);
    tried.push(`${pick.w}px ${pick.fps}fps ${seconds.toFixed(1)}s: ${(bytes / MB).toFixed(1)} MB`);
    // shortened, and well under: once more, longer
    if (bytes <= P.budget && seconds < full - 0.05 && bytes < P.budget * 0.75 && !pick.longer) {
      pick = { ...pick, longer: true }; const was = seconds;
      seconds = Math.min(full, seconds * (P.budget * 0.92) / bytes);
      renameSync(tmp, out);
      const again = await encode(pick.w, pick.fps, seconds);
      tried.push(`${pick.w}px ${pick.fps}fps ${seconds.toFixed(1)}s: ${(again / MB).toFixed(1)} MB`);
      if (again <= P.budget) { rmSync(out, { force: true }); renameSync(tmp, out); }
      else { rmSync(tmp, { force: true }); seconds = was; }
      const fin = statSync(out).size, h = P.box ? Math.round(pick.w * boxH / boxW / 2) * 2 : Math.round(pick.w * info.height / info.width / 2) * 2;
      return { width: pick.w, height: h, fps: pick.fps, seconds: +seconds.toFixed(2), bytes: fin, trimmed: seconds < info.duration - 0.05 };
    }
    if (bytes <= P.budget) {
      renameSync(tmp, out);
      const h = P.box ? Math.round(pick.w * boxH / boxW / 2) * 2 : Math.round(pick.w * info.height / info.width / 2) * 2;
      return { width: pick.w, height: h, fps: pick.fps, seconds: +seconds.toFixed(2), bytes, trimmed: seconds < info.duration - 0.05 };
    }
    // over: the next smaller candidate, or (at the floor) a shorter loop
    const k = cands.indexOf(pick), next = cands[k + 1];
    if (next && next.w >= (P.minWidth ?? 0)) pick = next; else seconds = Math.max(3, seconds * (P.budget * 0.9) / bytes);
  }
  rmSync(tmp, { force: true });
  throw new Error(`could not get a GIF under ${(P.budget / MB).toFixed(P.budget < 10 * MB ? 1 : 0)} MB (${tried.slice(-3).join('; ')}): pass --seconds for a shorter one`);
}

async function mp4(video, info, P, out, opt) {
  if (P.minSeconds && info.duration < P.minSeconds) throw new Error(`${P.title} needs a video of at least ${P.minSeconds} s (this one is ${info.duration.toFixed(1)} s)`);
  const square = info.width === info.height && P.fitSquare;
  const [w, h] = square ? fitInside(info.width, info.height, [P.fitSquare, P.fitSquare]) : info.width >= info.height ? fitInside(info.width, info.height, P.fit) : fitInside(info.width, info.height, [P.fit[1], P.fit[0]]);
  const seconds = Math.min(info.duration, P.maxSeconds ?? Infinity);
  const tmp = `${out}.part.mp4`;
  const audio = info.hasAudio ? ['-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2'] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-shortest', '-c:a', 'aac', '-b:a', '96k'];
  const args = ['-i', video, ...(info.hasAudio ? [] : audio.slice(0, 4)), '-t', seconds.toFixed(3),
    '-vf', `scale=${w}:${h}:flags=lanczos,fps=${P.fps},format=yuv420p`,
    '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.1', '-preset', 'slow', '-crf', '18', '-maxrate', P.maxrate, '-bufsize', String(parseInt(P.maxrate) * 2) + 'M', '-g', String(P.fps * 2),
    ...(info.hasAudio ? audio : audio.slice(4)), '-movflags', '+faststart', tmp];
  await ff(args, { onProgress: opt.onProgress, duration: seconds });
  const bytes = statSync(tmp).size;
  if (bytes > P.budget) { rmSync(tmp, { force: true }); throw new Error(`${P.title}: ${(bytes / MB).toFixed(0)} MB is over the ${(P.budget / MB).toFixed(0)} MB limit`); }
  renameSync(tmp, out);
  return { width: w, height: h, fps: P.fps, seconds: +seconds.toFixed(2), bytes, trimmed: seconds < info.duration - 0.05 };
}

/**
 * The frame for a thumbnail when none is given: of 24 frames from the middle 80% of the video, the
 * one with the most detail (the largest small JPG): the product's UI, not a title card or a fade.
 */
export async function busiestFrame(video, info) {
  const dir = join(dirname(resolve(video)), `.thumbs-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  try {
    const from = info.duration * 0.1, span = info.duration * 0.8, n = 24;
    await ff(['-ss', from.toFixed(3), '-t', span.toFixed(3), '-i', video, '-vf', `fps=${(n / span).toFixed(5)},scale=320:-2`, '-q:v', '5', join(dir, 'f%03d.jpg')]);
    let best = null;
    for (const f of readdirSync(dir)) { const b = statSync(join(dir, f)).size; if (!best || b > best.b) best = { f, b }; }
    if (!best) return info.duration / 2;
    const i = +best.f.match(/\d+/)[0] - 1;
    return +(from + (i + 0.5) * (span / n)).toFixed(3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function jpg(video, info, P, outDir, opt) {
  const at = opt.at ?? await busiestFrame(video, info), files = [];
  for (const [W, H, suffix] of P.sizes) {
    const out = exportPath(video, 'thumbnail', outDir, suffix);
    const a = W / H, crop = info.width / info.height > a ? `crop=${even(info.height * a)}:${info.height}` : `crop=${info.width}:${even(info.width / a)}`;
    await ff(['-ss', String(at), '-i', video, '-vf', `${crop},scale=${W}:${H}:flags=lanczos`, '-frames:v', '1', '-q:v', '2', out]);
    files.push({ path: out, width: W, height: H, bytes: statSync(out).size, at });
  }
  return files;
}

/**
 * Exports `video` for each preset → [{ preset, title, path, width, height, bytes, seconds?, trimmed?, note }].
 * opt: { outDir, at (thumbnail frame, s), seconds / from (a GIF's window), onProgress(preset, 0..1) }.
 */
export async function exportVideo(video, presets, opt = {}) {
  if (!existsSync(video)) throw new Error(`No video at ${video}`);
  const info = probeMedia(video);
  const outDir = opt.outDir ? resolve(opt.outDir) : dirname(resolve(video));
  mkdirSync(outDir, { recursive: true });
  const done = [];
  for (const name of presets) {
    opt.onProgress?.(name, 0);
    const P = opt.maxMB && PRESETS[name].kind === 'gif' ? { ...PRESETS[name], budget: opt.maxMB * MB } : PRESETS[name];
    const o = { ...opt, onProgress: opt.onProgress ? (k) => opt.onProgress(name, k) : null };
    if (P.kind === 'jpg') { for (const f of await jpg(video, info, P, outDir, o)) done.push({ preset: name, title: P.title, note: P.note, ...f }); continue; }
    const out = exportPath(video, name, outDir);
    const r = P.kind === 'gif' ? await gif(video, info, P, out, o) : await mp4(video, info, P, out, o);
    done.push({ preset: name, title: P.title, note: P.note, path: out, ...r });
    opt.onProgress?.(name, 1);
  }
  return done;
}

export const describeExport = (f) => `${f.title}: ${f.path} (${f.width}x${f.height}${f.seconds != null ? `, ${f.seconds} s` : ''}${f.at != null ? `, frame at ${f.at} s` : ''}${f.fps && f.preset !== 'thumbnail' ? `, ${f.fps} fps` : ''}, ${f.bytes < MB ? `${Math.round(f.bytes / 1024)} KB` : `${(f.bytes / MB).toFixed(1)} MB`}${f.trimmed ? ', shortened to fit' : ''})`;
