/*!
 * trailerkit runtime: building blocks for launch videos written as one HTML page.
 * Load after GSAP 3 as classic scripts (they also work from file://):
 *   <link rel="stylesheet" href="trailerkit.css">
 *   <script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>
 *   <script src="trailerkit.js"></script>
 * API reference: docs/components.md. Page contract: docs/page-contract.md.
 *
 * The text-motion helpers (splitChars, blurTween and the enter/exit doors) are adapted from
 * the Bang Motion skill starter, MIT License, Copyright (c) 2026 Bang Tutorial,
 * https://github.com/bangtutorial/bang-motion. See NOTICE.
 */
(function (global) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const $ = (s, r = document) => (typeof s === 'string' ? r.querySelector(s) : s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const el = (tag, cls, parent) => { const e = document.createElement(tag); if (cls) e.className = cls; if (parent) parent.appendChild(e); return e; };

  /** Seeded PRNG: the same numbers every run. Never use Math.random in a video. */
  function rng(seed) {
    return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }

  /**
   * Styles: a directing preset chosen with create({ style }). Each sets the defaults of the blocks
   * (caption doors, camera ease, appear, wipe, backdrop, sound level) and of the score; anything
   * passed explicitly still wins. The stage gets the class tk-style-<name> for the type treatment.
   * The rules for writing each style (story, pacing, captions) are in the skill's styles.md.
   */
  const STYLES = {
    classic: { caption: { enter: 'up', exit: 'up', pocket: true }, ease: 'power2.inOut', appear: { y: 40, scale: 1, dur: 0.6, ease: 'power3.out' },
      wipe: 'sweep', breathe: 0.006, grain: 0.07, bpm: 96, mood: 'lift', fx: 1 },
    keynote: { caption: { enter: 'rise', exit: 'fade', pocket: false }, ease: 'expo.inOut', appear: { y: 70, scale: 0.96, dur: 1.2, ease: 'expo.out' },
      wipe: 'fade', breathe: 0.003, grain: 0, bpm: 72, mood: 'air', fx: 0.55 },
    pitch: { caption: { enter: 'cut', exit: 'cut', pocket: false }, ease: 'power3.inOut', appear: { y: 0, scale: 1, dur: 0.2, ease: 'power2.out' },
      wipe: 'cut', breathe: 0, grain: 0, bpm: 100, mood: 'lift', fx: 0.9 },
    hype: { caption: { enter: 'slam', exit: 'cut', pocket: false }, ease: 'expo.inOut', appear: { y: 0, scale: 0.86, dur: 0.35, ease: 'expo.out' },
      wipe: 'slam', breathe: 0.01, grain: 0.09, bpm: 124, mood: 'drive', fx: 1 },
    // studio: a motion-designer promo; its blocks (stairs, burst, halftone, orbit, tilt, ...) are in fx.js
    studio: { caption: { enter: 'rise', exit: 'cut', pocket: false }, ease: 'expo.inOut', appear: { y: 0, scale: 0.92, dur: 0.5, ease: 'expo.out' },
      wipe: 'slam', breathe: 0.008, grain: 0.05, bpm: 120, mood: 'drive', fx: 1 },
  };

  function create(opts = {}) {
    if (!global.gsap) throw new Error('trailerkit: load GSAP before trailerkit.js');
    const W = opts.width ?? 1920, H = opts.height ?? 1080, DURATION = opts.duration;
    if (!(DURATION > 0)) throw new Error('trailerkit: create({ duration }) needs the length in seconds');
    const STYLE = opts.style ?? 'classic', ST = STYLES[STYLE];
    if (!ST) throw new Error(`trailerkit: unknown style "${STYLE}" (use ${Object.keys(STYLES).join(', ')})`);
    const Q = new URLSearchParams(location.search);
    const RENDER = Q.has('render');

    // ---------------- stage and layers ----------------
    const stage = $('.tk-stage');
    if (!stage) throw new Error('trailerkit: the page needs a <div class="tk-stage">');
    Object.assign(stage.style, { width: W + 'px', height: H + 'px' });
    stage.classList.add('tk-style-' + STYLE);
    const world = $('.tk-world', stage) || el('div', 'tk-world', stage);
    const hud = $('.tk-hud', stage) || el('div', 'tk-hud', stage);
    const filters = document.createElementNS(NS, 'svg'); filters.setAttribute('class', 'tk-filters');
    const defs = document.createElementNS(NS, 'defs'); filters.appendChild(defs); document.body.prepend(filters);
    const fit = () => { const s = Math.min(innerWidth / W, innerHeight / H); stage.style.transform = `translate(-50%,-50%) scale(${s})`; };
    addEventListener('resize', fit); fit();

    const tl = gsap.timeline({ paused: true });
    const SFX = [];
    /** Schedule a sound effect. Types: click key pop marker whoosh swell fly fold shutter fall rise chime. */
    const sfx = (type, at, o = {}) => { SFX.push({ type, at, ...o }); };
    const frameFns = [];
    const onFrame = (fn) => { frameFns.push(fn); };

    // ---------------- camera ----------------
    const CAM = { s: 1, x: W / 2, y: H / 2 };
    const breathe = opts.breathe ?? ST.breathe;
    function render(t) {
      const s = CAM.s * (1 + breathe * Math.sin(t * 0.55));
      world.style.transform = `translate(${(W / 2 - CAM.x * s).toFixed(2)}px,${(H / 2 - CAM.y * s).toFixed(2)}px) scale(${s.toFixed(5)})`;
      for (const fn of frameFns) fn(t);
    }
    /** World-space rect of an element. Measure in build(), where the camera is at rest. */
    function rect(target) {
      const e = $(target); if (!e) throw new Error('trailerkit: no element ' + target);
      const wr = world.getBoundingClientRect(), k = wr.width / world.offsetWidth, r = e.getBoundingClientRect();
      return { x: (r.left - wr.left) / k, y: (r.top - wr.top) / k, w: r.width / k, h: r.height / k,
        get cx() { return this.x + this.w / 2; }, get cy() { return this.y + this.h / 2; } };
    }
    /** A point from an element/selector (its centre) or {x, y}, plus optional dx/dy. */
    function pt(target, { dx = 0, dy = 0 } = {}) {
      if (target && typeof target === 'object' && 'x' in target && !(target instanceof Element)) return { x: target.x + dx, y: target.y + dy };
      const r = rect(target); return { x: r.cx + dx, y: r.cy + dy };
    }
    const camera = {
      /** Frame `target` (element or {x,y}) at zoom `zoom` from the start. */
      set(target, { zoom = 1, dx = 0, dy = 0 } = {}) { const p = pt(target, { dx, dy }); tl.set(CAM, { s: zoom, x: p.x, y: p.y }, 0); },
      /** Move the camera to `target` over `dur` seconds. */
      move(at, dur, target, { zoom = 1, dx = 0, dy = 0, ease = ST.ease } = {}) {
        const p = pt(target, { dx, dy }); tl.to(CAM, { s: zoom, x: p.x, y: p.y, duration: dur, ease }, at); },
      /** Back to the whole stage. */
      reset(at, dur = 0.9, ease = ST.ease) { tl.to(CAM, { s: 1, x: W / 2, y: H / 2, duration: dur, ease }, at); },
      /** A fast punch-in on `target` that lands hard (hype): `dur` 0.35 s, expo.out. */
      punch(at, target, { zoom = 1.3, dur = 0.35, dx = 0, dy = 0, sound = false } = {}) {
        const p = pt(target, { dx, dy }); tl.to(CAM, { s: zoom, x: p.x, y: p.y, duration: dur, ease: 'expo.out' }, at);
        if (sound) sfx('whoosh', at - 0.1, { dur: dur + 0.15 }); },
    };

    // ---------------- text motion (adapted from Bang Motion, MIT) ----------------
    let fc = 0;
    function makeBlur() {
      const id = 'tkmb' + fc++, f = document.createElementNS(NS, 'filter'); f.id = id;
      for (const [k, v] of [['x', '-70%'], ['y', '-70%'], ['width', '240%'], ['height', '240%']]) f.setAttribute(k, v);
      const g = document.createElementNS(NS, 'feGaussianBlur'); g.setAttribute('stdDeviation', '0 0'); f.appendChild(g); defs.appendChild(f);
      return { url: `url(#${id})`, node: g };
    }
    /** Directional motion blur on `el` from `from` to `to` px. */
    function blurTween(target, at, from, to, dur, { ease = 'power3.out', ax = 1, ay = 0.08 } = {}) {
      const b = makeBlur(), o = { v: from }, e = $(target);
      tl.set(e, { filter: b.url }, at);
      tl.to(o, { v: to, duration: dur, ease, onUpdate() { b.node.setAttribute('stdDeviation', `${(o.v * ax).toFixed(2)} ${(o.v * ay).toFixed(2)}`); } }, at);
      tl.set(e, { filter: 'none' }, at + dur);
    }
    const VERT = { ax: 0.1, ay: 1 };
    /** Split an element's text into per-letter spans (grouped by word). Returns the letters. */
    function splitChars(target) {
      const e = $(target), words = (e.textContent || '').split(' '), out = []; e.textContent = '';
      words.forEach((w, i) => {
        const wr = el('span', 'tk-wd', e);
        for (const c of w) { const s = el('span', 'tk-ch', wr); s.textContent = c; out.push(s); }
        if (i < words.length - 1) { const sp = el('span', 'tk-ch', e); sp.innerHTML = '&nbsp;'; out.push(sp); }
      });
      return out;
    }
    const enter = {
      up: (ch, e, at, { dur = 0.8, st = 0.022 } = {}) => { tl.fromTo(ch, { opacity: 0, yPercent: 60, scaleY: 1.4 }, { opacity: 1, yPercent: 0, scaleY: 1, duration: dur, ease: 'power4.out', stagger: st, immediateRender: false }, at); blurTween(e, at, 26, 0, dur, VERT); },
      left: (ch, e, at, { dur = 0.75, st = 0.018 } = {}) => { tl.fromTo(ch, { opacity: 0, xPercent: -45 }, { opacity: 1, xPercent: 0, duration: dur, ease: 'power4.out', stagger: st, immediateRender: false }, at); blurTween(e, at, 46, 0, dur, { ease: 'power4.out' }); },
      right: (ch, e, at, { dur = 0.75, st = 0.018 } = {}) => { tl.fromTo(ch, { opacity: 0, xPercent: 45 }, { opacity: 1, xPercent: 0, duration: dur, ease: 'power4.out', stagger: { each: st, from: 'end' }, immediateRender: false }, at); blurTween(e, at, 46, 0, dur, { ease: 'power4.out' }); },
      words: (ch, e, at, { dur = 0.6, st = 0.12 } = {}) => { tl.set(ch, { opacity: 1 }, at); tl.fromTo($$('.tk-wd', e), { opacity: 0, yPercent: 40, rotateX: -55 }, { opacity: 1, yPercent: 0, rotateX: 0, duration: dur, ease: 'back.out(1.6)', stagger: st, immediateRender: false }, at); },
      fade: (ch, e, at, { dur = 0.6 } = {}) => { tl.fromTo(ch, { opacity: 0 }, { opacity: 1, duration: dur, ease: 'power2.out', immediateRender: false }, at); },
      /** keynote: the line drifts up into place and sharpens, letters a breath apart. */
      rise: (ch, e, at, { dur = 1.2, st = 0.012 } = {}) => { tl.fromTo(ch, { opacity: 0, yPercent: 35 }, { opacity: 1, yPercent: 0, duration: dur, ease: 'expo.out', stagger: st, immediateRender: false }, at); blurTween(e, at, 10, 0, dur * 0.7, { ease: 'power2.out', ax: 1, ay: 1 }); },
      /** hype: letters land from large and blurred, hard. */
      slam: (ch, e, at, { dur = 0.32, st = 0.012 } = {}) => { tl.fromTo(ch, { opacity: 0, scale: 1.9 }, { opacity: 1, scale: 1, duration: dur, ease: 'expo.out', stagger: st, immediateRender: false }, at); blurTween(e, at, 22, 0, dur + 0.1, { ease: 'expo.out', ax: 1, ay: 1 }); },
      /** pitch: there on the frame, like a cut. */
      cut: (ch, e, at) => { tl.fromTo(ch, { opacity: 0 }, { opacity: 1, duration: 0.001, immediateRender: false }, at); },
    };
    const exit = {
      up: (ch, e, at, { dur = 0.4, st = 0.008 } = {}) => { tl.to(ch, { opacity: 0, yPercent: -70, duration: dur, ease: 'power2.in', stagger: st }, at); blurTween(e, at, 0, 40, dur + 0.1, { ease: 'power2.in', ...VERT }); },
      down: (ch, e, at, { dur = 0.4, st = 0.008 } = {}) => { tl.to(ch, { opacity: 0, yPercent: 70, duration: dur, ease: 'power2.in', stagger: st }, at); blurTween(e, at, 0, 40, dur + 0.1, { ease: 'power2.in', ...VERT }); },
      left: (ch, e, at, { dur = 0.4, st = 0.008 } = {}) => { tl.to(ch, { opacity: 0, xPercent: -60, duration: dur, ease: 'power2.in', stagger: st }, at); blurTween(e, at, 0, 50, dur + 0.1, { ease: 'power2.in' }); },
      fade: (ch, e, at, { dur = 0.4 } = {}) => { tl.to(ch, { opacity: 0, duration: dur, ease: 'power2.in' }, at); },
      cut: (ch, e, at) => { tl.to(ch, { opacity: 0, duration: 0.001 }, at); },
    };
    function letters(e) {
      let parts = $$('.txt', e);
      if (!parts.length) { const s = el('span', 'txt'); while (e.firstChild) s.appendChild(e.firstChild); e.appendChild(s); parts = [s]; }
      return parts.flatMap(splitChars);
    }
    /**
     * A caption on the hud: enters at `at`, leaves at `out` (null keeps it). Text inside `.txt` spans
     * is animated; anything else in the element (icons, key caps) just appears with it.
     */
    function caption(target, at, out, { enter: en = ST.caption.enter, exit: ex = ST.caption.exit, pocket = ST.caption.pocket, dur } = {}) {
      if (!enter[en]) throw new Error(`trailerkit: unknown caption enter "${en}" (use ${Object.keys(enter).join(', ')})`);
      if (!exit[ex]) throw new Error(`trailerkit: unknown caption exit "${ex}" (use ${Object.keys(exit).join(', ')})`);
      const e = $(target), ch = letters(e);
      let pk = $('.tk-pocket', e); if (pocket && !pk) { pk = el('i', 'tk-pocket'); e.prepend(pk); }
      tl.set(e, { autoAlpha: 1 }, at);
      if (pk) tl.fromTo(pk, { opacity: 0 }, { opacity: 1, duration: 0.4, immediateRender: false }, at);
      enter[en](ch, e, at, dur ? { dur } : {});
      if (out != null) {
        exit[ex](ch, e, out);
        if (pk) tl.to(pk, { opacity: 0, duration: 0.35 }, out + 0.05);
        tl.set(e, { autoAlpha: 0 }, out + (ex === 'cut' ? 0.001 : 0.5));
      }
      return { el: e, letters: ch };
    }
    /** Like caption() but for any element, without a pocket, and it stays. */
    const title = (target, at, { enter: en = ST.caption.enter, dur } = {}) => caption(target, at, null, { enter: en, pocket: false, dur });
    /**
     * Kinetic type (hype): the words of `target` land one at a time in the same place, each replacing
     * the last, `every` seconds apart (default: one beat of the score). The last word stays until `out`
     * (null keeps it). Returns the time the last word lands.
     */
    function kinetic(target, at, out, { every = 60 / bpm, enter: en = 'slam', sound = false } = {}) {
      const e = $(target), words = (e.textContent || '').trim().split(/\s+/); e.textContent = ''; e.classList.add('tk-kinetic');
      tl.set(e, { autoAlpha: 1 }, at);
      words.forEach((w, i) => {
        const s = el('span', 'tk-kw', e); s.textContent = w; gsap.set(s, { xPercent: -50 });
        const t = at + i * every, ch = splitChars(s); enter[en](ch, s, t);
        if (i < words.length - 1) tl.set(s, { autoAlpha: 0 }, at + (i + 1) * every);
        else if (out != null) tl.set(s, { autoAlpha: 0 }, out);
        if (sound) sfx(sound, t);
      });
      if (out != null) tl.set(e, { autoAlpha: 0 }, out);
      return at + (words.length - 1) * every;
    }

    // ---------------- cursor ----------------
    const curEl = document.createElementNS(NS, 'svg'); curEl.setAttribute('class', 'tk-cursor'); curEl.setAttribute('viewBox', '0 0 26 30');
    curEl.innerHTML = '<path d="M3 2 L3 24 L9 18.5 L13 27.5 L17 25.8 L13 17 L21 17 Z" fill="#111" stroke="#fff" stroke-width="2" stroke-linejoin="round"/>';
    world.appendChild(curEl);
    // the tip of the arrow is at (4, 3) px inside the element
    const tip = (p) => ({ x: p.x - 4, y: p.y - 3 });
    const cursor = {
      el: curEl,
      place(at, target, o) { const p = tip(pt(target, o)); if (at <= 0) gsap.set(curEl, p); tl.set(curEl, p, at); },
      show(at, dur = 0.2) { tl.to(curEl, { opacity: 1, duration: dur }, at); },
      hide(at, dur = 0.2) { tl.to(curEl, { opacity: 0, duration: dur }, at); },
      /** Glide to `target` over `dur` seconds. */
      move(at, dur, target, { ease = 'power2.inOut', ...o } = {}) { tl.to(curEl, { ...tip(pt(target, o)), duration: dur, ease }, at); },
      /** Click at `target` (or where the cursor is headed): press, ripple and a click sound. */
      click(at, target, o) {
        const p = pt(target, o), r = el('i', 'tk-ripple', world); r.style.left = p.x + 'px'; r.style.top = p.y + 'px';
        tl.fromTo(r, { opacity: 1, scale: 0.3 }, { opacity: 0, scale: 1.5, duration: 0.45, ease: 'power1.out', immediateRender: false }, at);
        tl.fromTo(curEl, { scale: 1 }, { scale: 0.86, duration: 0.08, yoyo: true, repeat: 1, immediateRender: false, transformOrigin: '0 0' }, at);
        sfx('click', at);
      },
    };

    // ---------------- UI motion ----------------
    /** Type `text` into an element. Returns the time typing ends. */
    function type(target, text, at, { dur, cps = 22, sound = true, hide } = {}) {
      const e = $(target); dur ??= text.length / cps; const o = { i: 0 };
      if (hide) tl.set($(hide), { display: 'none' }, at);
      tl.fromTo(o, { i: 0 }, { i: text.length, duration: dur, ease: 'none', immediateRender: false, onUpdate() { e.textContent = text.slice(0, Math.round(o.i)); } }, at);
      if (sound) for (let k = 0; k < text.length; k++) if (text[k] !== ' ') sfx('key', at + (k * dur) / text.length, { k });
      return at + dur;
    }
    /** Change an element's text at `at` (a status, a number, a label). Scrubbing back restores it. */
    function text(target, at, value) {
      const e = $(target), before = e.textContent, o = { p: 0 };
      tl.fromTo(o, { p: 0 }, { p: 1, duration: 0.001, immediateRender: false, onUpdate() { e.textContent = o.p >= 1 ? value : before; } }, at);
    }
    /** Blink an element (a text caret) from `at` until `until`. */
    function blink(target, at, until, { rate = 0.5 } = {}) {
      const n = Math.max(1, Math.floor((until - at) / rate)); tl.to($(target), { opacity: 0, duration: 0.01, repeat: n, yoyo: true, repeatDelay: rate - 0.01 }, at);
    }
    // pop and appear use autoAlpha, so an element hidden with `visibility: hidden` in CSS shows too.
    /** Pop in (menus, toasts, popovers), hidden until `at`. Optional x/y places it first. */
    function pop(target, at, { x, y, from = 0.9, sound = true, soft = false } = {}) {
      const e = $(target); if (x != null || y != null) gsap.set(e, { left: x, top: y });
      gsap.set(e, { autoAlpha: 0 });
      tl.fromTo(e, { autoAlpha: 0, scale: from }, { autoAlpha: 1, scale: 1, duration: 0.22, ease: 'back.out(2)', immediateRender: false }, at);
      if (sound) sfx('pop', at, { soft });
    }
    /** Rise into place (cards, windows). The element is hidden until `at`. */
    function appear(target, at, { y = ST.appear.y, scale = ST.appear.scale, dur = ST.appear.dur, ease = ST.appear.ease, sound } = {}) {
      gsap.set($(target), { autoAlpha: 0 });
      tl.fromTo($(target), { autoAlpha: 0, y, scale }, { autoAlpha: 1, y: 0, scale: 1, duration: dur, ease, immediateRender: false }, at);
      if (sound) sfx(sound, at, { dur });
    }
    /** Fade out (optionally drifting by y). */
    function vanish(target, at, { y = 0, dur = 0.3, ease = 'power2.in' } = {}) { tl.to($(target), { opacity: 0, y, duration: dur, ease }, at); }
    /** A button press: scale down and back, with a click sound. */
    function press(target, at, { sound = true } = {}) {
      tl.fromTo($(target), { scale: 1 }, { scale: 0.92, duration: 0.08, yoyo: true, repeat: 1, immediateRender: false }, at); if (sound) sfx('click', at);
    }
    /** Highlighter sweep across an element with class tk-marker. */
    function marker(target, at, { dur = 0.45, sound = true } = {}) {
      tl.fromTo($(target), { '--p': 0 }, { '--p': 1, duration: dur, ease: 'power2.inOut', immediateRender: false }, at); if (sound) sfx('marker', at, { dur });
    }
    /** Words appear one by one, like a streamed AI answer. */
    function stream(target, at, dur, { sound = false } = {}) {
      const e = $(target), walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT), nodes = [];
      while (walk.nextNode()) nodes.push(walk.currentNode);
      for (const n of nodes) {
        if (!n.textContent.trim()) continue; const frag = document.createDocumentFragment();
        for (const part of n.textContent.split(/(\s+)/)) { if (!part) continue;
          if (/^\s+$/.test(part)) frag.appendChild(document.createTextNode(part)); else { const s = el('span', 'tk-w'); s.textContent = part; frag.appendChild(s); } }
        n.replaceWith(frag);
      }
      const ws = $$('.tk-w', e); gsap.set(ws, { opacity: 0 });
      tl.fromTo(ws, { opacity: 0 }, { opacity: 1, duration: 0.12, stagger: dur / ws.length, ease: 'none', immediateRender: false }, at);
      if (sound) sfx('swell', at, { dur });
      return ws;
    }
    /** Count a number from `from` to `to`. `format` turns the value into text. */
    function count(target, at, dur, from, to, { format = (v) => Math.round(v).toLocaleString('en-US'), ease = 'power2.out' } = {}) {
      const e = $(target), o = { v: from }; e.textContent = format(from);
      tl.fromTo(o, { v: from }, { v: to, duration: dur, ease, immediateRender: false, onUpdate() { e.textContent = format(o.v); } }, at);
    }
    /** Draw an SVG path or line, like a chart line being plotted. */
    function draw(target, at, dur, { ease = 'power2.out' } = {}) {
      const p = $(target), L = p.getTotalLength(); gsap.set(p, { strokeDasharray: L, strokeDashoffset: L });
      tl.to(p, { strokeDashoffset: 0, duration: dur, ease }, at);
    }
    /** A terminal (.tk-terminal) you can type commands into and print output to. */
    function terminal(target) {
      const t = $(target), body = $('.tk-term-body', t) || t;
      const line = (cls) => el('div', 'tk-line ' + cls, body);
      return {
        /** Clear the screen at `at` (like Ctrl-L): every line printed so far disappears. */
        clear(at) { const ls = [...body.querySelectorAll('.tk-line')]; tl.set(ls, { visibility: 'hidden', position: 'absolute' }, at); },
        cmd(at, text, { dur, prompt = '$', cps = 16 } = {}) {
          const l = line('tk-cmd'); const p = el('span', 'tk-prompt', l); p.textContent = prompt; const ty = el('span', '', l);
          tl.set(l, { display: 'block' }, at); return type(ty, text, at + 0.05, { dur, cps });
        },
        /** Print lines (strings may contain markup such as <span class="tk-ok">✓</span>). */
        out(at, lines, { stagger = 0.12, sound = false } = {}) {
          [].concat(lines).forEach((h, i) => { const l = line('tk-out'); l.innerHTML = h; tl.set(l, { display: 'block' }, at + i * stagger); if (sound) sfx('pop', at + i * stagger, { soft: true }); });
          return at + ([].concat(lines).length - 1) * stagger;
        },
      };
    }

    // ---------------- transitions and backdrop ----------------
    /**
     * Cover the screen, to cut to an end card. Kinds: sweep (the accent sweeps across), fade (fade
     * through the paper colour), cut (paper, instantly), slam (the accent closes in from the middle).
     * The default comes from the style.
     */
    function wipe(at, { kind = ST.wipe, dur, color, sound = true } = {}) {
      if (kind === 'sweep') {
        dur ??= 0.65; const w = el('div', 'tk-wipe', hud); if (color) w.style.background = color;
        tl.fromTo(w, { scaleX: 0 }, { scaleX: 1, duration: dur, ease: 'power3.inOut', immediateRender: false }, at);
        if (sound) sfx('marker', at, { dur: dur - 0.05, big: 1 });
        return w;
      }
      const w = el('div', 'tk-cover', hud); w.style.background = color ?? (kind === 'slam' ? 'var(--tk-accent)' : 'var(--tk-paper)');
      if (kind === 'fade') { dur ??= 0.8; tl.fromTo(w, { opacity: 0 }, { opacity: 1, duration: dur, ease: 'sine.inOut', immediateRender: false }, at); }
      else if (kind === 'cut') tl.fromTo(w, { opacity: 0 }, { opacity: 1, duration: 0.001, immediateRender: false }, at);
      else if (kind === 'slam') {
        dur ??= 0.3; tl.set(w, { opacity: 1 }, at);
        tl.fromTo(w, { clipPath: 'inset(50% 0% 50% 0%)' }, { clipPath: 'inset(0% 0% 0% 0%)', duration: dur, ease: 'expo.in', immediateRender: false }, at);
        if (sound) sfx('whoosh', at - 0.15, { dur: dur + 0.2 });
      } else throw new Error(`trailerkit: unknown wipe kind "${kind}" (use sweep, fade, cut, slam)`);
      return w;
    }
    /** A white flash over a rect (a screenshot or snip). */
    function flash(at, target, { sound = true } = {}) {
      const r = target ? rect(target) : { x: 0, y: 0, w: W, h: H }, f = el('div', 'tk-flash', world);
      Object.assign(f.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' });
      tl.fromTo(f, { opacity: 0 }, { opacity: 0.9, duration: 0.06, yoyo: true, repeat: 1, immediateRender: false }, at); if (sound) sfx('shutter', at);
    }
    /** Two slow light pools and living film grain behind everything. */
    function backdrop({ grain = ST.grain } = {}) {
      const bg = el('div', 'tk-bg'); stage.prepend(bg); const l1 = el('i', 'tk-l1', bg), l2 = el('i', 'tk-l2', bg);
      const gr = grain ? el('div', 'tk-grain', stage) : null; if (gr) gr.style.opacity = grain;
      onFrame((t) => {
        l1.style.transform = `translate(${Math.sin(t * 0.11) * 160}px,${Math.cos(t * 0.09) * 110}px)`;
        l2.style.transform = `translate(${Math.cos(t * 0.13) * -180}px,${Math.sin(t * 0.1) * 120}px)`;
        if (gr) { const g = Math.floor(t * 12); gr.style.transform = `translate(${((g * 37) % 64) - 32}px,${((g * 53) % 64) - 32}px)`; }
      });
    }
    /** Add window chrome to .tk-browser (data-url) and .tk-window / .tk-terminal (data-title). */
    function decorate() {
      for (const w of $$('.tk-browser,.tk-window,.tk-terminal', stage)) {
        if ($('.tk-chrome', w)) continue;
        const c = el('div', 'tk-chrome'); for (let i = 0; i < 3; i++) el('i', '', c);
        const label = w.dataset.url ?? w.dataset.title;
        if (label) { const s = el('span', w.classList.contains('tk-browser') ? 'tk-url' : 'tk-title', c); s.textContent = label; }
        w.prepend(c);
      }
    }
    decorate();

    // ---------------- audio ----------------
    const MUSIC = { mode: opts.music?.mode ?? (opts.score === false ? 'none' : 'generate'), src: opts.music?.src ?? null, start: opts.music?.start ?? 0, gain: opts.music?.gain ?? 1 };
    if (Q.has('src')) { MUSIC.mode = 'track'; MUSIC.src = Q.get('src'); }
    if (Q.has('music')) MUSIC.mode = Q.get('music');
    if (Q.has('start')) MUSIC.start = +Q.get('start');
    if (Q.has('gain')) MUSIC.gain = +Q.get('gain');
    const score = opts.score === false ? null : { bpm: ST.bpm, key: 'F', sections: [{ at: 0, mood: ST.mood }, { at: Math.max(0, DURATION - 5.5), mood: 'resolve' }], ...(opts.score || {}) };
    const buildAudio = (stem) => renderAudio({ stem, DURATION, SFX, score, fx: ST.fx });

    // ---------------- video clips ----------------
    const clips = [];
    /**
     * Play a <video> in sync with the timeline: from `at` for `dur` seconds, starting `from` seconds
     * into the file. Renders seek it frame by frame, so it never drifts. Use WebM (VP9) or MP4 (H.264).
     */
    function clip(target, at, { from = 0, dur, rate = 1 } = {}) {
      const v = $(target); v.muted = true; v.playsInline = true; v.preload = 'auto';
      clips.push({ v, at, from, dur, rate });
    }
    const clipTime = (c, t) => c.from + Math.min(Math.max(t - c.at, 0), c.dur) * c.rate;
    function seekClips(t) {
      const waits = [];
      for (const c of clips) {
        const want = clipTime(c, t);
        if (Math.abs(c.v.currentTime - want) > 0.004) { waits.push(new Promise((r) => c.v.addEventListener('seeked', r, { once: true }))); c.v.currentTime = want; }
      }
      return Promise.all(waits);
    }
    function syncClips(t, playing) { // preview: let videos play, correcting drift
      for (const c of clips) {
        const inside = t >= c.at && t < c.at + c.dur;
        if (playing && inside) { c.v.playbackRate = c.rate; if (c.v.paused) { c.v.currentTime = clipTime(c, t); c.v.play().catch(() => {}); } else if (Math.abs(c.v.currentTime - clipTime(c, t)) > 0.2) c.v.currentTime = clipTime(c, t); }
        else { if (!c.v.paused) c.v.pause(); if (Math.abs(c.v.currentTime - clipTime(c, t)) > 0.04) c.v.currentTime = clipTime(c, t); }
      }
    }
    const bpm = score?.bpm ?? 96;
    /** Time of the n-th beat (or bar) after `from`, on the score's tempo. Land cuts on these. */
    const beat = (n, from = 0) => from + (n * 60) / bpm;
    const bar = (n, from = 0) => from + (n * 240) / bpm;

    // ---------------- seek, contract, preview ----------------
    const seek = (t) => { tl.pause(); tl.time(t, false); if (gsap.ticker.tick) gsap.ticker.tick(); render(t); return seekClips(t); };
    let musicBuf = null, sfxBuf = null;
    const api = {
      W, H, DURATION, tl, seek, ready: false, music: MUSIC, style: STYLE,
      stems: {
        music: score ? async () => wavBase64((musicBuf ??= await buildAudio('music'))) : undefined,
        sfx: async () => wavBase64((sfxBuf ??= await buildAudio('sfx'))),
      },
    };
    global.trailerkit = api;

    /** Build the video: `build` schedules everything on the timeline. Call once, last. */
    function start(build) {
      document.fonts.ready.then(async () => {
        world.style.transform = 'none';
        build();
        tl.to({}, { duration: 0.01 }, DURATION - 0.01);
        await Promise.all(clips.map((c) => (c.v.readyState >= 2 ? 0 : new Promise((r) => { c.v.addEventListener('loadeddata', r, { once: true }); c.v.addEventListener('error', r, { once: true }); }))));
        for (const c of clips) { if (c.v.error) throw new Error('trailerkit: cannot load video ' + c.v.currentSrc); if (!(c.dur > 0)) c.dur = Math.max(0, (c.v.duration - c.from) / c.rate); }
        await seek(0); api.ready = true;
        if (RENDER) return;
        preview();
        [sfxBuf, musicBuf] = await Promise.all([buildAudio('sfx'), score && MUSIC.mode === 'generate' ? buildAudio('music') : null]);
        autoplay();
      });
    }

    let actx = null, srcs = [], track = null, ui = null;
    function audioStop() { for (const s of srcs) { try { s.stop(); } catch (e) {} } srcs = []; if (track) track.pause(); }
    function audioStart() {
      if (!actx || actx.state !== 'running') return; audioStop(); const at = Math.min(tl.time(), DURATION - 0.01);
      for (const [buf, gain] of [[sfxBuf, 1], [MUSIC.mode === 'generate' ? musicBuf : null, MUSIC.gain]]) {
        if (!buf) continue; const s = actx.createBufferSource(), g = actx.createGain();
        s.buffer = buf; g.gain.value = gain; s.connect(g); g.connect(actx.destination); s.start(0, at); srcs.push(s);
      }
      // preview only: the level is approximate; renders level-match the track properly
      if (MUSIC.mode === 'track' && MUSIC.src) { track ??= new Audio(MUSIC.src); track.volume = Math.min(1, 0.5 * MUSIC.gain); track.currentTime = MUSIC.start + at; track.play().catch(() => {}); }
    }
    const play = (from) => { if (from != null) tl.time(from); tl.play(); audioStart(); if (ui) ui.btn.textContent = 'Pause'; };
    const pause = () => { tl.pause(); audioStop(); if (ui) ui.btn.textContent = 'Play'; };
    function preview() {
      const bar = el('div', 'tk-ui', document.body); const btn = el('button', '', bar); btn.textContent = 'Play';
      const rs = el('button', '', bar); rs.textContent = 'Restart';
      const scrub = el('input', '', bar); Object.assign(scrub, { type: 'range', min: 0, max: 1000, value: 0 }); const clock = el('span', '', bar);
      ui = { btn }; let scrubbing = false;
      (function frame() { const t = tl.time(); render(t); syncClips(t, !tl.paused()); clock.textContent = t.toFixed(2) + 's'; if (!scrubbing) scrub.value = String((t / DURATION) * 1000); requestAnimationFrame(frame); })();
      const toggle = () => { if (tl.paused()) { if (tl.progress() >= 1) tl.progress(0); play(); } else pause(); };
      btn.onclick = toggle; rs.onclick = () => play(0);
      scrub.addEventListener('pointerdown', () => { scrubbing = true; pause(); }); addEventListener('pointerup', () => (scrubbing = false));
      scrub.addEventListener('input', () => { tl.pause(); tl.time((scrub.value / 1000) * DURATION); });
      addEventListener('keydown', (e) => { if (e.code === 'Space') { e.preventDefault(); toggle(); } if (/^[rR]$/.test(e.key)) play(0); if (/^[hH]$/.test(e.key)) bar.classList.toggle('on'); });
      if (Q.has('debug')) bar.classList.add('on');
      tl.eventCallback('onComplete', () => play(0));
    }
    async function autoplay() {
      // start with sound if allowed; otherwise hold frame 0 and start on the first gesture
      actx = new AudioContext();
      try { await Promise.race([actx.resume(), new Promise((r) => setTimeout(r, 300))]); } catch (e) {}
      if (actx.state === 'running') play(0);
      else { const go = async () => { removeEventListener('pointerdown', go); removeEventListener('keydown', go); await actx.resume(); play(0); };
        addEventListener('pointerdown', go); addEventListener('keydown', go); }
    }

    return {
      W, H, DURATION, tl, stage, world, hud, rng, sfx, onFrame, rect, pt, start, beat, bar, clip, style: STYLE,
      camera, cursor, caption, title, kinetic, splitChars, blurTween,
      type, text, blink, pop, appear, vanish, press, marker, stream, count, draw, terminal,
      wipe, flash, backdrop,
    };
  }

  // =====================================================================
  // Audio: a generated score plus synthesized effects, rendered offline so
  // they are identical on every run. Both come from the same timeline.
  // =====================================================================
  const KEYS = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
  // voicings relative to the tonic: r = chord root, iv = voicing, b = bass note
  const CHORDS = {
    I: { r: 0, iv: [0, 4, 7, 11, 14], b: -12 }, iii: { r: 4, iv: [0, 3, 7, 10, 15], b: -8 },
    vi: { r: -3, iv: [0, 3, 7, 10, 14], b: -15 }, IV: { r: -7, iv: [0, 7, 11, 16, 19], b: -19 }, V: { r: -5, iv: [0, 7, 12, 16, 19], b: -17 },
  };
  /**
   * Score moods: tense (dark, two slow chords), lift (I-iii-vi-IV with plucks, kick and hats),
   * build (filtered arpeggio and an accelerating snare roll into a riser), drive (four-on-the-floor,
   * bassline, arpeggio and a pumping pad; a crash when it follows a build), air (soft pads and sparse
   * bell notes, no drums), resolve (bright tonic), none.
   */
  const MOODS = ['tense', 'lift', 'build', 'drive', 'air', 'resolve', 'none'];

  async function renderAudio({ stem, DURATION, SFX, score, fx = 1 }) {
    const SR = 44100, ctx = new OfflineAudioContext(2, Math.ceil(SR * DURATION), SR), r = rng(42);
    const noise = ctx.createBuffer(1, SR * 2, SR); { const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = r() * 2 - 1; }
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -16; comp.ratio.value = 3; comp.connect(ctx.destination);
    const master = ctx.createGain(); master.gain.value = 1.6; master.connect(comp);
    master.gain.setValueAtTime(1.6, Math.max(0, DURATION - 1.4)); master.gain.linearRampToValueAtTime(0, DURATION);
    const ir = ctx.createBuffer(2, SR * 2.4, SR); for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = (r() * 2 - 1) * Math.pow(1 - i / d.length, 3); }
    const verb = ctx.createConvolver(); verb.buffer = ir; const vg = ctx.createGain(); vg.gain.value = 0.32; verb.connect(vg); vg.connect(master);
    const bus = (g, wet) => { const n = ctx.createGain(); n.gain.value = g; n.connect(master); if (wet) { const w = ctx.createGain(); w.gain.value = wet; n.connect(w); w.connect(verb); } return n; };
    const musicBus = bus(1, 0.6), beatBus = bus(1, 0), fxBus = bus(fx, 0.25);
    const env = (g, t, a, hold, rel, peak) => { g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + a); g.gain.setValueAtTime(peak, t + a + hold); g.gain.exponentialRampToValueAtTime(0.0001, t + a + hold + rel); };
    const noiseSrc = (t, dur) => { const s = ctx.createBufferSource(); s.buffer = noise; s.loop = true; s.start(t, r() * 1.5); s.stop(t + dur + 0.05); return s; };
    const N = (m) => 440 * Math.pow(2, (m - 69) / 12);

    if (stem !== 'sfx' && score) {
      let off = KEYS[score.key] ?? 5; if (off > 6) off -= 12; const tonic = 48 + off;
      const chord = (name) => { const c = CHORDS[name]; return { notes: c.iv.map((i) => tonic + c.r + i), bass: tonic + c.b }; };
      const B = 60 / score.bpm;
      function pad(t, dur, name, cut, g, bassG = 0.11) {
        const c = chord(name);
        for (const m of c.notes) for (const det of [-6, 6]) {
          const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = N(m); o.detune.value = det;
          const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cut; f.Q.value = 0.3; const gg = ctx.createGain(); env(gg, t, 1.2, Math.max(0.1, dur - 1.2), 1.8, g);
          o.connect(f); f.connect(gg); gg.connect(musicBus); o.start(t); o.stop(t + dur + 2);
        }
        const b = ctx.createOscillator(); b.type = 'sine'; b.frequency.value = N(c.bass); const bg = ctx.createGain(); env(bg, t, 0.4, Math.max(0.1, dur - 0.6), 1.2, bassG); b.connect(bg); bg.connect(musicBus); b.start(t); b.stop(t + dur + 1.4);
      }
      function pluck(t, m, g) {
        const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = N(m); const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 2600;
        const gg = ctx.createGain(); gg.gain.setValueAtTime(0, t); gg.gain.linearRampToValueAtTime(g, t + 0.006); gg.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
        o.connect(f); f.connect(gg); gg.connect(musicBus); o.start(t); o.stop(t + 0.6);
      }
      function kick(t, g = 0.32) {
        const o = ctx.createOscillator(); o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.18);
        const gg = ctx.createGain(); gg.gain.setValueAtTime(g, t); gg.gain.exponentialRampToValueAtTime(0.0001, t + 0.32); o.connect(gg); gg.connect(beatBus); o.start(t); o.stop(t + 0.35);
      }
      function hat(t, g = 0.035) {
        const s = noiseSrc(t, 0.06), f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7500; const gg = ctx.createGain();
        gg.gain.setValueAtTime(g, t); gg.gain.exponentialRampToValueAtTime(0.0001, t + 0.05); s.connect(f); f.connect(gg); gg.connect(beatBus);
      }
      function riser(t0, t1, peak = 0.09) {
        const s = noiseSrc(t0, t1 - t0), f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1.2; f.frequency.setValueAtTime(400, t0); f.frequency.exponentialRampToValueAtTime(5000, t1);
        const g = ctx.createGain(); g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(peak, t1 - 0.05); g.gain.linearRampToValueAtTime(0, t1 + 0.15); s.connect(f); f.connect(g); g.connect(musicBus);
      }
      // ---- energetic parts (build, drive)
      function pumpBus(t0, t1) { // level ducks on every beat, like a sidechained pad
        const g = ctx.createGain(); g.connect(musicBus); g.gain.setValueAtTime(1, 0);
        for (let t = t0; t < t1; t += B) { g.gain.setValueAtTime(0.25, t); g.gain.linearRampToValueAtTime(1, t + B * 0.55); }
        return g;
      }
      function padTo(dest, t, dur, name, cut, g, a = 0.05) {
        for (const m of chord(name).notes) for (const det of [-7, 7]) {
          const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = N(m); o.detune.value = det;
          const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cut; f.Q.value = 0.4; const gg = ctx.createGain(); env(gg, t, a, Math.max(0.05, dur - a), 0.4, g);
          o.connect(f); f.connect(gg); gg.connect(dest); o.start(t); o.stop(t + dur + 0.5);
        }
      }
      function bassNote(dest, t, m, len, g) {
        const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = N(m); const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 420; f.Q.value = 4;
        const gg = ctx.createGain(); gg.gain.setValueAtTime(0, t); gg.gain.linearRampToValueAtTime(g, t + 0.008); gg.gain.exponentialRampToValueAtTime(0.0001, t + len);
        o.connect(f); f.connect(gg); gg.connect(dest); o.start(t); o.stop(t + len + 0.05);
      }
      function arpNote(dest, t, m, g, cut = 2400) {
        const o = ctx.createOscillator(); o.type = 'square'; o.frequency.value = N(m); const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cut;
        const gg = ctx.createGain(); gg.gain.setValueAtTime(0, t); gg.gain.linearRampToValueAtTime(g, t + 0.004); gg.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
        o.connect(f); f.connect(gg); gg.connect(dest); o.start(t); o.stop(t + 0.16);
      }
      function clap(t, g = 0.12) {
        for (const dt of [0, 0.011, 0.023]) { const s = noiseSrc(t + dt, 0.15), f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1300; f.Q.value = 1.4;
          const gg = ctx.createGain(); gg.gain.setValueAtTime(g, t + dt); gg.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.13); s.connect(f); f.connect(gg); gg.connect(beatBus); }
      }
      function snare(t, g) {
        const s = noiseSrc(t, 0.1), f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1900; f.Q.value = 0.9;
        const gg = ctx.createGain(); gg.gain.setValueAtTime(g, t); gg.gain.exponentialRampToValueAtTime(0.0001, t + 0.09); s.connect(f); f.connect(gg); gg.connect(beatBus);
      }
      function bell(t, m, g) {
        for (const [mul, gg0, d] of [[1, 1, 2.8], [2, 0.25, 1.2], [3.01, 0.08, 0.6]]) {
          const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = N(m) * mul; const gg = ctx.createGain();
          gg.gain.setValueAtTime(0, t); gg.gain.linearRampToValueAtTime(g * gg0, t + 0.01); gg.gain.exponentialRampToValueAtTime(0.0001, t + d);
          o.connect(gg); gg.connect(musicBus); o.start(t); o.stop(t + d + 0.05);
        }
      }
      function crash(t, g = 0.08) {
        const s = noiseSrc(t, 1.9), f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 4500;
        const gg = ctx.createGain(); gg.gain.setValueAtTime(g, t); gg.gain.exponentialRampToValueAtTime(0.0001, t + 1.9); s.connect(f); f.connect(gg); gg.connect(musicBus);
      }

      const secs = [...score.sections].sort((a, b) => a.at - b.at);
      secs.forEach((s, i) => {
        if (!MOODS.includes(s.mood)) throw new Error(`trailerkit: unknown score mood "${s.mood}" (use ${MOODS.join(', ')})`);
        const t0 = s.at, t1 = i + 1 < secs.length ? secs[i + 1].at : DURATION, len = t1 - t0;
        if (len <= 0) return;
        if (s.mood === 'tense') { const h = len / 2; pad(t0, h, 'vi', 700, 0.018); pad(t0 + h, len - h, 'IV', 800, 0.018); }
        else if (s.mood === 'lift') {
          const prog = ['I', 'iii', 'vi', 'IV'], bar8 = 8 * B;
          for (let k = 0; t0 + k * bar8 < t1; k++) {
            const name = prog[k % 4], t = t0 + k * bar8, dur = Math.min(bar8, t1 - t) + 0.2;
            pad(t, dur, name, 1400 + k * 120, 0.016);
            const tones = chord(name).notes.map((m) => m + 12), pat = [0, 2, 4, 3, 1, 3, 2, 4];
            for (let q = 0; q < 16; q++) { const tt = t + (q * B) / 2; if (tt >= t1 - 0.1) break; pluck(tt, tones[pat[q % 8]], 0.045 * (q % 2 ? 0.7 : 1)); }
            for (let q = 0; q < 8; q++) { const tt = t + q * B; if (tt >= t1 - 0.2 || tt < t0 + 2.8) continue; if (q % 2 === 0) kick(tt, 0.22); if (tt > t0 + 5.3) hat(tt + B / 2); }
          }
        } else if (s.mood === 'build') {
          padTo(musicBus, t0, len, 'vi', 900, 0.008, Math.min(1, len / 3));
          const tones = chord('vi').notes.map((m) => m + 12), pat = [0, 1, 2, 3, 4, 3, 2, 1];
          for (let q = 0; t0 + (q * B) / 4 < t1 - 0.05; q++) { const tt = t0 + (q * B) / 4, p = (tt - t0) / len; arpNote(musicBus, tt, tones[pat[q % 8]], 0.015 + 0.017 * p, 500 + 3500 * p * p); }
          // snare roll: eighths, then sixteenths, then thirty-seconds in the last beat
          for (let tt = Math.max(t0, t1 - 8 * B); tt < t1 - 0.03;) { const left = t1 - tt, p = 1 - left / Math.min(len, 8 * B);
            snare(tt, 0.02 + 0.05 * p); tt += left > 4 * B ? B / 2 : left > B ? B / 4 : B / 8; }
          riser(t0, t1, 0.05);
        } else if (s.mood === 'drive') {
          if (secs[i - 1]?.mood === 'build') crash(t0);
          const pump = pumpBus(t0, t1), bar = 4 * B, prog = ['vi', 'IV', 'I', 'V'];
          for (let k = 0; t0 + k * bar < t1 - 0.05; k++) {
            const t = t0 + k * bar, name = prog[k % 4], c = chord(name), dur = Math.min(bar, t1 - t);
            padTo(pump, t, dur + 0.05, name, 2600, 0.014);
            for (let q = 0; q < 8; q++) { const tt = t + (q * B) / 2; if (tt >= t1 - 0.05) break; bassNote(pump, tt, c.bass + 12, B * 0.45, q % 2 ? 0.2 : 0.15); }
            const tones = c.notes.map((m) => m + 12), pat = [0, 1, 2, 3, 4, 3, 2, 1];
            for (let q = 0; q < 16; q++) { const tt = t + (q * B) / 4; if (tt >= t1 - 0.05) break; arpNote(pump, tt, tones[pat[q % 8]], 0.03); }
            for (let q = 0; q < 4; q++) { const tt = t + q * B; if (tt >= t1 - 0.05) break; kick(tt, 0.42); if (q % 2) clap(tt, 0.15); hat(tt + B / 2, 0.06); }
          }
        } else if (s.mood === 'air') {
          const prog = ['I', 'vi', 'IV', 'V'], span = 8 * B, pat = [4, 2, 3, 1];
          for (let k = 0; t0 + k * span < t1 - 0.05; k++) {
            const name = prog[k % 4], t = t0 + k * span, dur = Math.min(span, t1 - t) + 0.3;
            pad(t, dur, name, 900, 0.011, 0.07);
            const tones = chord(name).notes.map((m) => m + 12);
            for (let q = 0; q < 4; q++) { const tt = t + q * 2 * B + (q ? 0 : 0.05); if (tt >= t1 - 0.3) break; bell(tt, tones[pat[q]], 0.04 - q * 0.004); }
          }
        } else if (s.mood === 'resolve') {
          const afterDrive = secs[i - 1]?.mood === 'drive';
          if (afterDrive) { crash(t0, 0.045); kick(t0, 0.36); }
          pad(t0, Math.max(1, len - 1.5), 'I', 2200, afterDrive ? 0.009 : 0.022, afterDrive ? 0.045 : 0.11);
          if (t0 >= 2 && !['drive', 'air'].includes(secs[i - 1]?.mood)) riser(t0 - 2, t0);
          if (secs[i - 1]?.mood === 'air') bell(t0 + 0.1, chord('I').notes[0] + 24, 0.045);
        }
      });
    }

    if (stem !== 'music') for (const e of SFX) {
      const t = e.at; if (t < 0 || t >= DURATION) continue;
      if (e.type === 'click') { const o = ctx.createOscillator(); o.frequency.value = 2100; const g = ctx.createGain(); g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.035); o.connect(g); g.connect(fxBus); o.start(t); o.stop(t + 0.05);
        const s = noiseSrc(t, 0.03), f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 3000; const g2 = ctx.createGain(); g2.gain.setValueAtTime(0.12, t); g2.gain.exponentialRampToValueAtTime(0.0001, t + 0.025); s.connect(f); f.connect(g2); g2.connect(fxBus); }
      else if (e.type === 'key') { const s = noiseSrc(t, 0.04), f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800 + (((e.k || 0) * 137) % 900); f.Q.value = 2;
        const g = ctx.createGain(); g.gain.setValueAtTime(0.16, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.03); s.connect(f); f.connect(g); g.connect(fxBus); }
      else if (e.type === 'marker') { const d = e.dur || 0.45, s = noiseSrc(t, d + 0.1), f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = e.big ? 1.5 : 3;
        f.frequency.setValueAtTime(e.big ? 500 : 1200, t); f.frequency.exponentialRampToValueAtTime(e.big ? 3200 : 4200, t + d);
        const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(e.big ? 0.16 : 0.11, t + 0.05); g.gain.linearRampToValueAtTime(0, t + d + 0.05); s.connect(f); f.connect(g); g.connect(fxBus); }
      else if (e.type === 'whoosh' || e.type === 'swell') { const d = e.dur || 1, s = noiseSrc(t, d), f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 0.7;
        f.frequency.setValueAtTime(250, t); f.frequency.exponentialRampToValueAtTime(e.type === 'swell' ? 900 : 2200, t + d * 0.55); f.frequency.exponentialRampToValueAtTime(250, t + d);
        const g = ctx.createGain(), pk = e.type === 'swell' ? 0.05 : 0.07; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(pk, t + d * 0.5); g.gain.linearRampToValueAtTime(0, t + d); s.connect(f); f.connect(g); g.connect(fxBus); }
      else if (e.type === 'pop') { const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(e.soft ? 500 : 700, t); o.frequency.exponentialRampToValueAtTime(e.soft ? 300 : 1100, t + 0.08);
        const g = ctx.createGain(); g.gain.setValueAtTime(e.soft ? 0.05 : 0.08, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14); o.connect(g); g.connect(fxBus); o.start(t); o.stop(t + 0.16); }
      else if (e.type === 'fly' || e.type === 'fold') { const s = noiseSrc(t, 0.4), f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 1; f.frequency.setValueAtTime(e.type === 'fold' ? 2500 : 900, t);
        f.frequency.exponentialRampToValueAtTime(e.type === 'fold' ? 600 : 2600, t + 0.35); const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.06, t + 0.12); g.gain.linearRampToValueAtTime(0, t + 0.4); s.connect(f); f.connect(g); g.connect(fxBus); }
      else if (e.type === 'shutter') { for (const dt of [0, 0.07]) { const s = noiseSrc(t + dt, 0.05), f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2200; f.Q.value = 0.8;
        const g = ctx.createGain(); g.gain.setValueAtTime(0.2, t + dt); g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.045); s.connect(f); f.connect(g); g.connect(fxBus); } }
      else if (e.type === 'fall') { const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.setValueAtTime(N(69), t); o.frequency.exponentialRampToValueAtTime(N(45), t + 1.4);
        const g = ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.05, t + 0.1); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.5); o.connect(g); g.connect(fxBus); o.start(t); o.stop(t + 1.6); }
      else if (e.type === 'rise') { for (const [m, dt] of e.up ? [[76, 0], [81, 0.08]] : [[72, 0], [76, 0.08]]) { const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = N(m);
        const g = ctx.createGain(); g.gain.setValueAtTime(0, t + dt); g.gain.linearRampToValueAtTime(0.07, t + dt + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.9); o.connect(g); g.connect(fxBus); o.start(t + dt); o.stop(t + dt + 1); } }
      else if (e.type === 'chime') { for (const [m, dt, gn] of [[77, 0, 0.07], [84, 0.09, 0.05], [89, 0.18, 0.035]]) { const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = N(m);
        const g = ctx.createGain(); g.gain.setValueAtTime(0, t + dt); g.gain.linearRampToValueAtTime(gn, t + dt + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 2.6); o.connect(g); g.connect(fxBus); o.start(t + dt); o.stop(t + dt + 2.7); } }
      else console.warn('trailerkit: unknown sound effect', e.type);
    }
    return ctx.startRendering();
  }

  function wavBase64(buf) {
    if (!buf) return null;
    const ch = buf.numberOfChannels, len = buf.length, data = new DataView(new ArrayBuffer(44 + len * ch * 2));
    const ws = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
    ws(0, 'RIFF'); data.setUint32(4, 36 + len * ch * 2, true); ws(8, 'WAVE'); ws(12, 'fmt '); data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, ch, true);
    data.setUint32(24, buf.sampleRate, true); data.setUint32(28, buf.sampleRate * ch * 2, true); data.setUint16(32, ch * 2, true); data.setUint16(34, 16, true); ws(36, 'data'); data.setUint32(40, len * ch * 2, true);
    const cs = [...Array(ch)].map((_, c) => buf.getChannelData(c)); let o = 44;
    for (let i = 0; i < len; i++) for (let c = 0; c < ch; c++) { const v = Math.max(-1, Math.min(1, cs[c][i])); data.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2; }
    const bytes = new Uint8Array(data.buffer); let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  global.Trailerkit = { create, rng, MOODS, STYLES: Object.keys(STYLES), version: '0.3.0' };
})(window);
