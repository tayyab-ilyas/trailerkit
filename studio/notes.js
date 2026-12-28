// Notes on the timeline (studio/AGENTIC.md §7): the user pins what bothers them where it happens
// ("the logo is late", "too long here"), with M or the Notes panel, and "Address notes" sends the
// open ones to the agent as one request; it answers each with a suggestion that names the note.
// A note's state comes from the suggestions (lib/notes.mjs noteState): answered while one for it is
// open, done once one is accepted or the user ticks it off. The timeline draws a flag per note on
// its ruler (hooks notes(), noteClick(), noteFocus()); the server is /api/notes.
import { state as S, on, emit, timecode } from './state.js';
import { icon } from './icons.js';
import { h, toast, announce } from './ui.js';

const N = { list: [], loaded: false, focus: null };
let H = null, el, listEl, countEl, input, addressBtn, headBtn, collapsed = localStorage.getItem('tk-studio-notes') === 'closed';

const req = async (path, method = 'GET', body) => {
  const res = await fetch(path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `${res.status}`);
  return j;
};

/** A note with its state, from the suggestions as the studio knows them now. */
export function withState(n) {
  const mine = S.proposals.filter((p) => p.answers === n.id && p.state !== 'superseded');
  const state = n.done || mine.some((p) => p.state === 'accepted') ? 'done' : mine.some((p) => p.state === 'open') ? 'answered' : 'open';
  return { ...n, state, proposals: mine };
}
export const notes = () => N.list.map(withState);
export const noteFocus = () => N.focus;

async function load() {
  try { N.list = (await req('/api/notes')).notes || []; } catch { N.list = []; }
  N.loaded = true; draw(); emit('notes');
}
/** The server's `notes` event: the list as it is now. */
export function notesEvent(d) { if (Array.isArray(d?.notes)) { N.list = d.notes; draw(); emit('notes'); } }

/** M: a note at the playhead. Opens the panel and puts the cursor in its field. */
export function addAtPlayhead() {
  H?.pause?.();
  if (collapsed) { collapsed = false; localStorage.setItem('tk-studio-notes', 'open'); draw(); }
  input.focus(); input.select();
}

async function add() {
  const text = input.value.trim(); if (!text) return;
  const at = +S.time.toFixed(3);
  input.disabled = true;
  try {
    const { note } = await req('/api/notes', 'POST', { at, text });
    if (note && !N.list.some((n) => n.id === note.id)) N.list.push(note);
    input.value = ''; N.focus = note?.id ?? null; draw();
    announce(`Note pinned at ${timecode(at)}`);
  } catch (e) { toast(`Note not pinned: ${e.message}`, { kind: 'error' }); }
  input.disabled = false; input.focus();
}
async function patch(n, body) {
  try { const { note } = await req(`/api/notes/${n.id}`, 'PATCH', body); N.list = N.list.map((x) => (x.id === note.id ? note : x)); draw(); }
  catch (e) { toast(`Not saved: ${e.message}`, { kind: 'error' }); }
}
async function remove(n) {
  try { await req(`/api/notes/${n.id}`, 'DELETE'); N.list = N.list.filter((x) => x.id !== n.id); draw(); announce('Note deleted'); }
  catch (e) { toast(`Not deleted: ${e.message}`, { kind: 'error' }); }
}
/** The request's card in the Ask panel, scrolled to and flashed. */
function showRequest(id) {
  const card = document.querySelector(`.req[data-id="${id}"]`); if (!card) return;
  card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash');
}
async function address() {
  const open = notes().filter((n) => n.state === 'open');
  if (!open.length) return;
  addressBtn.disabled = true;
  await H.ask({ kind: 'notes' });
  draw();
}

/** Selects a note: the playhead goes to it, and it shows in the panel. */
export function focusNote(n) {
  N.focus = n.id;
  H.seek(n.at); H.reveal?.(n.at);
  if (collapsed) { collapsed = false; localStorage.setItem('tk-studio-notes', 'open'); }
  draw();
  listEl.querySelector(`[data-id="${n.id}"]`)?.scrollIntoView({ block: 'nearest' });
}

