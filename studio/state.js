// The editor's state, one object, and a tiny event bus. Modules read `state` and `emit` what they
// changed; others `on` the topics they draw: project, edit, tracks, time, play, selection, thumbs,
// renders, requests, online, view, mixer, status, stems.
export const FPS = 30;

export const state = {
  project: null,          // GET /api/project
  edit: null,             // the edit as the UI shows it (optimistic)
  saved: { edit: null, revision: 0 },
  canUndo: false, canRedo: false, undoLabel: null, redoLabel: null, // the labels: the server's name for the step (a proposal's title)
  status: 'idle',         // idle | saving | saved | error
  loaded: null,           // { edit, tracks, native, W, H, studioShim } of the page in the preview
  native: null,           // { duration, scenes } the page's own timeline
  pageHash: null,         // the server's fingerprint of the page (its stems are cached by it)
  stemSource: null,       // where the music playing came from: 'cache' | 'page' (synthesised) | null
  sel: new Set(),         // selected clip indices
  time: 0, playing: false, rate: 1,
  loop: { on: false, in: null, out: null },
  format: '16:9',
  snapping: true,
  solo: new Set(),        // preview-only: 'sfx' | 'music' | 'voice'
  thumbs: [],             // [{ t, url }] native times
  renders: [], requests: [],
  proposals: [],          // the agent's proposals (AGENTIC.md §3), newest last
  review: null,           // the proposal under review (review.js): { id, side: 'after'|'before', … }
  online: true,
  overlays: { safe: false, thirds: false },
  pageError: null,
};

const subs = new Map();
export function on(topic, fn) { for (const t of topic.split(' ')) { if (!subs.has(t)) subs.set(t, new Set()); subs.get(t).add(fn); } return () => topic.split(' ').forEach((t) => subs.get(t)?.delete(fn)); }
export function emit(topic, payload) { for (const fn of subs.get(topic) || []) { try { fn(payload); } catch (e) { console.error(`studio: ${topic} handler`, e); } } }

// ---------------------------------------------------------------- formatting
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const pad = (n, w = 2) => String(Math.floor(n)).padStart(w, '0');
/** 00:12:07 (minutes:seconds:frames). */
export function timecode(t, fps = FPS) {
  t = Math.max(0, t || 0); const f = Math.round(t * fps), s = Math.floor(f / fps), fr = f - s * fps;
  return `${pad(s / 60)}:${pad(s % 60)}:${pad(fr)}`;
}
/** 0:12.25 */
export function clock(t, dp = 2) { t = Math.max(0, t || 0); const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(dp).padStart(dp ? dp + 3 : 2, '0')}`; }
export const secs = (t, dp = 2) => `${(+t).toFixed(dp)}s`;
export const frameOf = (t, fps = FPS) => Math.round((t || 0) * fps);
/** Parse "4.5", "4.5s", "0:04.5", "1:02:12" (m:s:frames) into seconds, or NaN. */
export function parseTime(s, fps = FPS) {
  s = String(s).trim().replace(/s$/i, '');
  if (/^-?\d*\.?\d+$/.test(s)) return +s;
  const p = s.split(':').map(Number); if (p.some((x) => !Number.isFinite(x))) return NaN;
  if (p.length === 2) return p[0] * 60 + p[1];
  if (p.length === 3) return p[0] * 60 + p[1] + p[2] / fps;
  return NaN;
}
export const ago = (t) => { const s = (Date.now() - new Date(t).getTime()) / 1000; if (!(s >= 0)) return ''; if (s < 45) return 'just now'; if (s < 3600) return `${Math.round(s / 60)} min ago`; if (s < 86400) return `${Math.round(s / 3600)} h ago`; return new Date(t).toLocaleDateString(); };

// ---------------------------------------------------------------- colours
// Roles of a storyboard beat: distinct, even in lightness, none of them the accent's orange.
export const ROLE = {
  hook: '#8b7cf6', problem: '#e0607e', moment: '#2bb3a3', proof: '#4f8ff0', end: '#d6a63c',
  name: '#c86fd6', break: '#7d8796', none: '#6b6b6b',
};
export const MOOD = { tense: '#e0607e', lift: '#4aa8e8', build: '#d9a13b', drive: '#a77bf3', air: '#3fc1b0', resolve: '#7b8cf0', none: '#6b6b6b' };
export const SFX_COLOR = { click: '#aab4c3', key: '#8d97a6', pop: '#f0c05a', marker: '#6fdcbe', whoosh: '#62b8ff', fly: '#62b8ff', fold: '#62b8ff', swell: '#b79cff', rise: '#b79cff', fall: '#b79cff', shutter: '#eef0f3', chime: '#ffd08a' };
export const roleColor = (r) => ROLE[r] || ROLE.none;
export const moodColor = (m) => MOOD[m] || MOOD.none;
export function rgba(hex, a) { const n = parseInt(hex.slice(1), 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`; }
/** Mix a colour toward the panel colour (#141414) by k (0 = colour, 1 = panel). */
export function shade(hex, k) { const n = parseInt(hex.slice(1), 16), b = 0x14; const m = (c) => Math.round(c + (b - c) * k); return `rgb(${m((n >> 16) & 255)},${m((n >> 8) & 255)},${m(n & 255)})`; }
export function lighten(hex, k) { const n = parseInt(hex.slice(1), 16); const m = (c) => Math.round(c + (255 - c) * k); return `rgb(${m((n >> 16) & 255)},${m((n >> 8) & 255)},${m(n & 255)})`; }

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const MOD = isMac ? '⌘' : 'Ctrl';
