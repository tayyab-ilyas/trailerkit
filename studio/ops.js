// Edit operations: the words an agent (or the editor) uses to change an edit, a plain-language diff
// of two edits, and the timeline as text. Pure functions with no DOM or Node imports, so the browser
// UI, the studio server and the MCP server all load this one file.
//
// ctx is what the page told the studio about itself: { native, scenes: [{ id, at, end }], texts: [{
// key, text, scene? }], media? }. `native` is the page's own length in seconds; `media` (optional)
// maps footage files (paths relative to the page's folder) to their length in seconds.

import { layout, editDuration, clipsFromScenes, validateEdit, emptyEdit, splitAt, moveClips, removeClips, duplicateClip, trimIn, trimOut, retime, withSpeed, isMediaClip, mediaPath, MEDIA_FITS, SPEED_MIN, SPEED_MAX } from './edit.js';

export const OPS = ['trim', 'speed', 'length', 'move', 'split', 'delete', 'duplicate', 'insert', 'text', 'style', 'score', 'mute', 'replace'];
// media: the footage's own sound
export const TRACKS = ['sfx', 'music', 'voice', 'media'];

const r2 = (x) => Math.round(x * 100) / 100;
const r6 = (x) => Math.round(x * 1e6) / 1e6;
const s2 = (x) => `${r2(x).toFixed(2)} s`;
const copy = (clips) => clips.map((c) => (isMediaClip(c) ? { media: c.media, scene: null, in: c.in, out: c.out, speed: c.speed ?? 1, fit: c.fit || 'contain' } : { scene: c.scene ?? null, in: c.in, out: c.out, speed: c.speed ?? 1 }));
/** A media clip's file name without its folders ("media/demo.mp4" → "demo.mp4"). */
export const mediaName = (path) => String(path).split('/').pop();
// what a clip shows, for matching and labels: its scene, or its file
const ident = (c) => (isMediaClip(c) ? `\u0000${c.media}` : c.scene ?? '');
// "page 2–4" or "demo.mp4 2–4": the range a clip plays
const range = (c) => `${isMediaClip(c) ? mediaName(c.media) : 'page'} ${r2(c.in)}–${r2(c.out)}`;
const clone = (e) => JSON.parse(JSON.stringify(e));
const trackName = (t) => (t === 'sfx' ? 'sound effects' : t === 'media' ? 'footage\'s sound' : t);

/** The clips an edit plays: its own list, or one clip per scene of the page when it has none. */
export function baseClips(edit, ctx) {
  return edit?.clips?.length ? copy(edit.clips) : clipsFromScenes(ctx.scenes || [], ctx.native);
}

/**
 * A short name for a clip: its scene (or, for footage, its file's name), numbered when it appears
 * more than once.
 */
export function clipLabels(clips) {
  const seen = {}, total = {};
  for (const c of clips) total[ident(c)] = (total[ident(c)] || 0) + 1;
  return clips.map((c) => {
    const k = ident(c), named = isMediaClip(c) || !!c.scene;
    seen[k] = (seen[k] || 0) + 1;
    const base = isMediaClip(c) ? mediaName(c.media) : c.scene || `page ${r2(c.in)}–${r2(c.out)}`;
    return total[k] > 1 && named ? `${base}#${seen[k]}` : base;
  });
}

/**
 * The index (0-based) of the clip a reference names. A reference is a number (the clip's position,
 * counting from 1, as the timeline text shows it), a scene id ("styles" = its first clip,
 * "styles#2" = the second), or { scene, n } with n counting from 1.
 */
