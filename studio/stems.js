// The stems' cache keys (CONTRACT.md §4, /api/stems). The page synthesises its music and effects in
// the browser, which takes seconds; the server keeps what it made under a key of everything the sound
// depends on, so an unchanged page plays at once and a changed one never plays the old sound.
import { layout } from './edit.js';

export const STEM_KINDS = ['music', 'sfx'];

/** The clips as the video they play: neighbours that continue each other merged, none = the whole page. */
export function canonClips(clips, native) {
  const out = [];
  if (!(native > 0) && !(clips && clips.length)) return out;
  for (const c of layout(clips || [], native)) {
    const p = out[out.length - 1];
    // footage: [file, in, out, speed] (the page's own clips stay [in, out, speed], so their keys are as they were)
    if (c.media != null) {
      if (p && p.length === 4 && p[0] === c.media && Math.abs(p[2] - c.in) < 1e-7 && Math.abs(p[3] - c.speed) < 1e-7) p[2] = c.out;
      else out.push([c.media, c.in, c.out, c.speed]);
      continue;
    }
    if (p && p.length === 3 && Math.abs(p[1] - c.in) < 1e-7 && Math.abs(p[2] - c.speed) < 1e-7) p[1] = c.out;
    else out.push([c.in, c.out, c.speed]);
  }
  return out;
}

/**
 * The parts of an edit a stem's sound depends on: the video the clips play, the style (its genre and
 * its effects' timbre), the score (music only) and the stem's mute. Texts reach the sound only through
 * the page's own timing, which the key takes from the loaded page.
 */
export function stemEdit(edit, kind, native) {
  const e = edit || {};
  const o = { clips: canonClips(e.clips, native), style: e.style ?? null, mute: !!e.mute?.[kind] };
  if (kind === 'music') o.score = e.score ?? null;
  return o;
}

/** A cheap signature of what a stem is made for: the page and the edit (no hashing, to compare). */
export const stemSig = (edit, kind, pageHash, native) => JSON.stringify([kind, pageHash ?? null, stemEdit(edit, kind, native)]);

/**
 * The cache key of a stem of the page in the preview: a hash of the page (its files, as the server
 * fingerprints them), the runtime's version, the edit it was loaded with, the score the server resolved
 * for it, and the timing the page reports (its duration, and the score or the effects as placed), so
 * nothing that changes the sound can reuse an old stem. The frame size is not in it: a page whose
 * timing depends on its shape changes that timing, and so the key; otherwise 9:16 sounds as 16:9.
 */
export function stemKey({ kind, pageHash, runtime, native, edit, score, tracks }) {
  const t = tracks || {};
  return hashHex(JSON.stringify({
    v: 1, kind, page: pageHash ?? null, runtime: runtime ?? null,
    edit: stemEdit(edit, kind, native), injected: kind === 'music' ? score ?? null : null,
    duration: t.duration ?? null, timeline: kind === 'music' ? t.score ?? null : (t.sfx || []).map((s) => [s.at, s.type, s.dur ?? null]),
  }));
}

/** SHA-1 of a string as hex (Web Crypto), or a 128-bit FNV-style hash where it is not available. */
export async function hashHex(str) {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    try {
      const d = await subtle.digest('SHA-1', new TextEncoder().encode(str));
      return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch { /* not a secure context: the fallback */ }
  }
  return fallbackHash(str);
}
export function fallbackHash(str) {
  let out = '';
  for (const seed of [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b]) {
    let h = seed >>> 0;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; h ^= h >>> 13; }
    out += (h >>> 0).toString(16).padStart(8, '0');
  }
  return out;
}

/** base64 → the bytes, as an ArrayBuffer. */
export function b64ToBytes(b64) { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; }
