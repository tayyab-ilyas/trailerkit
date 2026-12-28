// The review (AGENTIC.md §5): the coding agent proposes changes to the timeline, and you review them
// on the timeline, change by change, before you accept or reject them.
//
// - Suggestions: the open proposals, as cards above the Ask box (variants of one idea share a card,
//   with tabs). Review / Accept / Reject on each.
// - Review mode: the timeline's toolbar becomes the review bar; the timeline and the preview show the
//   proposal's edit (After) or the current one (Before), and B switches between them at once. Changed
//   clips are outlined with tags; clips it removes are ghosts in Before and a red seam in After. The
//   inspector lists the changes (a checkbox per op: take only some) and the texts it rewrites.
//   Editing is paused; Esc leaves, Enter accepts, ↑ ↓ walk the changes, 1–9 pick a variant.
// - After a decision: a toast with Undo. A 409 says the timeline changed and offers to review the
//   proposal against the current edit, re-diffed here.
//
// What accepting would save is worked out here exactly as the server does (studio/ops.js): the
// proposal's edit when the timeline is still the one it was made on, else its ops re-applied to the
// current edit, or, with some ops unticked, only those. app.js draws it (shownEdit, mark, gaps).
import { state as S, on, emit, ago, clamp, timecode } from './state.js';
import { notes as notesNow } from './notes.js';
import { api } from './api.js';
import { applyOps, diffEdits, baseClips, clipLabels, resolveClip } from './ops.js';
import { layout } from './edit.js';
import { icon } from './icons.js';
import { h, toast, announce, popoverOpen, closePopover } from './ui.js';

let H = null;                       // hooks from app.js
const hidden = new Set();           // rejected, waiting out their Undo
const pendingReject = new Map();    // id → timer
const variantOf = new Map();        // group → the id of the tab shown on its card
const known = new Set();            // ids seen, so only a new proposal toasts
let loaded = false, failed = false, collapsed = localStorage.getItem('tk-studio-sugg') === 'closed', busy = false;
let suggEl, cardsEl, countEl, headBtn, panelEl, barEl, sideEl, badgeEl;

const r1 = (x) => (Math.round(x * 10) / 10).toFixed(1);
const r2 = (x) => Math.round(x * 100) / 100;
const near = (a, b) => Math.abs(a - b) < 1e-6;
const overlap = (a, b) => Math.max(0, Math.min(a.out, b.out) - Math.max(a.in, b.in));
const byId = (id) => S.proposals.find((p) => p.id === id);
const isOpen = (p) => p && p.state === 'open' && !hidden.has(p.id);
const groupOf = (p) => (p.group ? S.proposals.filter((x) => x.group === p.group) : [p]);
const letter = (i) => String.fromCharCode(65 + i);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const lenDelta = (a, b) => { const d = b - a; return Math.abs(d) < 0.05 ? null : `${d > 0 ? '+' : '−'}${r1(Math.abs(d))} s`; };
const quote = (s, n = 90) => { s = String(s ?? '').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };
const GLYPH = { added: '+', split: '+', removed: '−', text: 'T' };
const OP_KIND = { trim: 'trimmed', speed: 'speed', length: 'speed', move: 'moved', split: 'split', delete: 'removed', duplicate: 'added', insert: 'added', text: 'text', style: 'style', score: 'score', mute: 'mute', replace: 'moved' };

// ---------------------------------------------------------------- what accepting would save
/**
 * The candidate edit for proposal p against the current edit: { after, diff, summaries, error, stale,
 * reapplied, usable }. `picks` (a Set of op indexes) takes only some of its ops. `rebased`: shown against the
 * current edit after a 409; its ops that still apply (`usable`) are taken, and a whole edit is taken as it is.
 */
function candidate(p, { picks = null, rebased = false } = {}) {
  const c = H.ctx(), cur = H.current(), rev = H.revision();
  const ops = p.ops?.length ? p.ops : null;
  const stale = p.base != null && p.base !== rev;
  let after = p.edit, summaries = null, error = null, reapplied = false, usable = null;
  if (ops && rebased) {
    // the steps that still apply to the timeline as it is now, in order (each on the ones before it)
    usable = new Set(); let acc = cur;
    ops.forEach((op, i) => { try { acc = applyOps(acc, [op], c).edit; usable.add(i); } catch { /* it no longer applies */ } });
    if (!picks) picks = usable;
  }
  if (ops) {
    try { summaries = applyOps(cur, ops, c).summaries; } catch { summaries = null; }
    const take = picks ? ops.filter((_, i) => picks.has(i)) : ops;
    if (!take.length) after = cur;
    else if (picks || p.base !== rev || rebased) {
      try { after = applyOps(cur, take, c).edit; reapplied = p.base !== rev; }
      catch (e) { if (picks) { error = e.message.replace(/^op \d+ /, ''); after = cur; } else after = p.edit; }
    }
  }
  let diff;
  try { diff = diffEdits(cur, after, c); } catch { diff = { changes: p.changes || [], before: p.before ?? 0, after: p.after ?? 0 }; }
  return { after, diff, summaries, error, stale, reapplied, usable };
}
/** A text change in words: the page's text and the new one, never the element's path. */
function textSummary(key, cur, after) {
  const page = H.ctx().texts?.find((t) => t.key === key)?.text ?? '';
  const from = cur?.text?.[key] ?? page, to = after?.text?.[key] ?? page;
  return to === page && cur?.text?.[key] != null ? `Text back to the page's: “${quote(page, 40)}”` : `Text: “${quote(from, 30)}” → “${quote(to, 30)}”`;
}
const prettyChanges = (changes, cur, after) => changes.map((c) => (c.kind === 'text' && c.key ? { ...c, summary: textSummary(c.key, cur, after) } : c));
// the cards show each proposal against the current edit (cached by revision)
const cardCache = new Map();
function cardView(p) {
  const key = `${H.revision()}|${p.id}|${p.state}|${S.native?.duration}`;
  const hit = cardCache.get(p.id); if (hit?.key === key) return hit.v;
  let v; try { v = p.base === H.revision() && p.changes ? { diff: { changes: p.changes, before: p.before, after: p.after } } : candidate(p); } catch { v = { diff: { changes: p.changes || [], before: p.before ?? 0, after: p.after ?? 0 } }; }
  v = { ...v, diff: { ...v.diff, changes: prettyChanges(v.diff.changes, H.current(), v.after || p.edit) } };
  cardCache.set(p.id, { key, v }); return v;
}

