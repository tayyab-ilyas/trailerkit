// Footage: the video files an edit's media clips play (studio/AGENTIC.md §6). They live inside the
// page's folder (the studio imports them into media/). This module reads what they are (ffmpeg -i:
// length, size, sound), checks an edit's media clips against them, makes the soundtrack of their
// own audio in video time for the renderer's mix, and the filmstrip frames the studio draws.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, dirname, sep } from 'node:path';
import ffmpegStatic from 'ffmpeg-static';
import { layout, isMediaClip, mediaPath, MEDIA_EXT } from './edit.mjs';
import { atempoChain } from './applyedit.mjs';

export const MEDIA_DIR = 'media';
export const MEDIA_BYTES_MAX = 2 * 1024 ** 3;

export const ffmpegBin = () => {
  const p = process.env.FFMPEG_PATH ?? ffmpegStatic;
  if (!p || !existsSync(p)) throw new Error('ffmpeg not found. Reinstall dependencies or set FFMPEG_PATH.');
  return p;
};
const f6 = (x) => (+x).toFixed(6);

/** True for a file name with a video extension a media clip can play. */
export const isMediaFile = (name) => MEDIA_EXT.includes(extname(String(name)).slice(1).toLowerCase());

/**
 * A safe file name for an imported video: its base name, letters, digits, dots, dashes and
 * underscores only (spaces become dashes), its extension lower-cased. Throws when it isn't a video.
 */
export function safeMediaName(name) {
  const base = String(name ?? '').replace(/\\/g, '/').split('/').pop().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const ext = extname(base).slice(1).toLowerCase();
  if (!MEDIA_EXT.includes(ext)) throw new Error(`"${name}" is not a video this can play (${MEDIA_EXT.map((x) => '.' + x).join(', ')})`);
  let stem = base.slice(0, base.length - ext.length - 1).replace(/\s+/g, '-').replace(/[^A-Za-z0-9._-]+/g, '').replace(/^[.-]+/, '').slice(0, 80);
  if (!stem) stem = 'footage';
  return `${stem}.${ext}`;
}

const probes = new Map();
/**
 * What a video file is: { duration, width, height, hasAudio, video, audio, fps } from ffmpeg -i
 * (cached by path, size and time). Throws when ffmpeg can't read it as a video.
 */
