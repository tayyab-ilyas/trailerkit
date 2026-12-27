// The timeline: a ruler and six lanes drawn on two canvases (the content, and an overlay for the
// playhead, hover, snapping and drag feedback, which redraws every frame without touching the rest),
// sharp at any devicePixelRatio. Track headers are DOM, so their buttons are real buttons.
import { state, emit, on, FPS, clamp, timecode, clock, roleColor, moodColor, SFX_COLOR, rgba, shade, lighten, reducedMotion } from './state.js';
import { layout, trimIn, trimOut, retime, moveClips, moveItems, SPEED_MIN, SPEED_MAX, warp } from './edit.js';
import { peakAt } from './audio.js';
import { toLoaded } from './model.js';
import { icon } from './icons.js';
import { h } from './ui.js';

const SANS = '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", Inter, Roboto, sans-serif';
const MONO = 'ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", Menlo, Consolas, monospace';
const NOTEC = { open: '#ffd166', answered: '#ff7a47', done: '#6fd39a' };
const RULER = 34, RULER_LABEL = 12.5, KNOB = 20, PADL = 16, PADR = 200, SNAP_PX = 8, EDGE_PX = 7;
const GONE = '#f2555a';
const ACCENT = '#ff5a1f', SNAPC = '#ffc6ad', DROPC = '#ffbf5a', VOICEC = '#6fd3a8', CAMC = '#9aa7bd', TEXTC = '#e9e4d8', FXC = '#ff7ad9';

export const LANES = [
  { id: 'scenes', name: 'Scenes', icon: 'scenes', base: 82, min: 54 },
  { id: 'camera', name: 'Camera', icon: 'camera', base: 30, min: 22 },
  { id: 'text', name: 'Text', icon: 'text', base: 30, min: 22 },
  { id: 'effects', name: 'Effects', icon: 'effects', base: 34, min: 24, audio: 'sfx' },
  { id: 'voice', name: 'Voice', icon: 'voice', base: 50, min: 30, audio: 'voice' },
  { id: 'music', name: 'Music', icon: 'music', base: 58, min: 34, audio: 'music' },
];

const now = () => performance.now();
const ease = (k) => 1 - Math.pow(1 - k, 3);

export class Timeline {
  constructor(root, hooks) {
    this.root = root; this.hooks = hooks;
    this.pps = 30; this.scrollX = 0; this.w = 0; this.h = 0; this.dpr = 1;
    this.view = null; this.drag = null; this.hover = null; this.snap = null; this.snapFlash = 0;
    this.imgs = new Map(); this.uids = []; this.uidClips = []; this.uidN = 0; this.anim = new Map();
    this.lanes = LANES.map((l) => ({ ...l, y: 0, h: l.base }));
    this.fitted = false; this.zoomAnim = null; this.pointer = null; this.userZoomAt = -1e9; this.postered = false;
    // the filmstrip's frames: the set for the look on screen, and the one before it while the new one fills
    this.ts = { cur: { key: null, list: [], tol: 0.5 }, prev: null };
    this.build();
    on('time', () => this.overlay());
    on('selection loop', () => this.draw());
    on('thumbs', () => { this.syncThumbs(); this.draw(); });
    on('edit mixer', () => this.headerState());
  }

  // ---------------------------------------------------------------- DOM
  build() {
    this.heads = h('div.tl-heads', { role: 'list', 'aria-label': 'Tracks' });
    this.headCorner = h('div.tl-head-corner', h('span.tl-corner-tc', { id: 'tl-corner-tc' }, '00:00:00'));
    this.heads.append(this.headCorner);
    this.headRows = this.lanes.map((l) => {
      const btns = l.audio ? [
        h('button.lane-btn', { type: 'button', 'data-act': 'mute', 'data-kind': l.audio, 'aria-pressed': 'false', 'aria-label': `Mute ${l.name.toLowerCase()} in preview and render`, 'data-tip': `Mute ${l.name.toLowerCase()} · preview and render`, html: icon('speaker', { size: 14 }) }),
        h('button.lane-btn', { type: 'button', 'data-act': 'solo', 'data-kind': l.audio, 'aria-pressed': 'false', 'aria-label': `Solo ${l.name.toLowerCase()} in the preview`, 'data-tip': `Solo ${l.name.toLowerCase()} · preview only`, html: icon('solo', { size: 14 }) }),
      ] : [];
      const row = h('div.tl-head', { role: 'listitem', dataset: { lane: l.id } },
        h('span.lane-ic', { html: icon(l.icon, { size: 15 }) }),
        h('div.lane-txt', h('span.lane-name', l.name), h('span.lane-meta', { 'data-meta': l.id }, '')),
        h('div.lane-btns', btns));
      for (const b of btns) b.addEventListener('click', () => (b.dataset.act === 'mute' ? this.hooks.toggleMute(b.dataset.kind) : this.hooks.toggleSolo(b.dataset.kind)));
      this.heads.append(row);
      return row;
    });
    this.canvasBox = h('div.tl-canvas', { tabindex: '0', role: 'application', 'aria-label': 'Timeline. Left and right arrows move the playhead; Alt with an arrow selects the previous or next clip; S splits at the playhead; Delete removes the selected clip.', 'aria-roledescription': 'timeline' });
    this.base = h('canvas.tl-base'); this.over = h('canvas.tl-over');
    this.canvasBox.append(this.base, this.over);
    this.navBox = h('div.tl-nav', { 'aria-hidden': 'true' });
    this.navCanvas = h('canvas.tl-nav-canvas');
    this.navThumb = h('div.tl-nav-thumb');
    this.navBox.append(this.navCanvas, this.navThumb);
    this.root.append(h('div.tl-main', this.heads, h('div.tl-right', this.canvasBox, this.navBox)));
    this.bctx = this.base.getContext('2d'); this.octx = this.over.getContext('2d'); this.nctx = this.navCanvas.getContext('2d');
    new ResizeObserver(() => this.resize()).observe(this.canvasBox);
    this.bind();
  }

  resize() {
    const r = this.canvasBox.getBoundingClientRect(); if (!r.width) return;
    this.dpr = Math.max(1, devicePixelRatio || 1); this._hatch = null;
    this.w = Math.floor(r.width); this.h = Math.floor(r.height);
    for (const c of [this.base, this.over]) { c.width = Math.round(this.w * this.dpr); c.height = Math.round(this.h * this.dpr); c.style.width = this.w + 'px'; c.style.height = this.h + 'px'; }
    const nr = this.navBox.getBoundingClientRect();
    this.navCanvas.width = Math.round(nr.width * this.dpr); this.navCanvas.height = Math.round(nr.height * this.dpr);
    this.navCanvas.style.width = nr.width + 'px'; this.navCanvas.style.height = nr.height + 'px';
    const wasFit = this.fitted && Math.abs(this.pps - this.lastFit) < 1e-6;
    this.laneLayout();
    if ((!this.fitted || wasFit) && this.view) this.fit(false);
    this.clampScroll(); this.draw();
  }

  laneLayout() {
    const avail = this.h - RULER, sum = this.lanes.reduce((s, l) => s + l.base, 0), extra = avail - sum;
    for (const l of this.lanes) l.h = l.base;
    if (extra > 0) { const grow = { scenes: 0.5, voice: 0.2, music: 0.3 }; for (const l of this.lanes) if (grow[l.id]) l.h += Math.floor(extra * grow[l.id]); }
    else if (extra < 0) {
      const flex = this.lanes.reduce((s, l) => s + (l.base - l.min), 0);
      for (const l of this.lanes) l.h = Math.max(l.min, Math.round(l.base + (extra * (l.base - l.min)) / flex));
    }
    let y = RULER; for (const l of this.lanes) { l.y = y; y += l.h; }
    this.headCorner.style.height = RULER + 'px';
    this.headRows.forEach((row, i) => (row.style.height = this.lanes[i].h + 'px'));
  }

  headerState() {
    const m = state.edit?.mute || {};
    for (const b of this.heads.querySelectorAll('.lane-btn')) {
      const k = b.dataset.kind, isOn = b.dataset.act === 'mute' ? !!m[k] : state.solo.has(k);
      b.setAttribute('aria-pressed', isOn ? 'true' : 'false'); b.classList.toggle('on', isOn);
      if (b.dataset.act === 'mute') b.innerHTML = icon(isOn ? 'speakerOff' : 'speaker', { size: 14 });
    }
    for (const row of this.headRows) { const l = LANES.find((x) => x.id === row.dataset.lane); if (l.audio) row.classList.toggle('muted', !!m[l.audio] || (state.solo.size > 0 && !state.solo.has(l.audio))); }
  }
  setMeta(meta) { for (const [k, v] of Object.entries(meta)) { const el = this.heads.querySelector(`[data-meta="${k}"]`); if (el && el.textContent !== v) { el.textContent = v; el.title = v; } } } // the title shows what an ellipsis cuts

  // ---------------------------------------------------------------- data
  setView(view) {
    const prevD = this.view?.D, wasFit = this.fitted && this.w && Math.abs(this.pps - this.lastFit) < 1e-6;
    const changed = prevD != null && Math.abs(prevD - view.D) > 1e-6;
    this.view = view;
    this.syncUids(view.lay);
    if (!this.fitted && this.w) this.fit(false);
    else if (changed && this.w && !this.drag && !this.userZooming()) {
      // a timeline zoomed to fit stays fitted when the edit changes the video's length, and one the
      // video no longer fills half of (an edit.json of two clips, say) fits it again
      if (wasFit || view.D * this.pps < (this.w - PADL - 40) * 0.5) this.fit(false);
    }
    this.clampScroll(); this.draw();
    if (changed) emit('view', { pps: this.pps }); // the zoom range depends on the length
    this.poster(view);
  }
  /** A zoom the user is making (a wheel, a pinch, the buttons or the slider, or its animation). */
  userZooming() { return !!this.zoomAnim || now() - this.userZoomAt < 400; }
  /**
   * The first frame of a video is often nearly black: on the first load the playhead starts in the
   * middle of the selected clip, else of the first one, so the preview shows the video.
   */
  poster(view) {
    if (this.postered || !view.lay.length) return;
    this.postered = true;
    if (state.time > 1e-6 || state.playing) return;
    const k = state.sel.size === 1 ? [...state.sel][0] : 0, c = view.lay[k] || view.lay[0];
    this.hooks.seek(Math.round((c.start + c.len / 2) * FPS) / FPS);
  }
  syncUids(lay) {
    const old = this.uidClips || [], used = new Set(), out = [];
    lay.forEach((c) => {
      let k = old.findIndex((o, i) => !used.has(i) && o.scene === c.scene && Math.abs(o.in - c.in) < 1e-6 && Math.abs(o.out - c.out) < 1e-6);
      if (k < 0) k = old.findIndex((o, i) => !used.has(i) && o.scene === c.scene && (Math.abs(o.in - c.in) < 1e-6 || Math.abs(o.out - c.out) < 1e-6));
      if (k >= 0) { used.add(k); out.push(this.uids[k]); } else out.push('u' + ++this.uidN);
    });
    this.uids = out; this.uidClips = lay.map((c) => ({ scene: c.scene, in: c.in, out: c.out }));
  }

