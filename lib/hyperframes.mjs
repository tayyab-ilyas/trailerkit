// `trailerkit export <page> --hyperframes <dir>`: writes a trailerkit page as a HyperFrames project
// (https://github.com/heygen-com/hyperframes), so it can be previewed, edited and rendered there.
// See docs/hyperframes.md.
//
// The folder holds index.html (the page, with the composition attributes on .tk-stage and the
// soundtrack as <audio> clips), every local file the page loads (paths outside the page's folder
// move under vendor/ and the page is rewritten to match), the soundtrack baked to WAV the way
// `render` mixes it, and HyperFrames' project files. The runtime itself registers the timeline on
// window.__timelines and follows HyperFrames' seeks (runtime/trailerkit.js, hostInHyperFrames).
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPage, ffmpegPath, soundInfo, resolveMusic, resolveVoice, writeStem, loudMix } from './render.mjs';
import { TRACK_LUFS } from './audio.mjs';
import { analyzeMusic, scoreFromRef } from './musicref.mjs';
import { srt } from './voice.mjs';
import { readEdit, HYPERFRAMES_REFUSAL } from './applyedit.mjs';

/** The composition id the runtime uses when the page sets none (keep in sync with trailerkit.js). */
export const COMPOSITION_ID = 'trailerkit';
// HyperFrames clamps data-volume to +12 dB
const MAX_VOLUME = 3.98;

