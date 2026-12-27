// The studio's edit (edit.json, lib/edit.mjs) as the renderer applies it. The page applies the
// picture side itself (the runtime reads window.TRAILERKIT_EDIT); this module does what happens
// outside the page: finding and checking the edit, resolving its score preset and the pack files
// its style or score needs, the script that injects all of it before the page's own scripts run,
// and the voice and subtitles, which follow the clips here (the voice is a file the renderer mixes,
// not something the page plays). See studio/CONTRACT.md.
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { editPath, isEmptyEdit, isMediaClip, layout, editDuration, unwarp, validateEdit } from './edit.mjs';
import { BUILTIN_STYLES, installedPresets, installedStyles, scoreFromPreset } from './packs.mjs';

export const HYPERFRAMES_REFUSAL = 'the studio\'s edit isn\'t baked into the page: ask your agent to bake edit.json, or export with --no-edit';

/**
 * The edit to apply to a page: `{ edit, file }`, or null when there is none or it changes nothing.
 * `which`: undefined reads edit.json next to the page; false applies none; a string reads that
 * file; an object already read (`{ edit, file }`, as this returns) is used as it is.
 */
export function readEdit(pagePath, which) {
  if (which === false || which === null) return null;
  if (which && typeof which === 'object') return which.edit && !isEmptyEdit(which.edit) ? which : null;
  const file = which ? resolve(which) : editPath(resolve(pagePath));
  if (!existsSync(file)) {
    if (which) throw new Error(`Edit file not found: ${file}`);
    return null;
  }
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`${file}: not valid JSON (${e.message})`); }
  let edit;
  try { edit = validateEdit(raw); } catch (e) { throw new Error(`${file}: ${e.message}`); }
  return isEmptyEdit(edit) ? null : { edit, file };
}

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

/** What an edit does, for people: "3 clips (21.30 s), 1 text, style keynote, score low-orbit, voice muted". */
export function editSummary({ edit }) {
  const parts = [];
  const footage = edit.clips.filter(isMediaClip).length;
  if (edit.clips.length) parts.push(`${plural(edit.clips.length, 'clip')} (${editDuration(edit.clips).toFixed(2)} s${footage ? `, ${footage} of footage` : ''})`);
  const texts = Object.keys(edit.text).length;
  if (texts) parts.push(plural(texts, 'text'));
  if (edit.style) parts.push(`style ${edit.style}`);
  if (edit.score) parts.push(`score ${edit.score.preset ?? Object.entries(edit.score).map(([k, v]) => `${k} ${v}`).join(' ')}`);
  const muted = ['sfx', 'music', 'voice', 'media'].filter((k) => edit.mute[k]);
  if (muted.length) parts.push(`${muted.join(' and ')} muted`);
  return parts.join(', ');
}

/** The CLI's line: "applying trailerkit/edit.json: 3 clips (21.30 s), …". */
export function describeEdit(E) {
  const name = relative(process.cwd(), E.file);
  return `applying ${!name || name.startsWith('..') ? E.file : name.replace(/\\/g, '/')}: ${editSummary(E)} (--no-edit ignores it)`;
}

// ---------------------------------------------------------------- packs: the files an edit needs

/** Where packs are looked up for a page: the project's copy (trailerkit/packs, next to the page), then this machine's. */
const packSources = (pagePath) => [{ env: { TRAILERKIT_PACKS: join(dirname(resolve(pagePath)), 'packs') } }, { env: process.env }];
const firstOf = (pagePath, list, pick) => { for (const o of packSources(pagePath)) { const hit = list(o).find(pick); if (hit) return hit; } return null; };
const asset = (dir, pack, file, kind) => {
  const path = join(dir, ...file.split('/'));
  if (!existsSync(path)) throw new Error(`pack ${pack} is missing ${file} (${path}); install it again with trailerkit pack add`);
  return { kind, suffix: `packs/${pack}/${file}`, url: pathToFileURL(path).href, ...(kind === 'js' ? { code: readFileSync(path, 'utf8') } : {}) };
};

/**
 * What an edit needs besides itself: the pack files of its style and score band that the page
 * doesn't load itself (`assets`, in load order), the score to inject (`score` for score fields,
 * or `scoreFor(native)` for a preset) and notes for people.
 *
 * The score is made for the page's own (native) length, as the page's own score is: the runtime
 * places it through the clips like any other score. The edit's `score.drop` is in edited seconds
 * and the runtime applies it from TRAILERKIT_EDIT, so it isn't put into the score. A built-in
 * score is a genre (`{ genre }`); a pack's is a preset (`{ preset }`).
 */
