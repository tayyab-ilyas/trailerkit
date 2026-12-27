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
export function validateEdit(e, { native } = {}) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) throw new Error('edit: expected an object');
  if (e.version != null && e.version !== EDIT_VERSION) throw new Error(`edit: version ${e.version} is not supported (this trailerkit reads version ${EDIT_VERSION})`);
  const out = emptyEdit();
  const r6 = (x) => Math.round(x * 1e6) / 1e6;
  if (e.clips != null) {
    if (!Array.isArray(e.clips)) throw new Error('edit: clips must be a list');
    out.clips = e.clips.map((c, i) => {
      const at = `edit: clip ${i + 1}`;
      if (!c || typeof c !== 'object') throw new Error(`${at} must be an object`);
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
  }
  return out;
}

/** True when the edit changes nothing (no clips, texts, style, score or mutes). */
export function isEmptyEdit(e) {
  return !e || ((!e.clips || !e.clips.length) && !Object.keys(e.text || {}).length && !e.style && !e.score && !(e.mute && (e.mute.sfx || e.mute.music || e.mute.voice)));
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
 * Video time → page time. Past the end, the last clip's out; before 0, the first clip's in.
 * A time exactly on a boundary belongs to the clip that starts there.
 */
export function warp(T, clips, native) {
  const l = layout(clips, native);
  if (T <= 0) return l[0].in;
  for (let k = 0; k < l.length; k++) {
    const c = l[k];
    if (T < c.start + c.len || k === l.length - 1) return Math.min(c.out, c.in + (T - c.start) * c.speed);
  }
  return l[l.length - 1].out;
}

/**
 * Page time → every video time that shows it (a range used twice shows twice; a cut range, never).
 * Ranges are half-open [in, out), except that the page's very end maps to the last clip's end.
 */
export function unwarp(p, clips, native) {
  const l = layout(clips, native), last = l[l.length - 1], out = [];
  for (const c of l) {
    const inside = p >= c.in - 1e-9 && p < c.out - 1e-9;
    const atEnd = c === last && Math.abs(p - c.out) <= 1e-9 && c.out >= native - 1e-9;
    if (inside || atEnd) out.push(c.start + (p - c.in) / c.speed);
  }
  return out;
}

/** The video times of the cuts between clips (every clip boundary after 0 and before the end). */
export function clipCuts(clips, native) {
  const l = layout(clips, native);
  return l.slice(1).map((c) => c.start).filter((t, i) => { const prev = l[i]; return !(Math.abs(prev.out - l[i + 1].in) < 1e-9 && prev.speed === l[i + 1].speed); });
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