const posix = (p) => p.split(sep).join('/');
// one spelling per file on Windows, whichever way the drive letter came in
const norm = (p) => p.replace(/^[a-z]:/, (d) => d.toUpperCase());
const isLocal = (ref) => !!ref && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref) || /^file:/i.test(ref ?? '');
const splitRef = (ref) => { const m = /^([^?#]*)(.*)$/.exec(ref); return { path: m[1], suffix: m[2] }; };
const inside = (dir, p) => { const r = relative(dir, p); return !!r && !r.startsWith('..') && !isAbsolute(r); };

/** The file a local reference points at, resolved from `fromDir`, or null for a remote one. */
export function refFile(ref, fromDir) {
  if (!isLocal(ref)) return null;
  const { path } = splitRef(ref.trim());
  if (!path) return null;
  if (/^file:/i.test(path)) { try { return norm(fileURLToPath(path)); } catch { return null; } }
  let p = path;
  try { p = decodeURIComponent(path); } catch { /* keep it as written */ }
  if (p.startsWith('#')) return null; // url(%23id) inside an inline SVG
  return norm(resolve(fromDir, p));
}

// attributes that load a file, on elements that load them (an <a href> is a link, not an asset)
const TAG = /<(script|link|img|video|audio|source|track|image|use|object|embed|iframe|input)\b[^>]*>/gi;
const ATTR = /(\s)(src|href|poster|data|xlink:href)(\s*=\s*)(["'])(.*?)\4/gi;
const SRCSET = /(\ssrcset\s*=\s*)(["'])(.*?)\2/gi;
const URL = /url\(\s*(["']?)([^"')]+?)\1\s*\)/gi;
const IMPORT = /@import\s+(["'])([^"']+)\1/gi;

/**
 * Rewrites every local file reference in `html` (attributes, srcset, CSS url()) with `map(ref)`,
 * which returns the new reference or undefined to keep it. Also returns every reference seen.
 */
export function mapRefs(html, map) {
  const seen = [];
  const one = (ref) => { if (!isLocal(ref)) return ref; seen.push(ref); return map(ref) ?? ref; };
  let out = html.replace(TAG, (tag) => tag
    .replace(ATTR, (m, sp, name, eq, q, ref) => `${sp}${name}${eq}${q}${one(ref)}${q}`)
    .replace(SRCSET, (m, pre, q, list) => `${pre}${q}${list.split(',').map((part) => { const [u, ...d] = part.trim().split(/\s+/); return [one(u), ...d].join(' '); }).join(', ')}${q}`));
  out = out.replace(URL, (m, q, ref) => `url(${q}${one(ref)}${q})`);
  return { html: out, refs: seen };
}

/** References inside a CSS file: url() and @import. */
const cssRefs = (css) => [...css.matchAll(URL)].map((m) => m[2]).concat([...css.matchAll(IMPORT)].map((m) => m[2])).filter(isLocal);

/** The deepest folder that holds every path in `files` (null across drives). */
function commonDir(files) {
  if (!files.length) return null;
  let parts = dirname(files[0]).split(sep);
  for (const f of files.slice(1)) {
    const q = dirname(f).split(sep);
    let i = 0;
    while (i < parts.length && i < q.length && parts[i].toLowerCase() === q[i].toLowerCase()) i++;
    parts = parts.slice(0, i);
  }
  return parts.length && parts[0] ? parts.join(sep) || sep : null;
}

/**
 * Where each file goes in the project: files in the page's folder keep their place; the rest go
 * under vendor/, keeping their layout relative to each other (so a stylesheet still finds its fonts).
 */
export function placeFiles(pageDir, files) {
  const own = files.filter((f) => inside(pageDir, f)), other = files.filter((f) => !inside(pageDir, f));
  const taken = new Set(own.map((f) => posix(relative(pageDir, f)).toLowerCase()));
  let vendor = 'vendor';
  while ([...taken].some((p) => p.startsWith(vendor + '/'))) vendor += '-tk';
  const at = new Map(own.map((f) => [f, posix(relative(pageDir, f))]));
  const base = commonDir(other);
  other.forEach((f, i) => at.set(f, base ? `${vendor}/${posix(relative(base, f))}` : `${vendor}/${i}/${basename(f)}`));
  return at;
}

/**
 * The page's local stylesheets, inlined where their <link> was. A HyperFrames render joins every
 * <style> in the head into one sheet at the first one's place, ahead of any <link> before it, which
 * would put the page's own theme (on .tk-stage) under the runtime's defaults. As <style>s the
 * cascade keeps the page's order. url() and @import inside are rebased to where `at` (from
 * placeFiles) puts their files, relative to the project root.
 */
export function inlineStylesheets(html, pageDir, at) {
  return html.replace(/<link\b[^>]*>/gi, (tag) => {
    const rel = /\srel\s*=\s*(["']?)([^"'\s>]*)\1/i.exec(tag)?.[2] ?? '';
    const href = /\shref\s*=\s*(["'])(.*?)\1/i.exec(tag)?.[2];
    const media = /\smedia\s*=\s*(["'])(.*?)\1/i.exec(tag)?.[2];
    if (!/\bstylesheet\b/i.test(rel) || /\balternate\b/i.test(rel) || (media && !/^\s*(all|screen)\s*$/i.test(media))) return tag;
    const file = href && refFile(href, pageDir);
    if (!file || !at.has(file)) return tag;
    const css = readFileSync(file, 'utf8')
      .replace(URL, (m, q, ref) => { const f = refFile(ref, dirname(file)); return f && at.has(f) ? `url(${q}${at.get(f)}${splitRef(ref).suffix}${q})` : m; })
      .replace(IMPORT, (m, q, ref) => { const f = refFile(ref, dirname(file)); return f && at.has(f) ? `@import ${q}${at.get(f)}${splitRef(ref).suffix}${q}` : m; })
      .replace(/<\/style/gi, '<\\/style');
    return `<style data-trailerkit-from="${at.get(file)}">\n${css}</style>`;
  });
}

const attr = (k, v) => ` ${k}="${String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`;
const num = (x) => String(+(+x).toFixed(4));

/** The clips the export can time: one per <video> id (the first), each id once. */
export function clipsById(clips, notes = []) {
  const byId = new Map();
  for (const c of clips) {
    if (!c.id) { notes.push(`the video ${c.src ?? ''} has no id, so it can't be timed for HyperFrames and renders blank there: give its <video> an id`); continue; }
    byId.set(c.id, [...(byId.get(c.id) ?? []), c]);
  }
  for (const [id, list] of byId) if (list.length > 1) notes.push(`the video #${id} is played by ${list.length} clips; HyperFrames times a <video> once, so only the first is kept`);
  return [...byId.values()].map((list) => list[0]);
}

/**
 * ffmpeg arguments that bake a clip to the whole timeline, frame for frame what the runtime shows:
 * the frame at `from` until `at`, the clip at `rate` for `dur` seconds, then its last frame to the end.
 * HyperFrames draws a video only while its clip is on, so the held frames have to be in the file.
 */
export function bakeClipArgs(src, out, { at, from, dur, rate }, duration) {
  const pre = Math.max(0, at), post = Math.max(0, duration - at - dur);
  const vf = [`setpts=(PTS-STARTPTS)/${num(rate)}`, `tpad=start_mode=clone:start_duration=${num(pre)}:stop_mode=clone:stop_duration=${num(post + 0.5)}`];
  return ['-y', '-loglevel', 'error', '-ss', num(from), '-t', num(dur * rate), '-i', src, '-an', '-vf', vf.join(','), '-t', num(duration),
    '-c:v', 'libx264', '-crf', '16', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out];
}

/**
 * Times every reel.clip() video for HyperFrames, on its <video> tag found by id. HyperFrames draws a
 * timed video from the file itself, and leaves an untimed one blank. A clip with `baked` (a file
 * from bakeClipArgs) plays that file over the whole `duration`; any other gets data-start,
 * data-duration, data-media-start and data-playback-rate, and is blank before and after its clip.
 * `clips` is the runtime's trailerkit.clips().
 */
export function timeVideos(html, clips, notes = [], { duration } = {}) {
  for (const c of clipsById(clips, notes)) {
    const esc = c.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const TAG = new RegExp(`<video\\b(?=[^>]*\\bid\\s*=\\s*(["'])${esc}\\1)([^>]*?)(\\/?)>`, 'i');
    const m = TAG.exec(html);
    if (!m) { notes.push(`the video #${c.id} isn't written in the page (a script makes it), so it can't be timed for HyperFrames`); continue; }
    let rest = m[2];
    if (/\bdata-start\s*=/i.test(rest)) continue;
    let timing;
    if (c.baked && duration > 0) {
      const SRC = /\ssrc\s*=\s*(["'])(?:(?!\1).)*\1/i;
      rest = SRC.test(rest) ? rest.replace(SRC, attr('src', c.baked)) : attr('src', c.baked) + rest;
      timing = [['data-start', 0], ['data-duration', num(duration)], ['data-media-start', 0]];
    } else {
      timing = [['data-start', num(c.at)], ['data-duration', num(c.dur)], ['data-media-start', num(c.from)]];
      if (c.rate !== 1) timing.push(['data-playback-rate', num(c.rate)]);
    }
    // a timed video needs muted (or data-has-audio) in HyperFrames
    const muted = /\bmuted\b/i.test(rest) ? '' : ' muted';
    html = html.slice(0, m.index) + `<video${rest}${muted}${timing.map(([k, v]) => attr(k, v)).join('')}${m[3]}>` + html.slice(m.index + m[0].length);
  }
  return html;
}

/** The page as a composition: root attributes on .tk-stage, the soundtrack clips inside it, the reference score if any. */
export function compositionHtml(html, { W, H, DURATION, audio = [], score = null, head = '' }) {
  const STAGE = /<([a-z][\w-]*)(\s[^>]*?\bclass\s*=\s*(["'])(?:(?!\3).)*?\btk-stage\b(?:(?!\3).)*?\3[^>]*?)(\/?)>/i;
  const m = STAGE.exec(html);
  if (!m) throw new Error('The page has no element with class "tk-stage" (a trailerkit page needs one).');
  let attrs = m[2];
  const has = (k) => new RegExp(`\\s${k}\\s*=`, 'i').test(attrs);
  if (!has('id')) attrs += attr('id', 'tk-root');
  for (const [k, v] of [['data-composition-id', COMPOSITION_ID], ['data-start', 0], ['data-duration', num(DURATION)], ['data-width', W], ['data-height', H]])
    if (!has(k)) attrs += attr(k, v);
  const clips = audio.map((a) => `\n<audio${Object.entries(a).map(([k, v]) => attr(k, v)).join('')}></audio>`).join('');
  let out = html.slice(0, m.index) + `<${m[1]}${attrs}${m[4]}>` + clips + html.slice(m.index + m[0].length);
  // the score render --music-ref gave the page: the runtime reads it before the page's own
  if (score) head += `<script>window.__trailerkitScore = ${JSON.stringify(score).replace(/</g, '\\u003c')};</script>\n`;
  if (head) out = /<head[^>]*>/i.test(out) ? out.replace(/<head[^>]*>/i, (h) => `${h}\n${head}`) : head + out;
  return out;
}

// The runtime's monospace stack names a system font HyperFrames doesn't know (its lint requires an
// @font-face for it). Declared from the machine's own copy, it renders exactly as before; where it
// isn't installed the stack falls through to the next font, as it always did.
const RUNTIME_FONTS = '<style>/* trailerkit export: system fonts in the runtime\'s font stacks */\n@font-face{font-family:"Cascadia Mono";src:local("Cascadia Mono"),local("CascadiaMono-Regular")}</style>\n';

const HYPERFRAMES_JSON = {
  $schema: 'https://hyperframes.heygen.com/schema/hyperframes.json',
  registry: 'https://raw.githubusercontent.com/heygen-com/hyperframes/main/registry',
  paths: { blocks: 'compositions', components: 'compositions/components', assets: 'assets' },
  media: { autoProxy: true },
};

function ff(ffmpeg, args, what) {
  const res = spawnSync(ffmpeg, ['-hide_banner', '-nostats', ...args], { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (res.status) throw new Error(`Could not ${what}:\n${String(res.stderr).slice(-800)}`);
  return String(res.stderr);
}

/** Integrated loudness (LUFS) of `seconds` of an audio file from `start`. */
function loudness(ffmpeg, src, start, seconds) {
  const err = ff(ffmpeg, ['-ss', String(start), '-t', String(seconds), '-i', src, '-af', 'ebur128=framelog=quiet', '-f', 'null', '-'], `measure ${src}`);
  const I = Number((err.match(/Integrated loudness:\s*I:\s*(-?[\d.]+) LUFS/) || [])[1]);
  return Number.isFinite(I) ? I : null;
}

/**
 * Exports `pagePath` as a HyperFrames project in `dir`.
 * Options as for render(): `music` overrides the page's music ({ mode, src, start, gain }), `musicRef`
 * re-shapes the generated score, `sfx: false` drops the effects, `voice` overrides the voiceover
 * (false leaves it out). With music mode 'track' the song is its own <audio> clip (level-matched,
 * trimmed and faded like render does) and the effects and voice are baked beside it; otherwise the
 * whole soundtrack is one mixed WAV.
 * The studio's edit (edit.json next to the page) isn't part of the page, so an export refuses
 * while there is one, unless `edit: false` exports the page as it is.
 * Returns { dir, index, files, audio, music, notes }.
 */
export async function exportHyperFrames(pagePath, { dir, music: override = {}, musicRef, sfx: withSfx = true, voice: voiceOver, captions, edit, onProgress } = {}) {
  if (!dir) throw new Error('export needs a folder to write the HyperFrames project to (--hyperframes <dir>)');
  const page$ = norm(resolve(pagePath)), pageDir = dirname(page$), out = resolve(dir);
  if (readEdit(page$, edit)) throw new Error(HYPERFRAMES_REFUSAL);
  if (inside(out, page$) || out === pageDir) throw new Error(`Export to a new folder, not the page's own (${out}).`);
  if (existsSync(out) && !statSync(out).isDirectory()) throw new Error(`Not a folder: ${out}`);
  const ffmpeg = ffmpegPath();
  let scoreFor;
  if (musicRef?.src) {
    const ref = analyzeMusic(musicRef.src);
    scoreFor = (duration) => scoreFromRef(ref, { duration, start: musicRef.start, genre: musicRef.genre, bpm: musicRef.bpm });
  }
  const requested = new Set();
  const errors = [];
  const onPage = (page) => page.on('request', (r) => { if (/^file:/i.test(r.url())) try { requested.add(norm(fileURLToPath(r.url().replace(/[?#].*$/, '')))); } catch { /* not a path */ } });
  const { browser, page, seek, W, H, DURATION, score: refScore } = await openPage(page$, errors, { scoreFor, onPage, captions, edit: false });
  const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-hf-'));
  const notes = [];
  try {
    const isReel = await page.evaluate(() => !!(window.trailerkit?.tl && document.querySelector('.tk-stage')));
    if (!isReel) throw new Error('export --hyperframes needs a page built on the trailerkit runtime (Trailerkit.create and a .tk-stage)');
    // files loaded late (an image set at 10 s): step through the timeline once
    for (let t = 0; t <= DURATION; t += 1) await seek(t);
    const videoClips = await page.evaluate(() => window.trailerkit.clips?.() ?? []);
    onProgress?.('page');

    // ---- the soundtrack
    const info = await soundInfo(page);
    const music = resolveMusic(info, page$, override);
    const voice = resolveVoice(info, page$, voiceOver);
    const sfxWav = withSfx && info.hasSfx ? await writeStem(page, 'sfx', tmp) : null;
    if (music.mode === 'generate') {
      music.wav = info.hasMusic ? await writeStem(page, 'music', tmp) : null;
      if (!music.wav) { notes.push('the page has no generated music; exported without music'); music.mode = 'none'; }
    }
    onProgress?.('stems');
    mkdirSync(join(out, 'audio'), { recursive: true });
    const D = DURATION, audio = [], files = [];
    const bake = (mix, name) => {
      if (!mix.filter) return null;
      const file = join(out, 'audio', name);
      ff(ffmpeg, ['-y', '-loglevel', 'error', ...mix.args, '-filter_complex', mix.filter, '-map', '[aout]', '-t', D.toFixed(3), '-c:a', 'pcm_s16le', file], `mix ${name}`);
      files.push(`audio/${name}`);
      return `audio/${name}`;
    };
    const clip = (id, src, extra = {}) => ({ id, src, 'data-start': 0, 'data-duration': num(D), 'data-track-index': audio.length, 'data-volume': 1, ...extra });
    if (music.mode === 'track') {
      // the mix render would make, for its gain; then the song as its own clip at that level, and
      // the effects and voice baked with the same gain (the duck under them doesn't carry over)
      const full = loudMix(ffmpeg, { duration: D, sfxWav, music, voice }, 0);
      const G = full.gainDb ?? 0;
      const start = Math.max(0, music.start ?? 0);
      const I = loudness(ffmpeg, music.src, start, D);
      const trackDb = (I != null && I > -70 ? TRACK_LUFS - I : 0) + G;
      const vol = Math.min(MAX_VOLUME, (music.gain ?? 1) * 10 ** (trackDb / 20));
      if ((music.gain ?? 1) * 10 ** (trackDb / 20) > MAX_VOLUME) notes.push(`the track needs more than +12 dB to sit at the mix level; HyperFrames caps data-volume at ${MAX_VOLUME}`);
      const name = `music${extname(music.src).toLowerCase() || '.mp3'}`;
      copyFileSync(music.src, join(out, 'audio', name));
      files.push(`audio/${name}`);
      audio.push(clip('tk-music', `audio/${name}`, { 'data-media-start': num(start), 'data-volume': num(vol), 'data-fade-in': 0.4, 'data-fade-out': num(Math.min(1.5, D / 3)) }));
      const fx = bake(loudMix(ffmpeg, { duration: D, sfxWav, music: { mode: 'none' }, voice, keepFinal: true }, 0, G), 'effects.wav');
      if (fx) audio.push(clip('tk-effects', fx));
      notes.push('your track is its own clip, at the level render gives it; render also ducks it under the effects and voice, which this mix does not');
    } else {
      const src = bake(loudMix(ffmpeg, { duration: D, sfxWav, music, voice }, 0), 'soundtrack.wav');
      if (src) audio.push(clip('tk-soundtrack', src));
    }
    if (voice && info.voiceMap?.lines?.length) {
      writeFileSync(join(out, 'audio', 'voice.srt'), srt(info.voiceMap));
      files.push('audio/voice.srt');
    }
    onProgress?.('audio');

    // ---- the page's files
    const html = readFileSync(page$, 'utf8');
    const local = new Set();
    for (const ref of mapRefs(html, () => undefined).refs) { const f = refFile(ref, pageDir); if (f) local.add(f); }
    for (const f of requested) local.add(f);
    const queue = [...local];
    const missing = [];
    while (queue.length) {
      const f = queue.pop();
      if (!existsSync(f) || !statSync(f).isFile()) { local.delete(f); if (f !== page$) missing.push(f); continue; }
      if (extname(f).toLowerCase() === '.css') for (const ref of cssRefs(readFileSync(f, 'utf8'))) {
        const g = refFile(ref, dirname(f));
        if (g && !local.has(g)) { local.add(g); queue.push(g); }
      }
    }
    local.delete(page$);
    for (const f of missing) notes.push(`the page refers to ${f}, which does not exist`);
    const at = placeFiles(pageDir, [...local]);
    for (const [f, rel] of at) {
      mkdirSync(dirname(join(out, rel)), { recursive: true });
      copyFileSync(f, join(out, rel));
      files.push(rel);
    }
    // references from the page to files that moved; a path built in a script can't be followed
    const moved = (ref) => { const f = refFile(ref, pageDir); const rel = f && at.get(f); return rel && rel !== posix(relative(pageDir, f)) ? rel + splitRef(ref).suffix : undefined; };
    // each video clip baked to the whole timeline, so HyperFrames holds its frames like the runtime does
    for (const c of clipsById(videoClips)) {
      const f = c.src && refFile(c.src, pageDir);
      if (!f || !existsSync(f)) continue;
      const name = `tk-clips/${c.id.replace(/[^\w-]+/g, '_')}.mp4`;
      mkdirSync(join(out, 'tk-clips'), { recursive: true });
      try { ff(ffmpeg, bakeClipArgs(f, join(out, name), c, D), `bake the video #${c.id}`); c.baked = name; files.push(name); }
      catch (e) { notes.push(`${e.message.split('\n')[0]}; in HyperFrames it shows only while its clip plays`); }
    }
    onProgress?.('clips');
    const rewritten = timeVideos(mapRefs(inlineStylesheets(html, pageDir, at), moved).html, videoClips, notes, { duration: D });
    const seen = new Set(mapRefs(html, () => undefined).refs.map((r) => refFile(r, pageDir)));
    for (const [f, rel] of at) if (!seen.has(f) && rel.startsWith('vendor')) notes.push(`a script loads ${f}; it was copied to ${rel}, but the script still asks for the old path`);
    const usesRuntimeCss = [...at.keys()].some((f) => basename(f) === 'trailerkit.css');
    // --captions / --no-captions carry over: the runtime reads window.__trailerkitCaptions as it reads ?captions= in a render
    const capHead = captions == null ? '' : `<script>window.__trailerkitCaptions = ${captions ? 1 : 0};</script>\n`;
    writeFileSync(join(out, 'index.html'), compositionHtml(rewritten, { W, H, DURATION, audio, score: refScore?.score ?? null, head: (usesRuntimeCss ? RUNTIME_FONTS : '') + capHead }));
    const id = basename(out).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'trailerkit';
    writeFileSync(join(out, 'hyperframes.json'), JSON.stringify(HYPERFRAMES_JSON, null, 2) + '\n');
    writeFileSync(join(out, 'meta.json'), JSON.stringify({ id, name: id }, null, 2) + '\n');
    files.unshift('index.html', 'hyperframes.json', 'meta.json');
    for (const e of new Set(errors)) notes.push(`page error: ${e}`);
    return { dir: out, index: join(out, 'index.html'), files, audio: audio.map((a) => a.src), music: music.mode, notes, width: W, height: H, duration: DURATION };
  } finally {
    await browser.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}
