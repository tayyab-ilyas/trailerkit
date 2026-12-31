// The top bar: format, style and score pickers (installed and locked Pro items), undo/redo, and the
// Render button with its progress ring and the drawer of renders.
import { state, on, emit, ago, clock, MOD } from './state.js';
import { icon, aspect } from './icons.js';
import { h, popover, closePopover, toast, modal } from './ui.js';

const SW = {
  classic: ['#17181d', '#f7f6f2', '#c6f36b'], keynote: ['#0c0a09', '#f4efe6', '#e07a5f'], pitch: ['#f4f1ea', '#141414', '#3d5afe'],
  hype: ['#0b0b0b', '#ff3b30', '#f5f3ee'], studio: ['#101014', '#8b7cf6', '#e8e6e1'],
  phosphor: ['#03140a', '#39ff88', '#0f5132'], clay: ['#f3dccb', '#c9a7e0', '#8fc8b0'], mercury: ['#d5d9de', '#59626e', '#f4f6f8'],
  blueprint: ['#0d2a52', '#e8f1ff', '#5aa0ff'], riso: ['#f6efe0', '#ff4f79', '#1e5cff'],
  aurora: ['#020a0e', '#ecf8f5', '#3dffa8'], noir: ['#060607', '#f2f0ea', '#d0162f'], sticker: ['#c99d6b', '#17130f', '#ff3d8b'],
  swiss: ['#f3f2ee', '#0e0e0e', '#ee2a1a'], ledger: ['#eee7d8', '#15120e', '#c1271a'], papercut: ['#f6e7c6', '#33281f', '#c4603d'],
  arcade: ['#17124a', '#fff4d6', '#ffd23f'],
};
const swatch = (name) => { const c = SW[name] || ['#2a2a2a', '#5a5a5a', '#9a9a9a']; return h('span.swatch', { 'aria-hidden': 'true' }, ...c.map((x) => h('i', { style: { background: x } }))); };
export const pretty = (s) => { s = String(s ?? '').replace(/[-_]+/g, ' '); return s.charAt(0).toUpperCase() + s.slice(1); };
const FORMAT_SIZE = { '16:9': '1920×1080', '9:16': '1080×1920', '1:1': '1080×1080' };
/** The score edit for a built-in genre, as its menu item shows it: the genre at its bpm. */
export const genreScore = (s) => ({ genre: s.genre || s.name, ...(s.bpm ? { bpm: s.bpm } : {}), ...(s.key ? { key: s.key } : {}) });
const GENRE_NOTE = { pop: 'bright, four on the floor', cinematic: 'pads, hits, a slow build', lofi: 'dusty keys, laid back', trap: '808s and fast hats', garage: 'shuffled two-step' };