  // ---------------------------------------------------------------- geometry
  get D() { return this.view?.D || 1; }
  X(T) { return PADL + T * this.pps - this.scrollX; }
  T(x) { return (x + this.scrollX - PADL) / this.pps; }
  contentW() { return PADL + this.D * this.pps + PADR; }
  minPps() { return Math.max(2, (this.w - PADL - 60) / this.D / 3); }
  maxPps() { return FPS * 48; }
  clampScroll() { this.scrollX = clamp(this.scrollX, 0, Math.max(0, this.contentW() - this.w)); }
  fitPps() { return Math.max(1, (this.w - PADL - 40) / this.D); }
  fit(animate = true) { if (!this.w || !this.view) return; this.fitted = true; this.lastFit = this.fitNow(); this.zoomTo(this.fitPps(), 0, animate, 0, false); }
  /** The zoom that fits the video as it is now. */
  fitNow() { return clamp(this.fitPps(), this.minPps(), this.maxPps()); }
  zoomBy(f, anchorX = null, animate = true) { this.zoomTo(this.pps * f, anchorX ?? clamp(this.X(state.time), 0, this.w), animate); }
  zoomTo(pps, anchorX = 0, animate = true, toScroll = null, user = true) {
    if (user) this.userZoomAt = now();
    pps = clamp(pps, this.minPps(), this.maxPps());
    const Ta = this.T(anchorX), target = { pps, scroll: toScroll ?? Ta * pps + PADL - anchorX };
    if (!animate || reducedMotion()) { this.zoomAnim = null; this.pps = target.pps; this.scrollX = target.scroll; this.clampScroll(); this.draw(); emit('view', { pps: this.pps }); return; }
    this.zoomAnim = { from: { pps: this.pps, scroll: this.scrollX }, to: target, t0: now(), dur: 180 };
    this.tickZoom();
  }
  tickZoom() {
    const z = this.zoomAnim; if (!z) return;
    const k = ease(clamp((now() - z.t0) / z.dur, 0, 1));
    this.pps = Math.exp(Math.log(z.from.pps) + (Math.log(z.to.pps) - Math.log(z.from.pps)) * k);
    this.scrollX = z.from.scroll + (z.to.scroll - z.from.scroll) * k; this.clampScroll();
    this.draw(); emit('view', { pps: this.pps });
    if (k < 1) requestAnimationFrame(() => this.tickZoom()); else this.zoomAnim = null;
  }
  /** Keep the playhead on screen while playing: a page at a time. */
  follow(T) { const x = this.X(T); if (x > this.w - 24 || x < 0) { this.scrollX = T * this.pps + PADL - Math.max(40, this.w * 0.12); this.clampScroll(); this.draw(); } }
  reveal(T) { const x = this.X(T); if (x < 30 || x > this.w - 30) { this.scrollX = T * this.pps + PADL - this.w / 2; this.clampScroll(); this.draw(); } }
  laneAt(y) { return this.lanes.find((l) => y >= l.y && y < l.y + l.h) || null; }
  lane(id) { return this.lanes.find((l) => l.id === id); }
  current() { return this.drag?.view || this.view; }

  /** Rects of the clips as drawn: [{ i, uid, x0, x1, c, born }] with drag offsets and easing. */
  clipRects(v) {
    const d = this.drag, t = now(), out = [];
    v.lay.forEach((c, i) => {
      let a = c.start, b = c.start + c.len;
      if (d?.mode === 'trim' && d.edge === 'in') { const o = d.origLay[i]; a = o.start; b = o.start + o.len; if (i === d.k) a += d.visIn; }
      const uid = d?.uids ? d.uids[i] : this.uids[i];
      const moving = d?.mode === 'move' && d.gset.has(uid);
      const pinned = moving || ((d?.mode === 'trim' || d?.mode === 'speed') && i === d.k);
      let an = this.anim.get(uid), x0, x1;
      if (!an) { an = { a, b, born: this.drawnOnce ? t : 0 }; this.anim.set(uid, an); }
      if (pinned || reducedMotion()) { an.a = a; an.b = b; an.to = null; }
      else if (Math.abs(an.a - a) > 1e-4 || Math.abs(an.b - b) > 1e-4) {
        if (!an.to || Math.abs(an.to.a - a) > 1e-6 || Math.abs(an.to.b - b) > 1e-6) { an.from = { a: an.a, b: an.b }; an.to = { a, b }; an.t0 = t; }
        const k = ease(clamp((t - an.t0) / 200, 0, 1));
        an.a = an.from.a + (a - an.from.a) * k; an.b = an.from.b + (b - an.from.b) * k;
        if (k < 1) this.again = true; else { an.a = a; an.b = b; an.to = null; }
      }
      x0 = this.X(an.a); x1 = this.X(an.b);
      // the group being moved follows the pointer, its clips back to back in their order
      if (moving) { const wpx = this.X(b) - this.X(a); x0 = this.groupX(d) + d.offs.get(uid) * this.pps; x1 = x0 + wpx; }
      out.push({ i, uid, x0, x1, c, born: an.born });
    });
    return out;
  }