/** What a clip is of, as ops.js tells clips apart: its scene, or its footage file. */
const ident = (c) => (c?.media ? `\u0000${c.media}` : c?.scene ?? '');
/** Clips of B matched to clips of A, as diffEdits matches them (exact, then the best overlap in the same scene or file). */
function matchClips(A, B) {
  const match = new Array(B.length).fill(-1), used = new Set();
  B.forEach((c, j) => { const i = A.findIndex((x, k) => !used.has(k) && ident(x) === ident(c) && near(x.in, c.in) && near(x.out, c.out)); if (i >= 0) { match[j] = i; used.add(i); } });
  B.forEach((c, j) => {
    if (match[j] >= 0) return;
    let best = -1, bo = 0;
    A.forEach((x, k) => { if (used.has(k) || ident(x) !== ident(c)) return; const o = overlap(x, c); if (o > bo + 1e-9) { bo = o; best = k; } });
    if (best >= 0) { match[j] = best; used.add(best); }
  });
  return match;
}

/** Work out the review from the proposal and the current edit: the edit to show, the marks, the rows. */
function compute() {
  const r = S.review; if (!r) return;
  const p = byId(r.id); if (!p) return;
  const c = H.ctx(), cur = H.current();
  const ops = p.ops?.length ? p.ops : null;
  if (!ops) r.picks = null;
  const k = candidate(p, { picks: r.picks, rebased: r.rebased });
  Object.assign(r, { after: k.after, diff: k.diff, summaries: k.summaries, error: k.error, stale: k.stale, reapplied: k.reapplied, ops, usable: k.usable });
  if (k.usable && !r.picks && k.usable.size < ops.length) r.picks = new Set(k.usable);
  const A = baseClips(cur, c), B = baseClips(k.after, c), LA = clipLabels(A), LB = clipLabels(B), match = matchClips(A, B);
  const layA = layout(A, c.native), layB = layout(B, c.native);
  const after = new Map(), before = new Map();
  const add = (map, i, tag, sum) => { if (i == null || i < 0) return null; let m = map.get(i); if (!m) map.set(i, (m = { tags: [], sums: [] })); if (tag && !m.tags.some((t) => t.label === tag.label)) m.tags.push(tag); if (sum && !m.sums.includes(sum)) m.sums.push(sum); return m; };
  const removed = [];
  for (const ch of k.diff.changes) {
    if (ch.kind === 'removed') { const i = LA.indexOf(ch.clip); const m = add(before, i, { kind: 'removed', label: 'removed' }, ch.summary); if (m) m.ghost = true; removed.push(i); continue; }
    if (['added', 'split', 'moved', 'trimmed', 'speed'].includes(ch.kind)) {
      const j = LB.indexOf(ch.clip); if (j < 0) continue;
      const label = ch.kind === 'added' ? 'new' : ch.kind === 'speed' ? `${r2(B[j].speed ?? 1)}×` : ch.kind;
      add(after, j, { kind: ch.kind, label }, ch.summary);
      if (ch.kind === 'split') { const pa = A.findIndex((x) => ident(x) === ident(B[j]) && overlap(x, B[j]) > 1e-6); add(before, pa, { kind: 'split', label: 'split' }, ch.summary); }
      else if (ch.kind !== 'added') add(before, match[j], { kind: ch.kind, label: ch.kind === 'speed' ? `→ ${r2(B[j].speed ?? 1)}×` : ch.kind }, ch.summary);
    }
    if (ch.kind === 'text') {
      const sc = c.texts?.find((t) => t.key === ch.key)?.scene;
      if (sc) { B.forEach((x, j) => !x.media && x.scene === sc && add(after, j, { kind: 'text', label: 'text' }, ch.summary)); A.forEach((x, i) => !x.media && x.scene === sc && add(before, i, { kind: 'text', label: 'text' }, ch.summary)); }
    }
  }
  // where a removed clip was, in After: after the last clip before it that is kept
  const endB = (j) => layB[j].start + layB[j].len;
  const gapT = (i) => { for (let q = i - 1; q >= 0; q--) { const j = match.indexOf(q); if (j >= 0) return endB(j); } return 0; };
  const gaps = [];
  for (const i of removed) { if (i < 0) continue; const T = gapT(i), g = gaps.find((x) => near(x.T, T)); if (g) g.label += `, ${LA[i]}`; else gaps.push({ T, label: LA[i], i }); }
  r.marks = { after, before }; r.gaps = gaps;
  r.geo = { A, B, LA, LB, match, layA, layB, gapT };
  // the rows of the change list: one per op (with a checkbox) when it has ops, else one per change
  const sceneClip = (lay, list, sc) => (sc ? list.findIndex((x) => !x.media && x.scene === sc) : -1);
  if (ops) {
    r.rows = ops.map((op, i) => {
      let clipA = -1, clipB = -1, at = null;
      try {
        if (op.clip != null) { clipA = resolveClip(A, op.clip); clipB = match.indexOf(clipA); }
        else if (op.op === 'insert') clipB = clamp((op.position ?? B.length) - 1, 0, B.length - 1);
        else if (op.op === 'text') { const sc = c.texts?.find((t) => t.key === op.key)?.scene; clipA = sceneClip(layA, A, sc); clipB = sceneClip(layB, B, sc); }
        else if (op.op === 'split') at = op.at;
      } catch { /* a reference that no longer resolves: no place to jump to */ }
      const summary = op.op === 'text' && op.key ? textSummary(op.key, cur, { text: { ...(cur.text || {}), [op.key]: op.value ?? undefined } }) : p.steps?.[i] || k.summaries?.[i] || describeOp(op);
      return { i, kind: OP_KIND[op.op] || 'moved', summary, clipA, clipB, at, gone: op.op === 'delete', dead: !!k.usable && !k.usable.has(i) };
    });
  } else {
    r.rows = k.diff.changes.map((ch) => {
      let clipA = -1, clipB = -1;
      if (ch.kind === 'removed') clipA = LA.indexOf(ch.clip);
      else if (ch.clip) { clipB = LB.indexOf(ch.clip); clipA = clipB >= 0 ? match[clipB] : -1; }
      else if (ch.kind === 'text') { const sc = c.texts?.find((t) => t.key === ch.key)?.scene; clipA = sceneClip(layA, A, sc); clipB = sceneClip(layB, B, sc); }
      return { kind: ch.kind, summary: ch.kind === 'text' && ch.key ? textSummary(ch.key, cur, k.after) : ch.summary, clipA, clipB, gone: ch.kind === 'removed' };
    });
  }
  // the texts it rewrites, word for word
  const ta = cur.text || {}, tb = k.after.text || {}, page = (key) => c.texts?.find((t) => t.key === key);
  r.texts = [...new Set([...Object.keys(ta), ...Object.keys(tb)])].filter((key) => ta[key] !== tb[key])
    .map((key) => ({ key, scene: page(key)?.scene ?? null, from: ta[key] ?? page(key)?.text ?? '', to: tb[key] ?? page(key)?.text ?? '' }));
  if (r.focus != null && r.focus >= r.rows.length) r.focus = null;
}
function describeOp(op) {
  const what = op.clip != null ? ` ${typeof op.clip === 'object' ? op.clip.scene : op.clip}` : op.key ? ` ${op.key}` : '';
  return `${op.op[0].toUpperCase()}${op.op.slice(1)}${what}`;
}

