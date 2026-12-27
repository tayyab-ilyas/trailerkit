// Small DOM helpers: element builder, toasts, popovers, tooltips, the live region, modals.
import { icon } from './icons.js';

/** h('button.btn.primary', { onclick, 'aria-label': … }, child, …) */
export function h(sel, attrs, ...kids) {
  const [tag, ...cls] = sel.split('.'); const el = document.createElement(tag || 'div');
  if (cls.length) el.className = cls.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
export const frag = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
export const $ = (s, r = document) => r.querySelector(s);

// ---------------------------------------------------------------- live region
let live;
export function announce(text) {
  live ??= document.getElementById('live');
  if (!live) return; live.textContent = ''; setTimeout(() => (live.textContent = text), 30);
}

// ---------------------------------------------------------------- styles
// A few rules the stylesheet doesn't have (the toast count, the banner rows, warnings in the inspector).
let styled = false;
export function ensureUiStyle() {
  if (styled || typeof document === 'undefined') return; styled = true;
  document.head.append(h('style', { id: 'tk-ui-extra' }, `
.toast-count{display:inline-grid;place-items:center;min-width:18px;height:18px;padding:0 5px;margin-left:6px;border-radius:9px;background:#3a3a3a;color:#ddd;font:600 10.5px var(--mono,monospace);vertical-align:1px}
.toast.bump{animation:tk-bump .25s ease}@keyframes tk-bump{50%{transform:scale(1.03)}}
#banner.multi{flex-direction:column;align-items:stretch;gap:0;padding:0}
#banner .brow{display:flex;align-items:center;gap:10px;padding:7px 14px}
#banner.multi .brow+.brow{border-top:1px solid rgba(255,255,255,.07)}
#banner .brow.err{background:#2a1214;color:#ffc2c4}
#banner .brow .btn{flex:none}
.tx-warn{grid-column:1/-1;padding:0 10px 7px;color:#f6c177;font-size:11.5px;line-height:1.35}
.tx-warn[hidden]{display:none}
.req-x{margin:-3px -4px -3px 0;color:var(--ink4,#888)}
.bake-list{margin:4px 0 14px;padding:0;list-style:none;display:grid;gap:6px;font-size:13px}
.bake-list li{display:flex;gap:10px}.bake-list b{min-width:74px;color:var(--ink3,#aaa);font-weight:500}
.render-btn .fmt{margin-left:2px;padding:0 5px;border-radius:5px;background:rgba(0,0,0,.18);font:600 11px var(--mono,monospace)}
`));
}

// ---------------------------------------------------------------- toasts
const TOASTS_MAX = 3;
const live_ = []; // the toasts on screen, oldest first: { key, el, close, count }
/**
 * A toast. The same toast again (same `id`, or the same kind, message and detail) while it is on
 * screen counts up on it instead of stacking; at most 3 are shown (the oldest goes).
 */
export function toast(message, { kind = 'info', action, actionLabel, timeout = 4200, detail, id } = {}) {
  ensureUiStyle();
  const host = document.getElementById('toasts');
  const key = id ? `id:${id}` : `${kind}|${message}|${detail ?? ''}`;
  const same = live_.find((x) => x.key === key && !x.closing);
  if (same) { same.again({ message, detail, kind, timeout }); return same.close; }
  const ic = { info: 'info', success: 'check', error: 'warning', conflict: 'refresh', warn: 'warning' }[kind] || 'info';
  const msgEl = h('div.toast-msg', message), detEl = h('div.toast-detail', detail ?? ''), countEl = h('span.toast-count', { hidden: true });
  if (!detail) detEl.hidden = true;
  msgEl.append(countEl);
  const el = h('div.toast.' + kind, { role: kind === 'error' ? 'alert' : 'status' },
    h('span.toast-ic', { html: icon(ic) }),
    h('div.toast-body', msgEl, detEl),
    action ? h('button.btn.sm.ghost.toast-act', { type: 'button', onclick: () => { action(); close(); } }, actionLabel || 'Undo') : null,
    h('button.icon-btn.sm.toast-x', { type: 'button', 'aria-label': 'Dismiss', onclick: () => close(), html: icon('close', { size: 14 }) }));
  host.append(el);
  requestAnimationFrame(() => el.classList.add('in'));
  let t = timeout ? setTimeout(close, timeout) : null, hover = false;
  el.addEventListener('pointerenter', () => { hover = true; clearTimeout(t); });
  el.addEventListener('pointerleave', () => { hover = false; if (timeout) t = setTimeout(close, 1800); });
  const item = { key, el, close, count: 1, closing: false };
  item.again = (o) => {
    item.count++;
    msgEl.firstChild.textContent = o.message;
    if (o.detail) { detEl.textContent = o.detail; detEl.hidden = false; }
    countEl.hidden = false; countEl.textContent = `×${item.count}`;
    el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
    clearTimeout(t); if (o.timeout && !hover) t = setTimeout(close, o.timeout);
  };
  live_.push(item);
  // the oldest go first when there are more than three
  const open = live_.filter((x) => !x.closing);
  if (open.length > TOASTS_MAX) open.slice(0, open.length - TOASTS_MAX).forEach((x) => x.close());
  function close() {
    if (item.closing) return; item.closing = true;
    clearTimeout(t); el.classList.remove('in'); el.classList.add('out');
    setTimeout(() => { el.remove(); const i = live_.indexOf(item); if (i >= 0) live_.splice(i, 1); }, 220);
  }
  return close;
}
/** The toasts on screen (for tests): [{ message, count }]. */
export const toastsShown = () => live_.filter((x) => !x.closing).map((x) => ({ message: x.el.querySelector('.toast-msg')?.firstChild?.textContent, count: x.count }));

// ---------------------------------------------------------------- popovers (menus)
let openPop = null;
/**
 * Show `panel` under `anchor`. Arrow keys move between [role=menuitem*] items; Escape and a click
 * outside close it. Returns close().
 */
export function popover(anchor, panel, { align = 'start', onClose, focus = true } = {}) {
  closePopover();
  const host = document.getElementById('popovers');
  panel.classList.add('pop');
  host.append(panel);
  const place = () => {
    const r = anchor.getBoundingClientRect(), pw = panel.offsetWidth, ph = panel.offsetHeight;
    let x = align === 'end' ? r.right - pw : align === 'center' ? r.left + r.width / 2 - pw / 2 : r.left;
    x = Math.max(8, Math.min(innerWidth - pw - 8, x));
    let y = r.bottom + 6; if (y + ph > innerHeight - 8) y = Math.max(8, r.top - ph - 6);
    panel.style.left = x + 'px'; panel.style.top = y + 'px';
  };
  place();
  anchor.setAttribute('aria-expanded', 'true');
  requestAnimationFrame(() => panel.classList.add('in'));
  const items = () => [...panel.querySelectorAll('[role^="menuitem"]:not([aria-disabled="true"]), .pop-focus')];
  const key = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); anchor.focus(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const list = items(); if (!list.length) return; e.preventDefault();
      const i = list.indexOf(document.activeElement); const n = e.key === 'ArrowDown' ? (i + 1) % list.length : (i - 1 + list.length) % list.length; list[n].focus();
    }
  };
  const down = (e) => { if (!panel.contains(e.target) && !anchor.contains(e.target)) close(); };
  panel.addEventListener('keydown', key);
  setTimeout(() => addEventListener('pointerdown', down, true), 0);
  addEventListener('resize', place);
  if (focus) setTimeout(() => (panel.querySelector('[aria-checked="true"]') || items()[0])?.focus({ preventScroll: true }), 30);
  function close() {
    if (openPop !== api) return; openPop = null;
    removeEventListener('pointerdown', down, true); removeEventListener('resize', place);
    anchor.setAttribute('aria-expanded', 'false');
    panel.classList.remove('in'); panel.classList.add('out'); setTimeout(() => panel.remove(), 160);
    onClose?.();
  }
  const api = { close, panel, place };
  openPop = api;
  return api;
}
export function closePopover() { openPop?.close(); }
export const popoverOpen = () => !!openPop;