export function editNeeds(pagePath, edit) {
  const assets = [], notes = [];
  let score = null, scoreFor = null;
  // what the page loads itself (a <script src> or <link href> naming packs/<pack>/<file>), as the studio's server checks it
  let html = '';
  try { html = readFileSync(resolve(pagePath), 'utf8').replace(/\\/g, '/'); } catch { /* openPage says the page is missing */ }
  const add = (a) => { if (!html.includes(a.suffix) && !assets.some((x) => x.suffix === a.suffix)) assets.push(a); };
  const bandFor = (genre) => firstOf(pagePath, installedPresets, (p) => p.band && p.genre === genre);
  const s = edit.score;
  if (s) {
    const fields = Object.fromEntries(['genre', 'scale', 'bpm', 'key'].filter((k) => s[k] != null).map((k) => [k, s[k]]));
    let genre = fields.genre;
    if (s.preset) {
      const preset = firstOf(pagePath, installedPresets, (p) => p.name === s.preset);
      if (!preset) throw new Error(`edit: score preset "${s.preset}" is not installed (not in ${join(dirname(resolve(pagePath)), 'packs')} or this machine's packs; see trailerkit pack list)`);
      genre ??= preset.genre;
      if (preset.band && genre === preset.genre) add(asset(preset.dir, preset.pack, preset.band, 'js'));
      const { genre: g, scale } = fields;
      scoreFor = (native) => ({ score: { ...scoreFromPreset(preset, { duration: native, bpm: s.bpm, key: s.key }).score, ...(g ? { genre: g } : {}), ...(scale ? { scale } : {}) } });
    } else if (Object.keys(fields).length) score = fields;
    if (genre) { const b = bandFor(genre); if (b) add(asset(b.dir, b.pack, b.band, 'js')); }
  }
  if (edit.style && !BUILTIN_STYLES.includes(edit.style)) {
    const st = firstOf(pagePath, installedStyles, (x) => x.name === edit.style);
    if (!st) notes.push(`style "${edit.style}" is not a built-in style or in an installed pack, so the page has to load it itself`);
    else {
      // a style whose genre is a pack's band needs that band first
      if (st.genre) { const b = bandFor(st.genre); if (b) add(asset(b.dir, b.pack, b.band, 'js')); }
      add(asset(st.dir, st.pack, st.css, 'css'));
      add(asset(st.dir, st.pack, st.js, 'js'));
    }
  }
  return { assets, score, scoreFor, notes };
}

/**
 * Runs in the page before its own scripts (evaluateOnNewDocument): sets window.TRAILERKIT_EDIT and
 * the score, and adds the pack files the page doesn't load itself right after the page's own
 * trailerkit.js tag, where the studio's server puts them (defineStyle and defineBand need the
 * runtime). It catches the runtime as it defines window.Trailerkit: while trailerkit.js runs,
 * document.currentScript is its tag, and the files go after it, a stylesheet as a <link> (its
 * url()s resolve next to it) and each script inline, so it runs at once, before anything that
 * follows. Should that moment pass (no current script), they are added before create() instead.
 */
export function injectEdit({ edit, score, assets }) {
  window.TRAILERKIT_EDIT = edit;
  if (score) window.__trailerkitScore = score;
  if (!assets?.length) return;
  let done = false;
  const load = (after) => {
    if (done) return;
    done = true;
    let at = after;
    for (const a of assets) {
      let n;
      if (a.kind === 'css') { n = document.createElement('link'); n.rel = 'stylesheet'; n.href = a.url; }
      else { n = document.createElement('script'); n.textContent = `${a.code}\n//# sourceURL=${a.url}`; }
      n.dataset.trailerkitEdit = a.suffix;
      if (at) { at.after(n); at = n; } else (document.head || document.documentElement).appendChild(n);
    }
  };
  let tk;
  Object.defineProperty(window, 'Trailerkit', {
    configurable: true, enumerable: true,
    get: () => tk,
    set(v) {
      tk = v;
      if (!v || typeof v.create !== 'function') return;
      if (document.currentScript?.isConnected) load(document.currentScript);
      if (!v.create.trailerkitEdit) {
        const create = v.create;
        v.create = function (...args) { load(null); return create.apply(this, args); };
        v.create.trailerkitEdit = true;
      }
    },
  });
}

/**
 * After the page loaded: did it apply the clips? A runtime from before the studio ignores
 * TRAILERKIT_EDIT and reports its own length, and the voice would no longer match the picture.
 */
export function checkApplied({ edit, file }, DURATION, fps = 30) {
  if (!edit.clips.length) return;
  const want = editDuration(edit.clips);
  if (Math.abs(want - DURATION) > 1.5 / fps) {
    throw new Error(`${basename(file)} makes the video ${want.toFixed(2)} s long, but the page reports ${(+DURATION).toFixed(2)} s: its runtime doesn't apply the studio's edit. ` +
      'Update the page\'s runtime (trailerkit init), or render it as it is with --no-edit.');
  }
}

// ---------------------------------------------------------------- the voice follows the clips

/** atempo filters for a speed of 0.25-4 (one atempo takes 0.5-2): "" for 1. Pitch is kept. */
export function atempoChain(speed) {
  let s = +speed;
  if (!(s >= 0.25 - 1e-9 && s <= 4 + 1e-9)) throw new Error(`speed must be 0.25-4 (got ${speed})`);
  if (Math.abs(s - 1) < 1e-9) return '';
  const out = [];
  while (s > 2 + 1e-9) { out.push(2); s /= 2; }
  while (s < 0.5 - 1e-9) { out.push(0.5); s /= 0.5; }
  if (Math.abs(s - 1) > 1e-9) out.push(+s.toFixed(6));
  return out.map((x) => `atempo=${x}`).join(',');
}