// ---------------------------------------------------------------- queries for app.js and the timeline
export const reviewing = () => !!S.review;
/** The edit the timeline and the preview show: the proposal's (After) or the current one (Before). */
export function shownEdit() { const r = S.review; return r && r.side === 'after' && r.after ? r.after : H.current(); }
/** The edit accepting would save (or null outside a review). */
export const afterEdit = () => S.review?.after || null;
/** How the timeline marks clip i of the side on screen: { tags, ghost, focus, tip, tipSub } or null. */
export function mark(i) {
  const r = S.review; if (!r?.marks) return null;
  const m = (r.side === 'after' ? r.marks.after : r.marks.before).get(i); if (!m) return null;
  const row = r.focus != null ? r.rows[r.focus] : null, fi = row ? (r.side === 'after' ? row.clipB : row.clipA) : -2;
  return { tags: m.tags, ghost: !!m.ghost && r.side === 'before', focus: fi === i, tip: m.sums[0] || null, tipSub: m.sums.slice(1).join(' · ') || null };
}
export const gaps = () => (S.review?.side === 'after' ? S.review.gaps || [] : []);

// ---------------------------------------------------------------- entering, leaving, switching
/** Review proposal `id`. Keeps the side shown when switching between variants. */
export function open(id, { side } = {}) {
  const p = byId(id); if (!isOpen(p)) return false;
  const was = S.review;
  if (p.group) variantOf.set(p.group, p.id);
  S.review = { id: p.id, side: side || was?.side || 'after', picks: null, rebased: false, conflict: null, focus: null, entered: was?.entered || performance.now() };
  if (!was) { H.pause?.(); H.select?.(new Set()); document.body.classList.add('reviewing'); barEl.classList.remove('out'); }
  // the review's keys (B, Enter, Esc, arrows) must not go to a text box that kept the focus, like the Ask box after sending
  const ae = document.activeElement;
  if (ae && (ae.tagName === 'TEXTAREA' || (ae.tagName === 'INPUT' && ae.type !== 'checkbox') || ae.isContentEditable)) ae.blur();
  compute();
  emit('review'); draw();
  announce(`Reviewing ${p.title}. ${countOf(S.review)}. B switches before and after, Enter accepts, Escape leaves.`);
  newToast?.(); newToast = null;
  return true;
}
/** Leave the review: the timeline is the current edit again, editable. */
export function close({ quiet = false } = {}) {
  if (!S.review) return;
  S.review = null; busy = false;
  document.body.classList.remove('reviewing');
  emit('review'); draw();
  if (!quiet) announce('Review closed');
  H.focusTimeline?.();
}
export function setSide(side) {
  const r = S.review; if (!r || r.side === side) return;
  r.side = side; emit('review'); drawBar(); drawSide(); drawPanelSide();
  announce(side === 'after' ? 'After: the proposal' : 'Before: the current edit');
}
export const toggle = () => S.review && setSide(S.review.side === 'after' ? 'before' : 'after');
function setPicks(picks) {
  const r = S.review; if (!r?.ops) return;
  if (r.usable) picks = new Set([...picks].filter((i) => r.usable.has(i)));
  r.picks = picks.size === r.ops.length ? null : picks;
  compute(); emit('review'); draw();
}
/** Walk the change list (d = ±1): the playhead goes to the change, on the side shown. */
function step(d) {
  const r = S.review; if (!r?.rows?.length) return;
  r.focus = r.focus == null ? (d > 0 ? 0 : r.rows.length - 1) : clamp(r.focus + d, 0, r.rows.length - 1);
  goTo(r.focus);
}
function goTo(k) {
  const r = S.review, row = r?.rows?.[k]; if (!row) return;
  r.focus = k;
  const g = r.geo, side = r.side;
  let T = null, len = 0;
  if (row.at != null) T = row.at;
  else if (side === 'after') {
    if (row.clipB >= 0 && g.layB[row.clipB]) { T = g.layB[row.clipB].start; len = g.layB[row.clipB].len; }
    else if (row.clipA >= 0) T = g.gapT(row.clipA);
  } else if (row.clipA >= 0 && g.layA[row.clipA]) { T = g.layA[row.clipA].start; len = g.layA[row.clipA].len; }
  if (T != null) { H.seek(T + Math.min(1.5, len * 0.45)); H.reveal(T); }
  H.redrawTimeline?.(); drawPanel(); announce(row.summary);
}

