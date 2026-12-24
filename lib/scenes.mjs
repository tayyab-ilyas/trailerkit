// One scene at a time: the beats of a video (storyboard.json, and the page's reel.scene blocks),
// finding the one the user means, and the moments that preview it (snap --beat, render --beat).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const TOL = 0.02; // seconds: a page scene and its storyboard beat agree within this
const list = (v) => [].concat(v ?? []).map((x) => String(x).trim()).filter(Boolean);
const f2 = (x) => (+x).toFixed(2);

/** A beat's id as a file-name-safe word: its `id`, else its number. */
const safeId = (id, n) => (typeof id === 'string' && /^[A-Za-z0-9][\w.-]*$/.test(id) ? id : String(n));

/** The storyboard's beats, numbered from 1: [{ n, id, at, end, role, caption, vo, shows, camera, hasId }]. */
export function storyboardBeats(path) {
  let sb;
  try { sb = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new Error(`Can't read storyboard ${path}: ${e.message}`); }
  const beats = Array.isArray(sb.beats) ? sb.beats : [];
  if (!beats.length) throw new Error(`${path} has no beats`);
  return beats.map((b, i) => ({
    n: i + 1, id: safeId(b.id, i + 1), hasId: typeof b.id === 'string' && !!b.id, at: b.at, end: b.end, role: b.role ?? null,
    caption: list(b.caption), vo: list(b.vo), shows: b.shows ?? null, camera: b.camera ?? null,
  }));
}

/** storyboard.json next to a page, or null. */
export function storyboardNextTo(pagePath) {
  const f = join(dirname(resolve(pagePath)), 'storyboard.json');
  return existsSync(f) ? f : null;
}

/**
 * The beats as the page renders them: the storyboard's, with the times of the page's matching
 * scenes (by id, else by start time), and the page's scenes the storyboard doesn't have.
 * `notes` say where the two disagree.
 */
export function mergeBeats(sbBeats, scenes = []) {
  const notes = [];
  if (!sbBeats) {
    return { beats: scenes.map((s, i) => ({ n: i + 1, id: s.id, at: s.at, end: s.end, role: null, caption: [], vo: [], shows: null, scene: true })), notes };
  }
  const used = new Set();
  const beats = sbBeats.map((b) => {
    let s = scenes.find((x) => !used.has(x) && x.id === b.id);
    if (!s && !b.hasId) s = scenes.find((x) => !used.has(x) && Math.abs(x.at - b.at) <= TOL);
    if (!s) {
      if (scenes.length) notes.push(`beat ${b.n} "${b.id}" has no reel.scene('${b.id}', …) block in the page`);
      return { ...b, scene: false };
    }
    used.add(s);
    if (s.id !== b.id) notes.push(`beat ${b.n} has no id in the storyboard; the page calls it "${s.id}" (add "id": "${s.id}" to the beat)`);
    if (Math.abs(s.at - b.at) > TOL || Math.abs(s.end - b.end) > TOL)
      notes.push(`scene "${s.id}" runs ${f2(s.at)}–${f2(s.end)} s in the page, but the storyboard has ${f2(b.at)}–${f2(b.end)} s`);
    return { ...b, id: s.id, at: s.at, end: s.end, scene: true };
  });
  for (const s of scenes) if (!used.has(s)) {
    notes.push(`the page's scene "${s.id}" (${f2(s.at)}–${f2(s.end)} s) is not in the storyboard`);
    beats.push({ n: beats.length + 1, id: s.id, at: s.at, end: s.end, role: null, caption: [], vo: [], shows: null, scene: true });
  }
  return { beats, notes };
}

const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const label = (b) => `${b.n} ${b.id} (${f2(b.at)}–${f2(b.end)} s${b.role ? `, ${b.role}` : ''})`;

/**
 * The beat `query` names: its id, its number ("3"), its role if only one beat has it, or words
 * from its id, caption, vo or shows that only one beat has. Throws, listing the beats, otherwise.
 */