  // ---------------------------------------------------------------- drawing
  draw() { if (this.raf) return; this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); this.paintOverlay(); }); }
  overlay() { if (this.raf || this.oraf) return; this.oraf = requestAnimationFrame(() => { this.oraf = 0; this.paintOverlay(); }); }

  paint() {
    const ctx = this.bctx, W = this.w, H = this.h; if (!W) return;
    this.again = false;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const v = this.current();
    for (const [i, l] of this.lanes.entries()) { ctx.fillStyle = i === 0 ? '#151515' : i % 2 ? '#131313' : '#141414'; ctx.fillRect(0, l.y, W, l.h); ctx.fillStyle = '#1e1e1e'; ctx.fillRect(0, l.y + l.h - 1, W, 1); }
    if (!v) {
      this.paintRuler(ctx, null);
      if (!this.idle) { this.skeleton(ctx); return; }
      ctx.font = `500 12px ${SANS}`; ctx.fillStyle = '#5a5853'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(this.idle, W / 2, RULER + (H - RULER) / 2); ctx.textAlign = 'left';
      return;
    }
    const xEnd = this.X(v.D);
    this.grid(ctx, v);
    const L = state.loop;
    if (L.in != null && L.out != null && L.out > L.in) { ctx.fillStyle = L.on ? 'rgba(255,90,31,.045)' : 'rgba(255,255,255,.018)'; ctx.fillRect(this.X(L.in), RULER, this.X(L.out) - this.X(L.in), H - RULER); }
    // past the end, under the clips: a clip dragged out there stays visible
    if (xEnd < W) { ctx.fillStyle = this.hatch(ctx); ctx.fillRect(xEnd, RULER, W - xEnd, H - RULER); ctx.fillStyle = 'rgba(255,255,255,.09)'; ctx.fillRect(Math.round(xEnd), RULER, 1, H - RULER); }
    this.lanesContent(ctx, v);
    this.paintRuler(ctx, v);
    this.paintNav(v);
    this.drawnOnce = true;
    if (this.again) this.draw();
  }

  skeleton(ctx) {
    const t = now() / 1000;
    for (const l of this.lanes) {
      let x = PADL, k = 0;
      while (x < this.w) { const wd = 70 + ((k * 97 + l.y * 3) % 150); ctx.fillStyle = `rgba(255,255,255,${(0.03 + (reducedMotion() ? 0 : 0.015 * Math.sin(t * 2.4 - k * 0.6))).toFixed(3)})`; ctx.beginPath(); ctx.roundRect(x, l.y + 6, wd, l.h - 12, 5); ctx.fill(); x += wd + 4; k++; }
    }
    if (!reducedMotion()) requestAnimationFrame(() => !this.view && !this.idle && this.draw());
  }
  hatch(ctx) {
    if (this._hatch) return this._hatch;
    const c = document.createElement('canvas'), s = Math.round(7 * this.dpr); c.width = c.height = s;
    const x = c.getContext('2d'); x.fillStyle = '#101010'; x.fillRect(0, 0, s, s); x.strokeStyle = 'rgba(255,255,255,.04)'; x.lineWidth = this.dpr;
    x.beginPath(); x.moveTo(-1, s + 1); x.lineTo(s + 1, -1); x.stroke();
    this._hatch = ctx.createPattern(c, 'repeat'); this._hatch.setTransform(new DOMMatrix([1 / this.dpr, 0, 0, 1 / this.dpr, 0, 0]));
    return this._hatch;
  }
  beatLen(v) { const bpm = v?.score?.bpm; return bpm > 0 ? 60 / bpm : null; }
  grid(ctx, v) {
    const B = this.beatLen(v); if (!B) return;
    const bpx = B * this.pps, t0 = Math.max(0, this.T(0)), t1 = Math.min(v.D, this.T(this.w));
    const beats = bpx >= 8; if (bpx * 4 < 8) return;
    const step = beats ? B : B * 4;
    for (let k = Math.floor(t0 / step); k * step <= t1; k++) {
      const t = k * step, beat = Math.round(t / B), bar = beat % 4 === 0;
      ctx.fillStyle = bar ? (beat % 16 === 0 ? 'rgba(255,255,255,.07)' : 'rgba(255,255,255,.045)') : 'rgba(255,255,255,.02)';
      ctx.fillRect(Math.round(this.X(t)), RULER, 1, this.h - RULER);
    }
  }

  // The ruler: one row of labels (the times; the bars, dimmer, where they fit between them), ticks
  // under it, the loop on its top edge, and below the labels the playhead's knob, which so never
  // covers one.
  paintRuler(ctx, v) {
    const W = this.w;
    ctx.fillStyle = '#171717'; ctx.fillRect(0, 0, W, RULER);
    ctx.fillStyle = '#272727'; ctx.fillRect(0, RULER - 1, W, 1);
    if (!v) return;
    ctx.textBaseline = 'middle';
    const L = state.loop, loopSet = L.in != null && L.out != null && L.out > L.in;
    if (loopSet) { const a = this.X(L.in), b = this.X(L.out); ctx.fillStyle = L.on ? 'rgba(255,90,31,.09)' : 'rgba(255,255,255,.035)'; ctx.fillRect(a, 0, b - a, RULER - 1); }
    const steps = [1 / FPS, 2 / FPS, 5 / FPS, 10 / FPS, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];
    const major = steps.find((s) => s * this.pps >= 78) || 120;
    const subs = major < 1 ? Math.max(1, Math.round(major * FPS)) : ({ 1: this.pps >= 300 ? 10 : 4, 2: 4, 5: 5, 10: 5, 15: 3, 30: 6, 60: 4, 120: 4 })[major];
    const minor = major / subs;
    const t0 = Math.max(0, this.T(-50)), t1 = Math.min(v.D, this.T(W + 4));
    const taken = []; // the x ranges of the time labels: a bar number never sits on one
    ctx.font = `500 10px ${MONO}`;
    for (let k = Math.floor(t0 / minor); k * minor <= t1 + 1e-9; k++) {
      const t = k * minor, x = Math.round(this.X(t)), isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
      if (isMajor) {
        ctx.fillStyle = '#3d3b38'; ctx.fillRect(x, 4, 1, RULER - 5);
        const s = major < 1 ? timecode(t) : clock(t, 0), w = ctx.measureText(s).width;
        ctx.fillStyle = '#9a968f'; ctx.fillText(s, x + 4, RULER_LABEL); taken.push([x, x + 4 + w]);
      } else { ctx.fillStyle = '#2e2d2b'; ctx.fillRect(x, RULER - 5, 1, 4); }
    }
    const B = this.beatLen(v), barPx = B ? B * 4 * this.pps : 0;
    if (barPx >= 56) {
      // bars once they are far enough apart: a short tick at the top and the number, quietly; the
      // first one says what it counts
      ctx.font = `500 9px ${MONO}`;
      let first = true;
      for (let b = Math.max(0, Math.floor(this.T(0) / (4 * B))); b * 4 * B <= Math.min(v.D, this.T(W)); b++) {
        const x = Math.round(this.X(b * 4 * B)); if (x < -40) continue;
        ctx.fillStyle = '#4a4741'; ctx.fillRect(x, 0, 1, 5);
        const s = first ? `bar ${b + 1}` : String(b + 1), w = ctx.measureText(s).width, a = x + 3, z = a + w;
        if (taken.some(([p, q]) => a < q + 6 && z > p - 4)) continue;
        ctx.fillStyle = '#5f5c56'; ctx.fillText(s, a, RULER_LABEL + 0.5); first = false;
      }
    }
    if (loopSet) {
      const a = this.X(L.in), b = this.X(L.out);
      ctx.fillStyle = L.on ? ACCENT : '#77736c'; ctx.fillRect(a, 0, b - a, 2);
      for (const x of [a, b]) { ctx.beginPath(); ctx.roundRect(Math.round(x) - 2, 0, 4, 11, [0, 0, 2, 2]); ctx.fill(); }
    } else {
      ctx.fillStyle = '#a09a90';
      for (const t of [L.in, L.out]) if (t != null) { const x = Math.round(this.X(t)); ctx.beginPath(); ctx.roundRect(x - 2, 0, 4, 11, [0, 0, 2, 2]); ctx.fill(); }
    }
    if (v.drop != null) {
      const x = this.X(v.drop);
      if (x > -10 && x < W + 10) { ctx.save(); ctx.shadowColor = DROPC; ctx.shadowBlur = 8; ctx.fillStyle = DROPC; diamond(ctx, x, RULER - 4, 3.4); ctx.restore(); }
    }
    // the notes pinned on the timeline (notes.js): a flag each, by what the agent made of it
    for (const n of this.hooks.notes?.() || []) {
      const x = Math.round(this.X(n.at)); if (x < -10 || x > W + 10) continue;
      const hov = this.hover?.kind === 'note' && this.hover.item?.id === n.id, col = NOTEC[n.state] || NOTEC.open;
      ctx.save(); ctx.globalAlpha = n.state === 'done' ? 0.55 : 1;
      if (hov || n.id === this.hooks.noteFocus?.()) { ctx.shadowColor = col; ctx.shadowBlur = 10; }
      ctx.fillStyle = col; ctx.fillRect(x, RULER - 15, 1, 14);
      ctx.beginPath(); ctx.roundRect(x, RULER - 17, 9, 8, [1.5, 3, 3, 1.5]); ctx.fill();
      ctx.restore();
    }
  }
  /** The note whose flag is under the pointer in the ruler, or null. */
  noteAt(p) {
    if (p.y < RULER - 19) return null;
    let best = null, bd = 8;
    for (const n of this.hooks.notes?.() || []) { const d = Math.abs(this.X(n.at) + 4 - p.x); if (d < bd) { bd = d; best = n; } }
    return best;
  }

  lanesContent(ctx, v) {
    const W = this.w, vis = (a, b) => this.X(b) >= -2 && this.X(a) <= W + 2;
    const d = this.drag;
    // ---------- scenes
    const sl = this.lane('scenes'), y0 = sl.y + 7, ch = sl.h - 14;
    const rects = this.clipRects(v); this.rects = rects;
    const reviewing = !!this.hooks.reviewing?.();
    const isMoving = (r) => (d?.mode === 'move' && d.gset.has(r.uid) ? 1 : 0);
    const order = [...rects].sort((a, b) => isMoving(a) - isMoving(b));
    for (const r of order) {
      if (r.x1 < -4 || r.x0 > W + 4) continue;
      const moving = !!isMoving(r);
      // mid-move the clips are in their new order: the selection is the group being moved
      const selected = d?.mode === 'move' ? moving : state.sel.has(r.i);
      // while a proposal is reviewed: its changed clips stand out, the rest steps back
      const mark = reviewing ? this.hooks.reviewMark(r.i) : null;
      this.clip(ctx, r, y0 - (moving ? 3 : 0), ch, { selected: selected && !reviewing, hover: this.hover?.kind === 'clip' && this.hover.i === r.i && !d, moving,
        trimming: (d?.mode === 'trim' && d.k === r.i) ? d.edge : (d?.mode === 'speed' && d.k === r.i) ? 'speed' : null, mark, dim: reviewing && !mark });
    }
    if (reviewing) for (const g of this.hooks.reviewGaps?.() || []) this.gap(ctx, g, y0, ch);
    if (d?.mode === 'trim' && d.edge === 'in' && d.visIn < 0) {
      // extending the start: the clips after it move over on release
      const o = d.origLay[d.k]; ctx.setLineDash([3, 3]); ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.strokeRect(this.X(o.start) + 0.5, y0 + 0.5, 0, ch); ctx.setLineDash([]);
    }
    if (d?.mode === 'move' && d.insertX != null) { ctx.fillStyle = ACCENT; ctx.beginPath(); ctx.roundRect(Math.round(d.insertX) - 1, y0 - 5, 2, ch + 10, 1); ctx.fill(); }
    // ---------- camera
    const cl = this.lane('camera'), cy = cl.y + cl.h / 2, bh = Math.min(18, cl.h - 10);
    ctx.textBaseline = 'middle';
    let camEnd = -99; // where the last label ended: two moves at once never print over each other
    for (const m of v.camera) {
      if (!vis(m.at, m.at + m.dur)) continue;
      const x0 = this.X(m.at), x1 = this.X(m.at + m.dur), hov = this.hover?.kind === 'camera' && this.hover.item === m;
      if (x1 - x0 < 3) { ctx.fillStyle = rgba(CAMC, hov ? 1 : 0.7); diamond(ctx, x0, cy, hov ? 4.5 : 3.2); continue; }
      ctx.fillStyle = rgba(CAMC, hov ? 0.24 : 0.14); ctx.strokeStyle = rgba(CAMC, hov ? 0.7 : 0.38); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.roundRect(x0 + 0.5, cy - bh / 2 + 0.5, Math.max(2, x1 - x0 - 1), bh - 1, 4); ctx.fill(); ctx.stroke();
      if (x1 - x0 > 50 && x0 + 7 > camEnd) { ctx.font = `500 10px ${SANS}`; ctx.fillStyle = '#c3cad6'; this.text(ctx, camLabel(m), x0 + 7, cy + 0.5, x1 - x0 - 12); camEnd = x0 + 7 + Math.min(ctx.measureText(camLabel(m)).width, x1 - x0 - 12) + 4; }
    }
    if (!v.camera.length) this.emptyLane(ctx, cl, 'No camera moves');
    // ---------- text: the storyboard's captions per clip; the spoken captions as a strip
    const tl = this.lane('text'), ty = tl.y + 5, th = tl.h - 10 - (v.captions ? 4 : 0);
    let anyCap = false;
    for (const r of order) {
      const beat = this.hooks.beatOf(r.c.scene), caps = beat?.caption ? [].concat(beat.caption).filter(Boolean) : [];
      if (!caps.length) continue; anyCap = true;
      const wseg = (r.x1 - r.x0) / caps.length, moving = !!isMoving(r);
      caps.forEach((cp, j) => {
        const x0 = r.x0 + j * wseg + 2, x1 = r.x0 + (j + 1) * wseg - 2; if (x1 < 0 || x0 > W || x1 - x0 < 4) return;
        // the captions of clips being moved ride over the others: opaque, so the words never mix
        if (moving) { ctx.fillStyle = '#1d1c1a'; ctx.beginPath(); ctx.roundRect(x0, ty, x1 - x0, th, 4); ctx.fill(); }
        ctx.fillStyle = rgba(TEXTC, moving ? 0.1 : 0.075); ctx.strokeStyle = rgba(TEXTC, moving ? 0.32 : 0.18);
        ctx.beginPath(); ctx.roundRect(x0 + 0.5, ty + 0.5, x1 - x0 - 1, th - 1, 4); ctx.fill(); ctx.stroke();
        if (x1 - x0 > 26) { ctx.font = `500 10.5px ${SANS}`; ctx.fillStyle = '#d3cec3'; this.text(ctx, '“' + cp + '”', x0 + 7, ty + th / 2 + 0.5, x1 - x0 - 12); }
      });
    }
    if (v.captions) { const a = this.X(v.captions.at), b = this.X(v.captions.end); ctx.fillStyle = rgba(TEXTC, 0.3); ctx.beginPath(); ctx.roundRect(a, tl.y + tl.h - 6, Math.max(2, b - a), 2.5, 1.25); ctx.fill(); }
    if (!anyCap && !v.captions) this.emptyLane(ctx, tl, 'No captions');
    // ---------- effects
    const el = this.lane('effects'), ey = el.y + el.h / 2;
    for (const t of v.cuts) {
      const x = Math.round(this.X(t)); if (x < -4 || x > W + 4) continue;
      ctx.fillStyle = 'rgba(255,255,255,.2)'; ctx.fillRect(x, el.y + 5, 1, el.h - 10);
      ctx.fillStyle = 'rgba(255,255,255,.5)'; tri(ctx, x + 0.5, el.y + 4, 2.6, 1); tri(ctx, x + 0.5, el.y + el.h - 4, 2.6, -1);
    }
    // fx.js effects: a capsule over the effect's length in the lane's top band (sfx diamonds sit
    // on the centre line, cuts run the full height), its name inside once zoomed in
    const fh = clamp(Math.round(el.h * 0.26), 5, 9), fy = el.y + 3;
    let fxEnd = -99;
    for (const f of v.fx || []) {
      const x0 = this.X(f.at), x1 = Math.max(x0 + 3, this.X(f.at + f.dur)); if (x1 < -4 || x0 > W + 4) continue;
      const hov = this.hover?.kind === 'fx' && this.hover.item === f;
      ctx.fillStyle = rgba(FXC, hov ? 0.42 : 0.22); ctx.strokeStyle = rgba(FXC, hov ? 0.95 : 0.6); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.roundRect(x0 + 0.5, fy + 0.5, x1 - x0 - 1, fh - 1, 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = rgba(FXC, hov ? 1 : 0.85); ctx.fillRect(Math.round(x0), fy - 1, 1.5, fh + 2);
      if (this.pps >= 90 && fh >= 8 && x0 > fxEnd) {
        ctx.font = `600 8.5px ${SANS}`; ctx.textBaseline = 'middle'; const w = ctx.measureText(f.kind).width;
        const inside = x1 - x0 > w + 8, lx = inside ? x0 + 4 : x1 + 3;
        ctx.fillStyle = inside ? '#ffe3f6' : rgba(FXC, 0.85); ctx.fillText(f.kind, lx, fy + fh / 2 + 0.5); fxEnd = lx + w + 4;
      }
    }
    let lastX = -99, lastType = null, labelEnd = -99;
    const labels = this.pps >= 160;
    for (const s of v.sfx) {
      const x = this.X(s.at); if (x < -60 || x > W + 4) continue;
      const col = SFX_COLOR[s.type] || '#b9b6ae';
      if (s.dur > 0) { ctx.fillStyle = rgba(col, 0.25); ctx.fillRect(x, ey - 0.5, Math.max(0, s.dur * this.pps), 1); }
      if (x - lastX < 3.5 && s.type === lastType) continue;
      lastX = x; lastType = s.type;
      const hov = this.hover?.kind === 'sfx' && this.hover.item === s;
      if (hov) { ctx.save(); ctx.shadowColor = col; ctx.shadowBlur = 8; }
      ctx.fillStyle = col; diamond(ctx, x, ey, hov ? 5 : 3.6);
      if (hov) ctx.restore();
      if (labels && x + 6 > labelEnd) { ctx.font = `500 9px ${SANS}`; ctx.fillStyle = rgba(col, 0.75); ctx.fillText(s.type, x + 6, ey + 9); labelEnd = x + 6 + ctx.measureText(s.type).width + 4; } // names never run into each other
    }
    if (!v.sfx.length && !v.cuts.length && !v.fx?.length) this.emptyLane(ctx, el, 'No effects');
    // ---------- voice
    const vl = this.lane('voice'), vy0 = vl.y + 4, vh = vl.h - 8, vpk = this.hooks.peaks('voice');
    const clips = d?.clips || this.hooks.clips(), native = v.native ?? this.view?.native;
    for (const l of v.lines) {
      if (!vis(l.at, l.end)) continue;
      const x0 = this.X(l.at), x1 = this.X(l.end), wpx = x1 - x0, hov = this.hover?.kind === 'line' && this.hover.item === l;
      ctx.fillStyle = rgba(VOICEC, hov ? 0.18 : 0.11); ctx.strokeStyle = rgba(VOICEC, hov ? 0.7 : 0.38);
      ctx.beginPath(); ctx.roundRect(x0 + 0.5, vy0 + 0.5, Math.max(2, wpx - 1), vh - 1, 5); ctx.fill(); ctx.stroke();
      const tall = vh > 34, mid = vy0 + vh / 2 + (tall ? 6 : 0), amp = (tall ? vh - 20 : vh - 6) / 2;
      if (vpk) {
        ctx.save(); ctx.beginPath(); ctx.rect(x0 + 1, vy0, wpx - 2, vh); ctx.clip(); ctx.fillStyle = rgba(VOICEC, 0.55);
        for (let x = Math.max(Math.floor(x0), 0); x < Math.min(x1, W); x += 2) {
          const p = warp(this.T(x), clips, native), p2 = warp(this.T(x + 2), clips, native);
          const a = Math.sqrt(peakAt(vpk, Math.min(p, p2), Math.max(p, p2) + 1e-3)) * amp;
          ctx.fillRect(x, mid - a, 1.25, Math.max(0.75, a * 2));
        }
        ctx.restore();
      }
      if (wpx > 24) {
        ctx.font = `500 10.5px ${SANS}`;
        const words = l.words || [];
        const fit = tall && words.length > 1 && words.every((w, i) => i === words.length - 1 || (words[i + 1].at - w.at) * this.pps > ctx.measureText(w.w).width + 6);
        if (fit) { for (const w of words) { const x = this.X(w.at); if (x > W) break; if (x < -80) continue; ctx.fillStyle = rgba(VOICEC, 0.45); ctx.fillRect(Math.round(x), vy0 + 3, 1, 10); ctx.fillStyle = '#d8f4e7'; ctx.fillText(w.w, x + 4, vy0 + 9); } }
        else { ctx.fillStyle = '#cdeedf'; this.text(ctx, l.text, x0 + 7, tall ? vy0 + 9.5 : vy0 + vh / 2 + 0.5, wpx - 12); }
      }
    }
    if (!v.lines.length) this.emptyLane(ctx, vl, 'No voiceover');
    // ---------- music
    const ml = this.lane('music'), my0 = ml.y + 4, mh = ml.h - 8, mpk = this.hooks.peaks('music'), loaded = this.hooks.loadedClips();
    for (const s of v.sections) {
      if (!vis(s.at, s.end)) continue;
      const x0 = this.X(s.at) + 1, x1 = this.X(s.end) - 1, col = moodColor(s.mood), hov = this.hover?.kind === 'section' && this.hover.item === s;
      ctx.fillStyle = rgba(col, hov ? 0.18 : 0.115); ctx.strokeStyle = rgba(col, hov ? 0.6 : 0.34);
      ctx.beginPath(); ctx.roundRect(x0 + 0.5, my0 + 0.5, Math.max(2, x1 - x0 - 1), mh - 1, 5); ctx.fill(); ctx.stroke();
      ctx.save(); ctx.beginPath(); ctx.roundRect(x0 + 1, my0 + 1, Math.max(1, x1 - x0 - 2), mh - 2, 4); ctx.clip();
      const mid = my0 + mh / 2 + 5, amp = (mh - 18) / 2;
      if (mpk) {
        ctx.fillStyle = rgba(col, 0.38);
        for (let x = Math.max(Math.floor(x0), 0); x < Math.min(x1, W); x += 2) {
          const ta = toLoaded(this.T(x), clips, loaded, native); if (ta == null) continue;
          const a = Math.sqrt(peakAt(mpk, ta, ta + 2 / this.pps)) * amp;
          ctx.fillRect(x, mid - a, 1.25, Math.max(0.6, a * 2));
        }
      } else if (this.hooks.scoreBuilding()) {
        const t = reducedMotion() ? 0 : now() / 500; ctx.fillStyle = rgba(col, 0.13);
        for (let x = Math.max(Math.floor(x0), 0); x < Math.min(x1, W); x += 3) { const a = (0.35 + 0.3 * Math.sin(x / 11 - t) * Math.sin(x / 37 + t * 0.3)) * amp; ctx.fillRect(x, mid - a, 1.5, a * 2); }
        if (!reducedMotion()) this.again = true;
      }
      const dx = v.drop != null && this.X(v.drop) >= x0 - 2 && this.X(v.drop) < x0 + 44 ? this.X(v.drop) - x0 + 38 : 0;
      if (x1 - x0 - dx > 40) { ctx.font = `650 9px ${SANS}`; ctx.letterSpacing = '0.09em'; ctx.fillStyle = lighten(col, 0.3); this.text(ctx, s.mood.toUpperCase(), x0 + 7 + dx, my0 + 9.5, x1 - x0 - 14 - dx); ctx.letterSpacing = '0px'; }
      ctx.restore();
    }
    // the server is baking the score: how far it is, across the lane
    if (!mpk && this.hooks.scoreBuilding()) {
      const p = this.hooks.bakeProgress?.();
      if (p != null) {
        ctx.fillStyle = 'rgba(255,255,255,0.07)'; ctx.fillRect(0, ml.y + ml.h - 4, W, 2);
        ctx.fillStyle = 'rgba(255,122,71,0.85)'; ctx.fillRect(0, ml.y + ml.h - 4, Math.max(4, W * p), 2);
        ctx.font = `600 10px ${SANS}`; ctx.fillStyle = '#e9e5dd';
        const label = `Making the score\u2026 ${Math.round(p * 100)}%`, tw = ctx.measureText(label).width;
        ctx.fillStyle = 'rgba(20,20,20,0.72)'; ctx.beginPath(); ctx.roundRect(10, my0 + mh / 2 - 8, tw + 14, 16, 8); ctx.fill();
        ctx.fillStyle = '#e9e5dd'; ctx.fillText(label, 17, my0 + mh / 2 + 3.5);
        this.again = true;
      }
    }
    if (!v.sections.length) this.emptyLane(ctx, ml, 'No music');
    if (v.drop != null) {
      const x = Math.round(this.X(v.drop));
      if (x > -40 && x < W + 4) {
        ctx.save(); ctx.shadowColor = rgba(DROPC, 0.85); ctx.shadowBlur = 9;
        ctx.fillStyle = DROPC; ctx.fillRect(x, ml.y + 3, 1.5, ml.h - 6);
        ctx.beginPath(); ctx.roundRect(x + 1, ml.y + 3, 32, 12, [0, 4, 4, 0]); ctx.fill(); ctx.restore();
        ctx.font = `750 8px ${SANS}`; ctx.letterSpacing = '0.12em'; ctx.fillStyle = '#3a2300'; ctx.fillText('DROP', x + 5.5, ml.y + 9.5); ctx.letterSpacing = '0px';
      }
    }
  }

  emptyLane(ctx, l, text) { ctx.font = `500 10.5px ${SANS}`; ctx.fillStyle = '#4a4844'; ctx.textBaseline = 'middle'; ctx.fillText(text, Math.max(PADL, this.X(0)) + 8, l.y + l.h / 2); }

  text(ctx, s, x, y, max) {
    if (max < 8 || !s) return;
    if (ctx.measureText(s).width <= max) { ctx.fillText(s, x, y); return; }
    let lo = 0, hi = s.length;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ctx.measureText(s.slice(0, m) + '…').width <= max) lo = m; else hi = m - 1; }
    if (lo >= Math.min(3, s.length)) ctx.fillText(s.slice(0, lo).trimEnd() + '…', x, y);
  }

  clip(ctx, r, y, hgt, o) {
    const { c } = r, col = c.media && this.hooks.mediaColor ? this.hooks.mediaColor() : roleColor(this.hooks.roleOf(c.scene));
    const x0 = r.x0 + 1, x1 = r.x1 - 1, wpx = x1 - x0; if (wpx < 1) return;
    const alpha = r.born ? clamp((now() - r.born) / 220, 0, 1) : 1; if (alpha < 1) this.again = true;
    ctx.save(); ctx.globalAlpha = alpha * (o.moving ? 0.94 : o.mark?.ghost ? 0.42 : o.dim ? 0.5 : 1);
    const lift = o.moving ? 0 : o.hover ? 1 : 0; y -= lift;
    const R = Math.min(6, wpx / 2);
    if (o.moving || o.selected || o.hover) { ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = o.moving ? 20 : o.hover ? 10 : 8; ctx.shadowOffsetY = o.moving ? 8 : 3; }
    ctx.fillStyle = shade(col, 0.82); ctx.beginPath(); ctx.roundRect(x0, y, wpx, hgt, R); ctx.fill();
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    ctx.save(); ctx.beginPath(); ctx.roundRect(x0, y, wpx, hgt, R); ctx.clip();
    const band = 19, fy = y + band, fh = hgt - band;
    this.filmstrip(ctx, r, x0, fy, wpx, fh, col);
    ctx.fillStyle = shade(col, o.hover || o.selected || o.moving ? 0.46 : 0.56); ctx.fillRect(x0, y, wpx, band);
    ctx.fillStyle = rgba(col, 1); ctx.fillRect(x0, y, wpx, 2);
    const g = ctx.createLinearGradient(0, fy, 0, fy + 8); g.addColorStop(0, 'rgba(0,0,0,.4)'); g.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = g; ctx.fillRect(x0, fy, wpx, 8);
    ctx.textBaseline = 'middle';
    let room = wpx - 14;
    if (c.speed !== 1 && wpx > 64) {
      ctx.font = `650 9.5px ${MONO}`; const s = `${+c.speed.toFixed(2)}×`, sw = ctx.measureText(s).width + 10;
      ctx.fillStyle = 'rgba(0,0,0,.4)'; ctx.beginPath(); ctx.roundRect(x1 - sw - 5, y + 4.5, sw, 12, 6); ctx.fill();
      ctx.fillStyle = '#ffd6a3'; ctx.fillText(s, x1 - sw, y + 11); room -= sw + 6;
    }
    if (room > 10) {
      ctx.font = `600 11px ${SANS}`; ctx.fillStyle = '#f7f4ee';
      const name = c.media ? String(c.media).split('/').pop() : c.scene || 'untitled', nw = ctx.measureText(name).width;
      this.text(ctx, name, x0 + 7, y + 11, room);
      if (nw + 46 < room) { ctx.font = `500 10px ${MONO}`; ctx.fillStyle = 'rgba(245,243,238,.5)'; ctx.fillText(c.len.toFixed(2) + 's', x0 + 7 + nw + 7, y + 11.5); }
    }
    ctx.restore();
    ctx.lineWidth = 1; ctx.strokeStyle = rgba(col, o.hover || o.moving ? 0.8 : 0.42);
    ctx.beginPath(); ctx.roundRect(x0 + 0.5, y + 0.5, wpx - 1, hgt - 1, R); ctx.stroke();
    if (o.selected) { ctx.strokeStyle = ACCENT; ctx.lineWidth = 2; ctx.beginPath(); ctx.roundRect(x0 - 1, y - 1, wpx + 2, hgt + 2, R + 1); ctx.stroke(); }
    if (o.mark) this.reviewDeco(ctx, o.mark, x0, y, wpx, hgt, R, alpha);
    if ((o.selected || o.hover || o.trimming) && wpx > 22) {
      for (const side of ['in', 'out']) {
        const active = o.trimming === side || (this.hover?.kind === 'clip' && this.hover.i === r.i && this.hover.part === side);
        const hx = side === 'in' ? x0 : x1 - 6;
        ctx.fillStyle = active ? ACCENT : o.selected ? '#f5f3ee' : 'rgba(245,243,238,.38)';
        ctx.beginPath(); ctx.roundRect(hx, y, 6, hgt, side === 'in' ? [R, 1.5, 1.5, R] : [1.5, R, R, 1.5]); ctx.fill();
        ctx.fillStyle = active ? 'rgba(60,16,0,.65)' : 'rgba(0,0,0,.42)';
        ctx.fillRect(hx + 2.5, y + hgt / 2 - 5, 1, 10);
      }
      if (o.selected && wpx > 64) {
        const sx = x1 - 15, sy = y + hgt - 9, act = o.trimming === 'speed' || (this.hover?.part === 'speed' && this.hover.i === r.i);
        ctx.fillStyle = act ? ACCENT : 'rgba(16,16,16,.88)'; ctx.beginPath(); ctx.arc(sx, sy, 6, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = act ? '#2a0e00' : '#ffd6a3'; ctx.lineWidth = 1.3; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.arc(sx, sy + 1.2, 3.4, Math.PI * 1.08, Math.PI * 1.92); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(sx, sy + 1.2); ctx.lineTo(sx + 2.1, sy - 1.4); ctx.stroke(); ctx.lineCap = 'butt';
      }
    }
    ctx.restore();
  }

  /** A clip a proposal changes: an accent outline and its tags; one it removes (in Before): a ghost. */
  reviewDeco(ctx, m, x0, y, wpx, hgt, R, alpha) {
    ctx.save(); ctx.globalAlpha = alpha;
    if (m.ghost) {
      ctx.fillStyle = this.ghostHatch(ctx); ctx.beginPath(); ctx.roundRect(x0, y, wpx, hgt, R); ctx.fill();
      ctx.strokeStyle = GONE; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.roundRect(x0 + 0.75, y + 0.75, wpx - 1.5, hgt - 1.5, R); ctx.stroke(); ctx.setLineDash([]);
    } else {
      ctx.shadowColor = 'rgba(255,90,31,.55)'; ctx.shadowBlur = m.focus ? 14 : 8;
      ctx.strokeStyle = ACCENT; ctx.lineWidth = m.focus ? 2.5 : 1.75; ctx.beginPath(); ctx.roundRect(x0 - 0.5, y - 0.5, wpx + 1, hgt + 1, R + 0.5); ctx.stroke();
      ctx.shadowBlur = 0; ctx.shadowColor = 'transparent';
    }
    // the tags sit at the foot of the clip, left to right, as many as fit
    let x = x0 + 5; const ty = y + hgt - 19;
    ctx.font = `650 9.5px ${SANS}`; ctx.textBaseline = 'middle';
    for (const t of m.tags || []) {
      const label = t.label, w = ctx.measureText(label).width + 12;
      if (x + w > x0 + wpx - 4) break;
      const solid = t.kind === 'added' || t.kind === 'removed';
      ctx.fillStyle = t.kind === 'removed' ? GONE : solid ? ACCENT : 'rgba(12,10,9,.86)';
      ctx.beginPath(); ctx.roundRect(x, ty, w, 15, 4); ctx.fill();
      if (!solid) { ctx.strokeStyle = 'rgba(255,90,31,.7)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.roundRect(x + 0.5, ty + 0.5, w - 1, 14, 3.5); ctx.stroke(); }
      ctx.fillStyle = t.kind === 'removed' ? '#2a0607' : solid ? '#1d0b02' : '#ffb08f'; ctx.fillText(label, x + 6, ty + 8);
      x += w + 4;
    }
    ctx.restore();
  }
  ghostHatch(ctx) {
    if (this._ghost?.dpr === this.dpr) return this._ghost.p;
    const c = document.createElement('canvas'), k = Math.round(8 * this.dpr); c.width = c.height = k;
    const x = c.getContext('2d'); x.fillStyle = 'rgba(20,6,7,.55)'; x.fillRect(0, 0, k, k); x.strokeStyle = 'rgba(242,85,90,.38)'; x.lineWidth = 1.5 * this.dpr;
    x.beginPath(); x.moveTo(-1, k + 1); x.lineTo(k + 1, -1); x.stroke();
    const p = ctx.createPattern(c, 'repeat'); p.setTransform(new DOMMatrix([1 / this.dpr, 0, 0, 1 / this.dpr, 0, 0]));
    this._ghost = { dpr: this.dpr, p }; return p;
  }
  /** Where a proposal takes a clip out (in After): a red seam with the clip's name. */
  gap(ctx, g, y0, ch) {
    const x = Math.round(this.X(g.T)); if (x < -80 || x > this.w + 4) return;
    ctx.save();
    ctx.fillStyle = GONE; ctx.fillRect(x - 1, y0 - 4, 2, ch + 8);
    ctx.font = `650 9.5px ${SANS}`; ctx.textBaseline = 'middle';
    const label = `− ${g.label}`, w = ctx.measureText(label).width + 12;
    ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 6;
    ctx.beginPath(); ctx.roundRect(x - w / 2, y0 + ch / 2 - 8, w, 16, 8); ctx.fill();
    ctx.shadowBlur = 0; ctx.fillStyle = '#2a0607'; ctx.fillText(label, x - w / 2 + 6, y0 + ch / 2 + 0.5);
    ctx.restore();
  }

  filmstrip(ctx, r, x0, y, wpx, fh, col) {
    if (r.c.media && this.hooks.mediaStrip?.(ctx, r, x0, y, wpx, fh, this.hooks.frameAspect?.())) return; // footage: frames of its file
    const c = r.c, aspect = this.hooks.frameAspect?.() || 16 / 9, tw = Math.max(20, fh * aspect), ts = this.ts;
    ctx.fillStyle = shade(col, 0.88); ctx.fillRect(x0, y, wpx, fh);
    const tile = (x) => { ctx.fillStyle = rgba(col, 0.06); ctx.fillRect(Math.round(x) + 1, y + 2, Math.round(tw) - 2, fh - 4); };
    if (!ts.cur.list.length && !ts.prev?.list.length) { for (let x = x0; x < x0 + wpx; x += tw) tile(x); return; }
    const t = now(), span = Math.max(1, r.x1 - r.x0);
    const first = Math.max(0, Math.floor(-x0 / tw)), last = Math.ceil((this.w - x0) / tw);
    for (let k = first; k <= last; k++) {
      const x = x0 + k * tw; if (x > x0 + wpx) break;
      const T = c.start + (Math.min(span, (k + 0.5) * tw) / span) * c.len, p = c.in + (T - c.start) * c.speed;
      const layers = this.framesAt(Math.min(c.out - 1e-3, Math.max(c.in, p)));
      if (!layers.length) { tile(x); continue; }
      for (const im of layers) {
        const a = clamp((t - im.t) / 300, 0, 1); if (a < 1) this.again = true;
        ctx.globalAlpha = a * 0.94; ctx.drawImage(im.img, Math.round(x), y, Math.ceil(tw), fh); ctx.globalAlpha = 1;
      }
      ctx.fillStyle = 'rgba(0,0,0,.4)'; ctx.fillRect(Math.round(x + tw) - 1, y, 1, fh);
    }
  }
  /**
   * The frames to draw for page time p, bottom first: the current set's frame when it has one within
   * about an interval of p, over the previous set's while it fades in; the previous set's alone while
   * the new one has none there yet; none (a placeholder tile) rather than a frame from elsewhere.
   */
  framesAt(p) {
    const pick = (set) => {
      if (!set?.list.length) return null;
      const th = nearest(set.list, p); if (!th || Math.abs(th.t - p) > set.tol + 1e-6) return null;
      return this.img(th.url);
    };
    const cur = pick(this.ts.cur), old = cur?.ok && !cur.t ? null : pick(this.ts.prev);
    const out = [];
    if (old?.ok && (!cur?.ok || now() - cur.t < 300)) out.push(old);
    if (cur?.ok) out.push(cur);
    return out;
  }
  /** Follow state.thumbs: a new set (another look or shape) keeps the previous one until it fills. */
  syncThumbs() {
    const list = state.thumbs || [], key = list.length ? thumbSet(list[0].url) : null, ts = this.ts;
    const tol = Math.min(0.5, list.reduce((m, x, i) => (i && x.t - list[i - 1].t > 1e-6 ? Math.min(m, x.t - list[i - 1].t) : m), Infinity));
    const set = { key, list, tol: Number.isFinite(tol) ? tol : 0.5 };
    if (key != null && key === ts.cur.key) { ts.cur = set; return; }
    if (key == null && !ts.cur.list.length) return;
    if (ts.cur.key == null && !ts.cur.list.length) ts.cur = set; // the first frames of the set that was pending
    else { ts.prev = ts.cur; ts.cur = set; }
    // keep the images of these two sets only
    const keep = new Set([ts.cur.key, ts.prev?.key].filter((k) => k != null));
    for (const [url, im] of this.imgs) if (!keep.has(thumbSet(url))) { im.img.onload = null; this.imgs.delete(url); }
  }
  img(url) {
    let im = this.imgs.get(url);
    if (!im) { im = { img: new Image(), ok: false, t: 0 }; im.img.decoding = 'async'; im.img.onload = () => { im.ok = true; im.t = reducedMotion() ? 0 : now(); this.draw(); }; im.img.src = url; this.imgs.set(url, im); }
    return im;
  }

  paintNav(v) {
    const ctx = this.nctx, W = this.navCanvas.width / this.dpr, H = this.navCanvas.height / this.dpr; if (!W) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const k = (W - 8) / v.D;
    for (const c of v.lay) { ctx.fillStyle = rgba(c.media && this.hooks.mediaColor ? this.hooks.mediaColor() : roleColor(this.hooks.roleOf(c.scene)), 0.5); ctx.beginPath(); ctx.roundRect(4 + c.start * k + 0.5, 4, Math.max(1, c.len * k - 1), H - 8, 1.5); ctx.fill(); }
    ctx.fillStyle = ACCENT; ctx.fillRect(Math.round(4 + state.time * k), 2, 1, H - 4);
    // the thumb is the part of the video on screen, on the same scale as the clips under it
    const a = clamp(this.T(0), 0, v.D), b = clamp(this.T(this.w), 0, v.D), wd = Math.max(20, (b - a) * k);
    this.navThumb.style.left = clamp(4 + a * k - (wd - (b - a) * k) / 2, 0, W - wd).toFixed(1) + 'px'; this.navThumb.style.width = wd.toFixed(1) + 'px';
    this.navThumb.classList.toggle('full', a <= 1e-6 && b >= v.D - 1e-6);
  }

  paintOverlay() {
    const ctx = this.octx, W = this.w, H = this.h; if (!W) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); ctx.clearRect(0, 0, W, H);
    const v = this.current(); if (!v) return;
    const d = this.drag, t = now();
    if (this.pointer && !d) {
      const x = Math.round(this.pointer.x);
      ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.fillRect(x, RULER, 1, H - RULER);
      if (this.pointer.y < RULER) this.pill(ctx, x, 3, timecode(clamp(this.T(x), 0, v.D)), '#2b2b2b', '#dcd8d0');
    }
    // what a drag says goes in the ruler, so it never covers the clips' names; a snap joins it
    const dragLabel = d?.label && d.labelX != null;
    if (this.snap) {
      const x = Math.round(this.X(this.snap.T)), k = reducedMotion() ? 0 : clamp(1 - (t - this.snapFlash) / 280, 0, 1);
      if (k > 0) { ctx.save(); ctx.shadowColor = rgba('#ff7a47', 0.9 * k); ctx.shadowBlur = 14 * k; ctx.fillStyle = rgba('#ffb08f', 0.45 * k); ctx.fillRect(x - 1, RULER, 3, H - RULER); ctx.restore(); this.overlayAgain(); }
      ctx.fillStyle = SNAPC; ctx.fillRect(x, RULER - 5, 1, H - RULER + 5);
      if (!dragLabel) this.pill(ctx, x + 0.5, 3, this.snap.label, '#4b2414', '#ffd8c6');
    }
    if (d?.mode === 'marquee' && d.moved) {
      const sl = this.lane('scenes'), a = this.X(d.T0), b = this.X(d.T1), x = Math.min(a, b), w = Math.abs(b - a);
      ctx.fillStyle = 'rgba(255,90,31,.10)'; ctx.fillRect(x, sl.y + 2, w, sl.h - 4);
      ctx.strokeStyle = 'rgba(255,138,92,.85)'; ctx.lineWidth = 1; ctx.setLineDash([4, 3]); ctx.strokeRect(Math.round(x) + 0.5, sl.y + 2.5, Math.round(w), sl.h - 5); ctx.setLineDash([]);
    }
    if (dragLabel) this.pill(ctx, d.labelX, 3, d.label, this.snap ? '#4b2414' : 'rgba(12,12,12,.96)', this.snap ? '#ffd8c6' : '#f5f3ee', this.snap ? [d.sub, `snap: ${this.snap.label}`].filter(Boolean).join(' · ') : d.sub);
    const px = Math.round(this.X(state.time));
    if (px >= -8 && px <= W + 8) {
      ctx.fillStyle = ACCENT; ctx.fillRect(px, RULER - 2, 1, H - RULER + 2);
      // the knob sits under the ruler's labels
      ctx.save(); ctx.shadowColor = 'rgba(255,90,31,.55)'; ctx.shadowBlur = d?.mode === 'scrub' ? 12 : 4;
      const hx = px + 0.5, hy = RULER - 1, k0 = KNOB;
      ctx.beginPath(); ctx.moveTo(hx - 5, k0 + 3); ctx.quadraticCurveTo(hx - 5, k0, hx - 2, k0); ctx.lineTo(hx + 2, k0); ctx.quadraticCurveTo(hx + 5, k0, hx + 5, k0 + 3); ctx.lineTo(hx + 5, hy - 5); ctx.lineTo(hx, hy); ctx.lineTo(hx - 5, hy - 5); ctx.closePath(); ctx.fill(); ctx.restore();
      ctx.fillStyle = 'rgba(50,14,0,.5)'; ctx.fillRect(px - 2, k0 + 3, 1, 5); ctx.fillRect(px + 2, k0 + 3, 1, 5);
      if (d?.mode === 'scrub' && !this.snap) this.pill(ctx, px + 0.5, 3, timecode(state.time), ACCENT, '#1d0b02', null, true);
    }
    if (this.hover?.tip && !d && this.pointer) this.tipBox(ctx, this.pointer.x + 12, this.pointer.y + 16, this.hover.tip, this.hover.tipSub);
    const tc = document.getElementById('tl-corner-tc'); if (tc) tc.textContent = timecode(state.time);
  }
  overlayAgain() { if (!this.oa) this.oa = requestAnimationFrame(() => { this.oa = 0; this.paintOverlay(); }); }

  pill(ctx, x, y, text, bg, fg, sub, right) {
    ctx.textBaseline = 'middle';
    ctx.font = `500 10px ${MONO}`; const sw = sub ? ctx.measureText(sub).width + 8 : 0;
    ctx.font = `600 10px ${MONO}`; const tw = ctx.measureText(text).width;
    const w = tw + 12 + sw, hg = 17;
    const px = clamp(right ? x + 9 : x - w / 2, 2, this.w - w - 2);
    ctx.fillStyle = bg; ctx.beginPath(); ctx.roundRect(px, y, w, hg, 5); ctx.fill();
    ctx.fillStyle = fg; ctx.fillText(text, px + 6, y + hg / 2 + 0.5);
    if (sub) { ctx.font = `500 10px ${MONO}`; ctx.fillStyle = 'rgba(245,243,238,.55)'; ctx.fillText(sub, px + 6 + tw + 8, y + hg / 2 + 0.5); }
  }
  tipBox(ctx, x, y, text, sub) {
    ctx.font = `600 11px ${SANS}`; const tw = ctx.measureText(text).width; ctx.font = `500 10px ${MONO}`; const sw = sub ? ctx.measureText(sub).width : 0;
    const w = Math.max(tw, sw) + 18, hg = sub ? 38 : 24;
    x = clamp(x, 4, this.w - w - 4); y = clamp(y, 4, this.h - hg - 4);
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 4;
    ctx.fillStyle = '#242424'; ctx.beginPath(); ctx.roundRect(x, y, w, hg, 7); ctx.fill(); ctx.restore();
    ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.roundRect(x + 0.5, y + 0.5, w - 1, hg - 1, 7); ctx.stroke();
    ctx.textBaseline = 'middle'; ctx.font = `600 11px ${SANS}`; ctx.fillStyle = '#f5f3ee'; ctx.fillText(text, x + 9, y + 12.5);
    if (sub) { ctx.font = `500 10px ${MONO}`; ctx.fillStyle = '#9a9792'; ctx.fillText(sub, x + 9, y + 27); }
  }

  // ---------------------------------------------------------------- hit testing
  hitClip(x, y) {
    const sl = this.lane('scenes'); if (!this.rects || y < sl.y || y >= sl.y + sl.h) return null;
    const near = this.rects.filter((r) => x >= r.x0 - 3 && x <= r.x1 + 3);
    near.sort((a, b) => (x >= b.x0 && x <= b.x1) - (x >= a.x0 && x <= a.x1));
    for (const r of near) {
      const wpx = r.x1 - r.x0, edge = Math.min(EDGE_PX, wpx / 3);
      if (state.sel.has(r.i) && wpx > 64 && Math.hypot(x - (r.x1 - 16), y - (sl.y + sl.h - 7 - 9)) < 8) return { ...r, part: 'speed' };
      if (x <= r.x0 + edge) return { ...r, part: 'in' };
      if (x >= r.x1 - edge) return { ...r, part: 'out' };
      return { ...r, part: 'body' };
    }
    return null;
  }
  hitItem(x, y) {
    const v = this.current(), l = this.laneAt(y); if (!v || !l) return null;
    const T = this.T(x), tol = 6 / this.pps;
    if (l.id === 'effects') {
      const fxAt = () => (v.fx || []).find((q) => T >= q.at - tol && T <= q.at + Math.max(q.dur, tol));
      const fxHit = (f) => ({ kind: 'fx', item: f, at: f.at, tip: `Effect · ${fxName(f.kind)}`, tipSub: `${timecode(f.at)}${f.dur > 0.01 ? ` · ${f.dur.toFixed(2)}s` : ''}${f.target ? ' · ' + f.target : ''}` });
      // the top band is the effects' (drawn there); below it, sound effects and cuts come first
      if (y < l.y + 6 + clamp(Math.round(l.h * 0.26), 5, 9)) { const f = fxAt(); if (f) return fxHit(f); }
      let best = null, bd = 7;
      for (const s of v.sfx) { const dx = Math.abs(this.X(s.at) - x); if (dx < bd) { bd = dx; best = s; } }
      if (best) return { kind: 'sfx', item: best, at: best.at, tip: soundName(best.type), tipSub: `${timecode(best.at)}${best.dur ? ` · ${(+best.dur).toFixed(2)}s` : ''}` };
      const cut = v.cuts.find((t) => Math.abs(this.X(t) - x) < 4);
      if (cut != null) return { kind: 'cut', at: cut, tip: 'Hard cut', tipSub: timecode(cut) };
      const f = fxAt(); if (f) return fxHit(f);
    }
    if (l.id === 'camera') { const m = v.camera.find((q) => T >= q.at - tol && T <= q.at + Math.max(q.dur, tol)); if (m) return { kind: 'camera', item: m, at: m.at, tip: `Camera ${camLabel(m, ' · ')}`, tipSub: `${timecode(m.at)}${m.dur > 0.01 ? ` · ${m.dur.toFixed(2)}s` : ''}${m.target ? ' · ' + m.target : ''}` }; }
    if (l.id === 'voice') { const ln = v.lines.find((q) => T >= q.at && T <= q.end); if (ln) { const w = (ln.words || []).find((q) => T >= q.at && T <= q.end); return { kind: 'line', item: ln, at: ln.at, tip: w ? `“${w.w}”` : ln.text.length > 64 ? ln.text.slice(0, 62) + '…' : ln.text, tipSub: `${timecode(ln.at)} → ${timecode(ln.end)}` }; } }
    if (l.id === 'music') {
      if (v.drop != null && Math.abs(this.X(v.drop) - x) < 7) return { kind: 'drop', at: v.drop, tip: 'The drop', tipSub: timecode(v.drop) };
      const s = v.sections.find((q) => T >= q.at && T < q.end); if (s) return { kind: 'section', item: s, at: s.at, tip: `${cap(s.mood)}`, tipSub: `${timecode(s.at)} → ${timecode(s.end)}${v.score?.bpm ? ` · ${Math.round(v.score.bpm)} bpm` : ''}` };
    }
    if (l.id === 'text') {
      const r = this.rects?.find((q) => x >= q.x0 && x <= q.x1), beat = r && this.hooks.beatOf(r.c.scene);
      if (beat?.caption) { const caps = [].concat(beat.caption), j = clamp(Math.floor(((x - r.x0) / (r.x1 - r.x0)) * caps.length), 0, caps.length - 1); return { kind: 'caption', at: r.c.start, i: r.i, tip: `“${caps[j]}”`, tipSub: `caption · ${r.c.scene}` }; }
    }
    return null;
  }

  // ---------------------------------------------------------------- snapping
  snapTargets(v, { exclude = new Set(), playhead = true, items = false } = {}) {
    const out = [];
    if (playhead) out.push({ T: state.time, label: 'playhead', rank: 0 });
    v.lay.forEach((c, i) => { if (!exclude.has('s' + i)) out.push({ T: c.start, label: c.scene ? `${c.scene} start` : 'clip', rank: 1 }); if (!exclude.has('e' + i)) out.push({ T: c.start + c.len, label: c.scene ? `${c.scene} end` : 'clip end', rank: 1 }); });
    for (const t of v.cuts) out.push({ T: t, label: 'cut', rank: 2 });
    if (v.drop != null) out.push({ T: v.drop, label: 'drop', rank: 1 });
    if (state.loop.in != null) out.push({ T: state.loop.in, label: 'in', rank: 2 });
    if (state.loop.out != null) out.push({ T: state.loop.out, label: 'out', rank: 2 });
    for (const s of v.sections) out.push({ T: s.at, label: s.mood, rank: 3 });
    if (items) { for (const s of v.sfx) out.push({ T: s.at, label: s.type, rank: 4 }); for (const l of v.lines) out.push({ T: l.at, label: 'voice', rank: 4 }); }
    return out;
  }
  snapT(T, targets, e) {
    if (!state.snapping || e?.shiftKey) return { T, hit: null };
    const tol = SNAP_PX / this.pps; let best = null, bd = Infinity;
    for (const s of targets) { const dd = Math.abs(s.T - T); if (dd <= tol) { const sc = dd * (1 + s.rank * 0.15); if (sc < bd) { bd = sc; best = s; } } }
    const B = this.beatLen(this.view);
    if (B) {
      const bar = Math.round(T / (4 * B)) * 4 * B, beat = Math.round(T / B) * B;
      for (const [t, label, rank] of [[bar, `bar ${Math.round(bar / (4 * B)) + 1}`, 3], [beat, 'beat', 5]]) {
        if (rank === 5 && B * this.pps < 12) continue;
        const dd = Math.abs(t - T); if (dd <= tol) { const sc = dd * (1 + rank * 0.15); if (sc < bd) { bd = sc; best = { T: t, label, rank }; } }
      }
    }
    return best ? { T: best.T, hit: best } : { T, hit: null };
  }
  setSnap(hit, T) {
    const was = this.snap;
    if (hit) { if (!was || Math.abs(was.T - T) > 1e-6) this.snapFlash = now(); this.snap = { T, label: hit.label }; }
    else this.snap = null;
  }

  // ---------------------------------------------------------------- input
  bind() {
    const el = this.over;
    const pos = (e) => { const r = el.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    el.addEventListener('pointerdown', (e) => this.down(e, pos(e)));
    el.addEventListener('pointermove', (e) => { this.pointer = pos(e); if (this.drag) this.move(e, this.pointer); else this.hoverAt(this.pointer, e); });
    el.addEventListener('pointerup', (e) => this.up(e));
    el.addEventListener('pointercancel', () => this.cancel());
    el.addEventListener('pointerleave', () => { if (!this.drag) { this.pointer = null; this.hover = null; this.canvasBox.style.cursor = ''; this.draw(); } });
    el.addEventListener('dblclick', (e) => { if (this.hooks.locked?.()) return; const p = pos(e), hc = this.hitClip(p.x, p.y); if (hc) this.zoomToRange(hc.c.start, hc.c.start + hc.c.len); });
    this.canvasBox.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (this.hover) { this.hover = null; this.overlay(); } // the content moves under the pointer: no stale tip
      if (e.ctrlKey || e.metaKey) { const r = this.canvasBox.getBoundingClientRect(); this.zoomTo(this.pps * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0025)), e.clientX - r.left, false); return; }
      const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      this.scrollX += dx * (e.deltaMode ? 30 : 1); this.clampScroll(); this.draw();
    }, { passive: false });
    this.canvasBox.addEventListener('gesturestart', (e) => { e.preventDefault(); this._g = this.pps; });
    this.canvasBox.addEventListener('gesturechange', (e) => { e.preventDefault(); const r = this.canvasBox.getBoundingClientRect(); this.zoomTo(this._g * e.scale, e.clientX - r.left, false); });
    const nav = this.navBox; let nd = null;
    // the navigator is in video time (k px a second), as paintNav draws it
    nav.addEventListener('pointerdown', (e) => {
      if (!this.view) return;
      const r = nav.getBoundingClientRect(), k = (r.width - 8) / this.view.D;
      if (e.target !== this.navThumb) { this.scrollX = ((e.clientX - r.left - 4) / k) * this.pps + PADL - this.w / 2; this.clampScroll(); this.draw(); }
      nd = { x: e.clientX, s: this.scrollX, k }; nav.setPointerCapture(e.pointerId); this.navThumb.classList.add('drag');
    });
    nav.addEventListener('pointermove', (e) => { if (!nd) return; this.scrollX = nd.s + ((e.clientX - nd.x) / nd.k) * this.pps; this.clampScroll(); this.draw(); });
    nav.addEventListener('pointerup', () => { nd = null; this.navThumb.classList.remove('drag'); });
  }
  zoomToRange(a, b) { const pps = clamp((this.w - PADL - 80) / Math.max(0.1, b - a), this.minPps(), this.maxPps()); this.zoomTo(pps, 0, true, a * pps + PADL - 40); }

  hoverAt(p, e) {
    let cursor = 'default', hover = null;
    const pin = p.y < RULER && this.noteAt(p);
    if (pin) { cursor = 'pointer'; hover = { kind: 'note', item: pin, at: pin.at, tip: pin.text.length > 70 ? pin.text.slice(0, 68) + '…' : pin.text, tipSub: `Note · ${timecode(pin.at)} · ${({ open: 'open', answered: 'the agent suggested a fix', done: 'done' })[pin.state] || pin.state}` }; }
    else if (p.y < RULER) { cursor = 'col-resize'; const L = state.loop; for (const t of [L.in, L.out]) if (t != null && Math.abs(this.X(t) - p.x) < 5 && p.y < 14) cursor = 'ew-resize'; }
    else if (this.hooks.locked?.()) {
      // reviewing: a click anywhere seeks; a changed clip says what changed
      const hc = this.hitClip(p.x, p.y), m = hc && this.hooks.reviewMark?.(hc.i);
      hover = m?.tip ? { kind: 'review', i: hc.i, tip: m.tip, tipSub: m.tipSub } : hc ? null : this.hitItem(p.x, p.y);
      cursor = 'default';
    }
    else {
      const hc = this.hitClip(p.x, p.y);
      if (hc) { hover = { kind: 'clip', i: hc.i, part: hc.part }; cursor = hc.part === 'body' ? 'grab' : hc.part === 'speed' || e?.altKey ? 'ew-resize' : 'col-resize'; if (hc.part === 'speed') Object.assign(hover, { tip: `Speed ${+hc.c.speed.toFixed(2)}×`, tipSub: 'drag to retime' }); }
      else { hover = this.hitItem(p.x, p.y); cursor = hover ? 'pointer' : this.laneAt(p.y)?.id === 'scenes' ? 'crosshair' : 'default'; }
    }
    const key = (o) => o ? `${o.kind}|${o.i}|${o.part}|${o.at}` : '';
    const changed = key(hover) !== key(this.hover);
    this.hover = hover; this.canvasBox.style.cursor = cursor;
    if (changed) this.draw(); else this.overlay();
  }

  down(e, p) {
    if (e.button !== 0 || !this.view) return;
    this.canvasBox.focus({ preventScroll: true });
    try { this.over.setPointerCapture(e.pointerId); } catch {}
    const v = this.view; this.hover = null;
    if (p.y < RULER) {
      const pin = this.noteAt(p);
      if (pin) { this.hooks.noteClick?.(pin); return; }
      const L = state.loop;
      for (const [mode, t] of [['loopIn', L.in], ['loopOut', L.out]]) if (t != null && Math.abs(this.X(t) - p.x) < 5 && p.y < 14) { this.drag = { mode }; return; }
      return this.startScrub(e, p, v);
    }
    if (this.hooks.locked?.()) return this.startScrub(e, p, v);
    const hc = this.hitClip(p.x, p.y);
    if (hc) {
      const multi = e.shiftKey || e.metaKey || e.ctrlKey;
      if (hc.part === 'body') {
        // a press on a clip of a selection keeps the selection (a drag moves them all); a click without
        // moving then selects that clip alone
        const keep = !multi && state.sel.has(hc.i) && state.sel.size > 1;
        const sel = new Set(multi || keep ? state.sel : []);
        if (multi && sel.has(hc.i)) sel.delete(hc.i); else sel.add(hc.i);
        if (!keep) this.hooks.select(sel);
        this.drag = { mode: 'press', k: hc.i, x0: p.x, y0: p.y, grab: p.x - hc.x0, uid: hc.uid, collapse: keep };
        return;
      }
      if (!state.sel.has(hc.i) || state.sel.size > 1) this.hooks.select(new Set([hc.i]));
      const lay = v.lay, c = lay[hc.i], after = (j0) => new Set(lay.flatMap((_, j) => (j >= j0 ? ['e' + j, 's' + (j + 1)] : [])));
      this.hooks.trimStart?.();
      if (hc.part === 'speed' || (e.altKey && hc.part === 'out')) { this.drag = { mode: 'speed', k: hc.i, x0: p.x, orig: c, origLay: lay, targets: this.snapTargets(v, { exclude: after(hc.i) }) }; this.move(e, p); return; }
      this.drag = { mode: 'trim', edge: hc.part, k: hc.i, x0: p.x, orig: c, origLay: lay, visIn: 0, targets: this.snapTargets(v, { exclude: hc.part === 'out' ? after(hc.i) : new Set(['s' + hc.i]) }) };
      this.move(e, p);
      return;
    }
    const it = this.hitItem(p.x, p.y);
    if (this.laneAt(p.y)?.id === 'scenes') {
      // empty space on the Scenes track: drag a box to select clips (Shift or ⌘/Ctrl adds to the selection)
      const multi = e.shiftKey || e.metaKey || e.ctrlKey, T0 = this.T(p.x);
      this.drag = { mode: 'marquee', x0: p.x, y0: p.y, T0, T1: T0, base: new Set(multi ? state.sel : []), moved: false };
      if (!multi && state.sel.size) this.hooks.select(new Set());
      return;
    }
    if (!(e.shiftKey || e.metaKey || e.ctrlKey) && state.sel.size && !(it?.kind === 'caption')) this.hooks.select(new Set());
    if (it?.kind === 'caption') this.hooks.select(new Set([it.i]));
    this.startScrub(e, p, v);
  }
  startScrub(e, p, v) { this.drag = { mode: 'scrub', targets: this.snapTargets(v, { playhead: false, items: true }) }; this.hooks.scrubStart(); this.move(e, p); }

  move(e, p) {
    const d = this.drag, v = this.view; if (!d) return;
    this.edgeScroll(p);
    if (d.mode === 'scrub') { const s = this.snapT(clamp(this.T(p.x), 0, v.D), d.targets, e); this.setSnap(s.hit, s.T); this.hooks.seek(clamp(s.T, 0, v.D), { scrub: true }); this.overlay(); return; }
    if (d.mode === 'loopIn' || d.mode === 'loopOut') {
      const s = this.snapT(clamp(this.T(p.x), 0, v.D), this.snapTargets(v), e); this.setSnap(s.hit, s.T);
      if (d.mode === 'loopIn') state.loop.in = Math.min(s.T, (state.loop.out ?? v.D) - 1 / FPS); else state.loop.out = Math.max(s.T, (state.loop.in ?? 0) + 1 / FPS);
      emit('loop'); return;
    }
    if (d.mode === 'marquee') {
      if (!d.moved && Math.abs(p.x - d.x0) < 4 && Math.abs(p.y - d.y0) < 4) return;
      d.moved = true; d.T1 = this.T(p.x);
      const a = Math.min(d.T0, d.T1), b = Math.max(d.T0, d.T1), sel = new Set(d.base);
      v.lay.forEach((c, i) => { if (c.start < b && c.start + c.len > a) sel.add(i); });
      const key = [...sel].sort((x, y) => x - y).join(',');
      if (key !== d.key) { d.key = key; this.hooks.select(sel); }
      this.overlay(); return;
    }
    if (d.mode === 'press') {
      if (Math.abs(p.x - d.x0) < 4 && Math.abs(p.y - d.y0) < 4) return;
      const clips = this.hooks.clips();
      // the selection moves as one group when the pressed clip is in it
      const group = state.sel.has(d.k) ? [...state.sel].filter((i) => i < clips.length).sort((a, b) => a - b) : [];
      if (clips.length < 2 || !group.length || group.length >= clips.length) { d.mode = 'noop'; return; }
      d.group = group; d.gset = new Set(group.map((i) => this.uids[i]));
      d.offs = new Map(); let off = 0;
      for (const i of group) { if (i === d.k) d.offset = off; d.offs.set(this.uids[i], off); off += v.lay[i].len; }
      d.glen = off; d.collapse = false;
      d.mode = 'move'; this.canvasBox.style.cursor = 'grabbing';
    }
    if (d.mode === 'move') {
      d.px = p.x;
      const clips = this.hooks.clips(), pick = new Set(d.group), n = d.group.length;
      const centre = this.T(this.groupX(d)) + d.glen / 2;
      const rest = layout(clips.filter((_, i) => !pick.has(i)), v.native);
      let idx = rest.findIndex((c) => c.start + c.len / 2 > centre); if (idx < 0) idx = rest.length;
      if (idx !== d.to) {
        const order = moveItems(clips.map((_, i) => i), d.group, idx);
        d.to = idx; d.changed = order.some((x, i) => x !== i);
        d.clips = moveClips(clips, d.group, idx); d.uids = moveItems(this.uids, d.group, idx); d.view = this.hooks.project(d.clips);
      }
      d.insertX = this.X(d.view.lay[idx].start);
      d.label = n > 1 ? `${n} clips` : v.lay[d.k].scene || 'clip';
      d.sub = !d.changed ? 'drag to reorder' : n > 1 ? `→ positions ${idx + 1}–${idx + n} of ${clips.length}` : `→ position ${idx + 1} of ${clips.length}`;
      d.labelX = this.groupX(d) + (this.X(d.glen) - this.X(0)) / 2;
      this.snap = null; this.draw(); return;
    }
    if (d.mode === 'trim') {
      const { k, orig, origLay } = d, c0 = origLay[k], sp = orig.speed, clips = this.hooks.clips();
      let c;
      if (d.edge === 'out') {
        const s = this.snapT(c0.start + c0.len + (p.x - d.x0) / this.pps, d.targets, e);
        c = trimOut(orig, orig.in + (s.T - c0.start) * sp, v.native);
        const edge = c0.start + (c.out - c.in) / sp; this.setSnap(Math.abs(edge - s.T) < 1e-6 ? s.hit : null, edge);
        this.hooks.previewNative(Math.max(c.in, c.out - 1 / FPS), orig);
        d.label = `Out ${c.out.toFixed(2)}s`; d.sub = delta(c.out - orig.out); d.labelX = this.X(edge);
      } else {
        const s = this.snapT(c0.start + (p.x - d.x0) / this.pps, d.targets, e);
        c = trimIn(orig, orig.in + (s.T - c0.start) * sp);
        d.visIn = (c.in - orig.in) / sp;
        this.setSnap(Math.abs(c0.start + d.visIn - s.T) < 1e-6 ? s.hit : null, c0.start + d.visIn);
        this.hooks.previewNative(c.in, orig);
        d.label = `In ${c.in.toFixed(2)}s`; d.sub = delta(c.in - orig.in); d.labelX = this.X(c0.start + d.visIn);
      }
      d.clip = c; d.clips = clips.map((x, i) => (i === k ? c : x));
      d.view = d.edge === 'out' ? this.hooks.project(d.clips) : { ...v, lay: v.lay.map((x, i) => (i === k ? { ...x, ...c, len: (c.out - c.in) / sp } : x)) };
      this.draw(); return;
    }
    if (d.mode === 'speed') {
      const { k, orig, origLay } = d, c0 = origLay[k], clips = this.hooks.clips();
      const s = this.snapT(c0.start + c0.len + (p.x - d.x0) / this.pps, d.targets, e);
      const c = retime(orig, Math.max(1 / FPS, s.T - c0.start));
      const end = c0.start + (c.out - c.in) / c.speed; this.setSnap(Math.abs(end - s.T) < 1e-4 ? s.hit : null, end);
      d.clip = c; d.clips = clips.map((x, i) => (i === k ? c : x)); d.view = this.hooks.project(d.clips);
      d.label = `${+c.speed.toFixed(2)}×`; d.sub = `${((c.out - c.in) / c.speed).toFixed(2)}s${c.speed <= SPEED_MIN + 1e-6 || c.speed >= SPEED_MAX - 1e-6 ? ' · limit' : ''}`; d.labelX = this.X(end);
      this.draw();
    }
  }
  /** The left edge (px) of the group being moved: the pressed clip stays under the pointer. */
  groupX(d) { return d.px - d.grab - d.offset * this.pps; }
  edgeScroll(p) {
    const d = this.drag, m = 36; if (!d || d.mode === 'press' || d.mode === 'noop' || (d.mode === 'marquee' && !d.moved)) return;
    const speed = (q) => (q.x < m ? -(m - q.x) : q.x > this.w - m ? q.x - (this.w - m) : 0);
    if (!speed(p) || this.edgeRaf) return;
    const tick = () => {
      const q = this.pointer, s = this.drag && q ? speed(q) : 0; if (!s) { this.edgeRaf = 0; return; }
      const before = this.scrollX; this.scrollX += s * 0.4; this.clampScroll();
      const moved = this.scrollX - before; if (moved) { if (this.drag.x0 != null) this.drag.x0 -= moved; if (this.drag.px != null) this.drag.grab -= 0; this.move({ shiftKey: false }, q); }
      this.edgeRaf = requestAnimationFrame(tick);
    };
    this.edgeRaf = requestAnimationFrame(tick);
  }

  up(e) {
    const d = this.drag; if (!d) return;
    this.drag = null; this.snap = null; this.canvasBox.style.cursor = '';
    try { this.over.releasePointerCapture(e.pointerId); } catch {}
    if (d.mode === 'scrub') this.hooks.scrubEnd();
    else if (d.mode === 'loopIn' || d.mode === 'loopOut') this.hooks.loopChanged?.();
    else if (d.mode === 'marquee') {
      // a click on empty Scenes space (no box) moves the playhead there, as anywhere else
      if (!d.moved) { this.hooks.seek(clamp(this.T(d.x0), 0, this.view.D)); }
      else announceSel(this.hooks, state.sel.size);
    }
    else if (d.mode === 'press' && d.collapse) this.hooks.select(new Set([d.k]));
    else if (d.mode === 'move' && d.clips && d.changed) {
      // the moved clips land where they were dropped, then ease into place
      const gx = this.T(this.groupX(d));
      for (const i of d.group) { const an = this.anim.get(this.uids[i]); if (an) { an.a = gx + d.offs.get(this.uids[i]); an.b = an.a + this.view.lay[i].len; an.to = null; } }
      const n = d.group.length, name = n > 1 ? `${n} clips` : this.view.lay[d.k].scene || 'clip';
      this.uids = d.uids; this.uidClips = layout(d.clips, this.view.native).map((c) => ({ scene: c.scene, in: c.in, out: c.out }));
      this.hooks.commit(d.clips, { label: `Moved ${name}`, select: d.group.map((_, j) => d.to + j) });
    } else if ((d.mode === 'trim' || d.mode === 'speed') && d.clip) {
      const o = d.orig, c = d.clip;
      if (Math.abs(o.in - c.in) > 1e-6 || Math.abs(o.out - c.out) > 1e-6 || Math.abs(o.speed - c.speed) > 1e-6) {
        if (d.mode === 'trim' && d.edge === 'in') { for (let j = 0; j < d.origLay.length; j++) { const an = this.anim.get(this.uids[j]); if (an) { an.a = d.origLay[j].start + (j === d.k ? d.visIn : 0); an.b = d.origLay[j].start + d.origLay[j].len; an.to = null; } } }
        this.uidClips[d.k] = { scene: c.scene, in: c.in, out: c.out };
        this.hooks.commit(d.clips, { label: d.mode === 'speed' ? `Speed ${+c.speed.toFixed(2)}×` : `Trimmed ${c.scene || 'clip'}`, select: [d.k] });
      }
      this.hooks.trimEnd?.();
    } else if (d.mode === 'trim' || d.mode === 'speed') this.hooks.trimEnd?.();
    this.draw();
  }
  cancel() {
    const d = this.drag; if (!d) return false;
    this.drag = null; this.snap = null; this.canvasBox.style.cursor = '';
    if (d.mode === 'scrub') this.hooks.scrubEnd();
    if (d.mode === 'trim' || d.mode === 'speed') this.hooks.trimEnd?.();
    this.draw(); return true;
  }
}