// ---------------------------------------------------------------- deciding
export async function accept() {
  const r = S.review; if (!r || busy) return;
  const p = byId(r.id); if (!p) return;
  if (r.error || (r.picks && !r.picks.size)) { announce('Tick at least one change that can be taken on its own'); return; }
  busy = true; drawBar(); drawPanel();
  const partial = r.picks && r.ops && r.picks.size < r.ops.length;
  // a whole edit (no ops) shown against the current one after a 409: the server can't apply it again, so it is saved as an edit here
  if (r.rebased && !r.ops) { busy = false; await fallback(p, r.after, `${plural(r.rows.length, 'change')} · ${r1(r.diff.before)} s → ${r1(r.diff.after)} s`); return; }
  const body = partial ? { ops: [...r.picks].sort((a, b) => a - b) } : {};
  const stat = `${countOf(r)} · ${r1(r.diff.before)} s → ${r1(r.diff.after)} s`;
  try {
    const res = await api.accept(p.id, body);
    decided(p, 'accepted', res?.proposal);
    H.adopt?.(res);
    close({ quiet: true });
    decidedToast(`Accepted “${p.title}”`, { kind: 'success', detail: stat + (res?.proposal?.rebased ? ' · on the current edit' : ''), action: () => H.undo(), actionLabel: res?.undoLabel ? `Undo ${quote(res.undoLabel, 28)}` : 'Undo', timeout: 7000 });
    announce(`Accepted ${p.title}`);
  } catch (err) {
    busy = false;
    if (err.status === 409) {
      if (err.body?.proposal) upsert(err.body.proposal, { quiet: true });
      if (S.review?.id === p.id) { S.review.conflict = { message: err.message }; draw(); announce('The timeline changed since this was proposed'); }
    } else { toast(`Not accepted: ${err.message}`, { kind: 'error' }); draw(); }
  }
}
/** A whole edit reviewed against the current one: saved as a normal edit (undoable), and the proposal goes. */
async function fallback(p, edit, stat) {
  close({ quiet: true });
  if (!H.saveEdit(edit)) return;
  api.deleteProposal(p.id).catch(() => {});
  decided(p, 'accepted');
  decidedToast(`Accepted “${p.title}”`, { kind: 'success', detail: `${stat} · saved as an edit`, action: () => H.undo(), actionLabel: 'Undo', timeout: 7000 });
}
/** After a 409: show the proposal against the timeline as it is now. */
export function rebase() {
  const r = S.review; if (!r) return;
  r.rebased = true; r.conflict = null; r.picks = null; r.focus = null;
  compute(); emit('review'); draw();
  const n = r.usable ? r.usable.size : r.rows.length;
  announce(r.usable ? `${n} of ${plural(r.ops.length, 'step')} still apply` : `Showing it against the current edit: ${plural(n, 'change')}`);
}
/** Reject: hidden at once, sent when its Undo has run out. */
export function reject(id = S.review?.id) {
  const p = byId(id); if (!p) return;
  if (S.review?.id === id) close({ quiet: true });
  hidden.add(id); draw(); emit('proposals');
  const go = () => {
    pendingReject.delete(id);
    api.reject(id).then((res) => { hidden.delete(id); decided(p, 'rejected', res?.proposal); })
      .catch((e) => { hidden.delete(id); draw(); toast(`Could not reject it: ${e.message}`, { kind: 'error' }); });
  };
  pendingReject.set(id, setTimeout(go, 5000));
  decidedToast(`Rejected “${p.title}”`, { kind: 'info', action: () => undoReject(id), actionLabel: 'Undo', timeout: 5000 });
  announce(`Rejected ${p.title}`);
}
function undoReject(id) {
  clearTimeout(pendingReject.get(id)); pendingReject.delete(id);
  hidden.delete(id); draw(); emit('proposals'); announce('Brought it back');
}
/** Send the rejections waiting on their Undo now (the tab is closing, or a test). */
export function flushRejects(keepalive = false) {
  for (const [id, t] of pendingReject) {
    clearTimeout(t); pendingReject.delete(id);
    if (keepalive) { try { fetch(`/api/proposals/${encodeURIComponent(id)}/reject`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', keepalive: true }); } catch {} }
    else api.reject(id).then((res) => { hidden.delete(id); const p = byId(id); if (p) decided(p, 'rejected', res?.proposal); }).catch(() => { hidden.delete(id); draw(); });
  }
}
function decided(p, st, server) {
  Object.assign(p, server || {}, { state: server?.state || st });
  if (st === 'accepted' && p.group) for (const o of S.proposals) if (o !== p && o.group === p.group && o.state === 'open') o.state = 'rejected';
  cardCache.clear(); draw(); emit('proposals');
}

// ---------------------------------------------------------------- the server's news
/** The proposals from GET /api/proposals. */
export function setList(list) {
  S.proposals = Array.isArray(list) ? list : [];
  for (const p of S.proposals) known.add(p.id);
  loaded = true; failed = false; cardCache.clear();
  checkReview(); draw(); emit('proposals');
}
export function listFailed() { if (!loaded) { failed = true; draw(); } }
/** A `proposal` event: { id, state, proposal }. */
export function event(d) {
  if (!d?.id) return;
  if (d.state === 'deleted' || (!d.proposal && d.state !== 'open')) {
    S.proposals = S.proposals.filter((p) => p.id !== d.id);
    if (d.proposal) upsert(d.proposal);
  } else if (d.proposal) upsert(d.proposal);
  else { const p = byId(d.id); if (p) p.state = d.state; }
  cardCache.clear(); checkReview(); draw(); emit('proposals');
}
function upsert(np, { quiet = false } = {}) {
  const i = S.proposals.findIndex((p) => p.id === np.id), fresh = !known.has(np.id);
  known.add(np.id);
  if (i >= 0) S.proposals[i] = { ...S.proposals[i], ...np }; else S.proposals.push(np);
  if (fresh && !quiet && np.state === 'open') {
    // the request it answers shows it in its live log
    const rq = np.request && S.requests.find((x) => x.id === np.request);
    if (rq?.runner && !rq.runner.finished) { rq.runner.log = [...(rq.runner.log || []), { kind: 'proposal', text: `Proposed “${np.title}”`, t: new Date().toISOString() }].slice(-200); emit('requests'); }
    if (!S.review) { landed.push(np); clearTimeout(landedT); landedT = setTimeout(announceLanded, 250); }
  }
}
let landed = [], landedT = null, newToast = null;
function announceLanded() {
  const list = landed.filter(isOpen); landed = []; if (!list.length || S.review) return;
  const p = list[0], who = p.author || 'Your agent';
  const msg = list.length === 1 ? `${who} proposed “${p.title}”` : list.every((x) => x.group && x.group === p.group) ? `${who} proposed ${list.length} variants` : `${who} proposed ${list.length} edits`;
  newToast = toast(msg, { kind: 'info', id: 'rv-new', detail: list.length === 1 ? summaryLine(p) : list.map((x) => x.title).join(' · '), action: () => open(p.id), actionLabel: 'Review', timeout: 7000 });
}
/** One toast for the last decision: a new one replaces it (its Undo is for that decision). */
let lastDecided = null;
function decidedToast(msg, o) { lastDecided?.(); lastDecided = toast(msg, o); }
/** The proposal under review was decided or withdrawn somewhere else: leave the review. */
function checkReview() {
  const r = S.review; if (!r) return;
  const p = byId(r.id);
  if (isOpen(p)) { compute(); emit('review'); return; }
  if (busy) return; // our own accept: its answer closes the review
  close({ quiet: true });
  toast(p ? `“${p.title}” was ${p.state} elsewhere` : 'The suggestion you were reviewing was withdrawn', { kind: 'info', id: 'rv-gone', timeout: 4000 });
}
/** The current edit changed (an SSE edit, a save): the review follows it. */
export function editChanged() { if (S.review) { compute(); emit('review'); draw(); } else { cardCache.clear(); drawSuggestions(); } }

// ---------------------------------------------------------------- keys
/** Keys while reviewing; true when used. Esc leaves, B switches, Enter accepts, ↑ ↓ changes, 1–9 variants. */
export function key(e) {
  const r = S.review; if (!r) return false;
  const t = e.target, typing = t && (t.tagName === 'INPUT' && t.type !== 'checkbox' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return false;
  const go = (fn) => { e.preventDefault(); e.stopPropagation(); fn(); return true; };
  if (e.key === 'Escape') { if (popoverOpen()) { closePopover(); return go(() => {}); } if (H.cancelDrag?.()) return go(() => {}); return go(() => close()); }
  if (e.key === 'b' || e.key === 'B') return go(toggle);
  if (e.key === 'Enter' && !(t && /^(BUTTON|A|SELECT)$/.test(t.tagName)) && t?.type !== 'checkbox') return go(accept);
  if (e.key === 'ArrowDown') return go(() => step(1));
  if (e.key === 'ArrowUp') return go(() => step(-1));
  if (/^[1-9]$/.test(e.key)) { const g = groupOf(byId(r.id)).filter(isOpen), v = g[+e.key - 1]; if (g.length > 1 && v) return go(() => open(v.id)); }
  return false;
}

// ---------------------------------------------------------------- drawing
/** How big a review is, said the same way everywhere: changes (from the diff), or the steps taken of all. */
const countOf = (r) => (r.picks && r.ops && r.picks.size < r.rows.length ? `${r.picks.size} of ${plural(r.rows.length, 'step')}` : plural(r.diff.changes.length, 'change'));
const summaryLine = (p) => { const n = p.changes?.length ?? 0; return `${plural(n, 'change')}${p.before != null && p.after != null ? ` · ${r1(p.before)} s → ${r1(p.after)} s` : ''}`; };
function lenChip(a, b) { const d = lenDelta(a, b); return d ? h('span.rv-len' + (b < a ? '.down' : '.up'), d) : h('span.rv-len.same', 'same length'); }
function glyph(kind) { return h('span.rv-g.k-' + kind, { 'aria-hidden': 'true' }, GLYPH[kind] || '~'); }
const requestOf = (p) => (p.request ? S.requests.find((x) => x.id === p.request) : null);

/** The open proposals in cards: one per group, newest first. */
function cards() {
  const open = S.proposals.filter(isOpen), seen = new Set(), out = [];
  for (const p of [...open].reverse()) {
    const key = p.group || p.id; if (seen.has(key)) continue; seen.add(key);
    out.push(p.group ? open.filter((x) => x.group === p.group) : [p]);
  }
  return out;
}

function drawSuggestions() {
  if (!suggEl) return;
  const groups = cards(), n = groups.reduce((s, g) => s + g.length, 0);
  countEl.textContent = n ? String(n) : '';
  countEl.hidden = !n;
  suggEl.classList.toggle('empty', loaded && !n);
  suggEl.classList.toggle('collapsed', collapsed || !!S.review);
  suggEl.hidden = !!n && (collapsed || !!S.review);
  headBtn.setAttribute('aria-expanded', collapsed || S.review ? 'false' : 'true');
  // the Ask header's badge says how many wait while the list is folded
  badgeEl.hidden = !(n && (collapsed || S.review));
  badgeEl.replaceChildren(h('span', { html: icon('sparkle', { size: 11 }) }), h('b', String(n)), ` suggestion${n === 1 ? '' : 's'}`);
  if (!loaded) { cardsEl.replaceChildren(failed ? h('div.rv-empty', 'Suggestions could not be loaded. They appear when the studio server answers again.') : h('div.rv-empty.loading', h('span.rv-spin', { html: icon('spinner', { size: 13 }) }), 'Loading suggestions…')); return; }
  if (!n) { cardsEl.replaceChildren(h('div.rv-empty', h('span', { html: icon('sparkle', { size: 13 }) }), h('span', 'When your agent proposes an edit, it waits here for you to review on the timeline.'))); return; }
  const was = new Set([...cardsEl.querySelectorAll('.rv-card')].map((el) => el.dataset.key));
  cardsEl.replaceChildren(...groups.map((g) => card(g, !was.has(g[0].group || g[0].id) && was.size > 0)));
}

function card(group, fresh) {
  const pick = variantOf.get(group[0].group), p = group.find((x) => x.id === pick) || group[0];
  const v = cardView(p), ch = v.diff.changes, rq = requestOf(p), nt = p.answers ? notesNow().find((n) => n.id === p.answers) : null;
  const tabs = group.length > 1 ? h('div.rv-tabs', { role: 'tablist', 'aria-label': 'Variants' }, ...group.map((x, i) => h('button.rv-tab', {
    type: 'button', role: 'tab', 'aria-selected': x === p ? 'true' : 'false', title: x.title,
    onclick: (e) => { e.stopPropagation(); variantOf.set(x.group, x.id); drawSuggestions(); },
  }, h('b', letter(i)), h('span', x.title)))) : null;
  const shown = ch.slice(0, 3);
  const el = h('article.rv-card' + (fresh ? '.fresh' : ''), { dataset: { key: p.group || p.id, id: p.id }, tabindex: '0', 'aria-label': `Suggestion: ${p.title}. ${plural(ch.length, 'change')}.`,
    onclick: (e) => { if (!e.target.closest('button')) open(p.id); }, onkeydown: (e) => { if (e.key === 'Enter' && e.target === el) { e.preventDefault(); e.stopPropagation(); open(p.id); } } },
    tabs,
    h('div.rv-card-top', h('h4', p.title), lenChip(v.diff.before, v.diff.after)),
    h('div.rv-meta', h('span.rv-who', p.author || 'Your agent'), h('span.rv-dot', '·'), h('span', ago(p.created)), group.length > 1 ? [h('span.rv-dot', '·'), h('span', `variant ${letter(group.indexOf(p))} of ${group.length}`)] : null),
    nt ? h('div.rv-req', { title: nt.text }, h('span', { html: icon('dot', { size: 11 }) }), h('span', `${timecode(nt.at)} · ${quote(nt.text, 60)}`))
      : rq ? h('div.rv-req', { title: rq.text }, h('span', { html: icon('send', { size: 11 }) }), h('span', quote(rq.text, 70))) : null,
    ch.length ? h('ul.rv-mini', ...shown.map((c) => h('li', glyph(c.kind), h('span', c.summary))), ch.length > shown.length ? h('li.more', `+ ${ch.length - shown.length} more`) : null)
      : h('div.rv-same', 'No changes from the current edit'),
    h('div.rv-acts',
      h('button.btn.sm.primary.rv-review', { type: 'button', onclick: () => open(p.id), html: icon('play', { size: 11 }) + '<span>Review</span>' }),
      h('span.grow'),
      h('button.btn.sm.ghost.rv-reject', { type: 'button', onclick: () => reject(p.id), 'aria-label': `Reject ${p.title}` }, 'Reject'),
      h('button.btn.sm.rv-accept', { type: 'button', onclick: () => { open(p.id); accept(); }, 'aria-label': `Accept ${p.title}`, html: icon('check', { size: 13 }) + '<span>Accept</span>' })));
  return el;
}

/** The inspector's review panel: the proposal, its changes (a checkbox per op), its texts, the decision. */
function drawPanel() {
  if (!panelEl) return;
  const r = S.review; if (!r) { panelEl.replaceChildren(); return; }
  const p = byId(r.id); if (!p) return;
  const keep = panelEl.querySelector('.rv-panel-scroll')?.scrollTop || 0;
  const group = groupOf(p).filter((x) => isOpen(x) || x.id === p.id), gi = group.indexOf(p), rq = requestOf(p);
  const open_ = cards().reduce((s, g) => s + g.length, 0), idx = cards().findIndex((g) => g.includes(p));
  const nPick = r.picks ? r.picks.size : r.rows.length;
  const head = h('div.insp-head.rv-head',
    h('div.insp-kicker', h('span.rv-live'), 'Reviewing', h('span', { style: { color: 'var(--ink5)' } }, '·'), group.length > 1 ? `variant ${letter(gi)} of ${group.length}` : `suggestion ${idx + 1} of ${Math.max(1, cards().length)}`),
    h('div.insp-title', h('span', p.title)),
    h('div.insp-sub', `${p.author || 'Your agent'} · ${ago(p.created)}`),
    h('div.rv-stat', h('span.tnum', h('b', `${r1(r.diff.before)} s`), ' → ', h('b', `${r1(r.diff.after)} s`)), lenChip(r.diff.before, r.diff.after), h('span.rv-stat-n', countOf(r))));
  const tabs = group.length > 1 ? h('div.sec.rv-vsec', h('div.sec-h', h('h3', p.groupTitle ? `Variants · ${quote(p.groupTitle, 34)}` : 'Variants'), h('span.aside', 'compare with 1–' + group.length)),
    h('div.rv-vars', { role: 'tablist', 'aria-label': 'Variants' }, ...group.map((x, i) => {
      const v = cardView(x);
      return h('button.rv-var', { type: 'button', role: 'tab', 'aria-selected': x === p ? 'true' : 'false', onclick: () => open(x.id) },
        h('b', letter(i)), h('span.rv-var-t', x.title), h('span.rv-var-n', plural(v.diff.changes.length, 'change')), lenChip(v.diff.before, v.diff.after), h('kbd', String(i + 1)));
    }))) : null;
  const nt = p.answers ? notesNow().find((n) => n.id === p.answers) : null; // what it answers: your note, else the request
  const about = (p.note || rq || nt) ? h('div.sec.rv-about',
    p.note ? h('p.rv-note', p.note) : null,
    nt ? h('div.rv-asked', h('span.rv-asked-k', `Your note at ${timecode(nt.at)}`), h('q', nt.text))
      : rq ? h('div.rv-asked', h('span.rv-asked-k', 'You asked'), h('q', rq.text)) : null) : null;
  const notes = [];
  if (r.conflict) notes.push(h('div.rv-conflict', { role: 'alert' }, h('div.rv-conflict-h', { html: icon('warning', { size: 15 }) + '<b>The timeline changed since this was proposed</b>' }),
    h('p', cleanErr(r.conflict.message)),
    h('button.btn.sm.primary', { type: 'button', onclick: rebase, html: icon('refresh', { size: 13 }) + '<span>Review against the current edit</span>' })));
  else if (r.rebased && r.usable) notes.push(h('div.rv-info', { html: icon('info', { size: 13 }) + `<span>${r.usable.size ? `On the timeline as it is now, ${r.usable.size} of ${plural(r.ops.length, 'step')} still ${r.usable.size === 1 ? 'applies' : 'apply'}: accepting takes those.` : 'None of its steps apply to the timeline as it is now.'}</span>` }));
  else if (r.rebased) notes.push(h('div.rv-info', { html: icon('info', { size: 13 }) + '<span>Shown against the timeline as it is now: accepting saves exactly this, as an edit you can undo.</span>' }));
  else if (r.stale && r.reapplied) notes.push(h('div.rv-info', { html: icon('info', { size: 13 }) + '<span>Made on an older version of the timeline: its steps are applied to the current edit.</span>' }));
  if (H.previewNote?.()) notes.push(h('div.rv-info.dim', { html: icon('info', { size: 13 }) + `<span>${H.previewNote()}</span>` }));
  const rows = h('ol.rv-rows', { role: 'list' }, ...r.rows.map((row, k) => {
    const on = !r.ops || !r.picks || r.picks.has(row.i);
    const cb = r.ops ? h('input.rv-cb', { type: 'checkbox', disabled: row.dead, 'aria-label': `Take: ${row.summary}`, onclick: (e) => e.stopPropagation(), onchange: (e) => { const s = new Set(r.picks || r.ops.map((_, i) => i)); if (e.target.checked) s.add(row.i); else s.delete(row.i); setPicks(s); } }) : null;
    if (cb) cb.checked = on;
    return h('li.rv-row' + (k === r.focus ? '.focus' : '') + (on ? '' : '.off') + (row.dead ? '.dead' : ''), { onclick: () => goTo(k), title: row.dead ? 'It no longer applies to the timeline' : 'Show it on the timeline' },
      cb, glyph(row.kind), h('span.rv-row-t', row.summary, row.dead ? h('small.rv-row-why', 'no longer applies') : null), h('span.rv-row-go', { html: icon('chevronRight', { size: 12 }) }));
  }));
  const changes = h('div.sec.rv-csec',
    h('div.sec-h', h('h3', r.ops ? 'Steps' : 'Changes'), r.ops ? h('span.aside.rv-picks', r.picks ? `taking ${nPick} of ${r.rows.length}` : 'take only some: untick',
      r.ops.length > 1 ? h('button.rv-link', { type: 'button', onclick: () => setPicks(new Set(r.picks && r.picks.size === r.ops.length ? [] : r.ops.map((_, i) => i))) }, r.picks ? 'all' : 'none') : null) : h('span.aside', h('kbd', '↑'), h('kbd', '↓'))),
    r.rows.length ? rows : h('p.muted-note', 'Nothing changes: this is the timeline as it is now.'),
    r.error ? h('div.rv-perr', { role: 'status', html: icon('warning', { size: 13 }) + `<span>These steps can't be taken on their own: ${esc(r.error)}</span>` }) : null);
  const texts = r.texts?.length ? h('div.sec.rv-tsec', h('div.sec-h', h('h3', 'Text'), h('span.aside', plural(r.texts.length, 'rewrite'))),
    ...r.texts.map((t) => h('div.rv-text', { title: t.key }, h('div.rv-text-k', h('span.tagname', t.scene ? `in ${t.scene}` : 'on the page')),
      h('div.rv-was', t.from || '(empty)'), h('div.rv-now', t.to || '(empty)')))) : null;
  const scroll = h('div.rv-panel-scroll', head, tabs, ...notes, about, changes, texts);
  panelEl.replaceChildren(scroll);
  scroll.scrollTop = keep;
  panelEl.querySelector('.rv-row.focus')?.scrollIntoView({ block: 'nearest' });
  drawPanelSide();
}
function drawPanelSide() { panelEl?.classList.toggle('before', S.review?.side === 'before'); }
const cleanErr = (m) => String(m || '').replace(/^the timeline changed since this was proposed:?\s*/i, '').replace(/^./, (c) => c.toUpperCase()) || 'Its steps no longer apply to the current edit.';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** The review bar, in the timeline's toolbar. */
function drawBar() {
  if (!barEl) return;
  const r = S.review, p = r && byId(r.id);
  if (!p) { barEl.classList.add('out'); barEl.setAttribute('aria-hidden', 'true'); return; }
  barEl.removeAttribute('aria-hidden');
  const group = groupOf(p).filter((x) => isOpen(x) || x.id === p.id);
  const seg = h('div.rv-seg', { role: 'group', 'aria-label': 'Before or after' },
    ...[['before', 'Before'], ['after', 'After']].map(([k, label]) => h('button', { type: 'button', 'aria-pressed': r.side === k ? 'true' : 'false', onclick: () => setSide(k) }, label)));
  const blocked = !!r.error || (r.picks && !r.picks.size) || !!r.conflict;
  barEl.replaceChildren(...[
    h('span.rv-pill', h('i'), 'Review'),
    h('span.rv-bar-t', { title: p.title }, p.title),
    group.length > 1 ? h('div.rv-bar-vars', ...group.map((x, i) => h('button', { type: 'button', 'aria-pressed': x === p ? 'true' : 'false', 'data-tip': `${x.title}`, 'data-keys': String(i + 1), onclick: () => open(x.id) }, letter(i)))) : null,
    r.conflict ? h('span.rv-bar-warn', { html: icon('warning', { size: 13 }) + '<span>The timeline changed since this was proposed</span>' })
      : h('span.rv-bar-s.tnum', `${countOf(r)} · ${r1(r.diff.before)} s → ${r1(r.diff.after)} s`),
    h('span.grow'),
    seg, h('kbd.rv-k', { 'data-tip': 'Switch before and after' }, 'B'),
    h('span.vsep'),
    r.conflict ? h('button.btn.sm.rv-rebase', { type: 'button', onclick: rebase }, 'Review against the current edit')
      : h('button.btn.sm.ghost.rv-reject', { type: 'button', disabled: busy, onclick: () => reject(p.id) }, 'Reject'),
    h('button.btn.sm.primary.rv-accept', { type: 'button', disabled: busy || blocked, onclick: accept, html: (busy ? icon('spinner', { size: 13, cls: 'spin' }) : icon('check', { size: 13 })) + `<span>${r.picks ? `Accept ${r.picks.size} of ${r.rows.length}` : 'Accept'}</span><kbd>↵</kbd>` }),
    h('button.icon-btn.sm.rv-x', { type: 'button', 'aria-label': 'Leave the review', 'data-tip': 'Leave the review', 'data-keys': 'Esc', onclick: () => close(), html: icon('close', { size: 14 }) })].filter(Boolean));
}
function drawSide() {
  if (!sideEl) return;
  const r = S.review;
  document.body.classList.toggle('rv-before', r?.side === 'before');
  sideEl.hidden = !r; if (!r) return;
  sideEl.textContent = r.side === 'after' ? 'After' : 'Before'; sideEl.dataset.side = r.side;
}
function draw() { drawSuggestions(); drawPanel(); drawBar(); drawSide(); decorateRequests(); }

/** The request cards: the proposals made for each, and a way to review them. */
function decorateRequests() {
  const list = document.querySelector('.reqs'); if (!list) return;
  for (const el of list.querySelectorAll('.req')) {
    el.querySelector('.rv-reqp')?.remove();
    const ids = S.requests.find((x) => x.id === el.dataset.id)?.proposals || [];
    const mine = S.proposals.filter((p) => p.request === el.dataset.id || ids.includes(p.id));
    if (!mine.length) continue;
    const open_ = mine.filter(isOpen), took = mine.find((p) => p.state === 'accepted');
    const row = open_.length
      ? h('button.rv-reqp', { type: 'button', onclick: () => open(open_[0].id), 'aria-label': `Review the ${plural(open_.length, 'suggestion')} for this request` }, h('span', { html: icon('sparkle', { size: 11 }) }), h('span', plural(open_.length, 'suggestion')), h('span.rv-dot', '·'), h('b', 'Review'), h('span', { html: icon('chevronRight', { size: 11 }) }))
      : h('div.rv-reqp.done', h('span', { html: icon(took ? 'check' : 'close', { size: 11 }) }), h('span', took ? `Accepted “${quote(took.title, 40)}”` : `${plural(mine.length, 'suggestion')} rejected`));
    const anchor = el.querySelector('.agent-run'); if (anchor) el.insertBefore(row, anchor); else el.append(row);
  }
}

// ---------------------------------------------------------------- mount
/**
 * Wires the review into the editor. `hooks`: ctx() (the page's scenes and texts, for ops.js),
 * current() (the edit), revision(), adopt(res) (an accept's answer), saveEdit(edit), undo(), seek(T),
 * reveal(T), pause(), select(set), cancelDrag(), focusTimeline(), redrawTimeline(), previewNote(),
 * insp (the Inspector), toolbar and corner (the timeline's toolbar and its head corner).
 */
export function mountReview(hooks) {
  H = hooks;
  // the page's texts arrive with its tracks: a card drawn before them said a text was "" before
  on('tracks', () => { if (!S.review) { cardCache.clear(); drawSuggestions(); } });
  on('notes', () => { if (!S.review) drawSuggestions(); }); // a card names the note it answers
  if (!document.querySelector('link[href="/studio/review.css"]')) document.head.append(h('link', { rel: 'stylesheet', href: '/studio/review.css' }));
  // the suggestions, above the ask box
  countEl = h('span.rv-count', { hidden: true });
  headBtn = h('button.rv-sugg-t', { type: 'button', 'aria-expanded': 'true', onclick: () => { if (S.review) return; collapsed = !collapsed; localStorage.setItem('tk-studio-sugg', collapsed ? 'closed' : 'open'); drawSuggestions(); } },
    h('span.rv-chev', { html: icon('chevronDown', { size: 12 }) }), h('span', 'Suggestions'), countEl);
  cardsEl = h('div.rv-cards', { role: 'list' });
  const save = h('button.btn.xs.ghost.rv-save', { type: 'button', 'data-tip': 'Keep the edit as it is now as a suggestion, to compare with later', onclick: saveVariant, html: icon('plus', { size: 11 }) + '<span>Save as variant</span>' });
  suggEl = h('section.rv-sugg', { 'aria-label': 'Suggestions from your agent' }, h('div.rv-sugg-h', headBtn, h('span.grow'), save), cardsEl);
  hooks.insp.root.insertBefore(suggEl, hooks.insp.askEl);
  // the badge on the Ask header, while the list is folded
  badgeEl = h('button.rv-badge', { type: 'button', hidden: true, 'data-tip': 'Show the suggestions', onclick: () => { if (S.review) close({ quiet: true }); collapsed = false; localStorage.setItem('tk-studio-sugg', 'open'); drawSuggestions(); } });
  const askH = hooks.insp.askEl.querySelector('.ask-h'); askH?.insertBefore(badgeEl, askH.querySelector('h3')?.nextSibling || null);
  // the review panel the inspector shows while reviewing
  panelEl = h('div.rv-panel', { role: 'region', 'aria-label': 'The suggestion under review' });
  hooks.insp.reviewPanel = () => panelEl;
  // the review bar in the timeline's toolbar, and Before/After in the track headers' corner
  barEl = h('div.rv-bar.out', { role: 'toolbar', 'aria-label': 'Review', 'aria-hidden': 'true' });
  hooks.toolbar.prepend(barEl);
  sideEl = h('span.rv-side', { hidden: true, 'aria-live': 'polite' });
  hooks.corner?.append(sideEl);
  on('requests', decorateRequests);
  addEventListener('pagehide', () => flushRejects(true));
  draw();
  return { open, close, accept, reject, toggle, setSide, rebase, flushRejects, key };
}

/** Save as variant: the edit as it is now becomes a suggestion, to compare with whatever comes next. */
async function saveVariant() {
  const n = S.proposals.filter((p) => p.author === 'You').length + 1;
  try {
    const [p] = await api.propose({ title: `My cut ${n}`, note: `Saved from the studio at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`, edit: H.current() });
    if (p) { known.add(p.id); upsert(p, { quiet: true }); draw(); emit('proposals'); }
    toast(`Saved “${p?.title || 'My cut'}”`, { kind: 'success', detail: 'Keep editing: Review it any time to compare the two cuts.', timeout: 4200 });
  } catch (e) { toast(`Not saved: ${e.message}`, { kind: 'error' }); }
}

export const __review = { get hidden() { return hidden; }, compute };
