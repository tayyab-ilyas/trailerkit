// Proposals: edits an agent (or the user, "save as a variant") suggests for the studio's timeline,
// kept next to the page in .trailerkit/studio/proposals.json until the user accepts or rejects
// them (studio/AGENTIC.md §3). The MCP server writes them with or without a studio running, and
// the studio's server reads, decides and watches them, so every change to the file is atomic (a
// temp file and a rename) and made under a lock file, never a read-modify-write that could lose
// the other process's write.
//
// Also here: what the page told the studio about itself (native.json) as the ops' ctx, the current
// edit with the studio revision it is at, building a proposal from ops or a whole edit, and working
// out what accepting one does (studio/ops.js does the edit maths).
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { emptyEdit, validateEdit } from './edit.mjs';
import { applyOps, diffEdits } from '../studio/ops.js';
import { mediaLensOf } from './media.mjs';
import { NOTE_ID, readNotes } from './notes.mjs';

export const PROPOSAL_STATES = ['open', 'accepted', 'rejected'];
export const PROPOSALS_MAX = 200; // decided ones beyond this are dropped, oldest first
const LOCK_WAIT = 15000, LOCK_STALE = 10000;

const stateDir = (dir) => join(dir, '.trailerkit', 'studio');
export const proposalsFile = (dir) => join(stateDir(dir), 'proposals.json');
export const nativeFile = (dir) => join(stateDir(dir), 'native.json');
const requestsFile = (dir) => join(stateDir(dir), 'requests.json');

const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; } };
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/**
 * A JSON file that must not be mistaken for an empty one: missing → fallback, but a file that is
 * there and can't be read or parsed (on Windows, for a moment while another process renames over
 * it) is read again, and after that an error, never the fallback, so a writer can't wipe it.
 */
export const readJsonStrict = (file, fallback) => {
  for (let i = 0; ; i++) {
    if (!existsSync(file)) return fallback;
    try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) {
      if (i >= 20) throw err(503, `can't read ${file}: ${e.message}`);
      sleepSync(10 + i * 5);
    }
  }
};
const err = (status, message, extra) => Object.assign(new Error(message), { status, ...(extra ? { extra } : {}) });

/** Writes JSON through a temp file and a rename (retried while Windows holds the target open). */
export function writeJsonAtomic(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const body = JSON.stringify(data, null, 2) + '\n';
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, body);
  for (let i = 0; ; i++) {
    try { renameSync(tmp, file); return; } catch (e) {
      if (i < 8 && (e.code === 'EPERM' || e.code === 'EACCES' || e.code === 'EBUSY')) { sleepSync(15 * (i + 1)); continue; }
      try { writeFileSync(file, body); } finally { try { unlinkSync(tmp); } catch { /* gone */ } }
      return;
    }
  }
}

/** Runs fn while holding <file>.lock (a file made with O_EXCL; a lock older than 10 s is stale). */
export function withLock(file, fn) {
  mkdirSync(dirname(file), { recursive: true });
  const lock = `${file}.lock`, until = Date.now() + LOCK_WAIT;
  let fd = null;
  for (;;) {
    try { fd = openSync(lock, 'wx'); break; } catch (e) {
      // on Windows a lock file another process is deleting can't be created for a moment (EPERM): busy, not an error
      if (e.code === 'EPERM' || e.code === 'EACCES') { if (Date.now() > until) throw e; sleepSync(5); continue; }
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE) { unlinkSync(lock); continue; } } catch { continue; }
      // a lock is only taken over when it is stale (its holder died); a busy one is waited for
      if (Date.now() > until) throw err(503, `${file} is busy (locked by another trailerkit process): try again`);
      sleepSync(10);
    }
  }
  try { return fn(); } finally {
    try { closeSync(fd); } catch { /* closed */ }
    try { unlinkSync(lock); } catch { /* gone */ }
  }
}

// ---------------------------------------------------------------- the file

/** Every proposal for the page in `dir` (the page's folder), oldest first. */
export function readProposals(dir) {
  const j = readJsonStrict(proposalsFile(dir), null);
  const list = Array.isArray(j) ? j : Array.isArray(j?.proposals) ? j.proposals : [];
  return list.filter((p) => p && typeof p.id === 'string');
}

const counters = (dir) => { const n = readJsonStrict(proposalsFile(dir), null)?.next; return { p: Number.isInteger(n?.p) ? n.p : 1, g: Number.isInteger(n?.g) ? n.g : 1 }; };
const save = (dir, proposals) => writeJsonAtomic(proposalsFile(dir), { proposals, next: counters(dir) });
const nextNum = (list, re) => list.reduce((m, x) => Math.max(m, +(re.exec(x ?? '')?.[1] ?? 0)), 0) + 1;

