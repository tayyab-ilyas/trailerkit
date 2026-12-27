// The studio's edit: a non-destructive layer over a video page, kept in edit.json next to it.
//
// The page stays the source: its own timeline (the "native" timeline) is never rewritten. The edit
// says which ranges of it play, in what order and at what speed (clips), which texts change, and
// which style and score to use. The runtime applies it in the browser (window.TRAILERKIT_EDIT), the
// renderer injects it, and the studio writes it. The time maths here is mirrored in
// runtime/trailerkit.js (warp/unwarp); keep the two the same. See studio/CONTRACT.md.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const EDIT_VERSION = 1;
export const SPEED_MIN = 0.25, SPEED_MAX = 4, CLIP_MIN = 1 / 30;

/** edit.json next to a page (trailerkit/video.html → trailerkit/edit.json). */
export const editPath = (pagePath) => join(dirname(pagePath), 'edit.json');

/** The empty edit: the page as it is. */
export const emptyEdit = () => ({ version: EDIT_VERSION, clips: [], text: {}, style: null, score: null, mute: { sfx: false, music: false, voice: false } });

/**
 * Check an edit and return it normalised (defaults filled in, numbers rounded to the microsecond).
 * `native` is the page's own duration in seconds, when known: clips must lie inside it.
 * Throws an Error that says what is wrong.
 */
export function validateEdit(e, { native, media } = {}) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) throw new Error('edit: expected an object');
  if (e.version != null && e.version !== EDIT_VERSION) throw new Error(`edit: version ${e.version} is not supported (this trailerkit reads version ${EDIT_VERSION})`);
  const out = emptyEdit();
  const r6 = (x) => Math.round(x * 1e6) / 1e6;
  if (e.clips != null) {
    if (!Array.isArray(e.clips)) throw new Error('edit: clips must be a list');
    out.clips = e.clips.map((c, i) => {
      const at = `edit: clip ${i + 1}`;
      if (!c || typeof c !== 'object') throw new Error(`${at} must be an object`);
      if (c.media != null) return mediaClip(c, at, media);
      const inn = +c.in, outT = +c.out, speed = c.speed == null ? 1 : +c.speed;
      if (!Number.isFinite(inn) || !Number.isFinite(outT)) throw new Error(`${at} needs numbers "in" and "out" (page seconds)`);
      if (inn < 0) throw new Error(`${at}: "in" ${inn} is before 0`);
      if (native != null && outT > native + 1e-6) throw new Error(`${at}: "out" ${outT} is past the page's end (${native} s)`);
      if (!(outT - inn >= CLIP_MIN - 1e-9)) throw new Error(`${at}: "out" must be at least one frame after "in" (got ${inn} → ${outT})`);
      if (!(speed >= SPEED_MIN && speed <= SPEED_MAX)) throw new Error(`${at}: speed must be ${SPEED_MIN}–${SPEED_MAX} (got ${c.speed})`);
      if (c.scene != null && (typeof c.scene !== 'string' || !c.scene)) throw new Error(`${at}: "scene" must be the scene id it came from, or null`);
      return { scene: c.scene ?? null, in: r6(inn), out: r6(outT), speed: r6(speed) };
    });
  }
  if (e.text != null) {
    if (typeof e.text !== 'object' || Array.isArray(e.text)) throw new Error('edit: text must be an object of { key: "new text" }');
    for (const [k, v] of Object.entries(e.text)) {
      if (typeof v !== 'string') throw new Error(`edit: text "${k}" must be a string`);
      if (v.length > 2000) throw new Error(`edit: text "${k}" is longer than 2000 characters`);
      out.text[k] = v;
    }
  }
  if (e.style != null) {
    if (typeof e.style !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(e.style)) throw new Error(`edit: style "${e.style}" is not a style name`);
    out.style = e.style;
  }
  if (e.score != null) {
    if (typeof e.score !== 'object' || Array.isArray(e.score)) throw new Error('edit: score must be an object ({ "preset": "low-orbit" } or score fields)');
    const s = {};
    if (e.score.preset != null) { if (typeof e.score.preset !== 'string') throw new Error('edit: score.preset must be a preset name'); s.preset = e.score.preset; }
    for (const k of ['genre', 'key', 'scale']) if (e.score[k] != null) s[k] = String(e.score[k]);
    if (e.score.bpm != null) { const b = +e.score.bpm; if (!(b >= 60 && b <= 180)) throw new Error(`edit: score.bpm must be 60–180 (got ${e.score.bpm})`); s.bpm = b; }
    // the drop, in seconds of the edited video
    if (e.score.drop != null) { const d = +e.score.drop; if (!(d >= 0)) throw new Error(`edit: score.drop must be a time in seconds (got ${e.score.drop})`); s.drop = r6(d); }
    out.score = Object.keys(s).length ? s : null;
  }
  if (e.mute != null) {
    if (typeof e.mute !== 'object') throw new Error('edit: mute must be { sfx, music, voice }');
    for (const k of ['sfx', 'music', 'voice']) out.mute[k] = !!e.mute[k];
    // the footage's own sound: written only when muted, so an edit without footage stays as it was
    if (e.mute.media) out.mute.media = true;
  }
  return out;
}

