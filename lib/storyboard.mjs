// Reads storyboard.json (see skill/storyboard.md): checks its beats and picks the moments to snap.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { WPS } from './voice.mjs';
import { installedStyles } from './packs.mjs';

const ROLES = ['hook', 'problem', 'moment', 'proof', 'end'];
const MOODS = ['tense', 'lift', 'build', 'drive', 'air', 'resolve', 'none'];
// keep in sync with skill/styles.md: video length, moment/proof beat length (s) and caption words.
// Beat ranges are a little wider than the guidance, so only clear outliers are flagged.
export const STYLES = {
  classic: { length: [20, 35], beat: [2, 7], words: 7 },
  keynote: { length: [25, 40], beat: [3, 8], words: 5 },
  pitch: { length: [30, 45], beat: [2.5, 8], words: 8 },
  hype: { length: [15, 25], beat: [0.9, 4], words: 4 },
  studio: { length: [25, 50], beat: [1.2, 5], words: 5 },
};
// keep in sync with the score genres in runtime/trailerkit.js
const GENRES = ['pop', 'cinematic', 'lofi', 'trap', 'garage'];
// keep in sync with skill/style.md
const BANNED = /\b(introducing|revolutionar\w*|seamless\w*|supercharg\w*|game[- ]chang\w*|effortless\w*|unleash\w*|elevat\w*|next[- ]level|cutting[- ]edge|ai[- ]powered)\b/i;