/** Keeps the open ones and the newest decided ones. */
function prune(list) {
  const over = list.length - PROPOSALS_MAX;
  if (over <= 0) return list;
  const drop = new Set(list.filter((p) => p.state !== 'open').slice(0, over).map((p) => p.id));
  return list.filter((p) => !drop.has(p.id));
}

/**
 * Stores proposals made together → the stored ones. Each gets an id p<n>, state "open" and its
 * created time; two or more made together are variants and share a group g<n>. A proposal made
 * for a request is listed in that request's `proposals`.
 */
export function addProposals(dir, list) {
  if (!Array.isArray(list) || !list.length) throw new Error('addProposals needs a non-empty list');
  const file = proposalsFile(dir);
  const stored = withLock(file, () => {
    const all = readProposals(dir), seq = counters(dir);
    // ids are never used twice, even after a proposal is deleted
    let n = Math.max(seq.p, nextNum(all.map((p) => p.id), /^p(\d+)$/));
    const g = Math.max(seq.g, nextNum(all.map((p) => p.group), /^g(\d+)$/));
    const group = list.length > 1 ? `g${g}` : null;
    const now = new Date().toISOString();
    const made = list.map((p) => ({ ...p, id: `p${n++}`, group: p.group ?? group, state: 'open', created: now, decided: null, accepted: null }));
    writeJsonAtomic(file, { proposals: prune([...all, ...made]), next: { p: n, g: group ? g + 1 : g } });
    return made;
  });
  const reqs = [...new Set(stored.map((p) => p.request).filter(Boolean))];
  for (const r of reqs) linkProposals(dir, r, stored.filter((p) => p.request === r).map((p) => p.id));
  return stored;
}

/** Merges `patch` into a proposal → the updated proposal, or null when there is none. */
export function setProposal(dir, id, patch) {
  const file = proposalsFile(dir);
  return withLock(file, () => {
    const all = readProposals(dir);
    const p = all.find((x) => x.id === id);
    if (!p) return null;
    Object.assign(p, patch);
    save(dir, all);
    return p;
  });
}

/**
 * Withdraws open proposals (the agent replaced them with better ones, or took them back): their
 * state becomes "superseded", and the studio stops showing them. Proposals already accepted or
 * rejected are left as they are. Unknown ids throw 400 before anything changes. → { withdrawn, kept }
 * where kept lists the ids that were no longer open.
 */
export function withdrawProposals(dir, ids, { reason = null, by = null } = {}) {
  if (!Array.isArray(ids) || !ids.length || ids.some((x) => typeof x !== 'string')) throw err(400, 'ids is a list of proposal ids, e.g. ["p1", "p2"]');
  const file = proposalsFile(dir);
  return withLock(file, () => {
    const all = readProposals(dir);
    const missing = ids.filter((id) => !all.some((p) => p.id === id));
    if (missing.length) throw err(400, `no proposal ${missing.join(', ')} (there are ${all.map((p) => p.id).join(', ') || 'none'})`);
    const now = new Date().toISOString(), withdrawn = [], kept = [];
    for (const id of new Set(ids)) {
      const p = all.find((x) => x.id === id);
      if (p.state !== 'open') { kept.push(id); continue; }
      Object.assign(p, { state: 'superseded', decided: now, reason: reason ?? (by ? `replaced by ${by}` : 'withdrawn by its author') });
      withdrawn.push(p);
    }
    if (withdrawn.length) save(dir, all);
    return { withdrawn, kept };
  });
}

/** Takes a proposal out of the file → the removed one, or null. */
export function removeProposal(dir, id) {
  const file = proposalsFile(dir);
  return withLock(file, () => {
    const all = readProposals(dir);
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) return null;
    const [p] = all.splice(i, 1);
    save(dir, all);
    return p;
  });
}

/** Adds proposal ids to a request's `proposals` (requests.json, shared with lib/studio.mjs) → the request, or null. */
export function linkProposals(dir, id, ids) {
  const file = requestsFile(dir);
  if (!existsSync(file)) return null;
  return withLock(file, () => {
    const list = readJsonStrict(file, []);
    const r = Array.isArray(list) ? list.find((x) => x.id === id) : null;
    if (!r) return null;
    r.proposals = [...new Set([...(r.proposals ?? []), ...ids])];
    r.updated = new Date().toISOString();
    writeJsonAtomic(file, list);
    return r;
  });
}