export class TopBar {
  constructor(center, right, hooks) {
    this.hooks = hooks;
    // format
    this.seg = h('div.seg', { role: 'radiogroup', 'aria-label': 'Frame format' }, ...[['16:9', 16, 9], ['9:16', 9, 16], ['1:1', 1, 1]].map(([f, w, hh]) =>
      h('button', { type: 'button', role: 'radio', 'aria-checked': f === state.format ? 'true' : 'false', 'data-f': f, 'data-tip': { '16:9': 'Landscape 1920×1080', '9:16': 'Vertical 1080×1920', '1:1': 'Square 1080×1080' }[f], html: aspect(w, hh) + `<span>${f}</span>`, onclick: () => hooks.setFormat(f) })));
    this.seg.addEventListener('keydown', (e) => { if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return; e.preventDefault(); e.stopPropagation(); const fs = ['16:9', '9:16', '1:1'], i = fs.indexOf(state.format); const f = fs[(i + (e.key === 'ArrowRight' ? 1 : 2)) % 3]; hooks.setFormat(f); this.seg.querySelector(`[data-f="${f}"]`).focus(); });
    center.append(this.seg);
    // pickers
    this.styleBtn = h('button.picker', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Style', onclick: () => this.styleMenu() });
    this.scoreBtn = h('button.picker', { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Score', onclick: () => this.scoreMenu() });
    this.undoBtn = h('button.icon-btn', { type: 'button', 'aria-label': 'Undo', 'data-tip': 'Undo', 'data-keys': `${MOD} Z`, html: icon('undo'), onclick: () => hooks.undo() });
    this.redoBtn = h('button.icon-btn', { type: 'button', 'aria-label': 'Redo', 'data-tip': 'Redo', 'data-keys': `${MOD} ⇧ Z`, html: icon('redo'), onclick: () => hooks.redo() });
    this.keysBtn = h('button.icon-btn', { type: 'button', 'aria-label': 'Keyboard shortcuts', 'data-tip': 'Shortcuts', 'data-keys': '?', html: icon('keyboard'), onclick: () => hooks.shortcuts() });
    this.drawerBtn = h('button.icon-btn', { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': 'Renders', 'data-tip': 'Renders', html: icon('stack'), onclick: () => this.drawer() });
    this.renderBtn = h('button.btn.primary.render-btn', { type: 'button', 'data-tip': 'Render the video', 'data-keys': `${MOD} E`, onclick: () => this.renderClick() });
    right.append(this.styleBtn, this.scoreBtn, h('span.vsep'), this.undoBtn, this.redoBtn, this.keysBtn, h('span.vsep'), this.drawerBtn, this.renderBtn);
    on('project edit tracks', () => { this.sync(); this.syncRender(); if (this.drawerPanel) this.fillDrawer(); });
    on('renders', () => { this.syncRender(); if (this.drawerPanel) this.fillDrawer(); });
    this.sync(); this.syncRender();
  }

  sync() {
    for (const b of this.seg.querySelectorAll('button')) b.setAttribute('aria-checked', b.dataset.f === state.format ? 'true' : 'false');
    const tr = state.loaded?.tracks, e = state.edit || {};
    const style = e.style || tr?.style || state.project?.storyboard?.style || 'classic';
    this.styleBtn.replaceChildren(swatch(style), h('span.p-k', 'Style'), h('span.p-v', style + (e.style ? '' : '')), h('span.p-chev', { html: icon('chevronDown', { size: 14 }) }));
    const sc = e.score, genre = sc?.preset || sc?.genre || tr?.score?.genre || 'page score';
    const bpm = tr?.score?.bpm ? ` · ${Math.round(tr.score.bpm)}` : '';
    this.scoreBtn.replaceChildren(h('span', { style: { color: 'var(--ink3)' }, html: icon('music', { size: 14 }) }), h('span.p-k', 'Score'), h('span.p-v', genre + bpm), h('span.p-chev', { html: icon('chevronDown', { size: 14 }) }));
    this.undoBtn.disabled = !state.canUndo; this.redoBtn.disabled = !state.canRedo;
    const named = (verb, label) => (label ? `${verb} ${label.length > 32 ? label.slice(0, 31) + '…' : label}` : verb);
    this.undoBtn.dataset.tip = named('Undo', state.undoLabel); this.undoBtn.setAttribute('aria-label', this.undoBtn.dataset.tip);
    this.redoBtn.dataset.tip = named('Redo', state.redoLabel); this.redoBtn.setAttribute('aria-label', this.redoBtn.dataset.tip);
  }

  // ---------------------------------------------------------------- style
  styleMenu() {
    const p = state.project; if (!p) return;
    const cur = state.edit?.style || null, pageStyle = state.project?.storyboard?.style;
    const item = (name, sub, onPick, { checked, locked, meta } = {}) => h('button.mi' + (locked ? '.locked' : ''), { type: 'button', role: 'menuitemradio', 'aria-checked': checked ? 'true' : 'false', onclick: onPick },
      h('span.mi-check', { html: icon('check', { size: 14 }) }), swatch(name), h('span.mi-t', h('span.mi-name', pretty(name)), sub ? h('span.mi-sub', sub) : null),
      locked ? h('span.pro-badge', 'PRO') : meta ? h('span.mi-meta', meta) : null, locked ? h('span.lock', { html: icon('lock', { size: 14 }) }) : null);
    const locked = p.locked.filter((x) => x.kind === 'style');
    const packs = p.styles.filter((s) => s.source !== 'builtin');
    const panel = h('div', { role: 'menu', 'aria-label': 'Style' },
      h('div.menu-h', 'Style'),
      h('button.mi', { type: 'button', role: 'menuitemradio', 'aria-checked': !cur ? 'true' : 'false', onclick: () => { closePopover(); this.hooks.setStyle(null); } },
        h('span.mi-check', { html: icon('check', { size: 14 }) }), swatch(pageStyle || 'classic'), h('span.mi-t', h('span.mi-name', 'The page’s own'), h('span.mi-sub', pageStyle ? `${pageStyle}, as the page was written` : 'as the page was written'))),
      h('div.menu-sep'),
      ...p.styles.filter((s) => s.source === 'builtin').map((s) => item(s.name, s.genre ? `${s.genre} score` : null, () => { closePopover(); this.hooks.setStyle(s.name); }, { checked: cur === s.name })),
      packs.length ? h('div.menu-h', 'Installed packs') : null,
      ...packs.map((s) => item(s.name, s.summary || s.title || s.source, () => { closePopover(); this.hooks.setStyle(s.name); }, { checked: cur === s.name, meta: s.source })),
      locked.length ? h('div.menu-h', h('span', 'Styles Pro'), h('span.pro', { html: icon('lock', { size: 12 }) + 'not installed' })) : null,
      ...locked.map((x) => item(x.name, x.pack, () => this.buy(x.buy), { locked: true })),
      locked.length ? this.upsell('Get Styles Pro', 'Five more styles, each with its own motion', locked[0].buy) : null);
    popover(this.styleBtn, panel, { align: 'end' });
  }

  // ---------------------------------------------------------------- score
  scoreMenu() {
    const p = state.project; if (!p) return;
    const sc = state.edit?.score || null, tr = state.loaded?.tracks;
    const pick = (score) => () => { closePopover(); this.hooks.setScore(score); };
    const item = (name, sub, onPick, { checked, locked, meta } = {}) => h('button.mi' + (locked ? '.locked' : ''), { type: 'button', role: 'menuitemradio', 'aria-checked': checked ? 'true' : 'false', onclick: onPick },
      h('span.mi-check', { html: icon('check', { size: 14 }) }), h('span', { style: { color: locked ? 'var(--ink4)' : 'var(--ink3)' }, html: icon(locked ? 'music' : 'wave', { size: 16 }) }),
      h('span.mi-t', h('span.mi-name', pretty(name)), sub ? h('span.mi-sub', sub) : null), locked ? h('span.pro-badge', 'PRO') : meta ? h('span.mi-meta', meta) : null, locked ? h('span.lock', { html: icon('lock', { size: 14 }) }) : null);
    const builtin = p.scores.filter((s) => !s.preset && s.source === 'builtin'), presets = p.scores.filter((s) => s.preset);
    const locked = p.locked.filter((x) => x.kind === 'score');
    const panel = h('div', { role: 'menu', 'aria-label': 'Score' },
      h('div.menu-h', 'Score'),
      item('The page’s own', tr?.score ? `${tr.score.genre || 'score'} · ${Math.round(tr.score.bpm)} bpm${tr.score.key ? ` · ${tr.score.key}${tr.score.scale === 'minor' ? 'm' : ''}` : ''}` : 'as the page was written', pick(null), { checked: !sc }),
      h('div.menu-sep'),
      h('div.menu-h', 'Genres'),
      // a genre plays at the bpm it shows here (sent with it); its key stays the page's own
      ...builtin.map((s) => item(s.name, GENRE_NOTE[s.genre || s.name] || s.genre, pick(genreScore(s)), { checked: !sc?.preset && sc?.genre === (s.genre || s.name), meta: s.bpm ? `${s.bpm} bpm` : null })),
      presets.length ? h('div.menu-h', 'Installed presets') : null,
      ...presets.map((s) => item(s.title || pretty(s.name), s.summary || [s.genre, s.key && `${s.key}${s.scale === 'minor' ? 'm' : ''}`].filter(Boolean).join(' · '), pick({ preset: s.name }), { checked: sc?.preset === s.name, meta: s.bpm ? `${s.bpm} bpm` : s.source })),
      locked.length ? h('div.menu-h', h('span', 'Scores Pro'), h('span.pro', { html: icon('lock', { size: 12 }) + 'not installed' })) : null,
      ...locked.map((x) => item(x.name, x.genre || x.pack, () => this.buy(x.buy), { locked: true })),
      locked.length ? this.upsell('Get Scores Pro', 'Six scores, each with its own band', locked[0].buy) : null);
    popover(this.scoreBtn, panel, { align: 'end' });
  }
  upsell(title, sub, href) {
    return h('a.upsell', { href, target: '_blank', rel: 'noopener', role: 'menuitem', onclick: () => closePopover() }, h('span', { html: icon('sparkle', { size: 16 }) }), h('span.u-t', h('b', title), h('span', sub)), h('span', { html: icon('external', { size: 14 }) }));
  }
  buy(url) { closePopover(); if (url) window.open(url, '_blank', 'noopener'); }

  // ---------------------------------------------------------------- render
  /** The format the Render button renders: the one on screen. */
  renderFormat() { const f = state.format; return { f, size: FORMAT_SIZE[f] || f }; }
  active() { return state.renders.find((r) => r.state === 'running') || state.renders.find((r) => r.state === 'queued'); }
  syncRender() {
    const r = this.active(), b = this.renderBtn;
    const queued = state.renders.filter((x) => x.state === 'queued').length;
    const { f, size } = this.renderFormat();
    if (!r) { b.classList.remove('busy'); b.innerHTML = icon('render', { size: 15 }) + `<span>Render</span><span class="fmt">${f}</span>`; b.setAttribute('aria-label', `Render the video, ${f} (${size})`); b.dataset.tip = `Render ${f} · ${size} · MP4`; }
    else {
      const p = r.state === 'running' && r.progress != null ? r.progress : null, C = 2 * Math.PI * 6;
      b.classList.add('busy');
      const ring = `<svg class="ring${p == null ? ' spin' : ''}" viewBox="0 0 16 16" aria-hidden="true"><circle class="bg" cx="8" cy="8" r="6"/><circle class="fg" cx="8" cy="8" r="6" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - (p ?? 0.28))).toFixed(2)}"/></svg>`;
      const label = r.state === 'queued' ? 'Queued' : p == null ? 'Starting' : `${Math.floor(p * 100)}%`;
      b.innerHTML = ring + `<span class="pct">${label}</span>`;
      b.setAttribute('aria-label', `Rendering, ${label}. Open the renders`);
    }
    const n = state.renders.filter((x) => x.state === 'done').length + queued;
    this.drawerBtn.innerHTML = icon('stack') + (n ? `<span class="badge">${n > 9 ? '9+' : n}</span>` : '');
  }
  renderClick() { if (this.active()) this.drawer(); else this.hooks.render(); }

  drawer() {
    if (this.drawerPanel) { closePopover(); return; }
    this.drawerPanel = h('div.drawer', { role: 'dialog', 'aria-label': 'Renders' });
    this.fillDrawer();
    popover(this.drawerBtn, this.drawerPanel, { align: 'end', onClose: () => { this.drawerPanel = null; } });
  }
  fillDrawer() {
    const d = this.drawerPanel; if (!d) return;
    const list = [...state.renders].sort((a, b) => (b.at || 0) - (a.at || 0));
    const blur = h('button.switch', { type: 'button', role: 'switch', 'aria-checked': this.hooks.motionBlur() ? 'true' : 'false', 'aria-label': 'Motion blur', onclick: () => { this.hooks.setMotionBlur(!this.hooks.motionBlur()); blur.setAttribute('aria-checked', this.hooks.motionBlur() ? 'true' : 'false'); } });
    const rows = list.map((r) => {
      const name = (r.file || r.url || r.id || '').split(/[\\/]/).pop();
      const actions = h('div.ractions');
      if (r.state === 'done' && r.url) actions.append(h('button.icon-btn.sm', { type: 'button', 'aria-label': `Play ${name}`, 'data-tip': 'Play', html: icon('play', { size: 14 }), onclick: () => this.play(r) }));
      if (r.state === 'done' && r.file && this.hooks.exportRender) actions.append(h('button.icon-btn.sm', { type: 'button', 'aria-label': `Export ${name} for posting`, 'aria-expanded': this.exportOpen === r.id ? 'true' : 'false', 'data-tip': 'Export for X, LinkedIn, a GIF…', html: icon('external', { size: 14 }), onclick: () => { this.exportOpen = this.exportOpen === r.id ? null : r.id; this.fillDrawer(); } }));
      if (r.state === 'done' && r.file) actions.append(h('button.icon-btn.sm', { type: 'button', 'aria-label': `Reveal ${name}`, 'data-tip': 'Copy its path', html: icon('folder', { size: 14 }), onclick: () => this.hooks.reveal(r) }));
      if (r.state === 'running' || r.state === 'queued') actions.append(h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Cancel the render', 'data-tip': 'Cancel', html: icon('close', { size: 14 }), onclick: () => this.hooks.cancelRender(r) }));
      if (r.state === 'failed' && !r.cancelled) actions.append(h('button.icon-btn.sm', { type: 'button', 'aria-label': 'Try again', 'data-tip': 'Try again', html: icon('refresh', { size: 14 }), onclick: () => this.hooks.render({ format: r.format, motionBlur: r.motionBlur }) }));
      const ic = { done: 'film', failed: r.cancelled ? 'close' : 'warning', running: 'render', queued: 'clock' }[r.state] || 'film';
      const pct = r.progress != null ? Math.round(r.progress * 100) : null;
      const meta = r.state === 'running' ? (pct == null ? 'Starting the browser…' : `${pct}% · frame ${r.frame} of ${r.frames}`) : r.state === 'queued' ? 'Waiting for the render before it' : r.state === 'done' ? `${r.duration ? clock(r.duration, 1) + ' · ' : ''}${ago(r.finished || r.at)}` : r.cancelled ? `Cancelled · ${ago(r.finished || r.at)}` : `Failed · ${ago(r.finished || r.at)}`;
      return h('div.rrow.' + r.state, h('div.rthumb', { html: icon(ic, { size: 16 }) }),
        h('div', { style: { minWidth: 0 } }, h('div.rname' + (r.state === 'done' ? '' : '.plain'), { title: r.file || '' }, r.state === 'done' ? name : r.state === 'queued' ? 'Queued render' : r.state === 'running' ? 'Rendering' : 'Render'),
          h('div.rmeta', h('span.tag', { style: { height: '17px', fontSize: '10.5px' } }, r.format), r.motionBlur ? h('span.tag', { style: { height: '17px', fontSize: '10.5px' } }, 'blur') : null, h('span', meta)),
          r.state === 'running' || r.state === 'queued' ? h('div.bar' + (pct == null ? '.indet' : ''), h('i', { style: { width: `${pct ?? 0}%` } })) : null,
          r.state === 'failed' && !r.cancelled && r.error ? h('div.rerr', r.error) : null,
          r.state === 'done' ? this.exportsOf(r) : null),
        actions);
    });
    d.replaceChildren(
      h('div.drawer-h', h('h3', 'Renders'), h('button.btn.sm.primary', { type: 'button', onclick: () => this.hooks.render(), html: icon('render', { size: 14 }) + `Render ${state.format}` })),
      h('div.drawer-opts', h('span', { html: icon('film', { size: 14 }) }), h('span.grow', { title: 'The format on screen renders. Switch it with 16:9 · 9:16 · 1:1 at the top.' }, `Renders ${state.format} · ${FORMAT_SIZE[state.format] || ''} · 30 fps · MP4`), h('span', 'Motion blur'), blur),
      list.length ? h('div.rlist', rows) : h('div.drawer-empty', h('div', { html: icon('film', { size: 28 }) }), 'No renders yet. Render writes an MP4 to out/ next to the page.'));
  }
  /** A render's exports (export presets, lib/export.mjs): the presets to pick, the progress, the files. */
  exportsOf(r) {
    const x = r.exporting, files = r.exports || [], open = this.exportOpen === r.id;
    if (!open && !x && !files.length) return null;
    const MB = 1024 * 1024, size = (b) => (b < MB ? `${Math.round(b / 1024)} KB` : `${(b / MB).toFixed(1)} MB`);
    const PRE = [['gif', 'README GIF', 'under 10 MB'], ['ph-gif', 'Product Hunt GIF', '1270×760, under 3 MB'], ['x', 'X', 'H.264, ≤ 2:20'], ['linkedin', 'LinkedIn', 'H.264, 30 fps'], ['thumbnail', 'Thumbnail', '1280×720 + 1200×630']];
    const go = (presets) => { this.exportOpen = null; this.hooks.exportRender(r, presets); };
    return h('div.rexp',
      open && !x ? h('div.rexp-pick', { role: 'group', 'aria-label': 'Export presets' },
        ...PRE.map(([id, t, sub]) => h('button.rexp-p', { type: 'button', onclick: () => go([id]) }, h('b', t), h('span', sub))),
        h('button.rexp-p.all', { type: 'button', onclick: () => go(PRE.map((p) => p[0])) }, h('b', 'All five'), h('span', 'one after another'))) : null,
      x ? (x.failed ? h('div.rerr', `Export failed: ${x.error}`) : h('div.rexp-run', h('span', `Exporting ${(PRE.find((p) => p[0] === x.preset) || [, x.preset])[1]}… ${Math.round((x.progress || 0) * 100)}%`), h('div.bar', h('i', { style: { width: `${Math.round((x.progress || 0) * 100)}%` } })))) : null,
      files.length ? h('div.rexp-files', ...files.map((f) => h('a.rexp-f', { href: f.url, target: '_blank', rel: 'noopener', title: f.file, download: f.file.split(/[\\/]/).pop() },
        h('b', f.title), h('span', `${f.width}×${f.height}${f.seconds ? ` · ${f.seconds.toFixed(1)}s` : ''} · ${size(f.bytes)}${f.trimmed ? ' · shortened' : ''}`)))) : null);
  }
  play(r) {
    closePopover();
    const v = h('video', { src: r.url, controls: true, autoplay: true, playsinline: true });
    const m = modal(h('div.player', h('div.modal-h', h('h2', (r.file || r.url).split(/[\\/]/).pop()), h('button.icon-btn', { type: 'button', 'aria-label': 'Close', html: icon('close'), onclick: () => m.close() })), v), { label: 'Play the render' });
  }
}
export { emit };
