// The preview: the page in a same-origin iframe at /page/<page>?studio=1, scaled to fit with
// letterboxing. A reload goes into a second, hidden iframe that replaces the first once it is ready,
// so the picture never blanks. The page's errors are caught and shown readably.
import { state, emit } from './state.js';
import { layout, clipCuts, warp, unwarp } from './edit.js';

export const SIZES = { '16:9': null, '9:16': '1080x1920', '1:1': '1080x1080' };
export const DEFAULT = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080] };

export class Preview {
  constructor(well, frame) {
    this.well = well; this.frame = frame; this.cur = null; this.loading = null; this.n = 0;
    this.W = 1920; this.H = 1080; this.k = 1; this.pending = null; this.lastSeek = -1;
    // the review's second page (a proposal's edit), kept loaded beside the main one so Before/After
    // switches at once: `showing` says which of the two is on screen
    this.alt = null; this.altAbort = null; this.showing = 'main'; this.altSeek = -1;
    this.readyMs = 30000; // a page that is not ready by then fails with a readable error, so no reload waits forever
    new ResizeObserver(() => this.fit()).observe(well);
  }

  /** Scale the frame to fit the well, keeping its shape. */
  fit() {
    const pad = 28, r = this.well.getBoundingClientRect();
    const k = Math.max(0.05, Math.min((r.width - pad * 2) / this.W, (r.height - pad * 2) / this.H));
    this.k = k;
    Object.assign(this.frame.style, { width: Math.round(this.W * k) + 'px', height: Math.round(this.H * k) + 'px' });
    for (const f of this.frame.querySelectorAll('iframe')) f.style.transform = `scale(${k})`;
    emit('view', { previewScale: k });
  }
  setSize(W, H) { if (W !== this.W || H !== this.H) { this.W = W; this.H = H; this.fit(); } }

  url(page, { edit } = {}) {
    const q = new URLSearchParams({ studio: '1' }); const size = SIZES[state.format];
    if (size) q.set('size', size);
    if (edit) q.set('edit', JSON.stringify(edit));
    q.set('rev', String(state.saved.revision || 0) + '.' + (++this.n));
    return `/page/${page.split('/').map(encodeURIComponent).join('/')}?${q}`;
  }

  /**
   * Load the page (again). Resolves with { win, api, studio, tracks } once it is ready, after it has
   * replaced the visible one; rejects with a readable error (the visible page stays).
   */
  load(page) {
    const req = { page }; this.pending = req;
    // a load still waiting for its page is superseded at once (its frame goes, its promise rejects
    // quietly), so a newer edit never waits behind one that may take long or never be ready
    if (this.loading) this.abort?.();
    if (this.loading) return this.loading.then(() => null, () => null).then(() => (this.pending === req ? this.load(page) : null));
    const o = this._open(this.url(page));
    this.abort = o.abort;
    this.loading = o.promise.then(({ f, win, tk, studio }) => this.swapIn(f, win, tk, studio).catch((e) => { f.remove(); throw e; }))
      .finally(() => { this.loading = null; this.abort = null; });
    return this.loading;
  }

