// Notes pinned on the studio's timeline (studio/AGENTIC.md §7): "the logo is late", "too long here".
// The user pins them in the studio (M, or the Notes panel); "Address notes" sends them to the agent as
// one request, and the agent answers each with a proposal that names it ("answers": "n2"). A note's
// state is read from the proposals, never stored, so the MCP server (another process) and the
// studio can't disagree: answered while a proposal for it is open, done once one is accepted (or
// the user ticks it off), open otherwise. Only the studio server writes notes.json.
import { join } from 'node:path';
import { readJsonStrict, withLock, writeJsonAtomic } from './proposals.mjs';

export const NOTES_MAX = 100;
export const NOTE_TEXT_MAX = 1000;
export const notesFile = (dir) => join(dir, '.trailerkit', 'studio', 'notes.json');
export const NOTE_ID = /^n\d+$/;
const err = (status, message) => Object.assign(new Error(message), { status });

/** Every note for the page in `dir`, in timeline order. */
export function readNotes(dir) {
  const j = readJsonStrict(notesFile(dir), null);
  const list = Array.isArray(j?.notes) ? j.notes : Array.isArray(j) ? j : [];
  return list.filter((n) => n && NOTE_ID.test(n.id)).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}
const save = (dir, notes, next) => writeJsonAtomic(notesFile(dir), { notes, next });
const nextOf = (dir, list) => { const n = readJsonStrict(notesFile(dir), null)?.next; return Math.max(Number.isInteger(n) ? n : 1, list.reduce((m, x) => Math.max(m, +x.id.slice(1) + 1), 1)); };

const cleanText = (t) => {
  if (typeof t !== 'string' || !t.trim()) throw err(400, 'a note needs its text: what should change here?');
  const s = t.trim().replace(/\s+\n/g, '\n');
  if (s.length > NOTE_TEXT_MAX) throw err(400, `a note is at most ${NOTE_TEXT_MAX} characters`);
  return s;
};
const cleanAt = (at) => { if (!(Number.isFinite(+at) && +at >= 0 && +at < 36000)) throw err(400, 'at is a time in seconds on the video'); return +(+at).toFixed(3); };

/** Pins a note: { at (video seconds), text, pageAt?, scene? } → the note. */
export function addNote(dir, { at, text, pageAt = null, scene = null }) {
  const note = { at: cleanAt(at), text: cleanText(text), pageAt: pageAt == null ? null : cleanAt(pageAt), scene: typeof scene === 'string' && scene ? scene.slice(0, 80) : null };
  return withLock(notesFile(dir), () => {
    const list = readNotes(dir);
    if (list.length >= NOTES_MAX) throw err(400, `${NOTES_MAX} notes is the most a timeline holds: tick some off or delete them`);
    const n = nextOf(dir, list), now = new Date().toISOString();
    const item = { id: `n${n}`, ...note, done: false, created: now, updated: now };
    list.push(item);
    save(dir, list, n + 1);
    return item;
  });
}

/** Changes a note's text, time or done → the note, or null when there is none. */
export function patchNote(dir, id, patch) {
  return withLock(notesFile(dir), () => {
    const list = readNotes(dir), n = list.find((x) => x.id === id);
    if (!n) return null;
    if (patch.text !== undefined) n.text = cleanText(patch.text);
    if (patch.at !== undefined) { n.at = cleanAt(patch.at); n.pageAt = patch.pageAt == null ? null : cleanAt(patch.pageAt); }
    if (patch.done !== undefined) { if (typeof patch.done !== 'boolean') throw err(400, 'done is true or false'); n.done = patch.done; }
    n.updated = new Date().toISOString();
    save(dir, list, nextOf(dir, list));
    return n;
  });
}

/** Deletes a note → it, or null. */
export function removeNote(dir, id) {
  return withLock(notesFile(dir), () => {
    const list = readNotes(dir), i = list.findIndex((x) => x.id === id);
    if (i < 0) return null;
    const [n] = list.splice(i, 1);
    save(dir, list, nextOf(dir, [...list, n]));
    return n;
  });
}

/** A note with what the proposals say of it: { ...note, state: open|answered|done, proposals: [ids] }. */
export function noteState(n, proposals) {
  const mine = proposals.filter((p) => p.answers === n.id && p.state !== 'superseded');
  const state = n.done || mine.some((p) => p.state === 'accepted') ? 'done' : mine.some((p) => p.state === 'open') ? 'answered' : 'open';
  return { ...n, state, proposals: mine.map((p) => p.id) };
}
export const notesWithState = (dir, proposals) => readNotes(dir).map((n) => noteState(n, proposals));