// ---------------------------------------------------------------- what the ops work on

/** native.json: { duration, scenes, texts?, style?, score? }, or null before the studio opened the page. */
export function readNative(dir) {
  const n = readJson(nativeFile(dir), null);
  return n?.duration > 0 ? n : null;
}

/** The ops' ctx from native.json: { native, scenes, texts }, and with `media` (mediaLensOf: the
 * lengths of the page's footage files) the media clips' too. */
export const ctxOf = (native, media) => ({ native: native?.duration ?? 0, scenes: native?.scenes ?? [], texts: native?.texts ?? [], ...(media ? { media } : {}) });
/** ctxOf for a page folder: native.json and the files in its media/. */
export const ctxFor = (dir, native = readNative(dir)) => ctxOf(native, mediaLensOf(dir));

/** A short fingerprint of an edit (normalised), to tell whether the timeline moved on. */
export const editHash = (edit) => createHash('sha1').update(JSON.stringify(validateEdit(edit ?? emptyEdit()))).digest('hex').slice(0, 12);

/**
 * The edit as it is now, for a page folder: edit.json (or the empty edit), and the studio's
 * revision when its history (history.json) is at this same edit, else null.
 */
export function readCurrent(dir) {
  const f = join(dir, 'edit.json');
  let edit = emptyEdit();
  if (existsSync(f)) {
    let raw;
    try { raw = JSON.parse(readFileSync(f, 'utf8')); } catch (e) { throw new Error(`${f} is not valid JSON (${e.message}); fix it or undo in the studio first`); }
    try { edit = validateEdit(raw); } catch (e) { throw new Error(`${f}: ${e.message}`); }
  }
  const hist = readJson(join(stateDir(dir), 'history.json'), null);
  const same = hist?.edit && editHash(hist.edit) === editHash(edit);
  return { edit, revision: same && Number.isInteger(hist.revision) ? hist.revision : null, hash: editHash(edit) };
}

// ---------------------------------------------------------------- making one

const cleanText = (s, what, max) => {
  if (s == null) return null;
  if (typeof s !== 'string') throw err(400, `${what} must be text`);
  const t = s.trim();
  if (t.length > max) throw err(400, `${what} is longer than ${max} characters`);
  return t || null;
};

/**
 * One proposal (without id) from `ops` (applied to the base edit) or a whole `edit`, with what it
 * changes in words. `base` is { edit, revision, hash } (readCurrent, or the studio's own).
 * Throws (status 400) with the op that failed, or when it changes nothing.
 */
export function buildProposal({ base, ctx, title, note, ops, edit, author, request, answers }) {
  const t = cleanText(title, 'title', 120);
  if (answers != null && !(typeof answers === 'string' && NOTE_ID.test(answers))) throw err(400, 'answers is the id of the note this proposal answers, e.g. "n2"');
  if (!t) throw err(400, 'a proposal needs a title: a few words the user reads ("Tighter hook")');
  if (!(ctx?.native > 0)) throw err(400, 'the studio doesn\'t know the page yet: open it in trailerkit studio once (trailerkit studio <page>), then try again');
  const baseEdit = validateEdit(base?.edit ?? emptyEdit(), { native: ctx.native, media: ctx.media });
  let next, steps = null, list = null;
  if (ops != null && edit != null) throw err(400, 'pass ops or a whole edit, not both');
  if (ops != null) {
    if (!Array.isArray(ops) || !ops.length) throw err(400, 'ops is a non-empty list of operations');
    try { ({ edit: next, summaries: steps } = applyOps(baseEdit, ops, ctx)); } catch (e) { throw err(400, e.message); }
    list = JSON.parse(JSON.stringify(ops));
  } else if (edit != null) {
    try { next = validateEdit(edit, { native: ctx.native, media: ctx.media }); } catch (e) { throw err(400, e.message); }
  } else throw err(400, `"${t}" has no ops (or edit): what should it change?`);
  const d = diffEdits(baseEdit, next, ctx);
  if (!d.changes.length) throw err(400, `"${t}" changes nothing on the timeline as it is now`);
  return {
    title: t, note: cleanText(note, 'note', 2000), author: cleanText(author, 'author', 60) ?? 'agent', request: cleanText(request, 'request', 40), answers: answers ?? null,
    base: base?.revision ?? null, baseHash: editHash(baseEdit),
    ops: list, steps, edit: next, changes: d.changes, before: d.before, after: d.after,
  };
}

