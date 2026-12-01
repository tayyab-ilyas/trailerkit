// Reads storyboard.json (see skill/storyboard.md): checks its beats and picks the moments to snap.
import { readFileSync } from 'node:fs';

const ROLES = ['hook', 'problem', 'moment', 'proof', 'end'];
const MOODS = ['tense', 'lift', 'build', 'drive', 'resolve', 'none'];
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
  const times = [];
  let prevEnd = 0;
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
      if (words > 7) warnings.push(`${name}: caption "${c}" has ${words} words (aim for 3-6)`);
      const bad = String(c).match(BANNED);
      if (bad) warnings.push(`${name}: caption "${c}" uses "${bad[0]}" (see style.md: say what it does instead)`);
    }
    prevEnd = b.end;
    const len = b.end - b.at;
    const pts = len < 1.2 ? [b.at + len / 2] : [b.at + Math.min(0.35, len / 4), b.at + len / 2, b.end - Math.min(0.25, len / 4)];
    for (const t of pts) times.push({ t: +t.toFixed(2), label: `${+t.toFixed(2)}s · ${b.role ?? i + 1}` });
  });
  if (dur != null && Math.abs(prevEnd - dur) > 0.05) warnings.push(`beats end at ${prevEnd}s but format.duration is ${dur}s`);
  const end = beats.at(-1);
  if (end?.role === 'end' && end.end - end.at < 3.5) warnings.push(`the end card holds ${(end.end - end.at).toFixed(1)}s (aim for 3.5s or more)`);
  return { times, warnings };
}