  /**
   * A new frame for `url`, hidden until it is shown. { promise, abort }: the promise resolves with
   * { f, win, tk, studio } once the page is ready, or rejects with a readable error (the frame goes).
   */
  _open(url) {
    const [dw, dh] = DEFAULT[state.format];
    const f = document.createElement('iframe');
    f.className = 'page-frame next'; f.title = 'The video page'; f.tabIndex = -1; f.setAttribute('aria-hidden', 'true');
    f.width = String(dw); f.height = String(dh);
    Object.assign(f.style, { width: dw + 'px', height: dh + 'px', transform: `scale(${this.k})` });
    const errors = [];
    const t0 = performance.now();
    let abort = () => {};
    const promise = new Promise((resolve, reject) => {
      let hooked = null, done = false;
      // catch the page's errors from its first script on: hook every new window the frame gets
      const hook = setInterval(() => {
        let w; try { w = f.contentWindow; } catch { return; }
        if (!w || w === hooked) return;
        try { if (w.location.href === 'about:blank') return; } catch { return; }
        hooked = w;
        w.addEventListener('error', (e) => errors.push({ message: e.message || (e.target && e.target.src ? `could not load ${e.target.src}` : 'error'), source: e.filename, line: e.lineno, stack: e.error?.stack }), true);
        w.addEventListener('unhandledrejection', (e) => errors.push({ message: String(e.reason?.message || e.reason), stack: e.reason?.stack }));
      }, 4);
      const fail = (msg) => { if (done) return; done = true; clearInterval(hook); clearInterval(poll); f.remove(); reject(Object.assign(new Error(msg.message || msg), { detail: msg })); };
      abort = () => fail({ message: 'superseded by a newer load', superseded: true });
      let readyAt = 0;
      const poll = setInterval(() => {
        let w; try { w = f.contentWindow; } catch { return; }
        const all = [...errors, ...(w?.__tkErrors || [])].filter((e) => e.message && !/^could not load .*favicon/.test(e.message) && !/ResizeObserver loop/.test(e.message));
        const tk = w?.trailerkit;
        const scriptErr = all.find((e) => !/^could not load/.test(e.message));
        if (scriptErr && !(tk && tk.ready)) return fail(scriptErr);
        if (tk && tk.ready) {
          readyAt ||= performance.now();
          // the runtime's own api.studio, or the dev shim's; without either, a reduced adapter
          if (tk.studio || performance.now() - readyAt > 1500) {
            if (done) return; done = true; clearInterval(hook); clearInterval(poll);
            resolve({ f, win: w, tk, studio: tk.studio || basicStudio(tk) });
          }
        } else if (performance.now() - t0 > this.readyMs) fail({ message: `The page did not become ready in ${Math.round(this.readyMs / 1000)} s (window.trailerkit.ready stayed false).`, hint: 'Fonts or a video that never load can hold it up.' });
        else if (performance.now() - t0 > 4000 && f.contentDocument?.readyState === 'complete' && !w?.Trailerkit && !w?.trailerkit) {
          const missing = all.find((e) => /^could not load/.test(e.message));
          fail(missing ? { message: missing.message, hint: 'A script the page needs did not load, so the page never set up window.trailerkit.' } : { message: 'The page loaded but never created window.trailerkit.', hint: 'Is runtime/trailerkit.js loaded, and does the page call Trailerkit.create()?' });
        }
      }, 30);
      f.src = url;
      this.frame.append(f);
    });
    return { promise, abort: () => abort() };
  }

  async swapIn(f, win, tk, studio) {
    const tracks = studio.tracks();
    this.setSize(tracks.W || tk.W, tracks.H || tk.H);
    Object.assign(f.style, { width: this.W + 'px', height: this.H + 'px', transform: `scale(${this.k})` });
    f.width = String(this.W); f.height = String(this.H);
    // a seek that never settles (a page waiting on something) must not hold the swap: 3 s at most
    try { await Promise.race([tk.seek(Math.min(state.time, tracks.duration)), new Promise((r) => setTimeout(r, 3000))]); } catch {}
    await painted();
    const old = this.cur;
    f.classList.toggle('behind', this.showing === 'alt' && !!this.alt);
    f.classList.remove('next'); f.classList.add('live');
    this.cur = { f, win, api: tk, studio, tracks };
    this.lastSeek = -1;
    if (old) setTimeout(() => old.f.remove(), 140);
    return this.cur;
  }

  /** Show video time T. `same` = the timeline's clips equal the page's, so its own seek is right. */
  show(T, { same = true, clips, native } = {}) {
    const c = this.vis(); if (!c) return;
    if (!same && clips) { this.showNative(warp(T, clips, native)); return; }
    if (Math.abs(T - this.lastSeek) < 1e-6) return;
    this.lastSeek = T;
    try { c.api.seek(Math.max(0, Math.min(c.tracks.duration, T))); } catch (e) { console.warn('seek', e); }
  }
  /** Show page time p (the frame under a trim). */
  showNative(p) {
    const c = this.vis(); if (!c) return; this.lastSeek = -1;
    try { c.studio.seekNative(p); } catch (e) { console.warn('seekNative', e); }
  }
  /** Seek the frame that is not on screen too (while paused), so switching to it shows the frame at once. */
  showBehind(T, { same = true, clips, native } = {}) {
    const c = this.showing === 'alt' ? this.cur : this.alt; if (!c || !this.alt) return;
    const key = same ? T : -1 - T; if (Math.abs(key - this.altSeek) < 1e-9) return; this.altSeek = key;
    try { if (!same && clips) c.studio.seekNative(warp(T, clips, native)); else c.api.seek(Math.max(0, Math.min(c.tracks.duration, T))); } catch { /* the frame went away */ }
  }