/** Returns { times: [{ t, label }], warnings: string[] }. Throws on unreadable files. */
export function storyboardSnaps(path) {
  let sb;
  try {
    sb = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`Can't read storyboard ${path}: ${e.message}`);
  }
  const beats = Array.isArray(sb.beats) ? sb.beats : [];
  if (!beats.length) throw new Error(`${path} has no beats`);
  const dur = sb.format?.duration;
  const warnings = [];
  const styleName = sb.style ?? 'classic';
  // a premium style from an installed pack (docs/packs.md): its own limits over the style it builds on
  const premium = STYLES[styleName] ? [] : installedStyles();
  const pk = premium.find((s) => s.name === styleName);
  const style = STYLES[styleName] ?? (pk ? { ...STYLES[pk.extends ?? 'classic'], ...(pk.limits ?? {}) } : null);
  if (!style) warnings.push(`style "${styleName}" is not one of ${[...Object.keys(STYLES), ...premium.map((s) => s.name)].join(', ')}`);
  const st = style ?? STYLES.classic;
  const genre = sb.music?.genre;
  if (genre != null && !GENRES.includes(genre) && !sb.music?.preset) warnings.push(`music.genre "${genre}" is not one of ${GENRES.join(', ')}`);
  const ref = sb.music?.ref;
  if (ref != null) {
    // a reference track the score was shaped on (trailerkit music <file>); only its structure is used
    if (typeof ref !== 'object' || typeof ref.src !== 'string' || !ref.src) warnings.push('music.ref needs "src": the path of the reference track, relative to the storyboard');
    else if (!existsSync(resolve(dirname(path), ref.src))) warnings.push(`music.ref.src "${ref.src}" was not found next to the storyboard (paths are relative to ${dirname(path)})`);
    if (ref && typeof ref === 'object' && ref.start != null && !(typeof ref.start === 'number' && ref.start >= 0)) warnings.push('music.ref.start should be a number of seconds (0 or more)');
  }
  let prevCaps = [];
  const times = [];
  let prevEnd = 0;
  // ids name a beat's scene in the page (reel.scene) and its preview files (snap/render --beat)
  const ids = new Set();
  beats.forEach((b, i) => {
    if (b.id == null) return;
    if (typeof b.id !== 'string' || !/^[A-Za-z0-9][\w.-]*$/.test(b.id)) warnings.push(`beat ${i + 1}: id "${b.id}" should be a short name of letters, digits, - or _ (it names the beat's reel.scene)`);
    else if (ids.has(b.id)) warnings.push(`beat ${i + 1}: id "${b.id}" is used by an earlier beat too (ids must be unique)`);
    else if (/^\d+$/.test(b.id)) warnings.push(`beat ${i + 1}: id "${b.id}" is a number; use a word (beats are also found by their number)`);
    ids.add(b.id);
  });
  beats.forEach((b, i) => {
    const name = `beat ${i + 1} (${b.role ?? '?'})`;
    if (typeof b.at !== 'number' || typeof b.end !== 'number' || b.end <= b.at) {
      warnings.push(`${name}: needs numeric "at" < "end"`);
      return;
    }
    if (Math.abs(b.at - prevEnd) > 0.05) warnings.push(`${name}: starts at ${b.at}s but the previous beat ends at ${prevEnd}s`);
    if (!ROLES.includes(b.role)) warnings.push(`${name}: role should be one of ${ROLES.join(', ')}`);
    if (!MOODS.includes(b.mood)) warnings.push(`${name}: mood should be one of ${MOODS.join(', ')}`);
    for (const c of [].concat(b.caption ?? [])) {
      const words = String(c).trim().split(/\s+/).length;
      if (words > st.words) warnings.push(`${name}: caption "${c}" has ${words} words (${styleName}: at most ${st.words})`);
      const bad = String(c).match(BANNED);
      if (bad) warnings.push(`${name}: caption "${c}" uses "${bad[0]}" (see style.md: say what it does instead)`);
      if (/[^.]\.$/.test(String(c).trim())) warnings.push(`${name}: caption "${c}" ends in a full stop (drop it; see style.md)`);
      if (prevCaps.includes(String(c).trim())) warnings.push(`${name}: caption "${c}" repeats the previous beat's (each beat says something new)`);
    }
    prevCaps = [].concat(b.caption ?? []).map((c) => String(c).trim());
    // the voiceover: what a beat says must fit in it with room to breathe, checked before any of it
    // is generated (generating costs the user's credits)
    const vo = [].concat(b.vo ?? []).map((v) => String(v).trim()).filter(Boolean);
    if (vo.length) {
      const words = vo.join(' ').split(/\s+/).length, len = b.end - b.at, fits = Math.floor((WPS[styleName] ?? WPS.classic) * Math.max(0, len - 0.6));
      if (words > fits) warnings.push(`${name}: vo has ${words} words, more than its ${+len.toFixed(2)}s beat holds in ${styleName} (about ${fits}): cut words or lengthen the beat`);
      const bad = vo.join(' ').match(BANNED);
      if (bad) warnings.push(`${name}: vo uses "${bad[0]}" (see style.md: say what it does instead)`);
    }
    if (['moment', 'proof'].includes(b.role) && !b.camera) warnings.push(`${name}: no "camera" note (say where the camera goes: close in on the important click, then back; see review.md)`);
    prevEnd = b.end;
    const len = b.end - b.at;
    if (['moment', 'proof'].includes(b.role) && (len < st.beat[0] - 0.05 || len > st.beat[1] + 0.05))
      warnings.push(`${name}: lasts ${+len.toFixed(2)}s (${styleName} beats run ${st.beat[0]}-${st.beat[1]}s)`);
    const pts = len < 1.2 ? [b.at + len / 2] : [b.at + Math.min(0.35, len / 4), b.at + len / 2, b.end - Math.min(0.25, len / 4)];
    for (const t of pts) times.push({ t: +t.toFixed(2), label: `${+t.toFixed(2)}s · ${typeof b.id === 'string' && b.id ? b.id : b.role ?? i + 1}` });
  });
  if (dur != null && Math.abs(prevEnd - dur) > 0.05) warnings.push(`beats end at ${prevEnd}s but format.duration is ${dur}s`);
  const total = dur ?? prevEnd;
  if (total < st.length[0] - 0.5 || total > st.length[1] + 0.5) warnings.push(`the video is ${+total.toFixed(2)}s (${styleName} videos run ${st.length[0]}-${st.length[1]}s)`);
  const end = beats.at(-1);
  if (end?.role === 'end' && end.end - end.at < 3.5) warnings.push(`the end card holds ${(end.end - end.at).toFixed(1)}s (aim for 3.5s or more)`);
  return { times, warnings };
}