export function resolveClip(clips, ref) {
  const names = () => clipLabels(clips).map((l, i) => `${i + 1} ${l}`).join(', ');
  if (typeof ref === 'number') {
    if (!Number.isInteger(ref) || ref < 1 || ref > clips.length) throw new Error(`no clip ${ref}: clips are numbered 1 to ${clips.length} (${names()})`);
    return ref - 1;
  }
  let scene = null, n = 1;
  if (typeof ref === 'string') { const m = /^(.*?)(?:#(\d+))?$/.exec(ref.trim()); scene = m[1]; n = m[2] ? +m[2] : 1; }
  else if (ref && typeof ref === 'object' && typeof ref.scene === 'string') { scene = ref.scene; n = ref.n ?? 1; }
  else throw new Error(`a clip is a number (counting from 1) or a scene id, not ${JSON.stringify(ref)}`);
  if (/^\d+$/.test(scene)) return resolveClip(clips, +scene);
  let seen = 0;
  for (let i = 0; i < clips.length; i++) if (clips[i].scene === scene && ++seen === n) return i;
  // footage by its file: "demo.mp4", "media/demo.mp4", "demo.mp4#2"
  if (!seen) for (let i = 0; i < clips.length; i++) if (isMediaClip(clips[i]) && (clips[i].media === scene || mediaName(clips[i].media) === scene) && ++seen === n) return i;
  throw new Error(seen ? `scene "${scene}" has ${seen} clip${seen > 1 ? 's' : ''}, not ${n}` : `no clip of scene "${scene}" (clips: ${names()})`);
}

/**
 * How a change list names a text: its key when that is a plain id ("#cta"), else where it is ("in
 * styles"), since generated keys are CSS paths nobody should have to read.
 */
export function textLabel(ctx, key) {
  if (/^#[\w-]{1,40}$/.test(key)) return key;
  const scene = ctx.texts?.find((t) => t.key === key)?.scene;
  return scene ? `in ${scene}` : 'on screen';
}

const sceneAt = (ctx, p) => (ctx.scenes || []).find((s) => p >= s.at - 1e-9 && p < s.end - 1e-9)?.id ?? null;
const num = (v, what) => { if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${what} must be a number of seconds`); return v; };

const fileLen = (ctx, path) => { const d = ctx.media?.[path]; return Number.isFinite(+d) && +d > 0 ? +d : undefined; };
/** The clip an insert { media, in?, out?, speed?, fit? } adds: the whole file when in and out are left out. */
function mediaInsert(op, ctx) {
  const path = mediaPath(op.media), len = fileLen(ctx, path);
  // a ctx that lists the page's files (the studio's, the MCP tools') knows a file that isn't there
  if (ctx.media && typeof ctx.media === 'object' && !(path in ctx.media)) {
    const have = Object.keys(ctx.media);
    throw new Error(`${path} is not in the page's media/ folder (${have.length ? `it has ${have.join(', ')}` : 'it has no footage'}; import the file in the studio first)`);
  }
  const a = op.in == null ? 0 : num(op.in, 'in');
  if (op.out == null && len == null) throw new Error(`insert needs "out" (seconds of ${path}): its length is not known (import it in the studio, or give in and out)`);
  const b = op.out == null ? len : num(op.out, 'out');
  if (!(b > a) || a < 0) throw new Error(`insert needs 0 ≤ in < out (seconds of ${path})`);
  if (len != null && b > len + 1e-3) throw new Error(`"out" ${r2(b)} is past the end of ${path} (${r2(len)} s)`);
  if (op.fit != null && !MEDIA_FITS.includes(op.fit)) throw new Error(`"fit" is ${MEDIA_FITS.join(' or ')}`);
  return { media: path, scene: null, in: r6(a), out: r6(len != null ? Math.min(len, b) : b), speed: 1, fit: op.fit ?? 'contain' };
}

/** Apply one op to an edit (a copy). Returns { edit, summary }. Throws with a readable message. */
function applyOne(edit, op, ctx) {
  if (!op || typeof op !== 'object' || typeof op.op !== 'string') throw new Error('each op is an object like { "op": "speed", "clip": 3, "speed": 1.5 }');
  const e = clone(edit);
  const native = ctx.native;
  const clipsOp = ['trim', 'speed', 'length', 'move', 'split', 'delete', 'duplicate', 'insert'].includes(op.op);
  let clips = clipsOp ? baseClips(e, ctx) : null;
  const label = (i, list = clips) => clipLabels(list)[i];
  let summary;
  switch (op.op) {
    case 'trim': {
      const i = resolveClip(clips, op.clip), before = { ...clips[i] };
      if (op.in == null && op.out == null) throw new Error('trim needs "in" and/or "out" (page seconds; for footage, seconds of its file)');
      let c = clips[i];
      if (op.in != null) c = trimIn(c, num(op.in, 'in'));
      if (op.out != null) c = trimOut(c, num(op.out, 'out'), native, isMediaClip(c) ? fileLen(ctx, c.media) : undefined);
      clips[i] = c;
      summary = `Trimmed ${label(i)}: ${range(before)} → ${r2(c.in)}–${r2(c.out)}`;
      break;
    }
    case 'speed': {
      const i = resolveClip(clips, op.clip), s = num(op.speed, 'speed');
      if (s < SPEED_MIN || s > SPEED_MAX) throw new Error(`speed is ${SPEED_MIN} to ${SPEED_MAX}`);
      const before = clips[i];
      clips[i] = withSpeed(before, s);
      summary = `${s > (before.speed ?? 1) ? 'Sped up' : 'Slowed'} ${label(i)} to ${r2(clips[i].speed)}× (${s2((before.out - before.in) / (before.speed ?? 1))} → ${s2((before.out - before.in) / clips[i].speed)})`;
      break;
    }
    case 'length': {
      const i = resolveClip(clips, op.clip), len = num(op.seconds, 'seconds');
      const before = clips[i];
      clips[i] = retime(before, len);
      summary = `Retimed ${label(i)} to ${s2((before.out - before.in) / clips[i].speed)} (${r2(clips[i].speed)}×)`;
      break;
    }
    case 'move': {
      const i = resolveClip(clips, op.clip), name = label(i);
      let to;
      if (op.to != null) { to = num(op.to, 'to'); if (!Number.isInteger(to) || to < 1 || to > clips.length) throw new Error(`"to" is a position from 1 to ${clips.length}`); to -= 1; }
      else if (op.before != null || op.after != null) {
        const j = resolveClip(clips, op.before ?? op.after);
        if (j === i) throw new Error('a clip can\'t move next to itself');
        const jr = j > i ? j - 1 : j;
        to = op.before != null ? jr : jr + 1;
      } else throw new Error('move needs "to" (a position counting from 1), "before" or "after" (a clip)');
      clips = moveClips(clips, [i], to);
      summary = `Moved ${name} to position ${to + 1} of ${clips.length}`;
      break;
    }
    case 'split': {
      const T = num(op.at, 'at');
      const r = splitAt(clips, native, T);
      if (!r) throw new Error(`can't split at ${s2(T)}: that's on a cut or within a frame of one`);
      clips = r.clips;
      summary = `Split ${label(r.index - 1)} at ${s2(T)}`;
      break;
    }
    case 'delete': {
      const i = resolveClip(clips, op.clip), name = label(i);
      const next = removeClips(clips, [i]);
      if (!next) throw new Error('can\'t delete the last clip');
      clips = next;
      summary = `Removed ${name}`;
      break;
    }
    case 'duplicate': {
      const i = resolveClip(clips, op.clip), name = label(i);
      clips = duplicateClip(clips, i);
      summary = `Duplicated ${name}`;
      break;
    }
    case 'insert': {
      let c;
      if (op.media != null) c = mediaInsert(op, ctx);
      else if (op.scene != null && op.in == null) {
        const s = (ctx.scenes || []).find((x) => x.id === op.scene);
        if (!s) throw new Error(`the page has no scene "${op.scene}" (scenes: ${(ctx.scenes || []).map((x) => x.id).join(', ') || 'none'})`);
        c = { scene: s.id, in: s.at, out: Math.min(native, s.end), speed: 1 };
      } else {
        const a = num(op.in, 'in'), b = num(op.out, 'out');
        if (!(b > a)) throw new Error('insert needs out > in');
        if (a < 0 || b > native + 1e-6) throw new Error(`insert needs a range inside the page (0 to ${r2(native)} s)`);
        c = { scene: op.scene ?? sceneAt(ctx, a), in: r6(a), out: r6(Math.min(native, b)), speed: 1 };
      }
      if (op.speed != null) c = withSpeed(c, num(op.speed, 'speed'));
      let pos = clips.length;
      if (op.position != null) { pos = num(op.position, 'position'); if (!Number.isInteger(pos) || pos < 1 || pos > clips.length + 1) throw new Error(`"position" is 1 to ${clips.length + 1}`); pos -= 1; }
      clips.splice(pos, 0, c);
      summary = `Inserted ${label(pos)} (${range(c)}) at position ${pos + 1}`;
      break;
    }
    case 'text': {
      if (typeof op.key !== 'string' || !op.key) throw new Error('text needs "key" (from the timeline\'s text list)');
      const known = ctx.texts?.length ? ctx.texts.find((t) => t.key === op.key) : { key: op.key };
      if (!known) throw new Error(`no text "${op.key}" on the page (keys: ${ctx.texts.slice(0, 12).map((t) => t.key).join(', ')}${ctx.texts.length > 12 ? ', …' : ''})`);
      e.text = { ...(e.text || {}) };
      if (op.value == null) { delete e.text[op.key]; summary = `Restored the page's text ${textLabel(ctx, op.key)}`; }
      else { if (typeof op.value !== 'string') throw new Error('text "value" is a string (or null to restore)'); e.text[op.key] = op.value; summary = `Text ${textLabel(ctx, op.key)}: “${op.value}”`; }
      break;
    }
    case 'style': {
      if (op.name != null && typeof op.name !== 'string') throw new Error('style "name" is a style name, or null for the page\'s own');
      e.style = op.name ?? null;
      summary = op.name ? `Style: ${op.name}` : 'Style: the page\'s own';
      break;
    }
    case 'score': {
      if (op.score != null && (typeof op.score !== 'object' || Array.isArray(op.score))) throw new Error('score "score" is an object like { "preset": "low-orbit" } or { "genre": "lofi", "bpm": 90 }, or null');
      e.score = op.score ?? null;
      summary = op.score ? `Score: ${op.score.preset || [op.score.genre, op.score.bpm && `${op.score.bpm} bpm`].filter(Boolean).join(' · ') || 'changed'}` : 'Score: the page\'s own';
      break;
    }
    case 'mute': {
      if (!TRACKS.includes(op.track)) throw new Error(`mute "track" is one of ${TRACKS.join(', ')}`);
      e.mute = { ...emptyEdit().mute, ...(e.mute || {}), [op.track]: op.on !== false };
      summary = `${op.on !== false ? 'Muted' : 'Unmuted'} the ${trackName(op.track)}`;
      break;
    }
    case 'replace': {
      if (!op.edit || typeof op.edit !== 'object') throw new Error('replace needs "edit", a whole edit');
      return { edit: validateEdit(op.edit, { native, media: ctx.media }), summary: 'Replaced the whole edit' };
    }
    default:
      throw new Error(`unknown op "${op.op}" (ops: ${OPS.join(', ')})`);
  }
  if (clips) e.clips = clips;
  return { edit: validateEdit(e, { native, media: ctx.media }), summary };
}

/**
 * Apply ops in order to an edit. All or nothing: when an op fails it throws, naming the op, and the
 * edit is unchanged. Returns { edit, summaries }.
 */
export function applyOps(edit, ops, ctx) {
  if (!Array.isArray(ops) || !ops.length) throw new Error('ops is a non-empty list');
  if (!(ctx?.native > 0)) throw new Error('the page\'s length is not known yet: open it in the studio once');
  let e = validateEdit(edit || emptyEdit(), { native: ctx.native });
  const summaries = [];
  ops.forEach((op, k) => {
    try { const r = applyOne(e, op, ctx); e = r.edit; summaries.push(r.summary); }
    catch (err) { throw new Error(`op ${k + 1} (${op?.op ?? '?'}): ${err.message}`); }
  });
  return { edit: e, summaries };
}

// ---------------------------------------------------------------- the diff

const overlap = (a, b) => Math.max(0, Math.min(a.out, b.out) - Math.max(a.in, b.in));

/** Longest increasing subsequence of a list of numbers, as a set of the positions it keeps. */
function lisKeep(seq) {
  const n = seq.length, len = new Array(n).fill(1), prev = new Array(n).fill(-1);
  let best = -1;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < i; j++) if (seq[j] < seq[i] && len[j] + 1 > len[i]) { len[i] = len[j] + 1; prev[i] = j; }
    if (best < 0 || len[i] > len[best]) best = i;
  }
  const keep = new Set();
  for (let i = best; i >= 0; i = prev[i]) keep.add(i);
  return keep;
}