const f6 = (x) => (+x).toFixed(6);

/**
 * The ffmpeg filter graph that plays a voice track (in page time, input `input`) through the clips:
 * each clip's range, at its speed, exactly its edited length (padded or trimmed so the voice never
 * drifts from the picture), joined in order into [label]. The input is padded with silence so a
 * clip past the end of the voice is silent rather than short. Under a media clip (footage) the
 * voice is silent for the clip's length.
 */
export function voiceClipsFilter(clips, { input = '0:a', label = 'vo', native } = {}) {
  const l = layout(clips, native);
  const end = Math.max(0, ...l.filter((c) => !isMediaClip(c)).map((c) => c.out));
  const chains = [];
  const head = `[${input}]aresample=48000,apad=whole_dur=${f6(end + 1)}`;
  const src = l.map((_, k) => `[s${k}]`);
  chains.push(l.length > 1 ? `${head},asplit=${l.length}${src.join('')}` : `${head}${src[0]}`);
  l.forEach((c, k) => {
    if (isMediaClip(c)) { chains.push(`${src[k]}atrim=end=${f6(c.len)},asetpts=PTS-STARTPTS,volume=0,apad=whole_dur=${f6(c.len)},atrim=end=${f6(c.len)},asetpts=PTS-STARTPTS[c${k}]`); return; }
    const tempo = atempoChain(c.speed);
    chains.push(`${src[k]}atrim=start=${f6(c.in)}:end=${f6(c.out)},asetpts=PTS-STARTPTS${tempo ? ',' + tempo : ''},apad=whole_dur=${f6(c.len)},atrim=end=${f6(c.len)},asetpts=PTS-STARTPTS[c${k}]`);
  });
  chains.push(l.length > 1 ? `${l.map((_, k) => `[c${k}]`).join('')}concat=n=${l.length}:v=0:a=1[${label}]` : `[c0]anull[${label}]`);
  return chains.join(';');
}

/**
 * The voice map through the clips, in edited video time: each line keeps the parts of it that
 * play (a line in a cut range is dropped; one across a cut is clipped at the clip's edge, keeping
 * the words whose middle plays), once per showing, in video order. Pieces of a line that play back
 * to back (continuing clips) are one line again.
 */
export function remapVoiceMap(map, clips, native) {
  const l = layout(clips, native);
  const out = [];
  for (const line of map.lines ?? []) {
    const words = line.words ?? [];
    const tokens = String(line.text ?? '').trim().split(/\s+/);
    const textOf = (keep) => keep.length === words.length ? line.text : tokens.length === words.length ? keep.map((i) => tokens[i]).join(' ') : keep.map((i) => words[i].w).join(' ');
    let prev = null;
    const mine = [];
    for (const c of l) {
      if (isMediaClip(c)) continue; // footage plays no voice
      const a = Math.max(line.at, c.in), b = Math.min(line.end, c.out);
      if (!(b - a > 1e-3)) continue;
      const v = (p) => +(c.start + (p - c.in) / c.speed).toFixed(3);
      const keep = words.map((w, i) => [w, i]).filter(([w]) => { const m = (w.at + w.end) / 2; return m >= c.in && m < c.out; }).map(([, i]) => i);
      if (words.length && !keep.length) continue; // a sliver of a line, no word in it
      const piece = { ...line, at: v(a), end: v(b), words: keep.map((i) => ({ ...words[i], at: v(Math.max(words[i].at, c.in)), end: v(Math.min(words[i].end, c.out)) })), keep };
      if (prev && Math.abs(prev.end - piece.at) < 2e-3 && (!keep.length || prev.keep.at(-1) < keep[0])) {
        prev.end = piece.end; prev.words.push(...piece.words); prev.keep.push(...keep);
      } else { mine.push(piece); prev = piece; }
    }
    for (const p of mine) out.push({ ...p, text: textOf(p.keep) });
  }
  const lines = out.sort((x, y) => x.at - y.at).map(({ keep, ...p }) => p);
  return { ...map, lines, duration: +editDuration(clips, native ?? map.duration).toFixed(3), pauses: lines.slice(1).map((x, i) => ({ at: lines[i].end, end: x.at })).filter((p) => p.end - p.at >= 0.15) };
}

/**
 * The drop in edited video time, for --sync: the edit's own (score.drop), else the page's drop
 * at its first showing (null when it is cut out).
 */
export function editedDrop(nativeDrop, edit, native) {
  if (edit?.score?.drop != null) return edit.score.drop;
  if (nativeDrop == null) return null;
  if (!edit?.clips?.length) return nativeDrop;
  return unwarp(nativeDrop, edit.clips, native)[0] ?? null;
}
