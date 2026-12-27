// The agent runner's UI: a "Run with" picker in the ask box (the coding-agent CLIs the server found,
// and Manual), a consent dialog the first time one is turned on, and, on each request in the
// history, what the agent is doing right now, its elapsed time, Stop, Retry and its answer.
// The server side is lib/agentrun.mjs (CONTRACT.md §4). The inspector draws the request list; this
// module adds to it after every draw (its `requests` handler runs after the inspector's).
import { state, on, emit } from './state.js';
import { api } from './api.js';
import { icon } from './icons.js';
import { h, popover, closePopover, modal, toast, announce } from './ui.js';

const A = { providers: [], settings: { agent: 'manual', autoRun: false, consented: [] }, root: '', loaded: false, busy: false };
const svg = (d, size = 14) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const IC = {
  stop: svg('<rect x="4.5" y="4.5" width="7" height="7" rx="1.4" fill="currentColor" stroke="none"/>', 12),
  term: svg('<rect x="2" y="3" width="12" height="10" rx="2"/><path d="m5 6.5 2 1.5-2 1.5M8.5 10H11"/>', 12),
  read: svg('<path d="M2.5 8s2-4 5.5-4 5.5 4 5.5 4-2 4-5.5 4-5.5-4-5.5-4Z"/><circle cx="8" cy="8" r="1.6"/>', 12),
  edit: svg('<path d="M10.5 3 13 5.5 6 12.5H3.5V10Z"/>', 12),
  find: svg('<circle cx="7" cy="7" r="3.8"/><path d="m10 10 3 3"/>', 12),
  say: svg('<path d="M3 4.5h10v6H7l-3 2.2V10.5H3Z"/>', 12),
  dot: svg('<circle cx="8" cy="8" r="2.2" fill="currentColor" stroke="none"/>', 12),
  prop: svg('<path d="M8 2.5 9.3 6.7 13.5 8 9.3 9.3 8 13.5 6.7 9.3 2.5 8 6.7 6.7Z" fill="currentColor" stroke="none"/>', 12),
  retry: svg('<path d="M3 8a5 5 0 1 0 1.6-3.7"/><path d="M3 3v3h3"/>', 12),
};
const lineIcon = (e) => (e.kind === 'proposal' ? IC.prop : e.kind === 'text' ? IC.say : e.kind === 'status' ? IC.dot : /^Reading/.test(e.text) ? IC.read : /^(Editing|Writing|Deleting)/.test(e.text) ? IC.edit : /^(Searching|Looking)/.test(e.text) ? IC.find : /^Running/.test(e.text) ? IC.term : IC.dot);
const provider = (id) => A.providers.find((p) => p.id === id);
const chosen = () => (A.settings.agent !== 'manual' && A.settings.autoRun ? provider(A.settings.agent) : null);
const dur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };

let picker = null, ticker = null;
const seen = new Set();

/** Wires the runner UI into the inspector's ask box. */
export function mountAgent(insp) {
  if (!document.querySelector('link[href="/studio/agent.css"]')) document.head.append(h('link', { rel: 'stylesheet', href: '/studio/agent.css' }));
  picker = h('button.agent-pick', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'data-tip': 'Who works your requests', onclick: () => openMenu() });
  const head = insp.askEl.querySelector('.ask-h');
  head?.append(picker);
  drawPicker();
  on('requests', decorate);
  load();
  ticker = setInterval(tick, 1000);
  return { reload: load };
}

async function load(refresh = false) {
  try {
    const r = await api.agents(refresh);
    A.providers = r.providers || []; A.settings = r.settings || A.settings; A.root = r.root || ''; A.loaded = true;
  } catch { A.loaded = true; A.providers = []; }
  drawPicker(); decorate();
}

// ---------------------------------------------------------------- the picker
function drawPicker() {
  if (!picker) return;
  const p = chosen();
  picker.dataset.on = p ? 'true' : 'false';
  picker.innerHTML = '';
  picker.append(h('span.ap-dot'), h('span.ap-k', 'Run with'), h('span.ap-v', p ? p.name : 'Manual'), h('span.ap-chev', { html: icon('chevronDown', { size: 12 }) }));
  picker.setAttribute('aria-label', `Run requests with: ${p ? p.name : 'Manual (your agent reads them over MCP)'}`);
}

function status(p) {
  if (!p.installed) return { cls: 'off', text: 'not installed' };
  if (p.signedIn === false) return { cls: 'warn', text: `not signed in: ${p.signInHint || 'sign in to it once'}` };
  if (p.signedIn === true) return { cls: 'ok', text: `signed in${p.version ? ` · ${p.version}` : ''}` };
  return { cls: 'unk', text: `installed${p.version ? ` · ${p.version}` : ''} · sign-in not checked` };
}