/**
 * What changed from edit a to edit b, in words. Returns { changes: [{ kind, summary, clip? }],
 * before, after } where before/after are the two videos' lengths in seconds. Kinds: added, removed,
 * split, moved, trimmed, speed, text, style, score, mute.
 */
export function diffEdits(a, b, ctx) {
  const A = baseClips(a || emptyEdit(), ctx), B = baseClips(b || emptyEdit(), ctx);
  const LA = clipLabels(A), LB = clipLabels(B);
  const match = new Array(B.length).fill(-1), used = new Set();
  // exact matches first, then the best overlap within the same scene
  B.forEach((c, j) => { const i = A.findIndex((x, k) => !used.has(k) && ident(x) === ident(c) && Math.abs(x.in - c.in) < 1e-6 && Math.abs(x.out - c.out) < 1e-6); if (i >= 0) { match[j] = i; used.add(i); } });
  B.forEach((c, j) => {
    if (match[j] >= 0) return;
    let best = -1, bo = 0;
    A.forEach((x, k) => { if (used.has(k) || ident(x) !== ident(c)) return; const o = overlap(x, c); if (o > bo + 1e-9) { bo = o; best = k; } });
    if (best >= 0) { match[j] = best; used.add(best); }
  });
  const changes = [];
  const order = [], orderJ = [];
  B.forEach((c, j) => { if (match[j] >= 0) { order.push(match[j]); orderJ.push(j); } });
  const keep = lisKeep(order);
  B.forEach((c, j) => {
    const i = match[j];
    if (i < 0) {
      const parent = A.findIndex((x) => ident(x) === ident(c) && overlap(x, c) > 1e-6);
      changes.push(parent >= 0 && B.some((y, k) => k !== j && match[k] === parent)
        ? { kind: 'split', clip: LB[j], summary: `Split ${LA[parent]}: ${range(c)} is now its own clip` }
        : { kind: 'added', clip: LB[j], summary: `Added ${LB[j]} (${range(c)}${(c.speed ?? 1) !== 1 ? `, ${r2(c.speed)}×` : ''}) at position ${j + 1}` });
      return;
    }
    const x = A[i];
    // a clip split in pieces that still cover it reads as the split alone, not a trim
    const pieces = B.filter((y, k) => k === j || (match[k] < 0 && ident(y) === ident(x) && overlap(x, y) > 1e-6));
    const whole = pieces.length > 1 && Math.abs(Math.min(...pieces.map((y) => y.in)) - x.in) < 1e-6 && Math.abs(Math.max(...pieces.map((y) => y.out)) - x.out) < 1e-6;
    if (!keep.has(orderJ.indexOf(j))) changes.push({ kind: 'moved', clip: LB[j], summary: `Moved ${LB[j]} from position ${i + 1} to ${j + 1}` });
    if (!whole && (Math.abs(x.in - c.in) > 1e-6 || Math.abs(x.out - c.out) > 1e-6)) changes.push({ kind: 'trimmed', clip: LB[j], summary: `Trimmed ${LB[j]}: ${range(x)} → ${r2(c.in)}–${r2(c.out)}` });
    if (Math.abs((x.speed ?? 1) - (c.speed ?? 1)) > 1e-6) changes.push({ kind: 'speed', clip: LB[j], summary: `${(c.speed ?? 1) > (x.speed ?? 1) ? 'Sped up' : 'Slowed'} ${LB[j]}: ${r2(x.speed ?? 1)}× → ${r2(c.speed ?? 1)}×` });
  });
  A.forEach((x, i) => { if (!used.has(i)) changes.push({ kind: 'removed', clip: LA[i], summary: `Removed ${LA[i]}` }); });
  const ta = a?.text || {}, tb = b?.text || {};
  const pageText = (k) => ctx.texts?.find((t) => t.key === k)?.text;
  for (const k of new Set([...Object.keys(ta), ...Object.keys(tb)])) {
    if (ta[k] === tb[k]) continue;
    const from = ta[k] ?? pageText(k), to = tb[k] ?? pageText(k);
    const tl = textLabel(ctx, k);
    changes.push({ kind: 'text', key: k, summary: to == null ? `Text ${tl}: back to the page's` : from != null ? `Text ${tl}: “${from}” → “${to}”` : `Text ${tl}: “${to}”` });
  }
  if ((a?.style ?? null) !== (b?.style ?? null)) changes.push({ kind: 'style', summary: `Style: ${a?.style || 'the page\'s own'} → ${b?.style || 'the page\'s own'}` });
  if (JSON.stringify(a?.score ?? null) !== JSON.stringify(b?.score ?? null)) {
    const name = (s) => (s ? s.preset || [s.genre, s.bpm && `${s.bpm} bpm`, s.key].filter(Boolean).join(' · ') || 'custom' : 'the page\'s own');
    changes.push({ kind: 'score', summary: `Score: ${name(a?.score)} → ${name(b?.score)}` });
  }
  for (const t of TRACKS) {
    const ma = !!a?.mute?.[t], mb = !!b?.mute?.[t];
    if (ma !== mb) changes.push({ kind: 'mute', track: t, summary: `${mb ? 'Muted' : 'Unmuted'} the ${trackName(t)}` });
  }
  return { changes, before: r6(editDuration(A, ctx.native)), after: r6(editDuration(B, ctx.native)) };
}