/** The set a thumbnail URL belongs to: /thumbs/<set>/<frame>, else its folder. */
export const thumbSet = (url) => { const u = String(url), m = /\/thumbs\/([^/?#]+)\//.exec(u); return m ? m[1] : u.slice(0, u.lastIndexOf('/') + 1); };
function nearest(list, t) {
  let lo = 0, hi = list.length - 1; if (hi < 0) return null;
  while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].t < t) lo = m + 1; else hi = m; }
  const a = list[Math.max(0, lo - 1)], b = list[lo];
  return Math.abs(a.t - t) <= Math.abs(b.t - t) ? a : b;
}
function diamond(ctx, x, y, r) { ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath(); ctx.fill(); }
function tri(ctx, x, y, r, dir) { ctx.beginPath(); ctx.moveTo(x - r, y); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r * dir); ctx.closePath(); ctx.fill(); }
const delta = (d) => `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(2)}s`;
const announceSel = (hooks, n) => hooks.announce?.(n ? `${n} clip${n === 1 ? '' : 's'} selected` : 'No clips selected');
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
// a camera move's label: its kind and zoom (fx.whip and fx.shake have no zoom)
const camLabel = (m, sep = ' ') => (m.zoom == null ? m.kind : `${m.kind}${sep}${(+m.zoom).toFixed(2)}×`);
const fxName = (k) => ({ glitch: 'Glitch', slices: 'Slices', expose: 'Overexposure', invert: 'Invert flash', leak: 'Light leak', stairs: 'Staircase wipe', burst: 'Speedline burst', dots: 'Halftone wipe', orbit: 'Light ring', tilt: 'Tilt', swing: 'Swing in', tiles: 'Character tiles', typeline: 'Typed headline', pill: 'Pill', lens: 'Lens focus' }[k] || cap(k));
const soundName = (t) => ({ key: 'Key press', click: 'Click', pop: 'Pop', whoosh: 'Whoosh', swell: 'Swell', marker: 'Marker', shutter: 'Shutter', chime: 'Chime', rise: 'Rise', fall: 'Fall', fly: 'Fly-by', fold: 'Fold' }[t] || cap(t));
