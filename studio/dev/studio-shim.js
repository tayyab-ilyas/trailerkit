// Dev only: gives today's runtime a `trailerkit.studio` (CONTRACT.md §2) so the editor can be built
// and screenshotted before the runtime has its own. The mock server injects it first in <head>,
// after window.TRAILERKIT_EDIT. When the runtime brings a real api.studio, this steps aside.
//
// It wraps Trailerkit.create: records camera moves, voice and captions, collects the editable
// texts, applies the edit (style, text, clips: seek warps, stems are re-cut, scenes/cuts follow).
(function () {
  'use strict';
  const Q = new URLSearchParams(location.search);
  if (!Q.has('studio')) return;
  const EDIT = window.TRAILERKIT_EDIT || null;

  // the page's errors, readable by the editor
  const errors = (window.__tkErrors = window.__tkErrors || []);
  addEventListener('error', (e) => errors.push({ message: e.message, source: e.filename, line: e.lineno, col: e.colno, stack: e.error && e.error.stack }));
  addEventListener('unhandledrejection', (e) => errors.push({ message: String((e.reason && e.reason.message) || e.reason), stack: e.reason && e.reason.stack }));

  // studio mode: the page never plays itself (no autoplay, no keys, no preview bar)
  for (const t of ['pointerdown', 'keydown', 'click']) addEventListener(t, (e) => e.stopImmediatePropagation(), true);
  const AC = window.AudioContext;
  if (AC) window.AudioContext = class extends AC { constructor(o) { super(o); this.suspend(); } resume() { return Promise.resolve(); } };
  const st = document.createElement('style');
  st.textContent = '.tk-ui{display:none!important}html,body{margin:0;overflow:hidden;background:transparent}';
  (document.head || document.documentElement).appendChild(st);

  // ---- the time maths (studio/edit.js, inlined: this is a classic script) ----
  const layout = (clips, native) => { const list = clips && clips.length ? clips : [{ scene: null, in: 0, out: native, speed: 1 }]; let s = 0;
    return list.map((c) => { const len = (c.out - c.in) / (c.speed || 1); const o = Object.assign({}, c, { speed: c.speed || 1, start: s, len }); s += len; return o; }); };
  const warp = (T, clips, native) => { const l = layout(clips, native); if (T <= 0) return l[0].in;
    for (let k = 0; k < l.length; k++) { const c = l[k]; if (T < c.start + c.len || k === l.length - 1) return Math.min(c.out, c.in + (T - c.start) * c.speed); } return l[l.length - 1].out; };
  const unwarp = (p, clips, native) => { const l = layout(clips, native), last = l[l.length - 1], out = [];
    for (const c of l) { const inside = p >= c.in - 1e-9 && p < c.out - 1e-9; const atEnd = c === last && Math.abs(p - c.out) <= 1e-9 && c.out >= native - 1e-9; if (inside || atEnd) out.push(c.start + (p - c.in) / c.speed); } return out; };
  const clipCuts = (clips, native) => { const l = layout(clips, native); return l.slice(1).map((c) => c.start).filter((t, i) => { const prev = l[i]; return !(Math.abs(prev.out - l[i + 1].in) < 1e-9 && prev.speed === l[i + 1].speed); }); };
  const ranges = (a, b, clips, native) => { const out = []; for (const c of layout(clips, native)) { const s = Math.max(a, c.in), e = Math.min(b, c.out); if (e > s + 1e-9) out.push({ a: c.start + (s - c.in) / c.speed, b: c.start + (e - c.in) / c.speed, c }); } return out; };

  let TK;
  Object.defineProperty(window, 'Trailerkit', { configurable: true, get() { return TK; }, set(v) {
    TK = v;
    if (v && typeof v.create === 'function' && !v.__studioShim) { const create = v.create; v.create = (opts) => wrapCreate(create, opts || {}); v.__studioShim = true; }
  } });

  function wrapCreate(create, opts) {
    if (EDIT && EDIT.style) opts = Object.assign({}, opts, { style: EDIT.style });
    const reel = create(opts);
    const api = window.trailerkit;
    if (!api || api.studio) return reel; // the runtime has its own studio support
    install(reel, api, opts);
    return reel;
  }

  function install(reel, api, opts) {
    const NATIVE = api.DURATION, clips = EDIT && EDIT.clips && EDIT.clips.length ? EDIT.clips : [];
    const D = clips.length ? layout(clips, NATIVE).reduce((s, c) => s + c.len, 0) : NATIVE;
    const rec = { camera: [], voice: null, captions: false, texts: [] };
    const dev = window.__tkDev || {};

    // camera moves, where the page schedules them
    const cam = reel.camera, sel = (t) => (typeof t === 'string' ? t : null);
    const orig = Object.assign({}, cam);
    cam.fit = (at, dur, target, o = {}) => { const z = orig.fit(at, dur, target, o); rec.camera.push({ at, dur: dur || 0, kind: 'fit', zoom: z, target: sel(target) }); return z; };
    cam.set = (target, o = {}) => { orig.set(target, o); rec.camera.push({ at: 0, dur: 0, kind: 'set', zoom: o.zoom ?? 1, target: sel(target) }); };
    cam.move = (at, dur, target, o = {}) => { orig.move(at, dur, target, o); rec.camera.push({ at, dur, kind: 'move', zoom: o.zoom ?? 1, target: sel(target) }); };
    cam.reset = (at, dur = 0.9, ease) => { orig.reset(at, dur, ease); rec.camera.push({ at, dur, kind: 'reset', zoom: 1, target: null }); };
    cam.punch = (at, target, o = {}) => { orig.punch(at, target, o); rec.camera.push({ at, dur: o.dur ?? 0.35, kind: 'punch', zoom: o.zoom ?? 1.3, target: sel(target) }); };
    const pageSfx = [];
    if (!dev.SFX) { const s = reel.sfx; reel.sfx = (type, at, o = {}) => { pageSfx.push(Object.assign({ type, at }, o)); return s(type, at, o); }; }
    const voice = reel.voice; reel.voice = (map, o) => { rec.voice = map; return voice(map, o); };
    const captions = reel.captions; reel.captions = (o) => { rec.captions = true; return captions(o); };

    // the editable texts, collected before build(); the edit's new words applied
    const stage = reel.stage, start = reel.start;
    reel.start = (build) => start(() => { collectTexts(stage, rec.texts); applyTexts(stage); build(); });

    const seekNative = api.seek;
    const until = setInterval(() => { if (!api.ready) return; clearInterval(until); ready(); }, 16);

    function ready() {
      const nativeScenes = api.scenes ? api.scenes() : [];
      const nativeCuts = api.cuts ? api.cuts() : [];
      const sc = api.score;
      if (clips.length) {
        api.DURATION = D;
        stage.setAttribute('data-duration', D);
        api.seek = (T) => seekNative(warp(Math.max(0, Math.min(D, T)), clips, NATIVE));
        api.cuts = () => [...new Set([...nativeCuts.flatMap((t) => unwarp(t, clips, NATIVE)), ...clipCuts(clips, NATIVE)].map((t) => +t.toFixed(4)))].filter((t) => t > 0 && t < D).sort((a, b) => a - b);
        const seen = new Set();
        api.scenes = () => layout(clips, NATIVE).filter((c) => c.scene && !seen.has(c.scene) && seen.add(c.scene)).map((c) => ({ id: c.scene, at: c.start, end: c.start + c.len }));
      }
      const mute = (EDIT && EDIT.mute) || {};
      const stems = api.stems || {};
      const recut = (fn) => fn && (async () => { const b = await fn(); return b && clips.length ? recutWav(b, clips, NATIVE, D) : b; });
      api.stems = { music: mute.music ? async () => null : recut(stems.music), sfx: mute.sfx ? async () => null : recut(stems.sfx) };
      seekNative(warp(0, clips, NATIVE));
      scenesOfTexts(rec.texts, nativeScenes);

      const pts = (t) => (clips.length ? unwarp(t, clips, NATIVE) : [t]);
      const span = (a, b, f) => (clips.length ? ranges(a, b, clips, NATIVE).map((r) => f(r.a, r.b, r.c)) : [f(a, b, null)]);
      let cache = null;
      const tracks = () => cache || (cache = {
        duration: D, W: api.W, H: api.H, shape: api.shape, style: api.style,
        scenes: clips.length ? layout(clips, NATIVE).map((c, k) => (c.scene ? { id: c.scene, at: c.start, end: c.start + c.len, clip: k } : null)).filter(Boolean) : nativeScenes.map((s) => ({ id: s.id, at: s.at, end: s.end, clip: null })),
        clips: layout(clips, NATIVE),
        camera: rec.camera.flatMap((m) => (m.dur > 0 ? span(m.at, m.at + m.dur, (a, b) => Object.assign({}, m, { at: a, dur: b - a })) : pts(m.at).map((t) => Object.assign({}, m, { at: t })))).sort((a, b) => a.at - b.at),
        sfx: (dev.SFX || pageSfx).filter(() => !mute.sfx).flatMap((s) => pts(s.at).map((t) => ({ at: t, type: s.type, dur: s.dur ?? null }))).sort((a, b) => a.at - b.at),
        cuts: api.cuts ? api.cuts() : [],
        score: sc ? scoreTrack(sc, dev.score, clips, NATIVE, D, EDIT && EDIT.score) : null,
        voice: rec.voice ? { src: rec.voice.src, lines: rec.voice.lines.flatMap((l) => span(l.at, l.end, (a, b, c) => ({ text: l.text, at: a, end: b,
          words: (l.words || []).flatMap((w) => (c ? (w.at >= c.in - 1e-6 && w.end <= c.out + 1e-6 ? [{ w: w.w, at: c.start + (w.at - c.in) / c.speed, end: c.start + (w.end - c.in) / c.speed }] : []) : [{ w: w.w, at: w.at, end: w.end }])) }))) } : null,
        captions: rec.captions && rec.voice && rec.voice.lines.length ? (() => { const a = pts(rec.voice.lines[0].at)[0] ?? 0, b = rec.voice.lines.at(-1); const e = pts(b.end).at(-1) ?? D; return { at: a, end: e }; })() : null,
        media: api.clips ? api.clips().flatMap((m) => pts(m.at).map((t) => ({ id: m.id, src: m.src, at: t, dur: m.dur }))) : [],
        texts: rec.texts.map((t) => ({ key: t.key, text: t.text, tag: t.tag, scene: t.scene })),
      });
      api.studio = {
        version: 1, shim: true, tracks,
        native: { duration: NATIVE, scenes: nativeScenes },
        warp: (T) => warp(T, clips, NATIVE), unwarp: (p) => unwarp(p, clips, NATIVE),
        seekNative: (p) => seekNative(Math.max(0, Math.min(NATIVE, p))),
        playing: () => false,
      };
      window.dispatchEvent(new Event('trailerkit:studio'));
    }
  }

  // ---- texts ----
  const INLINE = new Set(['EM', 'B', 'STRONG', 'I', 'U', 'SPAN', 'BR', 'SMALL', 'MARK', 'CODE', 'KBD', 'SUP', 'SUB', 'A']);
  function collectTexts(stage, out) {
    const pathOf = (el) => { const parts = []; let e = el;
      while (e && e !== stage) { const tag = e.tagName.toLowerCase(); let n = 1; for (let s = e.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === e.tagName) n++;
        parts.unshift(`${tag}:nth-of-type(${n})`); e = e.parentElement; } return parts.join('>'); };
    const keyOf = (el) => (el.id ? '#' + el.id : el.dataset.tkText ? `[data-tk-text="${el.dataset.tkText}"]` : pathOf(el));
    const walk = (el) => {
      if (/^(SCRIPT|STYLE|SVG|svg|TEMPLATE)$/.test(el.tagName)) return;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());
      const inlineOnly = [...el.children].every((c) => INLINE.has(c.tagName) && !c.children.length);
      if (own && inlineOnly && el !== stage) { const text = el.textContent.replace(/\s+/g, ' ').trim(); if (text && text.length <= 400) out.push({ key: keyOf(el), text, tag: el.tagName.toLowerCase(), el, scene: null }); return; }
      for (const c of el.children) walk(c);
    };
    walk(stage);
  }
  function applyTexts(stage) {
    if (!EDIT || !EDIT.text) return;
    for (const [k, v] of Object.entries(EDIT.text)) { let el = null; try { el = k.startsWith('#') || k.startsWith('[') ? stage.querySelector(k) : stage.querySelector(':scope>' + k); } catch (e) {} if (el) el.textContent = v; }
  }
  function scenesOfTexts(texts, scenes) {
    const api = window.trailerkit; if (!api.tl || !scenes.length) return;
    const first = new Map();
    for (const c of api.tl.getChildren(true, true, false)) for (const tg of (c.targets ? c.targets() : [])) {
      if (!(tg instanceof Element)) continue;
      for (const t of texts) if (t.el === tg || t.el.contains(tg) || tg.contains(t.el)) { const s = c.startTime(); if (!first.has(t) || s < first.get(t)) first.set(t, s); }
    }
    for (const t of texts) { const s = first.get(t); if (s == null) continue; const sc = scenes.find((x) => s >= x.at - 1e-6 && s < x.end); t.scene = sc ? sc.id : null; }
  }

  // ---- score: each clip takes the mood playing at its in; equal neighbours merge ----
  function scoreTrack(sc, full, clips, native, D, edited) {
    const secs = [...(sc.sections || [])].sort((a, b) => a.at - b.at);
    const moodAt = (p) => { let m = secs.length ? secs[0].mood : 'none'; for (const s of secs) if (s.at <= p + 1e-6) m = s.mood; return m; };
    let out;
    if (clips.length) { out = []; for (const c of layout(clips, native)) { const m = moodAt(c.in); if (!out.length || out.at(-1).mood !== m) out.push({ at: c.start, mood: m });
      for (const s of secs) if (s.at > c.in + 1e-6 && s.at < c.out - 1e-6) { const t = c.start + (s.at - c.in) / c.speed; if (out.at(-1).mood !== s.mood) out.push({ at: t, mood: s.mood }); } } }
    else out = secs.map((s) => ({ at: s.at, mood: s.mood }));
    out.forEach((s, i) => (s.end = i + 1 < out.length ? out[i + 1].at : D));
    let drop = sc.drop ?? null;
    if (edited && edited.drop != null) drop = edited.drop; else if (drop != null && clips.length) drop = unwarp(drop, clips, native)[0] ?? null;
    return { bpm: (edited && edited.bpm) || sc.bpm, key: (edited && edited.key) || (full && full.key) || null, scale: (full && full.scale) || null, genre: (edited && edited.genre) || (full && full.genre) || null, drop, sections: out };
  }

  // ---- stems: a 16-bit PCM WAV, re-cut through the clips (linear resampling at a clip's speed) ----
  function recutWav(b64, clips, native, D) {
    const bin = atob(b64), n = bin.length, u8 = new Uint8Array(n);
    for (let i = 0; i < n; i++) u8[i] = bin.charCodeAt(i);
    const dv = new DataView(u8.buffer), ch = dv.getUint16(22, true), SR = dv.getUint32(24, true);
    let off = 12, dataAt = 44, dataLen = n - 44;
    while (off < n - 8) { const id = String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]), len = dv.getUint32(off + 4, true); if (id === 'data') { dataAt = off + 8; dataLen = len; break; } off += 8 + len; }
    const frames = Math.floor(dataLen / (2 * ch)), outFrames = Math.ceil(D * SR);
    const out = new DataView(new ArrayBuffer(44 + outFrames * ch * 2));
    const ws = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
    ws(0, 'RIFF'); out.setUint32(4, 36 + outFrames * ch * 2, true); ws(8, 'WAVE'); ws(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
    out.setUint32(24, SR, true); out.setUint32(28, SR * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); ws(36, 'data'); out.setUint32(40, outFrames * ch * 2, true);
    const get = (f, c) => (f >= 0 && f < frames ? dv.getInt16(dataAt + (f * ch + c) * 2, true) : 0);
    for (const c of layout(clips, native)) {
      const f0 = Math.round(c.start * SR), f1 = Math.min(outFrames, Math.round((c.start + c.len) * SR));
      for (let f = f0; f < f1; f++) {
        const src = (c.in + ((f - f0) / SR) * c.speed) * SR, i = Math.floor(src), fr = src - i;
        for (let k = 0; k < ch; k++) out.setInt16(44 + (f * ch + k) * 2, Math.round(get(i, k) * (1 - fr) + get(i + 1, k) * fr), true);
      }
    }
    const bytes = new Uint8Array(out.buffer); let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
})();