// ---------------------------------------------------------------- the timeline as text

/** The clips with their video and page times, numbered from 1: what an agent reads. */
export function timelineRows(edit, ctx) {
  const clips = baseClips(edit || emptyEdit(), ctx), labels = clipLabels(clips);
  return layout(clips, ctx.native).map((c, i) => ({ n: i + 1, label: labels[i], scene: c.scene ?? null, start: r6(c.start), end: r6(c.start + c.len), in: c.in, out: c.out, speed: c.speed ?? 1, ...(isMediaClip(c) ? { media: c.media, fit: c.fit || 'contain' } : {}) }));
}

/** A plain-text description of an edit for an agent: clips, length, texts, look and sound. */
export function describeTimeline(edit, ctx) {
  const e = edit || emptyEdit();
  const rows = timelineRows(e, ctx);
  const total = rows.length ? rows.at(-1).end : ctx.native;
  const L = [];
  L.push(`Video: ${s2(total)}${e.clips?.length ? ` (the page alone is ${s2(ctx.native)})` : ' (the page as it is)'}, ${rows.length} clip${rows.length === 1 ? '' : 's'}`);
  for (const r of rows) L.push(`  ${String(r.n).padStart(2)}. ${r.label.padEnd(14)} ${r2(r.start).toFixed(2).padStart(6)}–${r2(r.end).toFixed(2).padEnd(6)} video · ${r.media ? `footage ${r.media} ${r2(r.in)}–${r2(r.out)}${r.fit !== 'contain' ? ` · ${r.fit}` : ''}` : `page ${r2(r.in)}–${r2(r.out)}`}${r.speed !== 1 ? ` · ${r2(r.speed)}×` : ''}`);
  L.push(`Style: ${e.style || 'the page\'s own'} · Score: ${e.score ? (e.score.preset || [e.score.genre, e.score.bpm && `${e.score.bpm} bpm`].filter(Boolean).join(' · ')) : 'the page\'s own'}`);
  const muted = TRACKS.filter((t) => e.mute?.[t]);
  if (muted.length) L.push(`Muted: ${muted.join(', ')}`);
  if (ctx.texts?.length) {
    L.push(`Texts (${ctx.texts.length}; change one with { "op": "text", "key", "value" }):`);
    for (const t of ctx.texts.slice(0, 80)) L.push(`  ${t.key}${t.scene ? ` [${t.scene}]` : ''}: “${e.text?.[t.key] ?? t.text}”${e.text?.[t.key] != null ? ' (edited)' : ''}`);
    if (ctx.texts.length > 80) L.push(`  … ${ctx.texts.length - 80} more`);
  }
  return L.join('\n');
}