const STATE = { open: 'Open', answered: 'Suggested', done: 'Done' };
function draw() {
  if (!el) return;
  const list = notes(), open = list.filter((n) => n.state === 'open').length;
  el.classList.toggle('collapsed', collapsed);
  headBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  countEl.hidden = !open; countEl.textContent = String(open);
  // one notes request at a time: a second click while the agent works would ask for the same notes again
  const busy = (S.requests || []).some((r) => r.kind === 'notes' && (r.state === 'pending' || r.state === 'working'));
  addressBtn.disabled = !open || busy;
  addressBtn.querySelector('span').textContent = busy ? 'Your agent is on it' : open > 1 ? `Address ${open} notes` : 'Address notes';
  addressBtn.dataset.tip = busy ? 'Your agent is answering your notes: its suggestions land here' : 'Send the open notes to your agent: one suggestion each';
  input.placeholder = `Note at ${timecode(S.time)}…  (M)`;
  listEl.replaceChildren(...(list.length ? list.map((n) => {
    const p = n.proposals.find((x) => x.state === 'open') || n.proposals.find((x) => x.state === 'accepted');
    // sent to the agent, which finished without a suggestion for it (it changed the page, or said why not): its note says
    const told = !p && n.state === 'open' ? [...(S.requests || [])].reverse().find((r) => r.kind === 'notes' && r.state === 'done' && (r.notes || []).some((x) => x.id === n.id)) : null;
    return h('div.nt' + (n.id === N.focus ? '.focus' : ''), { role: 'listitem', dataset: { id: n.id, state: n.state } },
      h('button.nt-at', { type: 'button', 'data-tip': 'Go to it', onclick: () => focusNote(n) }, timecode(n.at)),
      h('div.nt-body',
        h('div.nt-text', n.text),
        h('div.nt-meta',
          h('span.nt-state', STATE[n.state] || n.state),
          p ? h('button.nt-link', { type: 'button', 'data-tip': p.state === 'open' ? 'Review this suggestion' : 'Accepted', onclick: () => p.state === 'open' && H.review(p.id) }, `“${p.title}”`) : null,
          told ? h('button.nt-link.nt-told', { type: 'button', 'data-tip': 'No suggestion for this one: your agent says what it did in its note', onclick: () => showRequest(told.id) }, 'See your agent\u2019s note') : null,
          n.scene ? h('span.nt-scene', n.scene) : null)),
      h('div.nt-acts',
        h('button.icon-btn.sm', { type: 'button', 'aria-label': n.done ? 'Open it again' : 'Mark it done', 'data-tip': n.done ? 'Open again' : 'Done', 'aria-pressed': n.done ? 'true' : 'false', html: icon('check', { size: 12 }), onclick: () => patch(n, { done: !n.done }) }),
        h('button.icon-btn.sm', { type: 'button', 'aria-label': `Delete the note: ${n.text.slice(0, 60)}`, 'data-tip': 'Delete', html: icon('close', { size: 12 }), onclick: () => remove(n) })));
  }) : [h('div.nt-empty', N.loaded ? 'Pin what should change where it happens: press M, or type below. Then let your agent address them all.' : 'Loading notes…')]));
  H?.redraw?.();
}

/**
 * Mounts the Notes panel between the suggestions and the ask box. `hooks`: insp (the Inspector),
 * ask(body) → truthy when sent, seek(T), reveal(T), pause(), review(proposalId), redraw().
 */
export function mountNotes(hooks) {
  H = hooks;
  if (!document.querySelector('link[href="/studio/notes.css"]')) document.head.append(h('link', { rel: 'stylesheet', href: '/studio/notes.css' }));
  countEl = h('span.nt-count', { hidden: true });
  headBtn = h('button.nt-t', { type: 'button', 'aria-expanded': 'true', onclick: () => { collapsed = !collapsed; localStorage.setItem('tk-studio-notes', collapsed ? 'closed' : 'open'); draw(); } },
    h('span.nt-chev', { html: icon('chevronDown', { size: 12 }) }), h('span', 'Notes'), countEl);
  addressBtn = h('button.btn.xs.nt-address', { type: 'button', disabled: true, 'data-tip': 'Send the open notes to your agent: one suggestion each', onclick: address, html: icon('sparkle', { size: 11 }) + '<span>Address notes</span>' });
  input = h('input.nt-input', { type: 'text', maxlength: '1000', 'aria-label': 'A note at the playhead' });
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); add(); } if (e.key === 'Escape') { input.value = ''; input.blur(); hooks.focusTimeline?.(); } });
  listEl = h('div.nt-list', { role: 'list', 'aria-label': 'Notes on the timeline' });
  el = h('section.nt-panel', { 'aria-label': 'Notes on the timeline' }, h('div.nt-h', headBtn, h('span.grow'), addressBtn), listEl, h('div.nt-add', h('span.nt-pin', { 'aria-hidden': 'true' }), input));
  hooks.insp.root.insertBefore(el, hooks.insp.askEl);
  on('proposals', draw);
  on('requests', draw);
  let last = -1;
  on('time', () => { const t = Math.round(S.time * 10); if (t !== last) { last = t; if (document.activeElement !== input) input.placeholder = `Note at ${timecode(S.time)}…  (M)`; } });
  load();
  return { reload: load };
}