export function findBeat(beats, query) {
  const q = norm(query);
  if (!q) throw new Error('Name a beat: its id, its number, or words from its caption or line.');
  const all = () => `Beats: ${beats.map(label).join('; ')}.`;
  const one = (hits, how) => {
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) throw new Error(`"${query}" matches ${hits.length} beats by ${how}: ${hits.map(label).join('; ')}. Use the id or the number.`);
    return null;
  };
  const byId = beats.filter((b) => norm(b.id) === q);
  if (byId.length) return byId[0];
  if (/^\d+$/.test(q)) {
    const b = beats.find((x) => x.n === Number(q));
    if (b) return b;
    throw new Error(`There is no beat ${q} (the video has ${beats.length}). ${all()}`);
  }
  const hit = one(beats.filter((b) => norm(b.role) === q), 'role')
    ?? one(beats.filter((b) => [b.id, ...b.caption, ...b.vo, b.shows].some((x) => norm(x).includes(q))), 'their words');
  if (hit) return hit;
  throw new Error(`No beat matches "${query}". ${all()}`);
}

/**
 * Stills that preview one beat: just after it starts, a quarter in, the middle, three quarters and
 * just before it ends (a beat under a second: start, middle and end).
 */
export function beatShots(b, duration = Infinity) {
  const len = b.end - b.at, e = Math.min(0.1, len / 8);
  const pts = len < 0.3 ? [['middle', b.at + len / 2]]
    : len < 1 ? [['start', b.at + e], ['middle', b.at + len / 2], ['end', b.end - e]]
    : [['start', b.at + e], ['1/4', b.at + len / 4], ['middle', b.at + len / 2], ['3/4', b.at + (3 * len) / 4], ['end', b.end - e]];
  return pts.map(([name, t]) => {
    const s = +Math.min(Math.max(0, duration - 0.01), t).toFixed(2);
    return { t: s, label: `${s}s · ${b.id} ${name}` };
  });
}

/** The page's scenes (reel.scene), read from a loaded page; [] for a page without any. */
export const pageScenes = (page) => page.evaluate(() => window.trailerkit?.scenes?.() ?? []).catch(() => []);

/**
 * The beats of a loaded page (its scenes, merged with the storyboard: `storyboard`, else the
 * storyboard.json next to the page). Returns { beats, notes, storyboard }.
 */
export async function loadedBeats(page, pagePath, storyboard) {
  const sbPath = storyboard ? resolve(storyboard) : storyboardNextTo(pagePath);
  if (storyboard && !existsSync(sbPath)) throw new Error(`Storyboard not found: ${sbPath}`);
  const scenes = await pageScenes(page);
  if (!scenes.length && !sbPath) throw new Error(`${pagePath} has no reel.scene blocks and there is no storyboard.json next to it (pass --storyboard), so its beats are unknown`);
  return { ...mergeBeats(sbPath ? storyboardBeats(sbPath) : null, scenes), storyboard: sbPath };
}

/** The beats as a table for people: number, id, times, role, captions and lines. */
export function describeBeats(beats, notes = []) {
  const has = beats.some((b) => b.scene);
  const w = Math.max(2, ...beats.map((b) => b.id.length));
  const out = beats.map((b) => {
    const head = `${String(b.n).padStart(2)}  ${b.id.padEnd(w)}  ${f2(b.at).padStart(6)}–${f2(b.end).padEnd(6)} ${(b.role ?? '').padEnd(8)}`;
    const extra = [b.caption.length ? `caption: ${b.caption.join(' / ')}` : null, b.vo.length ? `vo: ${b.vo.join(' ')}` : null].filter(Boolean);
    const mark = has && !b.scene ? '  (no scene block)' : '';
    return [head + mark, ...extra.map((x) => `${' '.repeat(w + 6)}${x}`)].join('\n');
  });
  if (notes.length) out.push('', ...notes.map((n) => `note: ${n}`));
  return out.join('\n');
}
