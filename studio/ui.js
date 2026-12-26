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

// ---------------------------------------------------------------- toasts
export function toast(message, { kind = 'info', action, actionLabel, timeout = 4200, detail } = {}) {
  const host = document.getElementById('toasts');
  const ic = { info: 'info', success: 'check', error: 'warning', conflict: 'refresh', warn: 'warning' }[kind] || 'info';
  const el = h('div.toast.' + kind, { role: kind === 'error' ? 'alert' : 'status' },
    h('span.toast-ic', { html: icon(ic) }),
    h('div.toast-body', h('div.toast-msg', message), detail ? h('div.toast-detail', detail) : null),
    action ? h('button.btn.sm.ghost.toast-act', { type: 'button', onclick: () => { action(); close(); } }, actionLabel || 'Undo') : null,
    h('button.icon-btn.sm.toast-x', { type: 'button', 'aria-label': 'Dismiss', onclick: () => close(), html: icon('close', { size: 14 }) }));
  host.append(el);
  requestAnimationFrame(() => el.classList.add('in'));
  let t = timeout ? setTimeout(close, timeout) : null;
  el.addEventListener('pointerenter', () => clearTimeout(t));
  el.addEventListener('pointerleave', () => { if (timeout) t = setTimeout(close, 1800); });
  function close() { clearTimeout(t); el.classList.remove('in'); el.classList.add('out'); setTimeout(() => el.remove(), 220); }
  return close;
}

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
  document.addEventListener('pointerdown', hide, true);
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