export function probeMedia(file, { ffmpeg = ffmpegBin() } = {}) {
  const st = statSync(file), key = `${resolve(file)}|${st.size}|${st.mtimeMs}`;
  if (probes.has(key)) return probes.get(key);
  const r = spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8', windowsHide: true });
  const err = String(r.stderr);
  const d = err.match(/Duration: (\d+):(\d+):([\d.]+)/);
  const v = err.match(/Stream #\d+:\d+[^:]*: Video: ([^\s,]+)[^\n]*?(\d{2,5})x(\d{2,5})/);
  if (!d || !v) throw new Error(`${file} is not a video ffmpeg can read${/Invalid data/.test(err) ? ' (invalid data)' : ''}`);
  const fps = +((err.match(/, ([\d.]+) fps/) || [])[1] ?? NaN);
  const a = err.match(/Stream #\d+:\d+[^:]*: Audio: ([^\s,]+)/);
  const info = { duration: +(+d[1] * 3600 + +d[2] * 60 + +d[3]).toFixed(3), width: +v[2], height: +v[3], hasAudio: !!a, video: v[1], audio: a ? a[1] : null, fps: Number.isFinite(fps) ? fps : null };
  if (probes.size > 200) probes.delete(probes.keys().next().value);
  probes.set(key, info);
  return info;
}

/** The media clips' files, resolved inside the page's folder: [{ path, file }] (each once). */
export function mediaFilesOf(pagePath, edit) {
  const dir = dirname(resolve(pagePath)), seen = new Map();
  for (const c of edit?.clips ?? []) {
    if (!isMediaClip(c) || seen.has(c.media)) continue;
    const rel = mediaPath(c.media), file = resolve(dir, ...rel.split('/'));
    if (!(file === dir || file.startsWith(dir + sep))) throw new Error(`media clip ${c.media} is outside the page's folder`);
    seen.set(c.media, { path: c.media, file });
  }
  return [...seen.values()];
}

/**
 * Checks an edit's media clips against their files: each must exist and be a video, and each clip's
 * out must be inside it (a frame's grace). Returns { path → probe }. Throws what's wrong.
 */
export function checkMediaClips(pagePath, edit, o = {}) {
  const info = {};
  for (const { path, file } of mediaFilesOf(pagePath, edit)) {
    if (!existsSync(file)) throw new Error(`the edit plays ${path}, which is not in the page's folder (${file})`);
    info[path] = probeMedia(file, o);
  }
  (edit?.clips ?? []).forEach((c, i) => {
    if (!isMediaClip(c)) return;
    const d = info[c.media].duration;
    if (c.out > d + 0.05) throw new Error(`edit: clip ${i + 1} plays ${c.media} to ${c.out} s, past its end (${d} s)`);
  });
  return info;
}

/** The files in the page's media/ folder: [{ path, name, bytes, duration, width, height, hasAudio }]. */
export function listMedia(pageDir, o = {}) {
  const root = join(pageDir, MEDIA_DIR);
  let names = [];
  try { names = readdirSync(root).filter((n) => !n.startsWith('.') && isMediaFile(n)); } catch { return []; }
  return names.sort().map((name) => {
    const file = join(root, name), st = statSync(file);
    let p = null;
    try { p = probeMedia(file, o); } catch (e) { p = { error: e.message }; }
    return { path: `${MEDIA_DIR}/${name}`, name, bytes: st.size, ...p };
  });
}

/** The ops' and validateEdit's `media`: { 'media/x.mp4': seconds } for the files ffmpeg can read. */
export function mediaLensOf(pageDir, o = {}) {
  const out = {};
  for (const f of listMedia(pageDir, o)) if (f.duration > 0) out[f.path] = f.duration;
  return out;
}

/**
 * The ffmpeg inputs and filter graph that play the media clips' own sound in video time: each clip's
 * range of its file (input seeking, so long files are quick), at its speed with the pitch kept
 * (atempo), exactly its edited length, delayed to where it starts; mixed into [label], `duration`
 * seconds long. (adelay keeps the input's timestamps, so they are renumbered from the samples
 * after it: an atrim later would otherwise cut the delay away.) `files` maps a clip's media path to { file, hasAudio }; clips of a file without
 * sound are left out. Returns null when no clip has sound.
 */
export function mediaAudioPlan(clips, files, { duration, firstInput = 0, label = 'media' } = {}) {
  const args = [], chains = [], outs = [];
  let idx = firstInput;
  for (const c of layout(clips)) {
    if (!isMediaClip(c)) continue;
    const f = files[c.media];
    if (!f?.hasAudio) continue;
    args.push('-ss', f6(c.in), '-t', f6(c.out - c.in), '-i', f.file);
    const tempo = atempoChain(c.speed), ms = Math.round(c.start * 1000);
    const k = outs.length;
    chains.push(`[${idx++}:a]asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo${tempo ? ',' + tempo : ''},apad=whole_dur=${f6(c.len)},atrim=end=${f6(c.len)},asetpts=PTS-STARTPTS${ms ? `,adelay=delays=${ms}:all=1,asetpts=N/SR/TB` : ''}[m${k}]`);
    outs.push(`[m${k}]`);
  }
  if (!outs.length) return null;
  const D = f6(duration);
  chains.push(`${outs.join('')}${outs.length > 1 ? `amix=inputs=${outs.length}:normalize=0:duration=longest,` : ''}asetpts=N/SR/TB,apad=whole_dur=${D},atrim=end=${D}[${label}]`);
  return { args, filter: chains.join(';') };
}

/**
 * Writes the media clips' own sound (video time, `duration` long) to `out` as a WAV. Returns `out`, or
 * null when no clip plays a file with sound.
 */
export function writeMediaAudio(pagePath, clips, { duration, out, ffmpeg = ffmpegBin() }) {
  const files = {};
  for (const { path, file } of mediaFilesOf(pagePath, { clips })) files[path] = { file, hasAudio: probeMedia(file, { ffmpeg }).hasAudio };
  const plan = mediaAudioPlan(clips, files, { duration });
  if (!plan) return null;
  const res = spawnSync(ffmpeg, ['-y', '-loglevel', 'error', ...plan.args, '-filter_complex', plan.filter, '-map', '[media]', '-c:a', 'pcm_s16le', out], { encoding: 'utf8', windowsHide: true });
  if (res.status) throw new Error('Could not mix the footage\'s sound:\n' + res.stderr);
  return out;
}

/**
 * Filmstrip frames of a video file: one JPEG every `every` seconds (at its middle), `w` px wide, in
 * `dir` (frame-0001.jpg …). Resolves with [{ t, name }]. Made once per dir (the caller keys it).
 */
export function mediaThumbs(file, dir, { every = 1, w = 160, ffmpeg = ffmpegBin() } = {}) {
  mkdirSync(dir, { recursive: true });
  const done = existsSync(join(dir, 'done'));
  const { duration } = probeMedia(file, { ffmpeg });
  const n = Math.max(1, Math.ceil(duration / every - 1e-6));
  const list = () => Array.from({ length: n }, (_, i) => ({ t: +Math.min(duration, (i + 0.5) * every).toFixed(3), name: `frame-${String(i + 1).padStart(4, '0')}.jpg` })).filter((x) => existsSync(join(dir, x.name)));
  if (done) return Promise.resolve(list());
  return new Promise((ok, no) => {
    const p = spawn(ffmpeg, ['-y', '-loglevel', 'error', '-ss', f6(Math.min(every / 2, duration / 2)), '-i', file, '-an', '-vf', `fps=1/${every},scale=${Math.round(w)}:-2`, '-frames:v', String(n), '-q:v', '5', join(dir, 'frame-%04d.jpg')], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (c) => { err += c; });
    p.on('error', no);
    p.on('close', (code) => {
      if (code) return no(new Error(`could not make frames of ${file}: ${err.slice(-400)}`));
      try { writeFileSync(join(dir, 'done'), ''); } catch { /* the frames are there */ }
      ok(list());
    });
  });
}