function openMenu() {
  const cur = chosen()?.id ?? 'manual';
  const item = (id, name, sub, { cls = '', disabled = false, tag = null } = {}) => h('button.mi.ap-mi' + (cls ? '.' + cls : ''), {
    type: 'button', role: 'menuitemradio', 'aria-checked': cur === id ? 'true' : 'false', 'aria-disabled': disabled ? 'true' : null,
    onclick: () => { if (!disabled) pick(id); },
  }, h('span.mi-check', { html: icon('check', { size: 14 }) }),
  h('span.mi-t', h('span.mi-name', name, tag), h('span.mi-sub', sub)));
  const list = A.providers;
  const panel = h('div.ap-menu', { role: 'menu', 'aria-label': 'Run requests with' },
    h('div.menu-h', h('span', 'Run requests with'), h('button.ap-refresh', { type: 'button', 'data-tip': 'Look for agents again', 'aria-label': 'Look for agents again', html: icon('refresh', { size: 12 }), onclick: async (e) => { e.stopPropagation(); e.currentTarget.classList.add('spin'); await load(true); closePopover(); openMenu(); } })),
    ...(A.loaded ? [] : [h('div.ap-empty', 'Looking for agents…')]),
    ...list.map((p) => {
      const s = status(p);
      return item(p.id, p.name, h('span.ap-st.' + s.cls, s.text), { disabled: !p.installed || p.signedIn === false, cls: !p.installed ? 'locked' : '', tag: p.experimental ? h('span.ap-exp', 'experimental') : null });
    }),
    h('div.menu-sep'),
    item('manual', 'Manual', 'Your agent reads requests over MCP (studio_requests)'),
    h('div.ap-foot', 'Each agent runs with its own sign-in. trailerkit never asks for or sees an API key.'));
  popover(picker, panel, { align: 'end' });
}

async function pick(id) {
  closePopover();
  if (id === 'manual') return save({ agent: 'manual', autoRun: false }, 'Requests wait for your agent to read them');
  const p = provider(id);
  if (!p?.installed) return;
  if (A.settings.consented?.includes(id)) return save({ agent: id, autoRun: true }, `${p.name} works your requests`);
  consent(p);
}

async function save(body, msg) {
  try {
    A.settings = await api.putSettings(body);
    drawPicker(); decorate();
    announce(msg); toast(msg, { kind: 'success', timeout: 2600 });
    return true;
  } catch (e) { toast(e.message, { kind: 'error' }); return false; }
}

/** The first time an agent is turned on: what it will do, in plain words. */
export function consent(p) {
  const enable = h('button.btn.sm.primary', { type: 'button', autofocus: true }, 'Enable');
  const cancel = h('button.btn.sm.ghost', { type: 'button' }, 'Cancel');
  const box = h('div.consent',
    h('div.modal-h', h('span.cs-ic', { html: icon('sparkle', { size: 16 }) }), h('h2', `Let the studio run ${p.name}?`)),
    h('div.cs-body',
      h('p.cs-lead', `The studio will run ${p.name} in this project with your ${p.name} sign-in. It can edit files in this project and run trailerkit commands. You can stop it at any time.`),
      h('ul.cs-list',
        h('li', h('b', 'Where'), h('span.mono', A.root || 'this project')),
        h('li', h('b', 'When'), h('span', 'Each time you send a request from this box, one at a time.')),
        h('li', h('b', 'Sign-in'), h('span', `${p.name}'s own. trailerkit never asks for, reads or stores a key.`))),
      p.warning ? h('p.cs-warn', { html: icon('warning', { size: 13 }) + `<span>${esc(p.warning)}</span>` }) : null,
      p.experimental ? h('p.cs-note', `${p.name} support is experimental: it was built from its docs, not tested on this machine.`) : null),
    h('div.cs-foot', cancel, enable));
  const m = modal(box, { label: `Let the studio run ${p.name}`, cls: 'consent-back' });
  cancel.onclick = () => m.close();
  enable.onclick = async () => { enable.disabled = true; if (await save({ agent: p.id, autoRun: true }, `${p.name} works your requests now`)) m.close(); else enable.disabled = false; };
}

// ---------------------------------------------------------------- the request history
/** Merges a `request` event's runner and progress line into the UI's copy of a request. */
export function agentEvent(r, d) {
  if (!r || !d) return;
  if (d.runner) {
    const log = r.runner?.log && r.runner.started === d.runner.started ? r.runner.log : [];
    r.runner = { ...d.runner, log };
  }
  if (d.event && r.runner) {
    r.runner.log = [...(r.runner.log || []), d.event].slice(-200);
  }
}