// ---------------------------------------------------------------- tooltips (for [data-tip])
export function installTooltips() {
  const tip = h('div.tip', { role: 'tooltip', id: 'tip' }); document.body.append(tip);
  let timer = null, cur = null;
  const show = (el) => {
    const text = el.dataset.tip, keys = el.dataset.keys;
    tip.innerHTML = ''; tip.append(h('span', text)); if (keys) tip.append(...keys.split(' ').map((k) => h('kbd', k)));
    tip.classList.add('on');
    const r = el.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = r.left + r.width / 2 - tw / 2; x = Math.max(6, Math.min(innerWidth - tw - 6, x));
    let y = r.bottom + 8; if (y + th > innerHeight - 6) y = r.top - th - 8;
    tip.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
  };
  const hide = () => { clearTimeout(timer); timer = null; cur = null; tip.classList.remove('on'); };
  document.addEventListener('pointerover', (e) => {
    const el = e.target.closest?.('[data-tip]');
    if (el === cur) return; hide(); if (!el || el.getAttribute('aria-expanded') === 'true') return;
    cur = el; timer = setTimeout(() => cur === el && show(el), tip.classList.contains('warm') ? 80 : 450);
  });
  { const end = () => { const was = cur; hide(); cur = was; }; for (const [t, o] of [['pointerdown', true], ['click', true], ['scroll', true], ['wheel', { capture: true, passive: true }]]) addEventListener(t, end, o); } // a press, a click or a scroll ends the tip (until the pointer goes to another)
  document.addEventListener('focusin', (e) => { const el = e.target.closest?.('[data-tip]'); if (el && el.matches(':focus-visible')) { cur = el; show(el); } });
  document.addEventListener('focusout', hide);
}

// ---------------------------------------------------------------- modal
export function modal(content, { label = 'Dialog', onClose, cls = '' } = {}) {
  const prev = document.activeElement;
  const back = h('div.modal-back' + (cls ? '.' + cls : ''), { role: 'presentation' });
  const box = h('div.modal', { role: 'dialog', 'aria-modal': 'true', 'aria-label': label, tabindex: '-1' }, content);
  back.append(box); document.body.append(back);
  requestAnimationFrame(() => back.classList.add('in'));
  const close = () => { back.classList.remove('in'); setTimeout(() => back.remove(), 180); removeEventListener('keydown', key, true); onClose?.(); prev?.focus?.(); };
  const key = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    if (e.key === 'Tab') { const f = [...box.querySelectorAll('button, [href], input, textarea, video, [tabindex]:not([tabindex="-1"])')]; if (!f.length) return; const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1).focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); } }
  };
  addEventListener('keydown', key, true);
  back.addEventListener('pointerdown', (e) => { if (e.target === back) close(); });
  setTimeout(() => (box.querySelector('[autofocus]') || box).focus(), 20);
  return { close, box };
}