// ---------------------------------------------------------------- footage (media clips)
// A clip with "media" plays a video file instead of a range of the page: { media, in, out, speed,
// scene: null, fit } where in/out are seconds of the file. The file lives inside the page's folder.

/** The video files a media clip can play. */
export const MEDIA_EXT = ['mp4', 'webm', 'mov'];
export const MEDIA_FITS = ['contain', 'cover'];
/** True for a clip that plays a video file (footage), not the page. */
export const isMediaClip = (c) => c != null && c.media != null;

/**
 * A media clip's file as a path relative to the page's folder ("media/demo.mp4"): forward slashes,
 * no "..", no absolute or drive path, no URL, one of MEDIA_EXT. Throws an Error that says why not.
 */
export function mediaPath(p) {
  if (typeof p !== 'string' || !p.trim()) throw new Error('"media" must be the video file\'s path, relative to the page\'s folder (e.g. "media/demo.mp4")');
  const s = p.trim().replace(/\\/g, '/');
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith('/') || s.startsWith('//')) throw new Error(`"media" ${JSON.stringify(p)} must be a relative path inside the page's folder, not an absolute path or a URL`);
  if (/[\0?#]/.test(s) || s.length > 400) throw new Error(`"media" ${JSON.stringify(p)} is not a file path`);
  const parts = s.split('/').filter((x) => x && x !== '.');
  if (!parts.length) throw new Error('"media" needs a file name');
  if (parts.some((x) => x === '..')) throw new Error(`"media" ${JSON.stringify(p)} must stay inside the page's folder (no "..")`);
  const ext = (/\.([^./]+)$/.exec(parts.at(-1)) || [])[1]?.toLowerCase();
  if (!MEDIA_EXT.includes(ext)) throw new Error(`"media" ${JSON.stringify(p)} must be a video file (${MEDIA_EXT.map((x) => '.' + x).join(', ')})`);
  return parts.join('/');
}

/**
 * A media clip checked and normalised: { media, scene: null, in, out, speed, fit }. `media` (when
 * known) maps a file to its length in seconds, so out can be checked against it.
 */
function mediaClip(c, at, media) {
  let path;
  try { path = mediaPath(c.media); } catch (e) { throw new Error(`${at}: ${e.message}`); }
  const inn = +c.in, outT = +c.out, speed = c.speed == null ? 1 : +c.speed, fit = c.fit ?? 'contain';
  const r6 = (x) => Math.round(x * 1e6) / 1e6;
  if (!Number.isFinite(inn) || !Number.isFinite(outT)) throw new Error(`${at} needs numbers "in" and "out" (seconds of ${path})`);
  if (inn < 0) throw new Error(`${at}: "in" ${inn} is before the start of ${path}`);
  const dur = media && typeof media === 'object' ? media[path] : undefined;
  if (dur != null && Number.isFinite(+dur) && outT > +dur + 1e-3) throw new Error(`${at}: "out" ${outT} is past the end of ${path} (${+(+dur).toFixed(3)} s)`);
  if (!(outT - inn >= CLIP_MIN - 1e-9)) throw new Error(`${at}: "out" must be at least one frame after "in" (got ${inn} → ${outT})`);
  if (!(speed >= SPEED_MIN && speed <= SPEED_MAX)) throw new Error(`${at}: speed must be ${SPEED_MIN}–${SPEED_MAX} (got ${c.speed})`);
  if (c.scene != null) throw new Error(`${at}: a media clip has no scene ("scene" must be null)`);
  if (!MEDIA_FITS.includes(fit)) throw new Error(`${at}: "fit" must be ${MEDIA_FITS.join(' or ')} (got ${JSON.stringify(c.fit)})`);
  return { media: path, scene: null, in: r6(inn), out: r6(outT), speed: r6(speed), fit };
}

/** True when the edit changes nothing (no clips, texts, style, score or mutes). */
export function isEmptyEdit(e) {
  return !e || ((!e.clips || !e.clips.length) && !Object.keys(e.text || {}).length && !e.style && !e.score && !(e.mute && (e.mute.sfx || e.mute.music || e.mute.voice || e.mute.media)));
}

/** The clips with their start in the edited video: [{ ...clip, start, len }]. Empty clips → the whole page. */
export function layout(clips, native) {
  const list = clips && clips.length ? clips : [{ scene: null, in: 0, out: native, speed: 1 }];
  let start = 0;
  return list.map((c) => { const len = (c.out - c.in) / (c.speed || 1); const o = { ...c, speed: c.speed || 1, start, len }; start += len; return o; });
}

/** Length of the edited video in seconds. */
export function editDuration(clips, native) {
  const l = layout(clips, native); const last = l[l.length - 1];
  return last ? last.start + last.len : native;
}

/**
 * The page time the page holds while media clip k (of a layout) plays: where the page clip before
 * it ends, else where the next page clip starts, else 0. The page stays still under the footage.
 */
export function holdTime(l, k) {
  for (let j = k - 1; j >= 0; j--) if (!isMediaClip(l[j])) return l[j].out;
  for (let j = k + 1; j < l.length; j++) if (!isMediaClip(l[j])) return l[j].in;
  return 0;
}

/**
 * Video time → page time. Past the end, the last clip's out; before 0, the first clip's in.
 * A time exactly on a boundary belongs to the clip that starts there. During a media clip the page
 * holds (holdTime): the page time where the previous page clip ends.
 */
export function warp(T, clips, native) {
  const l = layout(clips, native);
  const at = (k, p) => (isMediaClip(l[k]) ? holdTime(l, k) : p);
  if (T <= 0) return at(0, l[0].in);
  for (let k = 0; k < l.length; k++) {
    const c = l[k];
    if (T < c.start + c.len || k === l.length - 1) return at(k, Math.min(c.out, c.in + (T - c.start) * c.speed));
  }
  return at(l.length - 1, l[l.length - 1].out);
}

/**
 * The media clip playing at video time T: { k, media, t (seconds of the file), fit, speed }, or
 * null when the page plays there. Same boundaries as warp: past the end, the last clip's.
 */
export function mediaAt(T, clips, native) {
  const l = layout(clips, native);
  let k = 0;
  while (k + 1 < l.length && T >= l[k + 1].start) k++;
  const c = l[k];
  if (!isMediaClip(c)) return null;
  return { k, media: c.media, t: Math.min(c.out, Math.max(c.in, c.in + (T - c.start) * c.speed)), fit: c.fit || 'contain', speed: c.speed };
}

/**
 * Page time → every video time that shows it (a range used twice shows twice; a cut range, never).
 * Ranges are half-open [in, out), except that the page's very end maps to the last page clip's end.
 * Media clips show no page time.
 */
export function unwarp(p, clips, native) {
  const l = layout(clips, native), last = l.filter((c) => !isMediaClip(c)).at(-1), out = [];
  for (const c of l) {
    if (isMediaClip(c)) continue;
    const inside = p >= c.in - 1e-9 && p < c.out - 1e-9;
    const atEnd = c === last && Math.abs(p - c.out) <= 1e-9 && c.out >= native - 1e-9;
    if (inside || atEnd) out.push(c.start + (p - c.in) / c.speed);
  }
  return out;
}

/**
 * The video times of the cuts between clips (every clip boundary after 0 and before the end), but
 * where the next clip continues the previous one (the same page or file, speed, and in = out).
 */
export function clipCuts(clips, native) {
  const l = layout(clips, native);
  return l.slice(1).map((c) => c.start).filter((t, i) => { const prev = l[i], next = l[i + 1]; return !(Math.abs(prev.out - next.in) < 1e-9 && prev.speed === next.speed && (prev.media ?? null) === (next.media ?? null)); });
}

/** Clips that play the page as it is, one per scene: the studio's starting point. */
export function clipsFromScenes(scenes, native) {
  const s = [...(scenes || [])].sort((a, b) => a.at - b.at);
  if (!s.length) return [{ scene: null, in: 0, out: native, speed: 1 }];
  const out = [];
  if (s[0].at > 1e-6) out.push({ scene: null, in: 0, out: s[0].at, speed: 1 });
  s.forEach((x, i) => { const end = Math.min(native, i + 1 < s.length ? Math.max(x.end, s[i + 1].at) : Math.max(x.end, native)); out.push({ scene: x.id, in: x.at, out: end, speed: 1 }); if (i + 1 < s.length && x.end < s[i + 1].at - 1e-6) out.at(-1).out = s[i + 1].at; });
  return out;
}

/** Read edit.json next to a page: the normalised edit, or null when there is none. */
export function loadEdit(pagePath, { native } = {}) {
  const p = editPath(pagePath);
  if (!existsSync(p)) return null;
  let raw;
  try { raw = JSON.parse(readFileSync(p, 'utf8')); } catch (e) { throw new Error(`${p}: not valid JSON (${e.message})`); }
  try { return validateEdit(raw, { native }); } catch (e) { throw new Error(`${p}: ${e.message}`); }
}

/** Write edit.json next to a page (validated first). Returns its path. */
export function saveEdit(pagePath, edit, { native } = {}) {
  const e = validateEdit(edit, { native }), p = editPath(pagePath);
  writeFileSync(p, JSON.stringify(e, null, 2) + '\n');
  return p;
}