  // ---------------------------------------------------------------- the review's second frame
  /** The frame on screen: the proposal's while it is shown, else the main one. */
  vis() { return this.showing === 'alt' && this.alt ? this.alt : this.cur; }
  /**
   * Load the page with another edit (`?edit=`) into the second frame, behind the main one. A newer
   * call supersedes one still loading. Resolves with { win, api, studio, tracks, edit }.
   */
  loadAlt(page, edit) {
    this.altAbort?.();
    const o = this._open(this.url(page, { edit }));
    this.altAbort = o.abort;
    return o.promise.then(async ({ f, win, tk, studio }) => {
      const tracks = studio.tracks();
      Object.assign(f.style, { width: this.W + 'px', height: this.H + 'px', transform: `scale(${this.k})` });
      f.width = String(this.W); f.height = String(this.H);
      try { await Promise.race([tk.seek(Math.min(state.time, tracks.duration)), new Promise((r) => setTimeout(r, 3000))]); } catch {}
      await painted();
      const old = this.alt;
      f.classList.add('alt'); f.classList.toggle('behind', this.showing !== 'alt');
      f.classList.remove('next'); f.classList.add('live');
      this.alt = { f, win, api: tk, studio, tracks, edit };
      this.altSeek = -1; if (this.showing === 'alt') this.lastSeek = -1;
      if (old) setTimeout(() => old.f.remove(), this.showing === 'alt' ? 140 : 0);
      return this.alt;
    }).finally(() => { if (this.altAbort === o.abort) this.altAbort = null; });
  }
  /** Show the proposal's frame (true) or the main one; the switch is instant (no fade). */
  useAlt(on) {
    const next = on && this.alt ? 'alt' : 'main';
    if (next === this.showing) return;
    this.showing = next; this.lastSeek = -1; this.altSeek = -1;
    this.cur?.f.classList.toggle('behind', next === 'alt');
    this.alt?.f.classList.toggle('behind', next !== 'alt');
  }
  /** The review is over: the second frame goes. */
  dropAlt() {
    this.altAbort?.(); this.altAbort = null;
    this.useAlt(false);
    if (this.alt) { this.alt.f.remove(); this.alt = null; }
  }
  async stems() {
    const c = this.cur; if (!c) return { music: null, sfx: null };
    const st = c.api.stems || {};
    const get = async (fn) => { try { return fn ? await fn() : null; } catch (e) { console.warn('stem', e); return null; } };
    const [music, sfx] = await Promise.all([get(st.music), get(st.sfx)]);
    return { music, sfx, win: c.win };
  }
  /** The voice file's URL, resolved against the page. */
  voiceUrl() { const c = this.cur, v = c?.tracks?.voice; if (!v?.src) return null; try { return new URL(v.src, c.win.location.href).href; } catch { return null; } }
}

/**
 * Two frames for the new page to paint before it is shown. A tab in the background runs no animation
 * frames, so there (or when they do not come) a short timeout stands in and the swap still happens.
 */
export function painted(ms = 120) {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return Promise.resolve();
  return new Promise((r) => { const t = setTimeout(r, ms); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(); })); });
}

/** A reduced api.studio for a runtime that has none yet: the page as it is, no edit applied. */
export function basicStudio(tk) {
  const D = tk.DURATION, scenes = tk.scenes ? tk.scenes() : [];
  const sc = tk.score;
  return {
    version: 0, basic: true,
    native: { duration: D, scenes },
    warp: (T) => T, unwarp: (p) => [p], seekNative: (p) => tk.seek(p),
    tracks: () => ({
      duration: D, W: tk.W, H: tk.H, shape: tk.shape, style: tk.style,
      scenes: scenes.map((s) => ({ ...s, clip: null })), clips: layout([], D), camera: [], sfx: [],
      cuts: tk.cuts ? tk.cuts() : [],
      score: sc ? { bpm: sc.bpm, key: null, scale: null, genre: null, drop: sc.drop, sections: (sc.sections || []).map((s, i, a) => ({ at: s.at, mood: s.mood, end: a[i + 1]?.at ?? D })) } : null,
      voice: tk.voice?.src && tk.voiceMap ? { src: tk.voice.src, lines: tk.voiceMap.lines || [] } : null,
      captions: null, media: [], texts: [],
    }),
  };
}

/** Merge clips that continue each other (same speed, in = previous out): the same video, fewer pieces. */
export function canon(clips, native) {
  const out = [];
  for (const c of layout(clips, native)) {
    const p = out[out.length - 1];
    if (p && (p.media ?? null) === (c.media ?? null) && Math.abs(p.out - c.in) < 1e-7 && Math.abs(p.speed - c.speed) < 1e-7) p.out = c.out;
    else out.push({ in: c.in, out: c.out, speed: c.speed, media: c.media ?? null, fit: c.fit ?? null });
  }
  return out;
}
export const sameVideo = (a, b, native) => { const x = canon(a, native), y = canon(b, native); return x.length === y.length && x.every((c, i) => c.media === y[i].media && c.fit === y[i].fit && Math.abs(c.in - y[i].in) < 1e-6 && Math.abs(c.out - y[i].out) < 1e-6 && Math.abs(c.speed - y[i].speed) < 1e-6); };
export { clipCuts, unwarp };