function decorate() {
  const list = document.querySelector('.reqs');
  if (!list) return;
  for (const el of list.querySelectorAll('.req')) {
    const r = state.requests.find((x) => x.id === el.dataset.id);
    if (!r) continue;
    // the list is redrawn on every progress line: only a request seen for the first time rises in
    if (!seen.has(r.id)) { seen.add(r.id); if (A.drawn) el.classList.add('fresh'); }
    el.querySelector('.agent-run')?.remove();
    const run = r.runner, lab = el.querySelector('.state');
    el.classList.toggle('running', r.state === 'working' && !!run && !run.finished);
    if (run && lab) {
      if (r.state === 'failed' && run.cancelled) { lab.textContent = 'Stopped'; lab.className = 'state failed stopped'; }
      else if (r.state === 'pending' && run.queued) { lab.textContent = 'Queued'; }
      else if (r.state === 'working') lab.textContent = 'Working';
    }
    const extra = h('div.agent-run');
    const who = run ? run.name || provider(run.agent)?.name || run.agent : null;
    if (run && r.state === 'working' && !run.finished) {
      const lines = (run.log || []).filter((e) => e.text).slice(-4);
      extra.append(
        h('div.ar-lines', { 'aria-live': 'polite' }, ...(lines.length ? lines : [{ kind: 'status', text: `Starting ${who}…` }]).map((e, i, all) => h('div.ar-line' + (i === all.length - 1 ? '.now' : '') + '.' + e.kind, h('span.ar-ic', { html: lineIcon(e) }), h('span.ar-t', e.text)))),
        h('div.ar-foot', h('span.ar-who', who), h('span.ar-sep', '·'), h('span.ar-time', { dataset: { since: run.started || '' } }, run.started ? dur(Date.now() - Date.parse(run.started)) : ''), h('span.grow'),
          h('button.btn.xs.ar-stop', { type: 'button', onclick: () => stop(r), html: IC.stop + '<span>Stop</span>' })));
    } else if (run && r.state === 'pending' && run.queued) {
      extra.append(h('div.ar-foot', h('span.ar-who', `${who} runs it next`), h('span.grow'), h('button.btn.xs.ghost.ar-stop', { type: 'button', onclick: () => stop(r), html: IC.stop + '<span>Remove</span>' })));
    } else if (run && run.finished) {
      const took = run.started ? dur(Date.parse(run.finished) - Date.parse(run.started)) : '';
      const retry = r.state === 'failed' && canRun(run.agent) ? h('button.btn.xs.ar-retry', { type: 'button', onclick: () => rerun(r, run.agent), html: IC.retry + '<span>Retry</span>' }) : null;
      extra.append(h('div.ar-foot.ended', h('span.ar-who', who), took ? h('span.ar-sep', '·') : null, took ? h('span.ar-time', took) : null, h('span.grow'), retry));
      if (r.state === 'failed' && !run.cancelled) el.querySelector('.req-note')?.classList.add('err');
    } else if (!run && r.state === 'pending' && chosen()) {
      extra.append(h('div.ar-foot', h('span.ar-who', 'Waiting for your agent'), h('span.grow'), h('button.btn.xs.ar-retry', { type: 'button', onclick: () => rerun(r, chosen().id), html: icon('play', { size: 10 }) + `<span>Run with ${chosen().name}</span>` })));
    }
    if (extra.childNodes.length) el.append(extra);
  }
  A.drawn = true;
}
const canRun = (id) => !!provider(id)?.installed && A.settings.consented?.includes(id);

function tick() {
  for (const t of document.querySelectorAll('.ar-time[data-since]')) if (t.dataset.since) t.textContent = dur(Date.now() - Date.parse(t.dataset.since));
}

async function stop(r) {
  try { const x = await api.cancelRequest(r.id); Object.assign(r, x); emit('requests'); announce('Stopped'); }
  catch (e) { toast(e.message, { kind: 'error' }); }
}
async function rerun(r, agent) {
  try { const x = await api.runRequest(r.id, agent); Object.assign(r, x); emit('requests'); announce(`Running ${r.id}`); }
  catch (e) { toast(e.message, { kind: 'error' }); }
}

/** What the "Sent" toast says: who is on it now. */
export function askedDetail(res) {
  if (res?.runner) return `${res.runner.name || 'Your agent'} is on it. Its progress shows below.`;
  return 'It picks requests up with studio_requests; the status updates here.';
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const __agent = A;