/**
 * Builds and stores a proposal, or a group of variants → the stored list. Everything is checked
 * before anything is stored: one bad variant stores none. Body: { title, note?, ops? | edit?,
 * variants?: [{ title, note?, ops | edit }], author?, request? }.
 */
export function propose(dir, body, { base = readCurrent(dir), ctx = ctxFor(dir) } = {}) {
  const { variants } = body;
  let list;
  if (variants != null) {
    if (!Array.isArray(variants) || variants.length < 2 || variants.length > 6) throw err(400, 'variants is a list of 2 to 6 alternatives, each { title, note?, ops }');
    if (body.ops != null || body.edit != null) throw err(400, 'with variants, each variant has its own ops: leave the top-level ops out');
    const titles = new Set();
    list = variants.map((v, i) => {
      try {
        const p = buildProposal({ base, ctx, ...v, author: body.author, request: body.request, answers: v?.answers ?? body.answers });
        if (titles.has(p.title.toLowerCase())) throw err(400, `two variants are called "${p.title}"`);
        titles.add(p.title.toLowerCase());
        return body.title ? { ...p, groupTitle: cleanText(body.title, 'title', 120) } : p;
      } catch (e) { throw err(e.status ?? 400, `variant ${i + 1}${v?.title ? ` "${v.title}"` : ''}: ${e.message}`); }
    });
  } else list = [buildProposal({ base, ctx, ...body })];
  // answers: the notes they answer must be on the timeline
  const answered = [...new Set(list.map((p) => p.answers).filter(Boolean))];
  if (answered.length) {
    const notes = new Set(readNotes(dir).map((n) => n.id));
    const missing = answered.filter((id) => !notes.has(id));
    if (missing.length) throw err(400, `answers: no note ${missing.join(', ')} on the timeline (there are ${[...notes].join(', ') || 'none'})`);
  }
  // replaces: earlier proposals these take the place of (the agent's first drafts); checked first
  const replaces = body.replaces == null ? [] : body.replaces;
  if (!Array.isArray(replaces) || replaces.some((x) => typeof x !== 'string')) throw err(400, 'replaces is a list of proposal ids, e.g. ["p1", "p2"]');
  if (replaces.length) {
    const known = new Set(readProposals(dir).map((p) => p.id));
    const missing = replaces.filter((id) => !known.has(id));
    if (missing.length) throw err(400, `replaces: no proposal ${missing.join(', ')}`);
  }
  const made = addProposals(dir, replaces.length ? list.map((p) => ({ ...p, replaces })) : list);
  if (replaces.length) withdrawProposals(dir, replaces, { by: made.map((p) => p.id).join(', ') });
  return made;
}

// ---------------------------------------------------------------- accepting one

/**
 * What accepting `p` does to the edit as it is now ({ edit, revision, ctx }), with `indexes` the
 * ops to take (0-based) or null for all → { edit, rebased }. When the timeline is still the one it
 * was made on, its edit (or the base plus the chosen ops); when it moved on, its ops re-applied to
 * the current edit. Throws 409 when they no longer apply (or it has no ops), 400 for bad indexes.
 */
export function acceptedEdit(p, { edit, revision, ctx, indexes = null }) {
  if (p.state !== 'open') throw err(409, `${p.id} is already ${p.state}`, { proposal: p });
  let ops = p.ops;
  if (indexes != null) {
    if (!p.ops?.length) throw err(400, `${p.id} has no ops to choose from: accept it whole`);
    if (!Array.isArray(indexes) || !indexes.length || indexes.some((i) => !Number.isInteger(i) || i < 0 || i >= p.ops.length) || new Set(indexes).size !== indexes.length) {
      throw err(400, `ops must be a list of op indexes from 0 to ${p.ops.length - 1}`);
    }
    ops = [...indexes].sort((a, b) => a - b).map((i) => p.ops[i]);
  }
  const unmoved = (p.base != null && p.base === revision) || (p.baseHash != null && p.baseHash === editHash(edit));
  if (unmoved && indexes == null) return { edit: validateEdit(p.edit, { native: ctx.native || undefined, media: ctx.media }), rebased: false };
  if (!ops?.length) throw err(409, 'the timeline changed since this was proposed, and the proposal is a whole edit with no ops to apply again: ask for it again on the timeline as it is now', { proposal: p });
  try { return { edit: applyOps(edit, ops, ctx).edit, rebased: !unmoved }; } catch (e) {
    if (unmoved) throw err(400, `those ops don't apply on their own: ${e.message}`);
    throw err(409, `the timeline changed since this was proposed: ${e.message}`, { proposal: p });
  }
}
