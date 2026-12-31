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

  // ---------------- easing for captured motion (reel.motion) ----------------
  // Pure functions of progress, so a captured animation lands on the same frame in a scrub, a snap
  // and a render. They take the forms reanimate's specs and CSS use.
  /** CSS cubic-bezier(x1, y1, x2, y2) as an ease function, solved as browsers do (Newton, then bisection). */
  function cubicBezier(x1, y1, x2, y2) {
    if (![x1, y1, x2, y2].every(Number.isFinite) || x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) throw new Error(`trailerkit: cubic-bezier(${x1}, ${y1}, ${x2}, ${y2}) needs x1 and x2 between 0 and 1`);
    if (x1 === y1 && x2 === y2) return (p) => p;
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx, cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const sx = (u) => ((ax * u + bx) * u + cx) * u, sy = (u) => ((ay * u + by) * u + cy) * u, dx = (u) => (3 * ax * u + 2 * bx) * u + cx;
    const solve = (x) => {
      let u = x;
      for (let i = 0; i < 8; i++) { const e = sx(u) - x; if (Math.abs(e) < 1e-7) return u; const d = dx(u); if (Math.abs(d) < 1e-6) break; u -= e / d; }
      let lo = 0, hi = 1; u = x;
      for (let i = 0; i < 64; i++) { const v = sx(u); if (Math.abs(v - x) < 1e-7) break; if (v < x) lo = u; else hi = u; u = (lo + hi) / 2; }
      return u;
    };
    return (p) => (p <= 0 ? 0 : p >= 1 ? 1 : sy(solve(p)));
  }
  /** CSS steps(n, end | start | jump-none | jump-both). */
  function stepsEase(n, pos = 'end') {
    const at = { 'jump-end': 'end', end: 'end', 'jump-start': 'start', start: 'start', 'jump-none': 'none', 'jump-both': 'both' }[pos];
    if (!at || !(n >= 1) || n % 1 || (at === 'none' && n < 2)) throw new Error(`trailerkit: bad steps(${n}, ${pos})`);
    const jumps = at === 'both' ? n + 1 : at === 'none' ? n - 1 : n, lead = at === 'start' || at === 'both' ? 1 : 0;
    return (p) => (p >= 1 ? 1 : Math.min(1, (Math.floor(Math.max(0, p) * n) + lead) / jumps));
  }
  /** CSS linear(0, 0.3 20%, 1): straight lines between stops (how sites write sampled springs). */
  function linearEase(args) {
    const pts = [];
    for (const part of args.split(',')) {
      const [v, ...xs] = part.trim().split(/\s+/);
      if (!Number.isFinite(+v)) throw new Error(`trailerkit: bad linear() stop "${part.trim()}"`);
      if (!xs.length) pts.push({ v: +v, x: null }); else for (const x of xs) pts.push({ v: +v, x: parseFloat(x) / 100 });
    }
    if (pts.length < 2) throw new Error('trailerkit: linear() needs at least two stops');
    if (pts[0].x == null) pts[0].x = 0;
    if (pts.at(-1).x == null) pts.at(-1).x = 1;
    let m = -Infinity; for (const p of pts) if (p.x != null) { p.x = Math.max(p.x, m); m = p.x; }
    for (let i = 1; i < pts.length; i++) if (pts[i].x == null) {
      let j = i; while (pts[j].x == null) j++;
      for (let k = i; k < j; k++) pts[k].x = pts[i - 1].x + ((pts[j].x - pts[i - 1].x) * (k - i + 1)) / (j - i + 1);
      i = j;
    }
    return (p) => {
      if (p <= pts[0].x) return pts[0].v;
      for (let i = pts.length - 1; i > 0; i--) if (p >= pts[i - 1].x) {
        const a = pts[i - 1], b = pts[i];
        return p >= b.x ? b.v : a.v + ((b.v - a.v) * (p - a.x)) / (b.x - a.x);
      }
      return pts.at(-1).v;
    };
  }
  /**
   * A damped spring from 0 to 1, solved exactly: { stiffness, damping, mass, velocity } (Framer Motion's
   * defaults 100, 10, 1, 0; velocity in travel per second), or a measured { overshoot, settle } (0.1 =
   * 10 % past the target; settle: the seconds until it stays within 2 %, i.e. 4 / (zeta * omega)).
   * `duration` on the result is the time until it stays within 0.1 % of the target; `ease(dur)` is the
   * ease of a tween `dur` seconds long (default: duration) that plays the spring in real time and
   * lands exactly on 1 at its end.
   */
  function spring(o = {}) {
    let { stiffness = 100, damping = 10, mass = 1, velocity = 0 } = o;
    if (o.overshoot != null || o.settle != null) {
      const os = +(o.overshoot ?? 0), ts = +(o.settle ?? 0.6);
      if (!(os >= 0 && os < 1) || !(ts > 0)) throw new Error('trailerkit: spring overshoot must be 0-1 (0.1 = 10 %) and settle a time in seconds');
      const z = os > 0 ? -Math.log(os) / Math.sqrt(Math.PI ** 2 + Math.log(os) ** 2) : 1, w = 4 / (z * ts);
      mass = 1; stiffness = w * w; damping = 2 * z * w;
    }
    if (!(stiffness > 0 && damping >= 0 && mass > 0 && Number.isFinite(+velocity))) throw new Error('trailerkit: a spring needs stiffness > 0, damping >= 0 and mass > 0');
    const w0 = Math.sqrt(stiffness / mass), z = damping / (2 * Math.sqrt(stiffness * mass)), v0 = +velocity;
    let d; // distance left to the target, 1 at the start
    if (Math.abs(z - 1) < 1e-9) d = (t) => Math.exp(-w0 * t) * (1 + (w0 - v0) * t);
    else if (z < 1) { const wd = w0 * Math.sqrt(1 - z * z), B = (z * w0 - v0) / wd; d = (t) => Math.exp(-z * w0 * t) * (Math.cos(wd * t) + B * Math.sin(wd * t)); }
    else { const s = Math.sqrt(z * z - 1), r1 = -w0 * (z - s), r2 = -w0 * (z + s), C2 = (-v0 - r1) / (r2 - r1), C1 = 1 - C2; d = (t) => C1 * Math.exp(r1 * t) + C2 * Math.exp(r2 * t); }
    let last = 0; for (let i = 0; i <= 30000; i++) if (Math.abs(d(i / 1000)) > 0.001) last = i;
    const duration = (last + 1) / 1000, value = (t) => 1 - d(t);
    return { stiffness, damping, mass, velocity: v0, zeta: z, duration, value, ease: (dur = duration) => (p) => (p >= 1 ? 1 : p <= 0 ? 0 : value(p * dur)) };
  }
  // CSS names, and the named curves reanimate's easing.ts reports
  const CSS_EASES = { ease: [0.25, 0.1, 0.25, 1], 'ease-in': [0.42, 0, 1, 1], 'ease-out': [0, 0, 0.58, 1], 'ease-in-out': [0.42, 0, 0.58, 1],
    easeoutexpo: [0.16, 1, 0.3, 1], easeoutquint: [0.22, 1, 0.36, 1], easeoutcubic: [0.33, 1, 0.68, 1], easeoutquart: [0.25, 1, 0.5, 1], easeoutquad: [0.5, 1, 0.89, 1],
    easeoutcirc: [0.075, 0.82, 0.165, 1], easeoutback: [0.34, 1.56, 0.64, 1], easeinoutcubic: [0.65, 0, 0.35, 1], easeinoutquint: [0.83, 0, 0.17, 1],
    easeinoutexpo: [0.87, 0, 0.13, 1], easeinoutquart: [0.76, 0, 0.24, 1], easeinoutquad: [0.45, 0, 0.55, 1], easeinoutback: [0.68, -0.6, 0.32, 1.6],
    easeincubic: [0.32, 0, 0.67, 0], easeinexpo: [0.7, 0, 0.84, 0] };
  /** A spring from an object, or from "spring(300, 20, 1)" / "spring(stiffness: 300, damping: 20)"; null for any other ease. */
  function parseSpring(e) {
    if (e && typeof e === 'object') return spring(e);
    const m = typeof e === 'string' && /^\s*spring\((.*)\)\s*$/is.exec(e);
    if (!m) return null;
    const kv = {}, pos = [];
    for (const part of m[1].split(',')) { const [a, b] = part.split(/[:=\s]+/).filter(Boolean); if (a == null) continue; if (b == null) pos.push(+a); else kv[a.toLowerCase()] = +b; }
    return spring({ stiffness: pos[0] ?? kv.stiffness, damping: pos[1] ?? kv.damping, mass: pos[2] ?? kv.mass, velocity: kv.velocity, overshoot: kv.overshoot, settle: kv.settle });
  }
  const nums = (s) => s.split(',').map((x) => +x.trim());
  /**
   * An ease from a captured spec as a function of progress (0-1): a GSAP ease name, a CSS keyword,
   * cubic-bezier(), steps(), linear(), spring(stiffness, damping, mass) or a spring object.
   * `dur` is the tween's length, which a spring needs.
   */
  function easeFn(spec, dur) {
    if (spec == null || spec === '' || spec === 'linear' || spec === 'none') return (p) => p;
    if (typeof spec === 'function') return spec;
    if (typeof spec === 'object') return spring(spec).ease(dur);
    const s = String(spec).trim(), k = s.toLowerCase().replace(/[\s_]/g, ''), m = /^([a-z-]+)\((.*)\)$/is.exec(s);
    if (CSS_EASES[k]) return cubicBezier(...CSS_EASES[k]);
    if (k === 'step-start') return stepsEase(1, 'start');
    if (k === 'step-end') return stepsEase(1, 'end');
    if (m && /^cubic-bezier$/i.test(m[1])) { const v = nums(m[2]); if (v.length !== 4) throw new Error(`trailerkit: bad ease "${s}"`); return cubicBezier(...v); }
    if (m && /^steps$/i.test(m[1])) { const [n, pos] = m[2].split(',').map((x) => x.trim()); return stepsEase(+n, pos || 'end'); }
    if (m && /^linear$/i.test(m[1])) return linearEase(m[2]);
    if (m && /^spring$/i.test(m[1])) return parseSpring(s).ease(dur);
    const g = global.gsap && global.gsap.parseEase(s);
    if (typeof g === 'function') return g;
    throw new Error(`trailerkit: unknown ease "${s}" (use a GSAP ease, a CSS keyword, cubic-bezier(), steps(), linear() or a spring)`);
  }

  /**
   * Styles: a directing preset chosen with create({ style }). Each sets the defaults of the blocks
   * (caption doors, camera ease, appear, wipe, backdrop, sound level) and of the score; anything
   * passed explicitly still wins. The stage gets the class tk-style-<name> for the type treatment.
   * The rules for writing each style (story, pacing, captions) are in the skill's styles.md.
   */
  const STYLES = {
    classic: { caption: { enter: 'up', exit: 'up', pocket: true }, ease: 'power2.inOut', appear: { y: 40, scale: 1, dur: 0.6, ease: 'power3.out' },
      wipe: 'sweep', breathe: 0.006, grain: 0.07, bpm: 96, mood: 'lift', genre: 'pop', fx: 1 },
    keynote: { caption: { enter: 'rise', exit: 'fade', pocket: false }, ease: 'expo.inOut', appear: { y: 70, scale: 0.96, dur: 1.2, ease: 'expo.out' },
      wipe: 'fade', breathe: 0.003, grain: 0.04, bpm: 72, mood: 'air', genre: 'cinematic', fx: 0.55 },
    pitch: { caption: { enter: 'cut', exit: 'cut', pocket: false }, ease: 'power3.inOut', appear: { y: 0, scale: 1, dur: 0.2, ease: 'power2.out' },
      wipe: 'cut', breathe: 0, grain: 0.05, bpm: 100, mood: 'lift', genre: 'lofi', fx: 0.9 },
    hype: { caption: { enter: 'slam', exit: 'cut', pocket: false }, ease: 'expo.inOut', appear: { y: 0, scale: 0.86, dur: 0.35, ease: 'expo.out' },
      wipe: 'slam', breathe: 0.01, grain: 0.09, bpm: 124, mood: 'drive', genre: 'trap', fx: 1 },
    // studio: a motion-designer promo; its blocks (stairs, burst, halftone, orbit, tilt, ...) are in fx.js
    studio: { caption: { enter: 'rise', exit: 'cut', pocket: false }, ease: 'expo.inOut', appear: { y: 0, scale: 0.92, dur: 0.5, ease: 'expo.out' },
      wipe: 'slam', breathe: 0.008, grain: 0.05, bpm: 120, mood: 'drive', genre: 'garage', fx: 1 },
  };

  // ---------------- spoken captions: the voice map cut into chunks for the screen ----------------
  // words a chunk (or a row) should not end on: "the | form" reads worse than "the form |"
  const WEAK = new Set('a an the to of in on at for with and or but nor from by as into onto than that this your our my their its his her is are was were be so if'.split(' '));
  // words a chunk reads well starting on
  const LEAD = new Set('and or but so for with from to in on at by into than because when while'.split(' '));
  const SENTENCE_END = /[.!?\u2026]["'\u201d\u2019)\]]*$/, SOFT_END = /[,;:\u2013\u2014]["'\u201d\u2019)\]]*$/;
  /**
   * The voice map's lines as on-screen chunks: at most `maxWords` words and `rows` rows of about
   * `rowChars` characters. A line is split at its sentence ends and pauses (over `pause` s) first,
   * then into the fewest chunks that fit, balanced, preferring a comma and never ending on "the",
   * "a", "to" and the like. Each chunk is `{ line, words: [{ text, at, end }], br, in, out, joined }`:
   * `br` is the index of the first word on the second row (null for one row), `in`/`out` when it is
   * on screen (from `lead` s before its first word until `hold` s after its last, or the next chunk),
   * and `joined` whether the next chunk follows straight on. A pure function of the map.
   */
  function captionChunks(lines, { maxWords = 7, rowChars = 42, rows = 2, pause = 0.35, lead = 0.12, hold = 0.5 } = {}) {
    maxWords = Math.max(1, Math.floor(maxWords)); rows = Math.max(1, Math.floor(rows)); rowChars = Math.max(8, rowChars);
    const chars = (ws, a, b) => { let n = b - a - 1; for (let i = a; i < b; i++) n += ws[i].text.length; return n; };
    const bare = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, '');
    // the cost of ending a chunk (or a row) after word i: cheap after a comma or before "for", "with",
    // "and"; dear after "the" or "a", or either side of "it" ("Then it | plans", "opens | it")
    const endCost = (ws, i) => {
      const w = bare(ws[i].text), n = ws[i + 1] ? bare(ws[i + 1].text) : '';
      return (SOFT_END.test(ws[i].text) ? -1.5 : 0) + (WEAK.has(w) ? 3 : 0) + (LEAD.has(n) ? -1 : 0) + (w === 'it' || n === 'it' ? 1.5 : 0);
    };
    /**
     * Split ws[a..b) into parts that fit, balanced: the start index of every part after the first.
     * The fewest parts, or one more where that buys much better breaks.
     */
    const split = (ws, a, b) => {
      const N = b - a, fits = (i, j) => j - i <= maxWords && (j - i === 1 || chars(ws, i, j) <= rows * rowChars);
      let pick = null, n0 = 0;
      for (let n = Math.max(1, Math.ceil(N / maxWords)); n <= N && (!pick || n <= n0 + 1); n++) {
        const avg = N / n, best = [], from = [];
        // best[k][j]: the cheapest way to cut ws[a..a+j) into k parts
        for (let k = 0; k <= n; k++) { best.push(new Array(N + 1).fill(Infinity)); from.push(new Array(N + 1).fill(-1)); }
        best[0][0] = 0;
        for (let k = 1; k <= n; k++) for (let j = 1; j <= N; j++) for (let i = k - 1; i < j; i++) {
          if (best[k - 1][i] === Infinity || !fits(a + i, a + j)) continue;
          const c = best[k - 1][i] + (j - i - avg) ** 2 + (j < N ? endCost(ws, a + j - 1) : 0);
          if (c < best[k][j] - 1e-9) { best[k][j] = c; from[k][j] = i; }
        }
        if (best[n][N] === Infinity) continue;
        if (!pick) n0 = n;
        const cost = best[n][N] + 2 * (n - n0);
        if (pick && cost >= pick.cost - 1e-9) continue;
        const cuts = []; for (let k = n, j = N; k > 1; k--) { j = from[k][j]; cuts.unshift(a + j); }
        pick = { cost, cuts };
      }
      return pick ? pick.cuts : Array.from({ length: N - 1 }, (_, i) => a + i + 1);
    };
    /** Where the second row of ws[a..b) starts, or null if it fits on one row. */
    const rowBreak = (ws, a, b) => {
      if (rows < 2 || b - a < 2 || chars(ws, a, b) <= rowChars) return null;
      let best = null, bc = Infinity;
      for (let k = a + 1; k < b; k++) {
        const c1 = chars(ws, a, k), c2 = chars(ws, k, b);
        const c = Math.abs(c1 - c2) / 5 + Math.max(0, Math.max(c1, c2) - rowChars) + endCost(ws, k - 1);
        if (c < bc - 1e-9) { bc = c; best = k; }
      }
      return best - a;
    };
    const out = [];
    lines.forEach((l, li) => {
      const timed = l.words ?? [], toks = String(l.text ?? '').trim().split(/\s+/);
      // the script's own spelling and punctuation, when its words line up with the timed ones
      const ws = timed.map((w, j) => ({ text: toks.length === timed.length ? toks[j] : String(w.w), at: +w.at, end: +w.end }));
      if (!ws.length) return;
      const hard = [0];
      for (let j = 0; j + 1 < ws.length; j++) if (SENTENCE_END.test(ws[j].text) || ws[j + 1].at - ws[j].end > pause) hard.push(j + 1);
      hard.push(ws.length);
      for (let s = 0; s + 1 < hard.length; s++) {
        const starts = [hard[s], ...split(ws, hard[s], hard[s + 1]), hard[s + 1]];
        for (let c = 0; c + 1 < starts.length; c++) out.push({ line: li, words: ws.slice(starts[c], starts[c + 1]), br: rowBreak(ws, starts[c], starts[c + 1]) });
      }
    });
    for (const c of out) { c.in = Math.max(0, c.words[0].at - lead); c.out = c.words[c.words.length - 1].end + hold; }
    out.forEach((c, i) => { const n = out[i + 1]; if (n && c.out > n.in) c.out = n.in; c.joined = !!n && c.out >= n.in - 1e-6; });
    return out.filter((c) => c.out > c.in);
  }

  /** "1080x1920" from ?size= as { w, h }, or null. */
  function sizeParam(v) {
    const m = /^\s*(\d{2,4})\s*[x×*]\s*(\d{2,4})\s*$/i.exec(v || '');
    return m ? { w: +m[1], h: +m[2] } : null;
  }
  /**
   * Where key content stays clear of a platform's own UI, in px from each edge: on a vertical frame
   * (TikTok, Reels, Shorts) the top ~12% (status bar, the account line) and the bottom ~20% (the
   * caption, the buttons and the progress bar), plus a 6% margin at the sides. On wider frames,
   * a 5% title-safe margin.
   */
  function safeArea(W, H) {
    const P = H > W;
    const a = P ? { top: Math.round(H * 0.12), bottom: Math.round(H * 0.2), left: Math.round(W * 0.06), right: Math.round(W * 0.06) }
      : { top: Math.round(H * 0.05), bottom: Math.round(H * 0.05), left: Math.round(W * 0.05), right: Math.round(W * 0.05) };
    return { ...a, x: a.left, y: a.top, w: W - a.left - a.right, h: H - a.top - a.bottom, cx: a.left + (W - a.left - a.right) / 2, cy: a.top + (H - a.top - a.bottom) / 2 };
  }

  /**
   * A style from a pack (docs/packs.md): its pack's style.js registers it, after trailerkit.js and
   * before create(). It starts from a built-in style's defaults (`extends`, default classic) and
   * replaces the ones it names; its look is its own CSS on .tk-style-<name>. Built-ins can't be
   * redefined. `voRate` is the fastest a voiced line may be spoken, in words per second.
   */
  const BUILTIN = Object.keys(STYLES);
  function defineStyle(name, def = {}) {
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(String(name))) throw new Error(`trailerkit: a style name is 2-32 lowercase letters, digits and dashes (got "${name}")`);
    if (BUILTIN.includes(name)) throw new Error(`trailerkit: "${name}" is a built-in style and can't be redefined`);
    const base = def.extends ?? 'classic', B = STYLES[base];
    if (!BUILTIN.includes(base)) throw new Error(`trailerkit: style "${name}" extends "${base}", which is not a built-in style (use ${BUILTIN.join(', ')})`);
    if (def.genre != null && !isGenre(def.genre)) throw new Error(`trailerkit: style "${name}" uses unknown score genre "${def.genre}" (use ${GENRES.join(', ')})`);
    if (def.mood != null && !MOODS.includes(def.mood)) throw new Error(`trailerkit: style "${name}" uses unknown mood "${def.mood}"`);
    const { extends: _x, caption, appear, ...rest } = def;
    STYLES[name] = { ...B, ...rest, caption: { ...B.caption, ...(caption || {}) }, appear: { ...B.appear, ...(appear || {}) }, base };
    return name;
  }

  // ---------------- the studio's edit: time maths ----------------
  // window.TRAILERKIT_EDIT (studio/CONTRACT.md) says which ranges of the page's own ("native")
  // timeline play, in what order and at what speed. These mirror lib/edit.mjs exactly: keep the two the same.
  /** The clips with their start in the edited video: [{ ...clip, start, len }]. Empty clips → the whole page. */
  function editLayout(clips, native) {
    const list = clips && clips.length ? clips : [{ scene: null, in: 0, out: native, speed: 1 }];
    let start = 0;
    return list.map((c) => { const len = (c.out - c.in) / (c.speed || 1); const o = { ...c, speed: c.speed || 1, start, len }; start += len; return o; });
  }
  // a media clip (footage) plays a video file, not the page: its in/out are seconds of the file
  const isMediaClip = (c) => c != null && c.media != null;
  /** The page time the page holds under media clip k: the previous page clip's out, else the next one's in, else 0. */
  function editHold(l, k) {
    for (let j = k - 1; j >= 0; j--) if (!isMediaClip(l[j])) return l[j].out;
    for (let j = k + 1; j < l.length; j++) if (!isMediaClip(l[j])) return l[j].in;
    return 0;
  }
  /** Video time → page time. A time exactly on a boundary belongs to the clip that starts there. Under footage the page holds. */
  function editWarp(T, clips, native) {
    const l = editLayout(clips, native);
    const at = (k, p) => (isMediaClip(l[k]) ? editHold(l, k) : p);
    if (T <= 0) return at(0, l[0].in);
    for (let k = 0; k < l.length; k++) {
      const c = l[k];
      if (T < c.start + c.len || k === l.length - 1) return at(k, Math.min(c.out, c.in + (T - c.start) * c.speed));
    }
    return at(l.length - 1, l[l.length - 1].out);
  }
  /** Page time → every video time that shows it, with the clip showing it: [{ t, k }]. Footage shows no page time. */
  function editShowings(p, clips, native) {
    const l = editLayout(clips, native), last = l.filter((c) => !isMediaClip(c)).at(-1), out = [];
    l.forEach((c, k) => {
      if (isMediaClip(c)) return;
      const inside = p >= c.in - 1e-9 && p < c.out - 1e-9;
      const atEnd = c === last && Math.abs(p - c.out) <= 1e-9 && c.out >= native - 1e-9;
      if (inside || atEnd) out.push({ t: c.start + (p - c.in) / c.speed, k });
    });
    return out;
  }
  /** Page time → every video time that shows it (a range used twice shows twice; a cut range, never). */
  const editUnwarp = (p, clips, native) => editShowings(p, clips, native).map((s) => s.t);
  /** The video times of the cuts between clips (every clip boundary after 0 and before the end). */
  function editCuts(clips, native) {
    const l = editLayout(clips, native);
    return l.slice(1).map((c) => c.start).filter((t, i) => { const prev = l[i], next = l[i + 1]; return !(Math.abs(prev.out - next.in) < 1e-9 && prev.speed === next.speed && (prev.media ?? null) === (next.media ?? null)); });
  }
  /** window.TRAILERKIT_EDIT checked enough to use (the server and renderer validate it with lib/edit.mjs), or null. */
  function readEdit(e) {
    if (!e || typeof e !== 'object') return null;
    const clips = (Array.isArray(e.clips) ? e.clips : []).map((c, i) => {
      const inn = +c?.in, out = +c?.out, speed = c?.speed == null ? 1 : +c.speed;
      if (!(Number.isFinite(inn) && Number.isFinite(out) && out > inn && speed > 0)) throw new Error(`trailerkit: TRAILERKIT_EDIT clip ${i + 1} needs page seconds in < out and a speed above 0`);
      if (c.media != null) {
        if (typeof c.media !== 'string' || !c.media) throw new Error(`trailerkit: TRAILERKIT_EDIT clip ${i + 1}: "media" must be a video file's path`);
        return { media: c.media, scene: null, in: inn, out, speed, fit: c.fit === 'cover' ? 'cover' : 'contain' };
      }
      return { scene: c.scene ?? null, in: inn, out, speed };
    });
    const m = e.mute || {};
    return { clips, text: e.text && typeof e.text === 'object' ? e.text : {}, style: e.style || null, score: e.score && typeof e.score === 'object' ? e.score : null,
      mute: { sfx: !!m.sfx, music: !!m.music, voice: !!m.voice, media: !!m.media } };
  }

  function create(opts = {}) {
    if (!global.gsap) throw new Error('trailerkit: load GSAP before trailerkit.js');
    const Q = new URLSearchParams(location.search);
    const RENDER = Q.has('render');
    // the studio (trailerkit studio) loads the page with ?studio=1: no preview bar, autoplay or keys, and api.studio
    const STUDIO = /^(1|true)$/i.test(Q.get('studio') ?? '');
    // the studio's edit, injected before the page's scripts run (no edit: the page exactly as it is)
    const EDIT = readEdit(global.TRAILERKIT_EDIT), CLIPPED = !!(EDIT && EDIT.clips.length), CLIPS = CLIPPED ? EDIT.clips : [];
    const MUTE = EDIT ? EDIT.mute : { sfx: false, music: false, voice: false };
    // the frame: the page's own width and height pin it; otherwise ?size=WxH (render --vertical,
    // --size, --formats) picks it, and 1920x1080 is the default
    const PINNED = opts.width != null || opts.height != null, ASKED = PINNED ? null : sizeParam(Q.get('size'));
    const W = opts.width ?? ASKED?.w ?? 1920, H = opts.height ?? ASKED?.h ?? 1080, NATIVE = opts.duration;
    if (!(NATIVE > 0)) throw new Error('trailerkit: create({ duration }) needs the length in seconds');
    // NATIVE: the page's own timeline (everything the page schedules); DURATION: the video's length,
    // which an edit's clips change. warpT maps video time to page time.
    const LAYOUT = editLayout(CLIPS, NATIVE), DURATION = CLIPPED ? LAYOUT.at(-1).start + LAYOUT.at(-1).len : NATIVE;
    const warpT = (T) => editWarp(T, CLIPS, NATIVE), showings = (p) => editShowings(p, CLIPS, NATIVE);
    const clipAt = (T) => { let k = 0; while (k + 1 < LAYOUT.length && T >= LAYOUT[k + 1].start) k++; return k; };
    const STYLE = EDIT?.style ?? opts.style ?? 'classic', ST = STYLES[STYLE];
    if (!ST) throw new Error(`trailerkit: unknown style "${STYLE}" (use ${Object.keys(STYLES).join(', ')}; a pack's style loads its style.js after trailerkit.js)`);
    // the frame's shape: page layouts branch on these (reel.portrait, reel.pick) or on the stage's
    // class (.tk-portrait, .tk-square, .tk-landscape), and the built-in blocks adapt to them
    const PORTRAIT = H > W, SQUARE = H === W, ASPECT = W / H, SHAPE = PORTRAIT ? 'portrait' : SQUARE ? 'square' : 'landscape';
    const SAFE = safeArea(W, H);
    /** A value for this frame's shape: `landscape` on wide frames, `portrait` on tall ones, `square` (default: portrait) on square ones. */
    const pick = (landscape, portrait = landscape, square = portrait) => (PORTRAIT ? portrait : SQUARE ? square : landscape);

    // ---------------- stage and layers ----------------
    const stage = $('.tk-stage');
    if (!stage) throw new Error('trailerkit: the page needs a <div class="tk-stage">');
    Object.assign(stage.style, { width: W + 'px', height: H + 'px' });
    stage.classList.add('tk-' + SHAPE);
    for (const [k, v] of [['--tk-w', W], ['--tk-h', H], ['--tk-safe-top', SAFE.top], ['--tk-safe-bottom', SAFE.bottom], ['--tk-safe-left', SAFE.left], ['--tk-safe-right', SAFE.right]])
      stage.style.setProperty(k, v + 'px');
    // HyperFrames: the stage is the composition root (docs/hyperframes.md). Attributes the page
    // (or trailerkit export) already wrote are kept.
    const COMP_ID = stage.getAttribute('data-composition-id') || 'trailerkit';
    for (const [k, v] of [['data-composition-id', COMP_ID], ['data-start', 0], ['data-duration', DURATION], ['data-width', W], ['data-height', H]])
      if (!stage.hasAttribute(k)) stage.setAttribute(k, String(v));
    stage.classList.add('tk-style-' + STYLE);
    const world = $('.tk-world', stage) || el('div', 'tk-world', stage);
    const hud = $('.tk-hud', stage) || el('div', 'tk-hud', stage);
    const filters = document.createElementNS(NS, 'svg'); filters.setAttribute('class', 'tk-filters');
    const defs = document.createElementNS(NS, 'defs'); filters.appendChild(defs); document.body.prepend(filters);
    const fit = () => { const s = Math.min(innerWidth / W, innerHeight / H); stage.style.transform = `translate(-50%,-50%) scale(${s})`; };
    addEventListener('resize', fit); fit();

    const tl = gsap.timeline({ paused: true });
    // helper objects the blocks tween (a typing counter, a blur), mapped to the element they draw:
    // the studio finds the scene that first animates a text through them
    const PROXY = new WeakMap();
    const SFX = [];
    /** Schedule a sound effect. Types: click key pop marker whoosh swell fly fold shutter fall rise chime. */
    // sfx: false drops every effect (a page cut to the user's own song lets the song carry the sound)
    const sfx = (type, at, o = {}) => { if (opts.sfx !== false) SFX.push({ type, at, ...o }); };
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
    /**
     * The zoom at which `target` fills the safe area (reel.safe) with `pad` (a fraction) to spare:
     * the width on a tall frame, whichever side is tighter on a wide one. Clamped to min..max.
     */
    function fitZoom(target, { pad = 0.04, min = 1, max = 2.4 } = {}) {
      const r = rect(target), k = Math.min((SAFE.w * (1 - 2 * pad)) / r.w, (SAFE.h * (1 - 2 * pad)) / r.h);
      return Math.min(max, Math.max(min, k));
    }
    // the camera point that puts world point p at the safe area's centre at zoom s
    const safeAim = (p, s) => ({ x: p.x - (SAFE.cx - W / 2) / s, y: p.y - (SAFE.cy - H / 2) / s });
    // every camera move as scheduled, in page time, for the studio's timeline (api.studio.tracks)
    const CAMLOG = [];
    const camRec = (kind, at, dur, s, p, target) => { CAMLOG.push({ at, dur: Math.max(0, dur || 0), kind, zoom: +(+s).toFixed(4), x: +p.x.toFixed(2), y: +p.y.toFixed(2), target: typeof target === 'string' ? target : null }); };
    // what plugins (fx.js) schedule, in page time, through reel.__record: a frame move ({ camera: true })
    // joins the camera moves, anything else the effects (api.studio.tracks().fx). Only in the studio:
    // elsewhere __record does nothing, so a page renders and reports exactly as it did
    const FXLOG = [];
    const num = (v, k) => (Number.isFinite(+v) && v !== null ? +(+v).toFixed(k) : null);
    const record = (kind, at, dur, { camera: cam = false, zoom = null, x = null, y = null, target = null } = {}) => {
      if (!Number.isFinite(+at)) return;
      const e = { at: +at, dur: Math.max(0, +dur || 0), kind: String(kind), target: typeof target === 'string' ? target : null };
      if (cam) CAMLOG.push({ at: e.at, dur: e.dur, kind: e.kind, zoom: num(zoom, 4), x: num(x, 2), y: num(y, 2), target: e.target });
      else FXLOG.push(e);
    };
    const camera = {
      /**
       * Move the camera so `target` fills the safe area (fitZoom), centred in it, over `dur` seconds
       * (0 sets it). Works the same on every frame shape, so one call serves the 16:9 and 9:16 cuts.
       */
      fit(at, dur, target, { pad, min, max, zoom, dx = 0, dy = 0, ease = ST.ease } = {}) {
        const s = zoom ?? fitZoom(target, { pad, min, max }), p = safeAim(pt(target, { dx, dy }), s);
        if (dur > 0) tl.to(CAM, { s, x: p.x, y: p.y, duration: dur, ease }, at); else tl.set(CAM, { s, x: p.x, y: p.y }, at);
        camRec('fit', at, dur, s, p, target);
        return s;
      },
      /** Frame `target` (element or {x,y}) at zoom `zoom` from the start. */
      set(target, { zoom = 1, dx = 0, dy = 0 } = {}) { const p = pt(target, { dx, dy }); tl.set(CAM, { s: zoom, x: p.x, y: p.y }, 0); camRec('set', 0, 0, zoom, p, target); },
      /** Move the camera to `target` over `dur` seconds. */
      move(at, dur, target, { zoom = 1, dx = 0, dy = 0, ease = ST.ease } = {}) {
        const p = pt(target, { dx, dy }); tl.to(CAM, { s: zoom, x: p.x, y: p.y, duration: dur, ease }, at); camRec('move', at, dur, zoom, p, target); },
      /** Back to the whole stage. */
      reset(at, dur = 0.9, ease = ST.ease) { tl.to(CAM, { s: 1, x: W / 2, y: H / 2, duration: dur, ease }, at); camRec('reset', at, dur, 1, { x: W / 2, y: H / 2 }, null); },
      /** A fast punch-in on `target` that lands hard (hype): `dur` 0.35 s, expo.out. */
      punch(at, target, { zoom = 1.3, dur = 0.35, dx = 0, dy = 0, sound = false } = {}) {
        const p = pt(target, { dx, dy }); tl.to(CAM, { s: zoom, x: p.x, y: p.y, duration: dur, ease: 'expo.out' }, at); camRec('punch', at, dur, zoom, p, target);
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
      const b = makeBlur(), o = { v: from }, e = $(target); PROXY.set(o, e);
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
      fade: (ch, e, at, { dur = 0.6 } = {}) => { tl.fromTo(ch, { opacity: 0 }, { opacity: 1, duration: dur, ease: 'power2.out', immediateRender: false }, at); blurTween(e, at, 8, 0, dur, { ease: 'power2.out', ax: 1, ay: 1 }); },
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
      fade: (ch, e, at, { dur = 0.4 } = {}) => { tl.to(ch, { opacity: 0, duration: dur, ease: 'power2.in' }, at); blurTween(e, at, 0, 10, dur + 0.1, { ease: 'power2.in', ax: 1, ay: 1 }); },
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
      const e = $(target); dur ??= text.length / cps; const o = { i: 0 }; PROXY.set(o, e);
      if (hide) tl.set($(hide), { display: 'none' }, at);
      tl.fromTo(o, { i: 0 }, { i: text.length, duration: dur, ease: 'none', immediateRender: false, onUpdate() { e.textContent = text.slice(0, Math.round(o.i)); } }, at);
      if (sound) for (let k = 0; k < text.length; k++) if (text[k] !== ' ') sfx('key', at + (k * dur) / text.length, { k });
      return at + dur;
    }
    /**
     * Scale an element (a browser, window or terminal laid out at its own size) to fit a box on the
     * frame, centred in it: by default the safe area (reel.safe), never larger than its own size.
     * It uses the CSS `scale` property, so appear(), pop() and GSAP transforms still compose with it.
     * Call it before measuring (in start(), before rect()), or in CSS for a fixed layout.
     */
    function fitFrame(target, { x = SAFE.cx, y = SAFE.cy, width = SAFE.w, height = SAFE.h, max = 1 } = {}) {
      const e = $(target); if (!e) throw new Error('trailerkit: no element ' + target);
      e.style.scale = '';
      const w = e.offsetWidth, h = e.offsetHeight, k = Math.min(max, width / w, height / h);
      Object.assign(e.style, { left: (x - w / 2).toFixed(1) + 'px', top: (y - h / 2).toFixed(1) + 'px', scale: String(+k.toFixed(4)) });
      return { scale: k, w: w * k, h: h * k };
    }
    /** Change an element's text at `at` (a status, a number, a label). Scrubbing back restores it. */
    function text(target, at, value) {
      const e = $(target), before = e.textContent, o = { p: 0 }; PROXY.set(o, e);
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
      const e = $(target), o = { v: from }; PROXY.set(o, e); e.textContent = format(from);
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
    // window.__trailerkitScore (set by `render --music-ref`) is merged last, so a reference track can
    // swap the music under an existing page
    // An edit's score fields (genre, bpm, key, scale) come before it. Through an edit's clips the score
    // (the page's, or the one injected for the edit, which is made for the page's own length) is re-placed.
    const SCORE_IN = global.__trailerkitScore && typeof global.__trailerkitScore === 'object' ? global.__trailerkitScore : {};
    const EDIT_SC = {}; if (EDIT?.score) for (const k of ['genre', 'bpm', 'key', 'scale']) if (EDIT.score[k] != null) EDIT_SC[k] = EDIT.score[k];
    const pageScore = opts.score === false ? null : normScore({ bpm: ST.bpm, key: 'F', genre: ST.genre, sections: [{ at: 0, mood: ST.mood }, { at: Math.max(0, NATIVE - 5.5), mood: 'resolve' }], ...(opts.score || {}),
      ...EDIT_SC, ...SCORE_IN });
    /**
     * The page's score through the edit's clips: each clip opens with the mood playing at its `in`,
     * the section changes inside it follow it, equal neighbours merge; the drop goes to its first
     * showing (dropped if cut) unless the edit sets one (in video time).
     */
    function editScore(sc) {
      const out = { ...sc };
      if (CLIPPED) {
        const secs = [...(sc.sections || [])].sort((a, b) => a.at - b.at), r6 = (x) => Math.round(x * 1e6) / 1e6, placed = [];
        const moodAt = (p) => { let m = null; for (const x of secs) if (x.at <= p + 1e-9) m = x; return m ?? { mood: 'none' }; };
        for (const [k, c] of LAYOUT.entries()) {
          // under footage the page holds, and so does its mood: the beat goes on under it
          if (isMediaClip(c)) { placed.push({ ...moodAt(editHold(LAYOUT, k)), at: r6(c.start) }); continue; }
          placed.push({ ...moodAt(c.in), at: r6(c.start) });
          for (const x of secs) if (x.at > c.in + 1e-9 && x.at < c.out - 1e-9) placed.push({ ...x, at: r6(c.start + (x.at - c.in) / c.speed) });
        }
        out.sections = placed.filter((x, i) => i === 0 || x.mood !== placed[i - 1].mood);
      }
      let drop = sc.drop;
      if (CLIPPED && drop != null) drop = showings(drop)[0]?.t;
      if (EDIT.score?.drop != null) drop = +EDIT.score.drop;
      if (drop != null) out.drop = Math.round(drop * 1e6) / 1e6; else delete out.drop;
      return out;
    }
    const score = pageScore && (CLIPPED || EDIT?.score?.drop != null) ? editScore(pageScore) : pageScore;
    // sound effects are scheduled in page time; through an edit each plays once per showing (none if cut), at its own length
    const sfxOut = () => (CLIPPED ? SFX.flatMap((e) => showings(e.at).map((s) => ({ ...e, at: s.t }))) : SFX);
    const buildAudio = (stem) => renderAudio({ stem, DURATION, SFX: sfxOut(), score, fx: ST.fx });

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
    // in HyperFrames, a <video> that export --hyperframes gave data-start is drawn by HyperFrames
    let hostedClips = false;
    const hfOwned = (c) => hostedClips && c.v.hasAttribute('data-start');
    function seekClips(t) {
      const waits = [];
      for (const c of clips) {
        if (hfOwned(c)) continue;
        const want = clipTime(c, t);
        if (Math.abs(c.v.currentTime - want) > 0.004) { waits.push(new Promise((r) => c.v.addEventListener('seeked', r, { once: true }))); c.v.currentTime = want; }
      }
      return Promise.all(waits);
    }
    function syncClips(t, playing, k = 1) { // preview: let videos play, correcting drift (k: an edit clip's speed)
      for (const c of clips) {
        if (hfOwned(c)) continue;
        const inside = t >= c.at && t < c.at + c.dur;
        if (playing && inside) { c.v.playbackRate = c.rate * k; if (c.v.paused) { c.v.currentTime = clipTime(c, t); c.v.play().catch(() => {}); } else if (Math.abs(c.v.currentTime - clipTime(c, t)) > 0.2) c.v.currentTime = clipTime(c, t); }
        else { if (!c.v.paused) c.v.pause(); if (Math.abs(c.v.currentTime - clipTime(c, t)) > 0.04) c.v.currentTime = clipTime(c, t); }
      }
    }
    // ---------------- footage: an edit's media clips ----------------
    // A media clip plays a video file (a screen recording, a product video) over the whole stage while
    // it runs, on black, fitted by its `fit`; the page holds still underneath (warp gives the page time
    // it holds). A render's seek(T) resolves only once the file has seeked and its frame is presented;
    // the preview and the studio play it instead, with its own sound (unless the edit mutes "media").
    // Pages whose edit has no media clips never get the layer. It sits next to the stage, not in it,
    // with the stage's size and place, so the page's own effects on the stage (fx.js filters) and its
    // camera never touch the footage.
    function footage() {
      const layer = el('div', 'tk-footage');
      stage.after(layer);
      layer.style.cssText = `position:fixed;left:50%;top:50%;width:${W}px;height:${H}px;transform:translate(-50%,-50%);z-index:2147483000;background:#000;display:none;pointer-events:none;overflow:hidden`;
      const vids = new Map();
      let shown = null, seq = 0;
      const video = (src) => {
        let v = vids.get(src);
        if (v) return v;
        v = document.createElement('video');
        Object.assign(v, { muted: true, playsInline: true, preload: 'auto' });
        v.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:none;object-fit:contain';
        v.setAttribute('data-tk-media', src);
        v.src = src; // relative to the page, like any file it loads
        layer.appendChild(v); vids.set(src, v);
        return v;
      };
      for (const c of CLIPS) if (isMediaClip(c)) video(c.media);
      const loaded = (v) => (v.readyState >= 2 ? Promise.resolve() : new Promise((r) => { v.addEventListener('loadeddata', r, { once: true }); v.addEventListener('error', r, { once: true }); }));
      const raf2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      // the frame on screen: the video's next presented frame, or two animation frames (the frame did not change)
      const presented = (v) => Promise.race([
        new Promise((r) => (v.requestVideoFrameCallback ? v.requestVideoFrameCallback(() => r()) : null)),
        raf2(), new Promise((r) => setTimeout(r, 250)),
      ]);
      function hide() {
        if (!shown) return;
        layer.style.display = 'none';
        for (const v of vids.values()) { if (!v.paused) v.pause(); v.style.display = 'none'; }
        shown = null;
      }
      function reveal(v, fit) {
        if (shown !== v) { for (const x of vids.values()) if (x !== v) { x.style.display = 'none'; if (!x.paused) x.pause(); } v.style.display = 'block'; shown = v; }
        if (v.style.objectFit !== fit) v.style.objectFit = fit;
        const tf = stage.style.transform || 'translate(-50%,-50%)'; // the stage's fit to the window
        if (layer.style.transform !== tf) layer.style.transform = tf;
        layer.style.display = 'block';
      }
      // the file's time for t, inside the file (a little past a frame boundary, so float error never picks the frame before)
      const fileT = (v, t) => Math.max(0, Math.min(t + 1e-3, Number.isFinite(v.duration) ? v.duration - 1e-3 : Infinity));
      /** Show `src` at file time t: still (deterministic, resolves once the frame is on screen) or playing at `speed`. */
      function at(src, t, { fit = 'contain', speed = 1, playing = false } = {}) {
        const v = video(src), want = fileT(v, t), my = ++seq;
        reveal(v, fit);
        if (playing) {
          v.playbackRate = speed; v.muted = !!MUTE.media;
          if (v.paused) { v.currentTime = want; v.play().catch(() => { if (!v.muted) { v.muted = true; v.play().catch(() => {}); } }); }
          else if (Math.abs(v.currentTime - want) > 0.25) v.currentTime = want;
          return Promise.resolve();
        }
        if (!v.paused) v.pause();
        return loaded(v).then(() => {
          if (my !== seq) return; // a newer seek took over
          if (v.error) throw new Error('trailerkit: cannot load footage ' + src);
          const w = fileT(v, t);
          if (Math.abs(v.currentTime - w) <= 1e-4 && !v.seeking) return presented(v);
          const done = new Promise((r) => v.addEventListener('seeked', r, { once: true }));
          v.currentTime = w;
          return done.then(() => presented(v));
        });
      }
      /** Video time T: the media clip there on screen, or the page (the layer hidden). */
      function show(T, playing) {
        const k = clipAt(T), c = LAYOUT[k];
        if (!isMediaClip(c)) { hide(); seq++; return Promise.resolve(); }
        const t = Math.min(c.out, Math.max(c.in, c.in + (Math.max(0, Math.min(DURATION, T)) - c.start) * c.speed));
        return at(c.media, t, { fit: c.fit, speed: c.speed, playing });
      }
      // every file loads before the page is ready; one that can't be read is an error
      async function ready() {
        await Promise.all([...vids.values()].map(loaded));
        for (const [src, v] of vids) if (v.error) throw new Error(`trailerkit: cannot load footage ${src} (the edit's media clip; is the file in the page's folder, and an MP4 (H.264) or WebM?)`);
      }
      const pause = () => { for (const v of vids.values()) if (!v.paused) v.pause(); };
      return { show, at, hide, pause, ready, layer, vids, live: false };
    }
    let FOOT = CLIPS.some(isMediaClip) ? footage() : null;

    // the tempo blocks count on: the score's, or after react(map) the song's (score: false has none)
    // (an edit's score changes the music, not the page: the page keeps counting on its own tempo)
    let bpm = (EDIT?.score && opts.score !== false ? Math.round(+(opts.score?.bpm ?? ST.bpm) * 10) / 10 : score?.bpm) ?? 96, grid = null;
    /** Time of the n-th beat (or bar) after `from`: on the score's tempo, or after react(map) on the song's actual beats. Land cuts on these. */
    const beat = (n, from = 0) => {
      if (!grid) return from + (n * 60) / bpm;
      // the song's beats are played, not quantised: count them from the first one at or after `from`
      const j = grid.findIndex((x) => x >= from - 0.02);
      if (j < 0) return from + (n * 60) / bpm;
      const k = j + n, i = Math.floor(k), at = (q) => grid[q] ?? grid.at(-1) + ((q - grid.length + 1) * 60) / bpm;
      return at(i) + (k - i) * (at(i + 1) - at(i));
    };
    const bar = (n, from = 0) => beat(4 * n, from);

    // ---------------- music-reactive motion ----------------
    /**
     * React to the user's own track. `map` is a beat map from `trailerkit music song.mp3 --map
     * beatmap.js` (window.TRAILERKIT_BEATMAP): the song's beats, downbeats, 4-bar phrases, drops and
     * sections, every kick (low), snare/voice (mid) and hat/cymbal (high) hit with its strength, and
     * each band's level per frame, all in video time. Everything here is read from that data, so it
     * scrubs and renders frame by frame like the rest of the timeline.
     */
    function react(map) {
      if (!map || !map.hits || !map.env) throw new Error('trailerkit: react() needs a beat map (trailerkit music song.mp3 --map beatmap.js)');
      if (map.bpm > 0) bpm = map.bpm;                       // kinetic(), beat() and bar() follow the song
      if (map.beats?.length) grid = map.beats;
      const F = map.fps || 30, list = (a) => a ?? [];
      const nearest = (arr, t) => arr.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b), Infinity);
      const after = (arr, t) => arr.find((x) => x >= t - 1e-6);
      const rx = {
        map, bpm: map.bpm, beats: list(map.beats), downbeats: list(map.downbeats), phrases: list(map.phrases), drops: list(map.drops), sections: list(map.sections),
        /** The k-th downbeat (bar line) of the song, counted from the first one in the video. */
        bar: (k) => list(map.downbeats)[k],
        /** The k-th 4-bar phrase start. Change scenes here. */
        phrase: (k) => list(map.phrases)[k],
        /** The beat, bar line or phrase start nearest to `t`, or the first one at or after it. */
        snap: (t, kind = 'beats') => nearest(list(map[kind]), t),
        next: (t, kind = 'beats') => after(list(map[kind]), t),
        /** Hits of a band ('low' kick, 'mid' snare and voice, 'high' hats), optionally in a window and above a strength. */
        hits(band = 'low', { from = 0, to = Infinity, min = 0 } = {}) { return list(map.hits[band]).filter((h) => h.t >= from && h.t < to && h.v >= min); },
        /** The band's level (0-1) at time t, smoothed like a VU meter. */
        level(band, t) { const a = map.env[band]; if (!a || !a.length) return 0; const x = Math.max(0, t * F), i = Math.min(a.length - 1, Math.floor(x)), f = x - i; return a[i] * (1 - f) + (a[Math.min(a.length - 1, i + 1)] ?? a[i]) * f; },
        /** An impulse that jumps on every hit of the band and decays (tau seconds): punchier than level(). */
        impulse(band, t, { tau = 0.14, min = 0 } = {}) {
          let v = 0; const hs = list(map.hits[band]);
          for (let i = hs.length - 1; i >= 0; i--) { const d = t - hs[i].t; if (d < 0) continue; if (d > tau * 5) break; if (hs[i].v >= min) v = Math.max(v, hs[i].v * Math.exp(-d / tau)); }
          return v;
        },
        /** Schedule `fn(t, v, i)` for each hit of the band in the window (build time, so it scrubs). */
        onHit(band, fn, opts = {}) { rx.hits(band, opts).forEach((h, i) => fn(h.t, h.v, i)); },
        /** How loud the song is at t, from its sections: 0.45 quiet, 0.7 mid, 1 loud. Scale reactions with it. */
        energy(t) { const sec = list(map.sections).find((x) => t >= x.at && t < x.end); return sec ? ({ low: 0.45, mid: 0.7, high: 1 })[sec.level] ?? 0.7 : 0.7; },
        /**
         * Make elements answer a band every frame between `from` and `to`. By default their scale
         * bumps by `amount` on each hit, on top of whatever scale the timeline gives them (tweens
         * keep working). `prop: '--name'` sets a CSS variable to the 0-1 value instead, for glow,
         * brightness, dot size... `smooth: true` follows the band's level rather than its hits.
         */
        pulse(target, { band = 'low', amount = 0.04, from = 0, to = Infinity, tau = 0.14, min = 0.2, prop = 'scale', smooth = false, energy = true } = {}) {
          const els = typeof target === 'string' ? [...document.querySelectorAll(target)] : [].concat(target);
          // element -> { sx, sy, bx, by }: the scale this pulse last set and the timeline's scale under it.
          // GSAP hands back its values rounded, so "unchanged" is judged with a tolerance and the base is
          // remembered, never recovered by dividing (which would compound, frame after frame)
          const mine = new Map();
          onFrame((t) => {
            const on = t >= from && t < to;
            const v = on ? (smooth ? rx.level(band, t) : rx.impulse(band, t, { tau, min })) * (energy ? rx.energy(t) : 1) : 0;
            for (const e of els) {
              if (prop !== 'scale') { e.style.setProperty(prop, v.toFixed(3)); continue; }
              const sx = gsap.getProperty(e, 'scaleX'), sy = gsap.getProperty(e, 'scaleY'), m = mine.get(e);
              const same = m && Math.abs(sx - m.sx) < 2e-4 && Math.abs(sy - m.sy) < 2e-4;
              const bx = same ? m.bx : sx, by = same ? m.by : sy, f = 1 + amount * v;
              if (!m && f === 1) continue; // never touched and nothing to do
              gsap.set(e, { scaleX: bx * f, scaleY: by * f });
              mine.set(e, { sx: gsap.getProperty(e, 'scaleX'), sy: gsap.getProperty(e, 'scaleY'), bx, by });
            }
          });
          return rx;
        },
        /**
         * A camera hit on the band's hits: the whole frame (world, captions, background) zooms about
         * its centre by `amount` and settles in `tau` seconds, scaled by the song's energy, on top of
         * the camera's own moves. `nudge` adds a small drop in px. Call it once, after the layers
         * exist (backdrop, fx); transitions added later stay steady above it.
         */
        kick({ band = 'low', amount = 0.016, tau = 0.11, min = 0.3, from = 0, to = Infinity, nudge = 0, energy = true } = {}) {
          let wrap = stage.querySelector(':scope > .tk-kick');
          if (!wrap) {
            wrap = document.createElement('div'); wrap.className = 'tk-kick';
            wrap.style.cssText = 'position:absolute;left:0;top:0;width:' + W + 'px;height:' + H + 'px;z-index:0;transform-origin:50% 50%';
            while (stage.firstChild) wrap.appendChild(stage.firstChild);
            stage.appendChild(wrap);
          }
          onFrame((t) => {
            const on = t >= from && t < to, v = on ? rx.impulse(band, t, { tau, min }) * (energy ? rx.energy(t) : 1) : 0;
            wrap.style.transform = v > 1e-4 ? `translateY(${(nudge * v).toFixed(2)}px) scale(${(1 + amount * v).toFixed(5)})` : '';
          });
          return rx;
        },
      };
      api.syncMap = map;
      return rx;
    }

    // ---------------- voiceover ----------------
    // the fastest a line of 6+ words may be spoken (shorter phrases are naturally quick), in words per second from its first sound to its
    // last, by style (natural TTS runs 3.2-4.2 inside a line)
    const VO_RATE = { classic: 4.3, keynote: 3.6, pitch: 4.5, hype: 4.8, studio: 4.3 };
    let VOICE = null; // { src, gain, duck, speaking } once voice() has a map with lines
    /**
     * A voiceover from a voice map (`trailerkit voice storyboard.json` writes voicemap.js:
     * window.TRAILERKIT_VOICEMAP): each line and word with its time in the video. Everything here is
     * read from the map, so it scrubs and renders frame by frame. The renderer mixes map.src under
     * the music (which it ducks); the preview plays it too.
     */
    function voice(map, { gain = 1, duck = 0.35 } = {}) {
      if (!map || !Array.isArray(map.lines)) throw new Error('trailerkit: voice() needs a voice map (trailerkit voice storyboard.json)');
      const lines = map.lines.map((l, i) => ({ ...l, i: l.i ?? i, words: l.words ?? [] }));
      const words = lines.flatMap((l, i) => l.words.map((w) => ({ ...w, line: i })));
      const total = map.duration > 0 ? map.duration : NATIVE;
      const norm = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
      const f2 = (x) => (+x).toFixed(2), q = (w) => `\u201c${w}\u201d`;
      /** A line index from a number or a beat role. */
      const index = (k) => {
        if (typeof k === 'string') { const i = lines.findIndex((l) => l.role === k); if (i < 0) throw new Error(`trailerkit: no voice line with role "${k}"`); return i; }
        if (!Number.isInteger(k) || !lines[k]) throw new Error(`trailerkit: no voice line ${k} (the map has ${lines.length})`);
        return k;
      };
      const speaking = (t) => lines.findIndex((l) => t >= l.at - 0.05 && t <= l.end + 0.05);
      const pause = (k) => { const i = index(k), at = lines[i].end, end = lines[i + 1]?.at ?? total; return { at, end, mid: (at + end) / 2 }; };
      const vo = {
        map, lines, words,
        /** Line k, or the first line of a beat role ('hook', 'reveal', ...). */
        line: (k) => lines[index(k)],
        /** The nth word matching `text` (case and punctuation ignored), optionally in line k: `{ w, at, end, line }`. */
        word(text, { line, nth = 0 } = {}) {
          const want = norm(text), li = line == null ? null : index(line);
          const hit = words.filter((w) => norm(w.w) === want && (li == null || w.line === li))[nth];
          if (!hit) throw new Error(`trailerkit: no word "${text}"${li == null ? '' : ` in voice line ${li}`}${nth ? ` (occurrence ${nth})` : ''} in the voice map`);
          return { w: hit.w, at: hit.at, end: hit.end, line: hit.line };
        },
        /** The silence after line k, `{ at, end, mid }`: cut here. */
        pause,
        /** The line being spoken at t, or -1. */
        speaking,
        /**
         * Subtitles on the hud. mode 'words' marks each word as it is spoken (the current one in
         * --tk-vo-accent); 'line' shows the whole line. Only lines between `from` and `to` are shown.
         */
        captions({ mode = 'words', from = 0, to = Infinity, position = 'bottom', className = '' } = {}) {
          if (mode !== 'words' && mode !== 'line') throw new Error(`trailerkit: unknown captions mode "${mode}" (use words, line)`);
          CAP.drawn = true; // render --captions doesn't add a second set
          if (!lines.length || CAP.off) return vo;
          const box = el('div', `tk-vo tk-vo-${position === 'top' ? 'top' : 'bottom'} tk-vo-${mode} ${className}`.trim(), hud);
          const rows = lines.map((l) => {
            const row = el('div', 'tk-vo-line', box), toks = String(l.text ?? '').trim().split(/\s+/);
            // show the script's own words (with punctuation) when they line up with the timed words
            const spans = l.words.map((w, j) => { const s = el('span', 'w', row); s.textContent = toks.length === l.words.length ? toks[j] : w.w; if (j < l.words.length - 1) row.appendChild(document.createTextNode(' ')); return s; });
            if (!l.words.length) row.textContent = l.text ?? '';
            return { row, spans, cls: spans.map(() => 'w') };
          });
          // line k shows from just before its first word until a little after its last, or the next line
          const win = lines.map((l, i) => { const a = Math.max(from, l.at - 0.15), b = Math.min(to, l.end + 0.35, lines[i + 1] ? lines[i + 1].at - 0.15 : Infinity); return [a, b]; });
          const shownWin = win.filter(([a, b]) => b > a); if (shownWin.length) CAPR.push([Math.min(...shownWin.map((w) => w[0])), Math.max(...shownWin.map((w) => w[1]))]);
          let shown = -1;
          onFrame((t) => {
            const k = win.findIndex(([a, b]) => t >= a && t < b);
            if (k !== shown) { if (shown >= 0) rows[shown].row.style.display = 'none'; if (k >= 0) rows[k].row.style.display = 'block'; shown = k; }
            if (k < 0) { box.style.opacity = '0'; return; }
            // fade out only into silence: a line followed straight away by the next is just replaced
            const [a, b] = win[k], joined = win[k + 1] && win[k + 1][0] - b < 0.01;
            const fin = Math.min(1, (t - a) / 0.2), fout = joined ? 1 : Math.min(1, (b - t) / 0.12);
            const p = 1 - Math.pow(1 - Math.max(0, Math.min(fin, fout)), 3); // ease out
            box.style.opacity = p.toFixed(3);
            box.style.transform = `translate(-50%,${((1 - Math.min(1, fin)) * (position === 'top' ? -1 : 1) * 16).toFixed(2)}px)`;
            if (mode !== 'words') return;
            const r = rows[k];
            lines[k].words.forEach((w, j) => {
              const c = t >= w.at && t < w.end ? 'w now' : t >= w.at ? 'w on' : 'w';
              if (r.cls[j] !== c) { r.spans[j].className = c; r.cls[j] = c; }
            });
          });
          return vo;
        },
        /** Timing problems between the voice and the video, as plain sentences: `{ notes }`. */
        report() {
          const notes = [], n = lines.length;
          const near = (t) => { // the pause nearest to t, as a hint
            let best = null, d = Infinity;
            for (let i = 0; i < n; i++) { const p = pause(i), x = t < p.at ? p.at - t : t > p.end ? t - p.end : 0; if (p.end > p.at && x < d) { d = x; best = i; } }
            if (best == null) return '';
            const p = pause(best); return ` (vo.pause(${best}) is ${f2(p.at)}\u2013${f2(p.end)} s)`;
          };
          for (const c of n ? hardCuts() : []) {
            const w = words.find((x) => c > x.at + 0.02 && c < x.end - 0.02);
            if (w) notes.push(`cut at ${f2(c)} s lands inside ${q(w.w)} (line ${w.line}); move it to a pause${near(c)}`);
          }
          for (let i = 0; i + 1 < n; i++) {
            if (lines[i].end > lines[i + 1].at + 0.01) notes.push(`line ${i} (ends ${f2(lines[i].end)} s) runs into line ${i + 1} (starts ${f2(lines[i + 1].at)} s); shorten line ${i} or start line ${i + 1} later`);
          }
          const drop = score?.drop;
          if (drop != null) { const i = lines.findIndex((l) => drop >= l.at && drop <= l.end); if (i >= 0) notes.push(`the drop at ${f2(drop)} s lands while line ${i} is spoken; put it in a pause${near(drop)}`); }
          const cap = VO_RATE[STYLE] ?? ST.voRate ?? VO_RATE[ST.base];
          if (cap) lines.forEach((l, i) => {
            const len = l.end - l.at, wps = len > 0 ? l.words.length / len : 0;
            // judged as printed (one decimal), so a note never reads "4.3 words/s (at most 4.3)"
            if (l.words.length >= 6 && +wps.toFixed(1) > cap) notes.push(`line ${i} is spoken at ${wps.toFixed(1)} words/s (${STYLE}: at most ${cap}); cut words or slow the voice`);
          });
          return { notes };
        },
      };
      if (!lines.length) return vo; // nothing to play, mix or check
      CAP.map = map;
      VOICE = { src: map.src, gain, duck, speaking };
      api.voice = { src: map.src, gain, duck };
      api.voiceMap = map;
      api.voiceReport = () => vo.report();
      // preview: duck the music while a line is spoken, the generated score or the user's own track
      // (renders duck it in the mix)
      if (!RENDER) onFrame((t) => {
        const f = speaking(t) >= 0 ? duck : 1;
        if (musicGain && actx && f !== musicGain.f) { musicGain.g.gain.setTargetAtTime(musicGain.gain * f, actx.currentTime, 0.04); musicGain.f = f; }
        if (track && MUSIC.mode === 'track') track.volume = Math.min(1, 0.5 * MUSIC.gain * f);
      });
      return vo;
    }

    // ---------------- spoken captions ----------------
    // render --captions / --no-captions reach the page as ?captions=1 / ?captions=0 (an exported
    // HyperFrames project as window.__trailerkitCaptions)
    const capQ = Q.get('captions') ?? (global.__trailerkitCaptions == null ? null : String(global.__trailerkitCaptions));
    const CAP = { map: null, drawn: false, force: /^(1|true|on)$/i.test(capQ ?? ''), off: /^(0|false|off)$/i.test(capQ ?? '') };
    const CAPR = []; // the page-time ranges captions are drawn in, for the studio
    const CC_SIZE = { sm: 56, md: 64, lg: 80 }, CC_SIZE_V = { sm: 64, md: 80, lg: 96 };
    /**
     * Captions burned into the video from the voice map (reel.voice): the spoken line a few words at
     * a time on the hud, the current word lit. Chunks break at sentence ends, pauses and commas, at
     * most `maxWords` words on at most two rows (see captionChunks). Everything is read from the map
     * and the frame's time, so it scrubs and renders frame by frame. Defaults suit a phone: 64 px at
     * 1080p (80 px on a vertical video), inside the title-safe area; on a vertical video (H > W)
     * 'bottom' sits in the lower third, above the feed's own buttons. The type follows the style
     * (tk-style-*) and --tk-display; the lit word takes --tk-cc-accent (default --tk-accent).
     */
    function captions({ map = CAP.map, position = 'bottom', size = 'md', highlight = true, maxWords, from = 0, to = Infinity, accent, className = '' } = {}) {
      if (!map || !Array.isArray(map.lines)) throw new Error('trailerkit: captions() needs a voice map: call reel.voice(window.TRAILERKIT_VOICEMAP) first, or pass { map }');
      if (!['bottom', 'top', 'center'].includes(position)) throw new Error(`trailerkit: unknown captions position "${position}" (use bottom, top, center)`);
      CAP.drawn = true;
      const portrait = H > W, unit = Math.min(W, H) / 1080;
      const px = typeof size === 'number' ? size : (portrait ? CC_SIZE_V : CC_SIZE)[size] * unit;
      if (!(px > 0)) throw new Error(`trailerkit: unknown captions size "${size}" (use sm, md, lg or a size in px)`);
      const maxW = (portrait ? 0.86 : 0.8) * W;
      // characters per row, from the width and the style's type (hype is in capitals, wider)
      const rowChars = Math.min(42, Math.floor(maxW / (px * (STYLE === 'hype' ? 0.64 : 0.54))));
      const chunks = captionChunks(map.lines, { maxWords: maxWords ?? (portrait ? 5 : 7), rowChars })
        .map((c) => ({ ...c, in: Math.max(c.in, from), out: Math.min(c.out, to) })).filter((c) => c.out > c.in);
      const ctl = { el: null, chunks, at: (t) => chunks.findIndex((c) => t >= c.in && t < c.out) };
      if (CAP.off || !chunks.length) { api.captions = { chunks: 0, off: CAP.off }; return ctl; }
      const box = el('div', `tk-cc tk-cc-${position}${portrait ? ' tk-cc-portrait' : ''}${highlight ? ' tk-cc-hl' : ''} ${className}`.trim(), hud);
      ctl.el = box; CAPR.push([Math.min(...chunks.map((c) => c.in)), Math.max(...chunks.map((c) => c.out))]);
      const edge = (portrait ? (position === 'bottom' ? 0.24 : 0.14) : 0.09) * H;
      Object.assign(box.style, { fontSize: px.toFixed(1) + 'px', maxWidth: maxW.toFixed(0) + 'px' }, position === 'top' ? { top: edge + 'px' } : position === 'bottom' ? { bottom: edge + 'px' } : { top: '50%' });
      if (accent) box.style.setProperty('--tk-cc-accent', accent);
      const views = chunks.map((c) => {
        const chunk = el('div', 'tk-cc-chunk', box), spans = [];
        const rowsOf = c.br == null ? [c.words] : [c.words.slice(0, c.br), c.words.slice(c.br)];
        for (const ws of rowsOf) {
          const row = el('span', 'tk-cc-row', chunk);
          ws.forEach((w, j) => { const s = el('span', 'w', row); s.textContent = w.text; spans.push(s); if (j < ws.length - 1) row.appendChild(document.createTextNode(' ')); });
        }
        return { chunk, spans, cls: spans.map(() => 'w'), fit: false };
      });
      const y0 = position === 'center' ? '-50%' : '0px', dir = position === 'top' ? -1 : 1;
      let shown = -1;
      onFrame((t) => {
        const k = ctl.at(t);
        if (k !== shown) { if (shown >= 0) views[shown].chunk.style.display = 'none'; if (k >= 0) views[k].chunk.style.display = 'block'; shown = k; }
        if (k < 0) { box.style.opacity = '0'; return; }
        const c = chunks[k], v = views[k];
        if (!v.fit) {
          // a row wider than the safe area (a long word, a wide face) shrinks to fit; measured once
          const wide = Math.max(...[...v.chunk.children].map((r) => r.offsetWidth));
          if (wide > maxW) v.chunk.style.fontSize = ((px * maxW) / wide).toFixed(1) + 'px';
          v.fit = true;
        }
        // fade in after a silence, out into one; a chunk followed straight on is just replaced
        const prev = chunks[k - 1], cont = prev && prev.joined && prev.out >= c.in - 1e-6;
        const fin = cont ? 1 : Math.min(1, (t - c.in) / 0.18), fout = c.joined ? 1 : Math.min(1, (c.out - t) / 0.14);
        const p = 1 - Math.pow(1 - Math.max(0, Math.min(fin, fout)), 3);
        box.style.opacity = p.toFixed(3);
        box.style.transform = `translate(-50%,calc(${y0} + ${((1 - fin) * dir * 14 * unit).toFixed(2)}px))`;
        if (!highlight) return;
        c.words.forEach((w, j) => {
          const cl = t >= w.at && t < w.end ? 'w now' : t >= w.at ? 'w on' : 'w';
          if (v.cls[j] !== cl) { v.spans[j].className = cl; v.cls[j] = cl; }
        });
      });
      api.captions = { chunks: chunks.length, position, size: +px.toFixed(1), portrait };
      return ctl;
    }

    // ---------------- the product's real motion ----------------
    // A captured animation (reanimate's spec, `trailerkit motion` → window.TRAILERKIT_MOTION) as tweens
    // on the timeline: one row per element per property, placed at a time, so it scrubs and renders.
    // CSS transform functions a row can name as its property, and their GSAP names
    const TPROP = { translatex: 'x', translatey: 'y', translatez: 'z', x: 'x', y: 'y', z: 'z', xpercent: 'xPercent', ypercent: 'yPercent', rotate: 'rotation', rotatez: 'rotation',
      rotation: 'rotation', rotatex: 'rotationX', rotatey: 'rotationY', scale: 'scale', scalex: 'scaleX', scaley: 'scaleY', skewx: 'skewX', skewy: 'skewY' };
    const T0 = { x: 0, y: 0, z: 0, xPercent: 0, yPercent: 0, scaleX: 1, scaleY: 1, rotation: 0, rotationX: 0, rotationY: 0, skewX: 0, skewY: 0 };
    const angle = (v) => {
      const m = /^(-?[\d.]+(?:e-?\d+)?)\s*(deg|rad|turn|grad)?$/i.exec(String(v).trim());
      if (!m) throw new Error(`trailerkit: motion: "${v}" is not an angle`);
      return +m[1] * ({ rad: 180 / Math.PI, turn: 360, grad: 0.9 }[(m[2] || '').toLowerCase()] ?? 1);
    };
    const len = (k, v, out) => { const s = String(v).trim(); if (s.endsWith('%') && (k === 'x' || k === 'y')) out[k + 'Percent'] = parseFloat(s); else out[k] = parseFloat(s); };
    /** A CSS transform string as GSAP's parts (applied in GSAP's order: translate, rotate, skew, scale). */
    function transformParts(v) {
      const out = {}, s = String(v ?? 'none').trim();
      if (s === 'none' || s === '') return out;
      const re = /([a-z0-9]+)\(([^)]*)\)/gi; let m, any = false;
      while ((m = re.exec(s))) {
        any = true;
        const fn = m[1].toLowerCase(), a = m[2].split(/[\s,]+/).filter(Boolean);
        if (fn === 'translate' || fn === 'translate3d') { len('x', a[0], out); len('y', a[1] ?? 0, out); if (a[2] != null) out.z = parseFloat(a[2]); }
        else if (fn === 'translatex' || fn === 'translatey' || fn === 'translatez') len(fn.slice(-1), a[0], out);
        else if (fn === 'scale' || fn === 'scale3d') { out.scaleX = +a[0]; out.scaleY = +(a[1] ?? a[0]); }
        else if (fn === 'scalex') out.scaleX = +a[0]; else if (fn === 'scaley') out.scaleY = +a[0];
        else if (fn === 'rotate' || fn === 'rotatez') out.rotation = angle(a[0]);
        else if (fn === 'rotatex') out.rotationX = angle(a[0]); else if (fn === 'rotatey') out.rotationY = angle(a[0]);
        else if (fn === 'skew') { out.skewX = angle(a[0]); out.skewY = angle(a[1] ?? 0); }
        else if (fn === 'skewx') out.skewX = angle(a[0]); else if (fn === 'skewy') out.skewY = angle(a[0]);
        else if (fn === 'matrix' || fn === 'matrix3d') {
          const n = a.map(Number), [A, B, C, D, E, F] = fn === 'matrix' ? n : [n[0], n[1], n[4], n[5], n[12], n[13]], sx = Math.hypot(A, B);
          Object.assign(out, { x: E, y: F, scaleX: sx, scaleY: (A * D - B * C) / (sx || 1), rotation: (Math.atan2(B, A) * 180) / Math.PI, skewX: (Math.atan2(A * C + B * D, A * A + B * B) * 180) / Math.PI });
          if (fn === 'matrix3d') out.z = n[14];
        } else throw new Error(`trailerkit: motion: unknown transform function ${m[1]}()`);
      }
      if (!any) throw new Error(`trailerkit: motion: "${s}" is not a CSS transform`);
      return out;
    }
    /** GSAP vars for one value of a spec property. */
    function propVars(prop, v) {
      const p = String(prop).trim(), k = p.toLowerCase().replace(/-/g, ''), g = TPROP[k];
      if (k === 'transform') return transformParts(v);
      if (k === 'translate') {
        if (/\(/.test(String(v))) return transformParts(v);
        const [a, b = 0, c] = String(v).trim().split(/\s+/), o = {}; len('x', a, o); len('y', b, o); if (c != null) o.z = parseFloat(c); return o;
      }
      if (g === 'x' || g === 'y') { const o = {}; len(g, v, o); return o; }
      if (g === 'scale') { const [a, b = a] = String(v).trim().split(/\s+/); return { scaleX: +a, scaleY: +b }; }
      if (/^(rotation|skew)/.test(g || '')) return { [g]: angle(v) };
      if (g) return { [g]: parseFloat(v) };
      return { [p.startsWith('--') ? p : p.replace(/-([a-z])/g, (_, c) => c.toUpperCase())]: v };
    }
    const rgba = (s) => {
      s = String(s).trim(); let m = /^#([0-9a-f]{3,8})$/i.exec(s);
      if (m) { let h = m[1]; if (h.length <= 4) h = [...h].map((c) => c + c).join(''); const n = (i) => parseInt(h.slice(i, i + 2), 16); return [n(0), n(2), n(4), h.length === 8 ? n(6) / 255 : 1]; }
      m = /^rgba?\(([^)]*)\)$/i.exec(s); if (m) { const v = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat); return [v[0], v[1], v[2], v[3] ?? 1]; }
      return null;
    };
    /** The value a fraction `k` of the way from a to b: numbers, lengths in one unit, and colours. */
    function between(a, b, k, what) {
      if (k >= 1) return b;
      if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * k;
      const na = /^(-?[\d.]+)([a-z%]*)$/i.exec(String(a).trim()), nb = /^(-?[\d.]+)([a-z%]*)$/i.exec(String(b).trim());
      if (na && nb && (na[2] === nb[2] || !+na[1] || !+nb[1])) return +na[1] + (+nb[1] - +na[1]) * k + (na[2] || nb[2]);
      const ca = rgba(a), cb = rgba(b);
      if (ca && cb) { const c = ca.map((x, i) => x + (cb[i] - x) * k); return `rgba(${c.slice(0, 3).map(Math.round).join(', ')}, ${+c[3].toFixed(3)})`; }
      throw new Error(`trailerkit: motion.hover: the cursor leaves while ${what} is still changing, and "${a}" to "${b}" can't be split; leave once it has finished, or pass leave rows`);
    }
    // element -> Map(prop -> time): each element shows the from-state of its earliest captured motion until it starts
    const held = new Map();
    function hold(e, vars, t) {
      let m = held.get(e); if (!m) held.set(e, (m = new Map()));
      const set = {};
      for (const [k, v] of Object.entries(vars)) if (!(m.get(k) <= t)) { m.set(k, t); set[k] = v; }
      if (Object.keys(set).length) gsap.set(e, set);
    }
    function targetsOf(sel, nth, o) {
      if (sel instanceof Element) return [sel];
      const s = typeof o.map === 'function' ? o.map(sel) ?? sel : o.map && o.map[sel] != null ? o.map[sel] : sel;
      if (s instanceof Element) return [s];
      const all = [...(o.root ? $(o.root) : document).querySelectorAll(s)], why = s !== sel ? ` (mapped from "${sel}")` : '';
      if (!all.length) throw new Error(`trailerkit: motion: no element matches "${s}"${why}; point the product's selectors at the page's with opts.map`);
      if (nth == null) return all;
      if (!all[nth]) throw new Error(`trailerkit: motion: "${s}"${why} has ${all.length} matches, so no match ${nth}`);
      return [all[nth]];
    }
    function rowsOf(spec) {
      const rows = Array.isArray(spec) ? spec : spec && Array.isArray(spec.rows) ? spec.rows : null;
      if (!rows) throw new Error('trailerkit: motion() needs rows [{ sel, prop, from, to, delay, dur, ease }], or { rows } such as window.TRAILERKIT_MOTION.<name>');
      return rows;
    }
    /** Schedule rows from `at`. Returns { end, placed }. */
    function place(rows, at, o = {}) {
      const speed = o.speed ?? 1;
      if (!(speed > 0)) throw new Error('trailerkit: motion: speed must be above 0');
      if (!Number.isFinite(+at)) throw new Error('trailerkit: motion: at must be a time in seconds');
      const placed = []; let end = +at;
      rows.forEach((r, i) => {
        const what = `motion row ${i}${r && r.prop ? ` (${r.sel ?? o.target} ${r.prop})` : ''}`;
        if (!r || r.prop == null || r.to === undefined) throw new Error(`trailerkit: ${what} needs prop and to`);
        const sel = r.sel ?? o.target;
        if (sel == null) throw new Error(`trailerkit: ${what} needs sel`);
        const sp = parseSpring(r.ease), raw = r.dur ?? (sp ? sp.duration : 0);
        const dur = +raw / speed, delay = +(r.delay ?? 0) / speed, stagger = +(r.stagger ?? 0) / speed, gap = +(r.repeatDelay ?? 0) / speed;
        if (!(dur >= 0) || !Number.isFinite(delay) || !(stagger >= 0) || !(gap >= 0)) throw new Error(`trailerkit: ${what}: dur, delay, stagger and repeatDelay are seconds`);
        const ease = sp ? sp.ease(+raw) : easeFn(r.ease), els = targetsOf(sel, r.nth, o), start = +at + delay;
        let repeat = r.repeat ?? 0;
        // a loop runs on the timeline until `until` (the end of the video), never on its own clock
        if (repeat === -1 || repeat === 'fill' || repeat === Infinity) repeat = Math.max(0, Math.ceil(((o.until ?? NATIVE) - start) / Math.max(1e-3, dur + gap)) - 1);
        if (!(repeat >= 0) || repeat % 1) throw new Error(`trailerkit: ${what}: repeat is a whole number, or -1 to loop to the end`);
        const toV = propVars(r.prop, r.to), fromV = r.from == null ? null : propVars(r.prop, r.from);
        if (fromV) for (const k of Object.keys({ ...fromV, ...toV })) if (k in T0) { fromV[k] ??= T0[k]; toV[k] ??= T0[k]; }
        const vars = { ...toV, duration: dur, ease, ...(stagger ? { stagger } : {}), ...(repeat ? { repeat, yoyo: !!r.yoyo, repeatDelay: gap } : {}) };
        if (fromV && (r.hold ?? o.hold) !== false) els.forEach((e, j) => hold(e, fromV, start + j * stagger));
        if (o.cut == null || repeat) {
          if (fromV) tl.fromTo(els, fromV, { ...vars, immediateRender: false }, start); else tl.to(els, vars, start);
        } else {
          // the hover ends at `cut` (the cursor leaves): a tween still running then stops where it got to,
          // so it never overlaps the way back (overlapping tweens on one property don't scrub)
          if (!fromV) throw new Error(`trailerkit: motion.hover: ${what} has no from, so the way back is unknown; give it a from, or pass leave rows`);
          els.forEach((e, j) => {
            const s = start + j * stagger, k = dur > 0 ? (o.cut - s) / dur : 1;
            if (k <= 0) throw new Error(`trailerkit: motion.hover: the cursor leaves before ${what} starts to change; leave later, or pass leave rows`);
            if (k >= 1) { tl.fromTo(e, fromV, { ...toV, duration: dur, ease, immediateRender: false }, s); return; }
            const v = ease(k), cur = {};
            for (const key of Object.keys(toV)) cur[key] = between(fromV[key], toV[key], v, r.prop);
            tl.fromTo(e, fromV, { ...cur, duration: o.cut - s, ease: (q) => (v ? ease(q * k) / v : 0), immediateRender: false }, s);
          });
        }
        end = Math.max(end, start + stagger * (els.length - 1) + dur * (repeat + 1) + gap * repeat);
        placed.push({ r, els, start, dur, delay, stagger, ease, fromV, toV });
      });
      return { end, placed };
    }
    /**
     * Place a captured animation on the timeline at `at`: rows { sel, prop, from, to, delay, dur,
     * ease } (seconds; ease a GSAP name, CSS keyword, cubic-bezier(), steps(), linear() or a spring)
     * from `trailerkit motion` or written by hand. opts: map (product selector -> page selector, or a
     * function), speed (2 = twice as fast), root, until (where loops stop), hold (false: no from-state
     * before it starts). Returns the time the last row ends.
     */
    function motion(spec, at = 0, o = {}) { return place(rowsOf(spec), at, o).end; }
    /**
     * The product's own hover transition on `target` at `at` (when the cursor arrives); rows without
     * sel apply to the target. opts.out: the cursor leaves, and the transition runs back the way CSS
     * runs it (from where it got to, the same ease, shortened if it hadn't finished); opts.leave: rows
     * for the way back instead. opts.cursor: glide the cursor onto the target first, arriving at `at`
     * (seconds, or { dur, dx, dy, ease }). Returns the time the last tween ends.
     */
    motion.hover = (target, at, spec, o = {}) => {
      if (o.cursor) { const c = typeof o.cursor === 'object' ? o.cursor : { dur: +o.cursor }; cursor.move(at - c.dur, c.dur, target, c); }
      if (o.out != null && !(o.out > at)) throw new Error('trailerkit: motion.hover: out must come after at');
      const { end, placed } = place(rowsOf(spec), at, { ...o, target, cut: o.out != null && !o.leave ? o.out : undefined });
      if (o.out == null) return end;
      if (o.leave) return Math.max(end, place(rowsOf(o.leave), o.out, { ...o, target }).end);
      let last = o.out;
      for (const p of placed) p.els.forEach((e, j) => {
        // CSS runs a transition back from where it got to, with the same ease, over the same share of its duration
        const s = p.start + j * p.stagger, k = p.dur > 0 ? Math.min(1, (o.out - s) / p.dur) : 1;
        const v = p.ease(k), back = Math.min(1, Math.max(0, v)), cur = {};
        for (const key of Object.keys(p.toV)) cur[key] = between(p.fromV[key], p.toV[key], v, p.r.prop);
        tl.fromTo(e, cur, { ...p.fromV, duration: p.dur * back, ease: p.ease, immediateRender: false }, o.out + p.delay);
        last = Math.max(last, o.out + p.delay + p.dur * back);
      });
      return last;
    };
    motion.ease = easeFn;
    motion.spring = spring;

    /**
     * The timeline's hard cuts: instant changes (a set, or a move shorter than a frame) to an element
     * covering a fifth of the frame or more: scene swaps, slams, blackouts, camera cuts. Motion blur
     * keeps each frame's shutter on one side of them, so a cut stays a cut.
     */
    function hardCuts() {
      const sr = stage.getBoundingClientRect(), area = (sr.width * sr.height) / 5, out = new Set();
      for (const c of tl.getChildren(true, true, false)) {
        if (c.duration() > 0.002 || !c.targets) continue;
        const big = c.targets().some((tg) => tg === CAM || (tg instanceof Element && (tg === world || (() => { const r = tg.getBoundingClientRect(); return r.width * r.height >= area; })())));
        if (big) out.add(+c.startTime().toFixed(4));
      }
      return [...out].filter((t) => t > 0 && t < NATIVE).sort((a, b) => a - b);
    }

    /**
     * How well the timeline sits on the music: the start of every tween, set and sound effect is
     * compared with the beat grid (and the hits). Returns counts and the moments that miss.
     */
    function syncReport(map = api.syncMap, { tol = 1 / 30 } = {}) {
      if (!map) return null;
      const beats = map.beats ?? [], hitT = ['low', 'mid', 'high'].flatMap((b) => (map.hits?.[b] ?? []).filter((h) => h.v >= 0.4).map((h) => h.t));
      // a tween that starts where another on the same element ends is a follow-through, not an accent
      const kids = tl.getChildren(true, true, false), ends = new Map();
      for (const c of kids) for (const tg of c.targets?.() ?? []) { const e = ends.get(tg) ?? []; e.push(c.startTime() + c.duration()); ends.set(tg, e); }
      const follow = (c) => c.duration() > 0 && (c.targets?.() ?? []).some((tg) => (ends.get(tg) ?? []).some((e) => Math.abs(e - c.startTime()) < 1e-3));
      const starts = [...new Set(kids.filter((c) => !follow(c)).map((c) => +c.startTime().toFixed(3)).filter((t) => t > 0.05 && t < NATIVE - 0.05))].sort((a, b) => a - b);
      const near = (arr, t) => arr.some((x) => Math.abs(x - t) <= tol);
      const onBeat = starts.filter((t) => near(beats, t)), onHit = starts.filter((t) => !near(beats, t) && near(hitT, t));
      const half = starts.filter((t) => !near(beats, t) && !near(hitT, t) && beats.some((b, i) => beats[i + 1] && Math.abs((b + beats[i + 1]) / 2 - t) <= tol));
      const off = starts.filter((t) => !onBeat.includes(t) && !onHit.includes(t) && !half.includes(t));
      return { events: starts.length, onBeat: onBeat.length, onHit: onHit.length, onHalfBeat: half.length, off: off.length, offAt: off.slice(0, 40) };
    }

    // ---------------- seek, contract, preview ----------------
    // seekPage(p): the page's own timeline at page time p. seek(T): the video at video time T, which
    // through an edit's clips is the page at warp(T).
    const seekPage = (t) => { tl.pause(); tl.time(t, false); if (gsap.ticker.tick) gsap.ticker.tick(); render(t); return seekClips(t); };
    // playback through an edit, and in the studio, runs on a video clock that seeks the page each
    // frame; without either, the timeline plays itself as it always has
    const CLOCKED = CLIPPED || STUDIO, CLOCK = { on: false, T: 0, wall: 0 };
    const nowT = () => (!CLOCKED ? tl.time() : CLOCK.on ? Math.min(DURATION, CLOCK.T + (performance.now() - CLOCK.wall) / 1000) : CLOCK.T);
    const seek = CLOCKED ? (T) => {
      if (!CLOCK.on) CLOCK.T = Math.min(DURATION, Math.max(0, T));
      const r = seekPage(CLIPPED ? warpT(T) : T);
      // footage: its frame too (a render waits for it); playing in the studio (api.studio.live) or the preview, it runs
      return FOOT ? Promise.all([r, FOOT.show(T, CLOCK.on || FOOT.live)]) : r;
    } : seekPage;
    // the page's hard cuts at each of their showings, and the cuts between clips
    function editCutsAll() {
      const set = new Set(editCuts(CLIPS, NATIVE).map((t) => +t.toFixed(4)));
      for (const p of hardCuts()) for (const s of showings(p)) set.add(+s.t.toFixed(4));
      return [...set].filter((t) => t > 0 && t < DURATION).sort((a, b) => a - b);
    }
    let musicBuf = null, sfxBuf = null;
    const api = {
      W, H, DURATION, tl, seek, ready: false, music: MUSIC, style: STYLE, shape: SHAPE, syncReport: (m, o) => syncReport(m, o), cuts: () => (CLIPPED ? editCutsAll() : hardCuts()),
      // the video clips, for export --hyperframes: each <video>'s id and src, and its place on the timeline
      clips: () => clips.map((c) => ({ id: c.v.id || null, src: c.v.getAttribute('src'), at: c.at, from: c.from, dur: c.dur, rate: c.rate })),
      // the beat grid the page was built on, so the renderer can fit it to the user's own track (--sync)
      score: score ? { bpm: score.bpm, drop: score.drop ?? null, sections: score.sections } : null,
      stems: {
        // an edit's mute drops a stem (null)
        music: score ? async () => (MUTE.music ? null : wavBase64((musicBuf ??= await buildAudio('music')))) : undefined,
        // no effects (sfx: false, or none scheduled): no stem, so the music isn't ducked under silence
        sfx: async () => (!MUTE.sfx && sfxOut().length ? wavBase64((sfxBuf ??= await buildAudio('sfx'))) : null),
      },
    };
    global.trailerkit = api;

    /**
     * HyperFrames seeks the timeline registered on window.__timelines itself instead of calling
     * seek(t). Everything drawn outside GSAP (camera, onFrame, captions, react, video clips) follows
     * it two ways: the timeline's onUpdate (eventful seeks and playback), and HyperFrames' "hf-seek"
     * event, which it dispatches after the timeline has landed on the frame's time.
     */
    const inHyperFrames = () => !!(global.__timelines || global.__player || global.__hf || global.__HF_VIRTUAL_TIME__ || global.__playerReady != null || global.__renderReady != null);
    const HOSTED = !RENDER && inHyperFrames();
    function hostInHyperFrames() {
      hostedClips = true;
      tl.eventCallback('onUpdate', () => render(tl.time()));
      addEventListener('hf-seek', (e) => {
        const t = Math.min(NATIVE, Math.max(0, Number(e.detail?.time) || 0));
        // the event can come before the timeline has moved (a page's first discover pass)
        if (tl.paused() && Math.abs(tl.time() - t) > 1e-6) tl.time(t, false);
        render(tl.time());
        const waits = seekClips(tl.time());
        if (clips.length && e.detail?.waitUntil) e.detail.waitUntil(waits);
      });
    }

    // ---------------- scenes: one block per storyboard beat ----------------
    const SCENES = [];
    /**
     * One storyboard beat's block. `id` is the beat's `id` in storyboard.json, `at` and `end` its
     * times (from the storyboard, the voice map or the beat map: never from where the previous block
     * stopped), so rewriting one scene moves nothing else. `build(s)` schedules the beat, with
     * s = { id, at, end, dur, mid }. Call it inside start(). The renderer reads the scenes
     * (`trailerkit beats`, `snap --beat id`, `render --beat id`).
     */
    function scene(id, at, end, build) {
      if (typeof id !== 'string' || !/^[A-Za-z0-9][\w.-]*$/.test(id)) throw new Error(`trailerkit: scene id "${id}" should be a short name of letters, digits, - or _ (the beat's id in storyboard.json)`);
      if (SCENES.some((s) => s.id === id)) throw new Error(`trailerkit: there are two scenes "${id}"`);
      if (!(Number.isFinite(at) && Number.isFinite(end) && end > at)) throw new Error(`trailerkit: scene "${id}" needs numbers at < end (got ${at}, ${end})`);
      const s = { id, at, end, dur: end - at, mid: (at + end) / 2 };
      SCENES.push({ id, at, end });
      if (build) {
        try { build(s); } catch (e) { if (e instanceof Error && !e.message.includes(`scene "${id}"`)) e.message = `scene "${id}": ${e.message}`; throw e; }
      }
      return s;
    }
    const nativeScenes = () => SCENES.map((s) => ({ ...s })).sort((a, b) => a.at - b.at);
    /**
     * The scenes in video time, through an edit's clips: each clip with a scene id runs from its start
     * to its end (clips of one scene back to back join); a scene used twice reports its first run.
     * [{ id, at, end, clip }], clip = the index of the run's first clip.
     */
    function editScenes() {
      const out = [], seen = new Set(), r6 = (x) => Math.round(x * 1e6) / 1e6; let run = null;
      LAYOUT.forEach((c, k) => {
        if (c.scene == null) { run = null; return; }
        if (run && run.id === c.scene) { run.end = r6(c.start + c.len); return; }
        run = null; if (seen.has(c.scene)) return;
        seen.add(c.scene); run = { id: c.scene, at: r6(c.start), end: r6(c.start + c.len), clip: k }; out.push(run);
      });
      return out;
    }
    api.scenes = () => (CLIPPED ? editScenes().map(({ id, at, end }) => ({ id, at, end })) : nativeScenes());

    // ---------------- editable text ----------------
    let TEXTS = null;
    /**
     * The stage's leaf elements with text, before build(), keyed as an edit's text keys: `#id` when the
     * id is unique, `[data-tk-text="name"]` when that is, else the element's path from the stage
     * (`.tk-world>div:nth-of-type(2)>h1:nth-of-type(1)`), stable across reloads of the same page.
     */
    function collectTexts() {
      const out = [], one = (sel) => { try { return stage.querySelectorAll(sel).length === 1; } catch (e) { return false; } };
      const path = (e) => {
        const seg = [];
        for (let n = e; n && n !== stage; n = n.parentElement) {
          if (n.parentElement === stage) { const top = n.classList.contains('tk-world') ? '.tk-world' : n.classList.contains('tk-hud') ? '.tk-hud' : null; if (top) { seg.unshift(top); break; } }
          let i = 1; for (let x = n.previousElementSibling; x; x = x.previousElementSibling) if (x.localName === n.localName) i++;
          seg.unshift(`${n.localName}:nth-of-type(${i})`);
          if (n.parentElement === stage) seg[0] = ':scope>' + seg[0];
        }
        return seg.join('>');
      };
      for (const e of stage.querySelectorAll('*')) {
        if (e.children.length || !(e.textContent || '').trim() || e.closest('svg, script, style, template, noscript')) continue;
        const id = e.id ? '#' + CSS.escape(e.id) : null, nm = e.getAttribute('data-tk-text');
        const dk = nm != null ? `[data-tk-text="${nm.replace(/["\\]/g, '\\$&')}"]` : null;
        out.push({ key: id && one(id) ? id : dk && one(dk) ? dk : path(e), el: e, original: e.textContent, text: e.textContent, tag: e.localName });
      }
      return out;
    }
    /** The scene whose range first animates each text (a tween on it, inside it or, failing that, on its nearest animated parent), or null. */
    function textScenes(list) {
      const direct = new Map(), sub = new Map(), upd = (m, e, t) => { if (!(m.get(e) <= t)) m.set(e, t); };
      for (const c of tl.getChildren(true, true, false)) {
        if (!c.targets) continue;
        let t = c.startTime(); for (let p = c.parent; p && p !== tl; p = p.parent) t = p.startTime() + t / (p.timeScale() || 1);
        for (const tg of c.targets()) {
          const e = tg instanceof Element ? tg : PROXY.get(tg); if (!e) continue;
          upd(direct, e, t); for (let a = e; a && a !== stage; a = a.parentElement) upd(sub, a, t);
        }
      }
      const sc = nativeScenes(), sceneAt = (t) => (t == null ? null : sc.find((s) => t >= s.at - 1e-6 && t < s.end - 1e-6)?.id ?? null);
      return list.map((x) => {
        let t = sub.get(x.el);
        if (t == null) for (let a = x.el.parentElement; a && a !== stage && a !== world && a !== hud; a = a.parentElement) if (direct.has(a)) { t = direct.get(a); break; }
        return sceneAt(t);
      });
    }

    /** Build the video: `build` schedules everything on the timeline. Call once, last. */
    function start(build) {
      document.fonts.ready.then(async () => {
        world.style.transform = 'none';
        // on a tall or square frame, a browser, window or terminal still laid out wider than the frame
        // (a page written for 16:9 only) is scaled to fit the safe area, so it is at least whole;
        // data-fit="none" keeps it as laid out (for a camera that pans across it)
        if (PORTRAIT || SQUARE) for (const f of $$(':scope > .tk-browser, :scope > .tk-window, :scope > .tk-terminal', world))
          if (f.dataset.fit !== 'none' && (f.offsetLeft < 0 || f.offsetLeft + f.offsetWidth > W)) fitFrame(f);
        // an edit's texts go in before build(), so split and typed text uses the new words
        const edits = EDIT ? Object.entries(EDIT.text) : [];
        if (STUDIO || edits.length) TEXTS = collectTexts();
        for (const [k, v] of edits) {
          const x = TEXTS.find((t) => t.key === k);
          if (x) { x.el.textContent = x.text = String(v); } else console.warn(`trailerkit: the edit changes text "${k}", which the page doesn't have (any more)`);
        }
        build();
        if (CAP.force && !CAP.drawn && CAP.map) captions();
        tl.to({}, { duration: 0.01 }, NATIVE - 0.01);
        await Promise.all(clips.map((c) => (c.v.readyState >= 2 ? 0 : new Promise((r) => { c.v.addEventListener('loadeddata', r, { once: true }); c.v.addEventListener('error', r, { once: true }); }))));
        for (const c of clips) { if (c.v.error) throw new Error('trailerkit: cannot load video ' + c.v.currentSrc); if (!(c.dur > 0)) c.dur = Math.max(0, (c.v.duration - c.from) / c.rate); }
        if (FOOT) await FOOT.ready();
        // A fresh timeline is already at 0, so seeking to 0 renders nothing, and sets and calls placed at 0
        // would be missing from frame 0. Step a hair forward so they take effect; seek(0) then comes back.
        tl.pause(); tl.time(Math.min(1e-3, NATIVE / 2), false);
        await seek(0); api.ready = true;
        // a HyperFrames composition: the finished timeline goes on the registry under the root's id
        const hosted = HOSTED || (!RENDER && inHyperFrames());
        if (hosted) hostInHyperFrames();
        window.__timelines = window.__timelines || {};
        window.__timelines[COMP_ID] = tl;
        if (RENDER || hosted) return;
        if (STUDIO) { gsap.ticker.add(studioFrame); return; } // the studio drives it: no bar, autoplay or keys
        preview();
        [sfxBuf, musicBuf] = await Promise.all([buildAudio('sfx'), score && MUSIC.mode === 'generate' ? buildAudio('music') : null]);
        autoplay();
      });
    }

    let actx = null, srcs = [], track = null, ui = null, musicGain = null, vtrack = null, vclip = -1;
    function audioStop() { for (const s of srcs) { try { s.stop(); } catch (e) {} } srcs = []; musicGain = null; if (track) track.pause(); if (vtrack) vtrack.pause(); }
    // the stems are in video time; the voice file and the voice map in page time
    function audioStart() {
      if (!actx || actx.state !== 'running') return; audioStop(); const at = Math.min(nowT(), DURATION - 0.01), pa = CLIPPED ? warpT(at) : at;
      for (const [buf, gain, music] of [[MUTE.sfx ? null : sfxBuf, 1, false], [MUSIC.mode === 'generate' && !MUTE.music ? musicBuf : null, MUSIC.gain, true]]) {
        if (!buf) continue; const s = actx.createBufferSource(), g = actx.createGain();
        // under a voiceover the music starts ducked if a line is being spoken
        const f = music && VOICE && VOICE.speaking(pa) >= 0 ? VOICE.duck : 1;
        s.buffer = buf; g.gain.value = gain * f; s.connect(g); g.connect(actx.destination); s.start(0, at); srcs.push(s);
        if (music) musicGain = { g, gain, f };
      }
      // preview only: the level is approximate; renders level-match the track properly
      if (MUSIC.mode === 'track' && MUSIC.src && !MUTE.music) { track ??= new Audio(MUSIC.src); track.volume = Math.min(1, 0.5 * MUSIC.gain); track.currentTime = MUSIC.start + at; track.play().catch(() => {}); }
      if (VOICE && VOICE.src && !MUTE.voice) {
        vtrack ??= new Audio(VOICE.src); vtrack.volume = Math.min(1, VOICE.gain); vtrack.currentTime = pa;
        if (CLIPPED) { vclip = clipAt(at); vtrack.playbackRate = LAYOUT[vclip].speed; }
        vtrack.play().catch(() => {});
      }
    }
    // the preview's voice through an edit: re-seeked at each clip boundary (or when it drifts), at the
    // clip's speed (renders cut the voice exactly; this only has to stay with the picture)
    function voiceFollow(T) {
      if (FOOT && vtrack && CLOCK.on && !MUTE.voice) {
        // the voice is silent under footage, and picks up where the next page clip starts
        const k = clipAt(T);
        if (isMediaClip(LAYOUT[k])) { if (!vtrack.paused) vtrack.pause(); vclip = k; return; }
        if (vtrack.paused) { vtrack.currentTime = warpT(T); vtrack.playbackRate = LAYOUT[k].speed; vclip = k; vtrack.play().catch(() => {}); return; }
      }
      if (!CLIPPED || !vtrack || vtrack.paused) return;
      const k = clipAt(T), p = warpT(T);
      if (k !== vclip || Math.abs(vtrack.currentTime - p) > 0.15) { vtrack.currentTime = p; vtrack.playbackRate = LAYOUT[k].speed; vclip = k; }
    }
    // clocked playback: the video at video time T
    const showV = (T, playing) => { const p = CLIPPED ? warpT(T) : T; tl.time(p, false); render(p); syncClips(p, playing, CLIPPED ? LAYOUT[clipAt(T)].speed : 1); if (FOOT) FOOT.show(T, playing).catch(() => {}); if (playing) voiceFollow(T); };
    const play = (from) => {
      if (CLOCKED) { let T = from ?? nowT(); if (T >= DURATION - 1e-3) T = 0; Object.assign(CLOCK, { T, wall: performance.now(), on: true }); showV(T, true); }
      else { if (from != null) tl.time(from); tl.play(); }
      audioStart(); if (ui) ui.btn.textContent = 'Pause';
    };
    const pause = () => { if (CLOCKED) Object.assign(CLOCK, { T: nowT(), on: false }); else tl.pause(); audioStop(); if (FOOT) { FOOT.pause(); FOOT.show(nowT(), false).catch(() => {}); } if (ui) ui.btn.textContent = 'Play'; };
    function preview() {
      const bar = el('div', 'tk-ui', document.body); const btn = el('button', '', bar); btn.textContent = 'Play';
      const rs = el('button', '', bar); rs.textContent = 'Restart';
      const scrub = el('input', '', bar); Object.assign(scrub, { type: 'range', min: 0, max: 1000, value: 0 }); const clock = el('span', '', bar);
      ui = { btn }; let scrubbing = false;
      // every display frame, after GSAP has moved the timeline (preview only: renders seek); through an
      // edit, the clock moves the video and the video loops at its end
      const frame = () => {
        if (!CLOCKED) { const t0 = tl.time(); render(t0); syncClips(t0, !tl.paused()); }
        else if (CLOCK.on) { if (nowT() >= DURATION - 1e-3) play(0); else showV(nowT(), true); }
        const t = nowT(); clock.textContent = t.toFixed(2) + 's'; if (!scrubbing) scrub.value = String((t / DURATION) * 1000);
      };
      frame(); gsap.ticker.add(frame);
      const toggle = () => { if (CLOCKED ? !CLOCK.on : tl.paused()) { if (!CLOCKED && tl.progress() >= 1) tl.progress(0); play(); } else pause(); };
      btn.onclick = toggle; rs.onclick = () => play(0);
      scrub.addEventListener('pointerdown', () => { scrubbing = true; pause(); }); addEventListener('pointerup', () => (scrubbing = false));
      scrub.addEventListener('input', () => { if (CLOCKED) { CLOCK.T = (scrub.value / 1000) * DURATION; showV(CLOCK.T, false); return; } tl.pause(); tl.time((scrub.value / 1000) * DURATION); });
      addEventListener('keydown', (e) => { if (e.code === 'Space') { e.preventDefault(); toggle(); } if (/^[rR]$/.test(e.key)) play(0); if (/^[hH]$/.test(e.key)) bar.classList.toggle('on'); });
      if (Q.has('debug')) bar.classList.add('on');
      if (!CLOCKED) tl.eventCallback('onComplete', () => play(0));
    }
    async function autoplay() {
      // start with sound if allowed; otherwise hold frame 0 and start on the first gesture
      actx = new AudioContext();
      try { await Promise.race([actx.resume(), new Promise((r) => setTimeout(r, 300))]); } catch (e) {}
      if (actx.state === 'running') play(0);
      else { const go = async () => { removeEventListener('pointerdown', go); removeEventListener('keydown', go); await actx.resume(); play(0); };
        addEventListener('pointerdown', go); addEventListener('keydown', go); }
    }

    // ---------------- studio mode (?studio=1) ----------------
    const studioFrame = () => { if (!CLOCK.on) return; const T = nowT(); if (T >= DURATION - 1e-3) { pause(); CLOCK.T = DURATION; showV(DURATION, false); } else showV(T, true); };
    async function studioPlay(from) {
      actx ??= new AudioContext();
      try { await Promise.race([actx.resume(), new Promise((r) => setTimeout(r, 300))]); } catch (e) {}
      // the stems are made on the first play (the studio UI can instead play stems itself)
      if (!sfxBuf && !MUTE.sfx) sfxBuf = await buildAudio('sfx');
      if (!musicBuf && !MUTE.music && score && MUSIC.mode === 'generate') musicBuf = await buildAudio('music');
      play(from);
    }
    const r6 = (x) => Math.round(x * 1e6) / 1e6, byAt = (a, b) => a.at - b.at;
    /** Page range [a, b) → the video ranges that show it: [{ at, end, k, lo }] (lo: the page time at `at`). */
    function mapRange(a, b) {
      const out = [];
      LAYOUT.forEach((c, k) => { if (isMediaClip(c)) return; const lo = Math.max(a, c.in), hi = Math.min(b, c.out); if (hi > lo + 1e-9) out.push({ at: c.start + (lo - c.in) / c.speed, end: c.start + (hi - c.in) / c.speed, k, lo }); });
      if (!out.length && !(b - a > 1e-9)) for (const s of showings(a)) out.push({ at: s.t, end: s.t, k: s.k, lo: a });
      return out;
    }
    // the score's sections as renderAudio plays them: snapped to bars (or beats) counted from the drop, full on the drop
    function playedScore() {
      const bpm = score.bpm, drop = score.drop != null && score.drop > 0 && score.drop < DURATION ? score.drop : null;
      let secs = [...(score.sections || [])].sort(byAt).map((s) => ({ at: s.at, mood: s.mood }));
      const snap = score.snap ?? (drop != null || secs.length > 3 ? 'bar' : false);
      if (snap) {
        const g = (snap === 'beat' ? 60 : 240) / bpm, o = drop ?? 0;
        for (const s of secs) s.at = s.at <= 0 ? 0 : Math.max(0, o + Math.round((s.at - o) / g) * g);
        secs = secs.filter((s, i) => i + 1 >= secs.length || secs[i + 1].at > s.at + 1e-6);
      }
      if (drop != null) { const near = secs.find((s) => Math.abs(s.at - drop) < 60 / bpm); if (near) near.at = drop; else secs.push({ at: drop, mood: 'drive' }); secs.sort(byAt); }
      const sections = secs.map((s, i) => ({ at: r6(s.at), end: r6(Math.min(DURATION, secs[i + 1]?.at ?? DURATION)), mood: s.mood })).filter((s) => s.end > s.at);
      return { bpm, key: score.key, scale: score.scale ?? 'major', genre: score.genre, drop: score.drop ?? null, sections };
    }
    /**
     * The timeline as the studio draws it, every time in video seconds: the scenes, clips, camera
     * moves, effects, sound effects, cuts, score, voice, captions, video clips and editable texts.
     * See studio/CONTRACT.md §2.
     */
    function tracks() {
      const sp = (k) => LAYOUT[k].speed;
      const vm = VOICE ? api.voiceMap : null;
      const voice = vm ? { src: VOICE.src, lines: vm.lines.flatMap((l, i) => mapRange(l.at, l.end).map((f) => {
        const c = LAYOUT[f.k], at = (x) => r6(c.start + (Math.min(x, c.out) - c.in) / c.speed);
        const words = (l.words || []).filter((w) => w.at >= c.in - 1e-9 && w.at < c.out - 1e-9).map((w) => ({ w: w.w, at: at(w.at), end: at(w.end) }));
        return { i, text: l.text ?? '', at: r6(f.at), end: r6(f.end), words };
      })).sort(byAt) } : null;
      const cr = CAPR.flatMap(([a, b]) => mapRange(a, b));
      const names = TEXTS ? textScenes(TEXTS) : [];
      return {
        duration: DURATION, W, H, shape: SHAPE, style: STYLE,
        scenes: CLIPPED ? editScenes() : nativeScenes().map((s) => ({ ...s, clip: null })),
        clips: LAYOUT.map((c) => ({ scene: c.scene ?? null, in: c.in, out: c.out, speed: c.speed, start: r6(c.start), len: r6(c.len), ...(isMediaClip(c) ? { media: c.media, fit: c.fit } : {}) })),
        camera: CAMLOG.flatMap((c) => showings(c.at).map((s) => ({ ...c, at: r6(s.t), dur: r6(c.dur / sp(s.k)) }))).sort(byAt),
        fx: FXLOG.flatMap((e) => showings(e.at).map((s) => ({ ...e, at: r6(s.t), dur: r6(e.dur / sp(s.k)) }))).sort(byAt),
        sfx: SFX.flatMap((e) => showings(e.at).map((s) => ({ at: r6(s.t), type: e.type, dur: e.dur ?? null }))).sort(byAt),
        cuts: api.cuts(),
        score: score ? playedScore() : null,
        voice,
        captions: cr.length ? { at: r6(Math.min(...cr.map((x) => x.at))), end: r6(Math.max(...cr.map((x) => x.end))) } : null,
        media: clips.flatMap((c) => mapRange(c.at, c.at + c.dur).map((f) => ({ id: c.v.id || null, src: c.v.getAttribute('src'), at: r6(f.at), dur: r6(f.end - f.at), from: r6(c.from + (f.lo - c.at) * c.rate), speed: sp(f.k) }))).sort(byAt),
        texts: (TEXTS || []).map((x, i) => ({ key: x.key, text: x.text, original: x.original, tag: x.tag, scene: names[i] })),
      };
    }
    /**
     * In the studio (?studio=1): `api.studio`, what the studio's timeline reads and drives.
     * tracks(): the timeline in video time; native: the page's own { duration, scenes }; warp(T) and
     * unwarp(p): video time ↔ page time; seekNative(p): the page's own timeline at page time p (the
     * next seek(T) is in video time again); play(from), pause(), playing(): in-page playback with its
     * own sound, honouring the edit's mutes.
     */
    if (STUDIO) api.studio = {
      version: 1, tracks,
      get native() { return { duration: NATIVE, scenes: nativeScenes() }; },
      warp: (T) => warpT(T), unwarp: (p) => editUnwarp(p, CLIPS, NATIVE),
      seekNative: (p) => { if (FOOT) FOOT.hide(); return seekPage(p); },
      play: (from) => studioPlay(from), pause: () => pause(), playing: () => CLOCK.on,
      // footage: live(true) while the studio's own clock plays (seek(T) then lets a media clip's video
      // run with its sound instead of seeking it every frame); showMedia(src, t, fit) shows a frame of a
      // file (a media clip's trim), until the next seek(T)
      live: (on) => { if (!FOOT) return false; FOOT.live = !!on; if (!on) FOOT.pause(); return FOOT.live; },
      showMedia: (src, t, fit = 'contain') => { FOOT ??= footage(); return FOOT.at(src, t, { fit }); },
    };

    return {
      W, H, DURATION: NATIVE, tl, stage, world, hud, rng, sfx, onFrame, rect, pt, start, scene, beat, bar, clip, style: STYLE,
      portrait: PORTRAIT, square: SQUARE, aspect: ASPECT, shape: SHAPE, safe: SAFE, pick, fit: fitFrame, fitZoom,
      camera, cursor, caption, title, kinetic, splitChars, blurTween,
      // for plugins (fx.js): record a scheduled effect for the studio's timeline; a no-op outside the studio
      __record: STUDIO ? record : () => {},
      type, text, blink, pop, appear, vanish, press, marker, stream, count, draw, terminal,
      wipe, flash, backdrop, react, voice, motion,
      captions,
    };
  }

  // =====================================================================
  // Audio: a generated score plus synthesized effects, rendered offline so
  // they are identical on every run. Both come from the same timeline.
  // =====================================================================
  /**
   * Check and normalise a score: bpm 60-180 (a fractional tempo keeps one decimal), key as a note name
   * (C, C#, Db ... B; also "A minor", "Am"), scale 'major' | 'minor', drop (seconds) and snap.
   */
  function normScore(sc) {
    const bpm = Math.round(+sc.bpm * 10) / 10;
    if (!(bpm >= 60 && bpm <= 180)) throw new Error(`trailerkit: score bpm must be 60-180 (got ${sc.bpm})`);
    let key = String(sc.key ?? 'F').trim().replace('\u266f', '#').replace('\u266d', 'b'), scale = sc.scale;
    const m = /^([A-Ga-g])([#b]?)\s*(m|min|minor|maj|major)?$/i.exec(key);
    if (!m) throw new Error(`trailerkit: unknown score key "${sc.key}" (use C, C#, Db ... B)`);
    key = m[1].toUpperCase() + m[2];
    if (m[3] && scale == null) scale = /^(m|min|minor)$/i.test(m[3]) && m[3] !== 'M' ? 'minor' : 'major';
    if (scale != null && scale !== 'major' && scale !== 'minor') throw new Error(`trailerkit: score scale must be "major" or "minor" (got "${scale}")`);
    if (sc.drop != null && !(+sc.drop >= 0)) throw new Error(`trailerkit: score drop must be a time in seconds (got ${sc.drop})`);
    const out = { ...sc, bpm, key }; if (scale != null) out.scale = scale; if (sc.drop != null) out.drop = +sc.drop;
    return out;
  }
  const KEYS = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
  // voicings relative to the tonic: r = chord root, iv = voicing, b = bass note
  const CHORDS = {
    I: { r: 0, iv: [0, 4, 7, 11, 14], b: -12 }, iii: { r: 4, iv: [0, 3, 7, 10, 15], b: -8 },
    vi: { r: -3, iv: [0, 3, 7, 10, 14], b: -15 }, ii: { r: 2, iv: [0, 3, 7, 10, 14], b: -10 }, IV: { r: -7, iv: [0, 7, 11, 16, 19], b: -19 }, V: { r: -5, iv: [0, 7, 12, 16, 19], b: -17 },
  };
  // the same functions in a minor key: I -> i, ii and IV -> iv, iii -> III, V -> VII, vi -> VI (so
  // I-vi-IV-V plays i-VI-iv-VII); bass and voicings stay in the natural minor scale
  const MINOR = {
    I: { r: 0, iv: [0, 3, 7, 10, 14], b: -12 }, iii: { r: 3, iv: [0, 4, 7, 11, 14], b: -9 },
    vi: { r: -4, iv: [0, 4, 7, 11, 14], b: -16 }, ii: { r: -7, iv: [0, 3, 7, 10, 14], b: -19 }, IV: { r: -7, iv: [0, 7, 10, 15, 19], b: -19 }, V: { r: -2, iv: [0, 7, 12, 16, 19], b: -14 },
  };
  /**
   * Score moods: tense (dark, two slow chords), lift (I-iii-vi-IV with plucks, kick and hats),
   * build (filtered arpeggio and an accelerating snare roll into a riser), drive (four-on-the-floor,
   * bassline, arpeggio and a pumping pad; a crash when it follows a build), air (soft pads and sparse
   * bell notes, no drums), resolve (bright tonic), none.
   */
  const MOODS = ['tense', 'lift', 'build', 'drive', 'air', 'resolve', 'none'];
  /**
   * Score genres, the band that plays the moods: pop (pad, plucks, four-on-the-floor; the original
   * sound), cinematic (felt piano, string swells, sub drone, low hits), lofi (swung boom-bap, Rhodes
   * ninths with tape wobble, vinyl crackle), trap (half-time snare, gliding 808s, hi-hat rolls, glassy
   * lead), garage (2-step shuffle, organ stabs, hopping sub, chopped vocals). Each style picks one.
   */
  const GENRES = ['pop', 'cinematic', 'lofi', 'trap', 'garage'];
  /**
   * Bands from score packs (docs/packs.md): defineBand(name, { band(kit), runup }) adds a genre with
   * its own instruments and arrangements. band(kit) is called once per render with the score's
   * context, buses and the built-in instruments, and returns { play(mood, t0, t1, len, prev),
   * impact(t, crashed), sweep?(t0, t1) }. runup is [highpass Hz, lowpass Hz, level] for the two bars
   * before a drop. Built-in genres can't be redefined.
   */
  const BANDS = {};
  function defineBand(name, def = {}) {
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(String(name))) throw new Error(`trailerkit: a band name is 2-32 lowercase letters, digits and dashes (got "${name}")`);
    if (GENRES.includes(name)) throw new Error(`trailerkit: "${name}" is a built-in genre and can't be redefined`);
    if (typeof def.band !== 'function') throw new Error(`trailerkit: band "${name}" needs band(kit), which returns { play, impact }`);
    const ru = def.runup;
    if (ru != null && !(Array.isArray(ru) && ru.length === 3 && ru.every((v) => typeof v === 'number' && v > 0))) throw new Error(`trailerkit: band "${name}" runup must be [highpass Hz, lowpass Hz, level]`);
    BANDS[name] = { band: def.band, runup: ru ?? null };
    return name;
  }
  const isGenre = (g) => GENRES.includes(g) || Object.prototype.hasOwnProperty.call(BANDS, g);

  async function renderAudio({ stem, DURATION, SFX, score, fx = 1 }) {
    const SR = 44100, ctx = new OfflineAudioContext(2, Math.ceil(SR * DURATION), SR), r = rng(42);
    const noise = ctx.createBuffer(1, SR * 2, SR); { const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = r() * 2 - 1; }
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -16; comp.ratio.value = 3;
    // after the bus compressor, which lets go in a drop's half-beat gap and so lets the first hit
    // through at full gain: a DC blocker, a fast limiter, and a soft ceiling under 0 dBFS, so no
    // stem clips (quiet passages pass unchanged; only peaks above the knee are rounded off)
    const dc = ctx.createBiquadFilter(); dc.type = 'highpass'; dc.frequency.value = 16; dc.Q.value = 0.707;
    const lim = ctx.createDynamicsCompressor(); lim.threshold.value = -3; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.12;
    const ceil = ctx.createWaveShaper(); { const n = 4097, c = new Float32Array(n), K = 0.72, TOP = 0.94;
      for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1, a = Math.abs(x); c[i] = Math.sign(x) * (a <= K ? a : K + (TOP - K) * Math.tanh((a - K) / (TOP - K))); }
      ceil.curve = c; ceil.oversample = '4x'; }
    // the limiter adds Web Audio's automatic makeup gain (about 1.7 dB at these settings): taken back
    const trim = ctx.createGain(); trim.gain.value = Math.pow(10, -(3 - 3 / 20) * 0.6 / 20);
    comp.connect(dc); dc.connect(lim); lim.connect(trim); trim.connect(ceil); ceil.connect(ctx.destination);
    const master = ctx.createGain(); master.gain.value = 1.6; master.connect(comp);
    master.gain.setValueAtTime(1.6, Math.max(0, DURATION - 1.4)); master.gain.linearRampToValueAtTime(0, DURATION);
    const ir = ctx.createBuffer(2, SR * 2.4, SR); for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = (r() * 2 - 1) * Math.pow(1 - i / d.length, 3); }
    // a drop cuts the score for half a beat before it: score buses and the reverb run through `gate`
    // (when there is no drop the graph is exactly as before)
    const DROP = stem !== 'sfx' && score && score.drop != null && score.drop > 0 && score.drop < DURATION ? score.drop : null;
    let gate = master, RUNUP = null;
    if (DROP != null) {
      // the run-up: for two bars before the drop the low end is cut (kicks and bass lose their weight),
      // the top closes in the genre's way and the level dips; then half a beat of silence, and on the
      // drop everything is back at full. Each genre sets how far its filters move.
      const g0 = Math.max(0, DROP - 30 / score.bpm), r0 = Math.max(0, DROP - 480 / score.bpm);
      const shape = { pop: [600, 9000, 0.4], cinematic: [320, 2600, 0.4], lofi: [380, 650, 0.3], trap: [520, 12000, 0.4], garage: [560, 3200, 0.32] }[score.genre || 'pop'] || BANDS[score.genre]?.runup || [500, 8000, 0.4];
      const r1 = Math.min(g0, r0 + 60 / score.bpm); // the run-up settles within a beat
      const hp = ctx.createBiquadFilter(), lp = ctx.createBiquadFilter(); hp.type = 'highpass'; lp.type = 'lowpass'; hp.Q.value = 0.9; lp.Q.value = 1.6;
      gate = ctx.createGain(); gate.connect(hp); hp.connect(lp); lp.connect(master);
      hp.frequency.setValueAtTime(10, 0); hp.frequency.setValueAtTime(10, r0); hp.frequency.exponentialRampToValueAtTime(shape[0] * 0.45, r1); hp.frequency.exponentialRampToValueAtTime(shape[0], g0); hp.frequency.setValueAtTime(10, DROP);
      lp.frequency.setValueAtTime(20000, 0); lp.frequency.setValueAtTime(20000, r0); lp.frequency.exponentialRampToValueAtTime(shape[1] * 1.6, r1); lp.frequency.exponentialRampToValueAtTime(shape[1], g0); lp.frequency.setValueAtTime(20000, DROP);
      gate.gain.setValueAtTime(1, 0); gate.gain.setValueAtTime(1, r0); gate.gain.linearRampToValueAtTime(shape[2], r1); gate.gain.linearRampToValueAtTime(shape[2] * 1.25, Math.max(r1, g0 - 0.012)); gate.gain.linearRampToValueAtTime(0, g0);
      gate.gain.setValueAtTime(0, DROP - 0.003); gate.gain.linearRampToValueAtTime(1, DROP);
      RUNUP = [r0, g0];
    }
    const verb = ctx.createConvolver(); verb.buffer = ir; const vg = ctx.createGain(); vg.gain.value = 0.32; verb.connect(vg); vg.connect(gate);
    // score.mix (a score pack's preset, docs/packs.md): the balance of the score's drums, the rest of
    // the band and its reverb send, as multipliers. Without it every level is exactly as before.
    const MIX = stem !== 'sfx' && score && score.mix && typeof score.mix === 'object' ? score.mix : null;
    const mixOf = (k) => { const v = MIX ? +MIX[k] : NaN; return Number.isFinite(v) ? Math.min(2, Math.max(0, v)) : 1; };
    const bus = (g, wet, dest = gate, role = 'music') => { const n = ctx.createGain(); n.gain.value = MIX && dest === gate ? g * mixOf(role) : g; n.connect(dest);
      if (wet) { const w = ctx.createGain(); w.gain.value = MIX && dest === gate ? wet * mixOf('space') : wet; n.connect(w); w.connect(verb); } return n; };
    const musicBus = bus(1, 0.6), beatBus = bus(1, 0, gate, 'drums'), fxBus = bus(fx, 0.25, master);
    const env = (g, t, a, hold, rel, peak) => { g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + a); g.gain.setValueAtTime(peak, t + a + hold); g.gain.exponentialRampToValueAtTime(0.0001, t + a + hold + rel); };
    const noiseSrc = (t, dur) => { const s = ctx.createBufferSource(); s.buffer = noise; s.loop = true; s.start(t, r() * 1.5); s.stop(t + dur + 0.05); return s; };
    const N = (m) => 440 * Math.pow(2, (m - 69) / 12);

    if (stem !== 'sfx' && score) {
      let off = KEYS[score.key] ?? 5; if (off > 6) off -= 12; const tonic = 48 + off;
      const TABLE = score.scale === 'minor' ? MINOR : CHORDS;
      const chord = (name) => { const c = TABLE[name]; return { notes: c.iv.map((i) => tonic + c.r + i), bass: tonic + c.b }; };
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

      // ---- genres: each style plays its own band. 'pop' is the original sound (pad, plucks, kick)
      // and is rendered by the mood code further down; the others are built here from their own
      // instruments. Every genre plays every mood.
      const genre = score.genre || 'pop';
      if (!isGenre(genre)) throw new Error(`trailerkit: unknown score genre "${genre}" (use ${[...GENRES, ...Object.keys(BANDS)].join(', ')}; a pack's band loads with its script)`);
      const PACK = GENRES.includes(genre) ? null : BANDS[genre];
      const GEN = genre === 'pop' ? null : (() => {
        const sat = ctx.createWaveShaper(); { const n = 1024, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(x * 2.4) / Math.tanh(2.4); } sat.curve = c; }
        const satOut = ctx.createGain(); satOut.gain.value = 0.85; sat.connect(satOut); satOut.connect(beatBus);
        const keys = bus(0.9, 0.9), strBus = bus(1, 0.7), lead = bus(1, 0.5), orgBus = bus(1, 0.3), voxBus = bus(1, 0.45);
        // lofi keys: tremolo, a slow tape wobble on the pitch, and a dull top
        const epOut = bus(1, 0.35), epLp = ctx.createBiquadFilter(); epLp.type = 'lowpass'; epLp.frequency.value = 2600; epLp.connect(epOut);
        const epBus = ctx.createGain(); epBus.gain.value = 0.78; epBus.connect(epLp);
        const lfo = (rate, depth, param) => { const o = ctx.createOscillator(); o.frequency.value = rate; const g = ctx.createGain(); g.gain.value = depth; o.connect(g); g.connect(param); o.start(0); o.stop(DURATION + 1); return g; };
        let wow = null;
        if (genre === 'lofi') { lfo(4.2, 0.22, epBus.gain); wow = lfo(0.55, 9, ctx.createGain().gain); }

        // ---- instruments
        function piano(dest, t, m, g, len = 3) { // felt piano: a few decaying partials, the fundamental doubled and detuned
          for (const [mul, gg, d] of [[1, 1, 1], [2, 0.36, 0.55], [3, 0.14, 0.35], [4.02, 0.06, 0.22]]) for (const det of mul === 1 ? [-3, 3] : [0]) {
            const o = ctx.createOscillator(); o.frequency.value = N(m) * mul; o.detune.value = det; const a = ctx.createGain();
            a.gain.setValueAtTime(0, t); a.gain.linearRampToValueAtTime(g * gg * (mul === 1 ? 0.6 : 1), t + 0.004); a.gain.exponentialRampToValueAtTime(0.0001, t + len * d);
            o.connect(a); a.connect(dest); o.start(t); o.stop(t + len * d + 0.05);
          }
        }
        function strings(dest, t, dur, notes, g, att = 2, cut = 1500) {
          for (const m of notes) for (const det of [-10, 0, 10]) {
            const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = N(m); o.detune.value = det + (r() * 4 - 2);
            const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(cut * 0.5, t); f.frequency.linearRampToValueAtTime(cut, t + att);
            const a = ctx.createGain(); a.gain.setValueAtTime(0, t); a.gain.linearRampToValueAtTime(g, t + att); a.gain.setValueAtTime(g, t + Math.max(att, dur - 0.2)); a.gain.linearRampToValueAtTime(0, t + Math.max(att, dur - 0.2) + 1.6);
            o.connect(f); f.connect(a); a.connect(dest); o.start(t); o.stop(t + Math.max(att, dur) + 1.8);
          }
        }
        function ep(t, m, len, g) { // electric piano: FM tine with a bright attack that mellows
          const c = ctx.createOscillator(), mo = ctx.createOscillator(), mg = ctx.createGain(), a = ctx.createGain();
          c.frequency.value = N(m); mo.frequency.value = N(m); if (wow) wow.connect(c.detune);
          mg.gain.setValueAtTime(N(m) * 1.4, t); mg.gain.exponentialRampToValueAtTime(N(m) * 0.12, t + 0.45); mo.connect(mg); mg.connect(c.frequency);
          a.gain.setValueAtTime(0, t); a.gain.linearRampToValueAtTime(g, t + 0.006); a.gain.exponentialRampToValueAtTime(g * 0.35, t + 0.4); a.gain.exponentialRampToValueAtTime(0.0001, t + len + 0.35);
          c.connect(a); a.connect(epBus); c.start(t); mo.start(t); c.stop(t + len + 0.4); mo.stop(t + len + 0.4);
        }
        function organ(dest, t, notes, len, g) { // house organ stab: stacked sine harmonics, fast decay
          for (const m of notes) for (const [mul, gg] of [[1, 1], [2, 0.55], [3, 0.35], [4, 0.18], [6, 0.1]]) {
            const o = ctx.createOscillator(); o.frequency.value = N(m) * mul; const a = ctx.createGain();
            a.gain.setValueAtTime(0, t); a.gain.linearRampToValueAtTime(g * gg, t + 0.004); a.gain.exponentialRampToValueAtTime(g * gg * 0.35, t + len * 0.5); a.gain.exponentialRampToValueAtTime(0.0001, t + len);
            o.connect(a); a.connect(dest); o.start(t); o.stop(t + len + 0.02);
          }
        }
        const VOWELS = { oh: [450, 800], ah: [750, 1150], ee: [300, 2250] };
        function vox(t, m, len, g, v = 'oh') { // a chopped vocal: a buzz through two formant filters
          const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = N(m); const a = ctx.createGain();
          a.gain.setValueAtTime(0, t); a.gain.linearRampToValueAtTime(g, t + 0.012); a.gain.setValueAtTime(g, t + len * 0.6); a.gain.exponentialRampToValueAtTime(0.0001, t + len); o.connect(a);
          VOWELS[v].forEach((fq, i) => { const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = fq; f.Q.value = 7; const fg = ctx.createGain(); fg.gain.value = i ? 0.6 : 1; a.connect(f); f.connect(fg); fg.connect(voxBus); });
          o.start(t); o.stop(t + len + 0.02);
        }
        function glass(t, m, g, d = 0.8) { // dark glassy bell lead (FM)
          const c = ctx.createOscillator(), mo = ctx.createOscillator(), mg = ctx.createGain(), a = ctx.createGain();
          c.frequency.value = N(m); mo.frequency.value = N(m) * 3.5; mg.gain.setValueAtTime(N(m) * 2, t); mg.gain.exponentialRampToValueAtTime(1, t + d); mo.connect(mg); mg.connect(c.frequency);
          a.gain.setValueAtTime(0, t); a.gain.linearRampToValueAtTime(g, t + 0.003); a.gain.exponentialRampToValueAtTime(0.0001, t + d);
          c.connect(a); a.connect(lead); c.start(t); mo.start(t); c.stop(t + d + 0.02); mo.stop(t + d + 0.02);
        }
        function sub(t, dur, m, g, dest = musicBus) {
          const o = ctx.createOscillator(); o.frequency.value = N(m); const a = ctx.createGain(); env(a, t, 0.3, Math.max(0.1, dur - 0.5), 1, g); o.connect(a); a.connect(dest); o.start(t); o.stop(t + dur + 1.2);
        }
        function bass(t, m, len, g, type = 'triangle', cut = 500, dest = musicBus) {
          const o = ctx.createOscillator(); o.type = type; o.frequency.value = N(m); const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cut; const a = ctx.createGain();
          a.gain.setValueAtTime(0, t); a.gain.linearRampToValueAtTime(g, t + 0.015); a.gain.exponentialRampToValueAtTime(g * 0.5, t + len * 0.6); a.gain.exponentialRampToValueAtTime(0.0001, t + len);
          o.connect(f); f.connect(a); a.connect(dest); o.start(t); o.stop(t + len + 0.02);
        }
        function n808(t, m, len, g, glideTo) { // an 808: a pitch-punched sine, saturated, with an optional glide
          const o = ctx.createOscillator(); o.frequency.setValueAtTime(N(m) * 2.2, t); o.frequency.exponentialRampToValueAtTime(N(m), t + 0.035);
          if (glideTo != null) { o.frequency.setValueAtTime(N(m), t + len * 0.4); o.frequency.exponentialRampToValueAtTime(N(glideTo), t + len * 0.6); }
          const a = ctx.createGain(); a.gain.setValueAtTime(0, t); a.gain.linearRampToValueAtTime(g, t + 0.004); a.gain.setValueAtTime(g, t + len * 0.55); a.gain.exponentialRampToValueAtTime(0.0001, t + len);
          o.connect(a); a.connect(sat); o.start(t); o.stop(t + len + 0.02);
        }
        function kik(t, g, f0 = 150, f1 = 46, d = 0.3, dest = beatBus) {
          const o = ctx.createOscillator(); o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + 0.09);
          const a = ctx.createGain(); a.gain.setValueAtTime(g, t); a.gain.exponentialRampToValueAtTime(0.0001, t + d); o.connect(a); a.connect(dest); o.start(t); o.stop(t + d + 0.02);
        }
        function tick(t, g, fq = 3500, d = 0.012) { const s = noiseSrc(t, d + 0.01), f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = fq; const a = ctx.createGain(); a.gain.setValueAtTime(g, t); a.gain.exponentialRampToValueAtTime(0.0001, t + d); s.connect(f); f.connect(a); a.connect(beatBus); }
        function snr(t, g, { tone = 190, fq = 1800, d = 0.16, lp = 6000, body = 0.5 } = {}) {
          const s = noiseSrc(t, d + 0.02), f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = fq; f.Q.value = 0.7; const l = ctx.createBiquadFilter(); l.type = 'lowpass'; l.frequency.value = lp;
          const a = ctx.createGain(); a.gain.setValueAtTime(g, t); a.gain.exponentialRampToValueAtTime(0.0001, t + d); s.connect(f); f.connect(l); l.connect(a); a.connect(beatBus);
          const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(tone * 1.4, t); o.frequency.exponentialRampToValueAtTime(tone, t + 0.03);
          const b = ctx.createGain(); b.gain.setValueAtTime(g * body, t); b.gain.exponentialRampToValueAtTime(0.0001, t + 0.09); o.connect(b); b.connect(beatBus); o.start(t); o.stop(t + 0.1);
        }
        function hh(t, g, open = false, fq = 8000) { const d = open ? 0.26 : 0.045, s = noiseSrc(t, d + 0.02), f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = fq; const a = ctx.createGain(); a.gain.setValueAtTime(g, t); a.gain.exponentialRampToValueAtTime(0.0001, t + d); s.connect(f); f.connect(a); a.connect(beatBus); }
        function rim(t, g) { const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 1650; const a = ctx.createGain(); a.gain.setValueAtTime(g, t); a.gain.exponentialRampToValueAtTime(0.0001, t + 0.035); o.connect(a); a.connect(beatBus); o.start(t); o.stop(t + 0.05); tick(t, g * 0.6, 2000, 0.02); }
        function boom(t, g) { // a low cinematic hit
          kik(t, g, 80, 36, 1.6, musicBus); const s = noiseSrc(t, 0.6), f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 300;
          const a = ctx.createGain(); a.gain.setValueAtTime(g * 0.4, t); a.gain.exponentialRampToValueAtTime(0.0001, t + 0.6); s.connect(f); f.connect(a); a.connect(musicBus);
        }
        function crackle(t0, t1, g = 0.5) { // vinyl: a little hiss and sparse dust pops
          const n = Math.ceil((t1 - t0) * SR), b = ctx.createBuffer(1, n, SR), d = b.getChannelData(0);
          for (let i = 0; i < n; i++) d[i] = (r() * 2 - 1) * 0.01;
          for (let i = 0; i < n; i++) if (r() < 0.00022) { const amp = 0.25 + r() * 0.6; for (let k = 0; k < 40 && i + k < n; k++) d[i + k] += amp * (r() * 2 - 1) * Math.exp(-k / 5); }
          const s = ctx.createBufferSource(); s.buffer = b; const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 2500; f.Q.value = 0.5;
          const a = ctx.createGain(); a.gain.value = g; s.connect(f); f.connect(a); a.connect(musicBus); s.start(t0);
        }
        function roll(t0, t1, g0, g1, hit) { // eighths, then sixteenths, then thirty-seconds into t1
          for (let tt = t0; tt < t1 - 0.03;) { const left = t1 - tt, p = (tt - t0) / Math.max(0.01, t1 - t0); hit(tt, g0 + (g1 - g0) * p); tt += left > 4 * B ? B / 2 : left > B ? B / 4 : B / 8; }
        }
        if (genre === 'lofi') crackle(0, DURATION);
        const bar = 4 * B;

        // ---- a pack's band (defineBand): its own arrangement, built from these instruments or its own nodes
        if (PACK) {
          const kit = {
            ctx, SR, DURATION, B, bar, r, N, env, noise, noiseSrc, chord, tonic, score, drop: DROP, scale: score.scale === 'minor' ? 'minor' : 'major',
            buses: { music: musicBus, beat: beatBus, fx: fxBus, gate, verb, keys, strings: strBus, lead, organ: orgBus, vox: voxBus, sat },
            bus, lfo,
            pad, pluck, kick, hat, riser, pumpBus, padTo, bassNote, arpNote, clap, snare, bell, crash,
            piano, strings, ep, organ, vox, glass, sub, bass, n808, kik, tick, snr, hh, rim, boom, crackle, roll,
          };
          const b = PACK.band(kit);
          if (!b || typeof b.play !== 'function') throw new Error(`trailerkit: band "${genre}" must return { play(mood, t0, t1, len, prev), impact(t, crashed) }`);
          return { impact: (t, crashed) => (b.impact ? b.impact(t, crashed) : (kik(t, 0.4, 140, 48, 0.3), crash(t, 0.06))), sweep: b.sweep ? (t0, t1) => b.sweep(t0, t1) : null, [genre]: (...a) => b.play(...a) };
        }

        // ---- the bands
        return {
          // the hit on a score drop, in each band's own sound (the crash is skipped when the band
          // already crashes into a drive after a build)
          impact(t, crashed) {
            const lo = chord('I').bass;
            if (genre === 'cinematic') { boom(t, 0.4); sub(t, 4 * B, lo, 0.1); if (!crashed) crash(t, 0.05); }
            else if (genre === 'lofi') { kik(t, 0.42, 100, 48, 0.4); snr(t, 0.2, { tone: 180, fq: 1500, d: 0.24, lp: 4200, body: 0.6 }); bass(t, lo, 2 * B, 0.2); }
            else if (genre === 'trap') { kik(t, 0.42, 165, 50, 0.3); n808(t, lo, 2 * B, 0.34); if (!crashed) crash(t, 0.07); }
            else { kik(t, 0.4, 140, 48, 0.3); clap(t, 0.12); sub(t, 2 * B, lo, 0.14); vox(t + 0.01, chord('I').notes[2] + 12, B * 0.9, 0.3, 'ah'); if (!crashed) crash(t, 0.06); }
          },
          // keynote: felt piano over string swells and a sub drone; no drums, low hits at most
          cinematic(mood, t0, t1, len, prev) {
            if (mood === 'resolve') {
              const c = chord('I'); c.notes.forEach((m, j) => piano(keys, t0 + 0.05 + j * 0.08, m, 0.05, 5));
              piano(keys, t0 + 0.05, c.bass + 12, 0.06, 6); piano(keys, t0 + 1.3, c.notes[0] + 24, 0.03, 4);
              strings(strBus, t0, Math.max(1, len - 1.5), c.notes.slice(0, 4), 0.006, 1.2, 1800); sub(t0, Math.max(1, len - 1), c.bass, 0.08);
              if (prev === 'drive' || prev === 'build') boom(t0, 0.3);
              return;
            }
            const span = 2 * bar, prog = mood === 'tense' ? ['vi', 'IV'] : ['I', 'vi', 'IV', 'V'], n = Math.ceil(len / span);
            for (let k = 0; t0 + k * span < t1 - 0.05; k++) {
              const name = prog[k % prog.length], t = t0 + k * span, c = chord(name), dur = Math.min(span, t1 - t);
              strings(strBus, t, dur, c.notes.slice(0, 4), mood === 'air' ? 0.0045 : 0.006, 2.5, mood === 'build' ? 900 + (2400 * (k + 1)) / n : 1500);
              sub(t, dur, c.bass, 0.07);
              const tones = [c.bass + 12, ...c.notes], pat = [0, 2, 4, 3, 5, 3, 2, 4], step = mood === 'drive' || mood === 'build' ? B / 2 : B;
              for (let q = 0; t + q * step < t + dur - 0.25; q++) {
                if (mood === 'air' && q % 2 && r() < 0.4) continue;
                piano(keys, t + q * step + (r() - 0.5) * 0.02, tones[pat[q % 8]] + (q >= 8 ? 12 : 0), (q % 4 ? 0.024 : 0.034) * (0.85 + r() * 0.3), 3.2);
              }
              if (mood === 'tense') continue;
              if (mood !== 'air') boom(t, 0.26);
              if (mood === 'drive') for (let q = 0; t + (q * B) / 2 < t + dur - 0.1; q++) bassNote(strBus, t + (q * B) / 2, c.bass + 12, B * 0.4, 0.09);
            }
            if (mood === 'build') riser(t0, t1, 0.05);
          },
          // pitch: lo-fi hip-hop. Swung boom-bap, Rhodes ninth chords with a tape wobble, vinyl crackle
          lofi(mood, t0, t1, len) {
            const sw = 0.26, prog = mood === 'tense' ? ['vi', 'ii'] : ['ii', 'V', 'I', 'vi'];
            if (mood === 'resolve') {
              const c = chord('I'); c.notes.forEach((m, j) => ep(t0 + 0.02 + j * 0.035, m, Math.max(1.5, len - 1.6), 0.042));
              ep(t0, c.bass + 12, Math.max(1.5, len - 1.6), 0.06); bass(t0, c.bass, Math.min(3, len), 0.16);
              return;
            }
            for (let k = 0; t0 + k * bar < t1 - 0.05; k++) {
              const t = t0 + k * bar, c = chord(prog[k % prog.length]), end = Math.min(t + bar, t1), at = (beat) => t + beat * B;
              const hit = (beat, l, g) => { if (at(beat) < end - 0.05) c.notes.slice(0, 4).forEach((m, j) => ep(at(beat) + j * 0.018, m, l * B, g)); };
              hit(0, 1.6, 0.036);
              if (mood === 'tense' || mood === 'air') continue;
              hit(2.5 + sw / 2, 1.2, 0.028);
              bass(t, c.bass, 1.4 * B, 0.17); if (at(2.5) < end - 0.05) bass(at(2.5 + sw / 2), c.bass + (k % 2 ? 7 : 0), 1.2 * B, 0.13);
              const drums = mood === 'build' ? t >= t1 - 2 * bar : k >= 1;
              if (!drums) continue;
              for (let q = 0; q < 8; q++) { const tt = t + (q * B) / 2 + (q % 2 ? (sw * B) / 2 : 0); if (tt >= end - 0.03) break; hh(tt, q % 2 ? 0.016 : 0.028, false, 6500); }
              for (const [beat, g] of [[0, 0.36], [1.5 + sw / 2, 0.2], [2.5 + sw / 2, 0.28]]) if (at(beat) < end - 0.05) kik(at(beat), g, 100, 48, 0.3);
              for (const beat of [1, 3]) if (at(beat) < end - 0.05) snr(at(beat), 0.17, { tone: 180, fq: 1500, d: 0.2, lp: 4200, body: 0.6 });
              if (mood === 'drive') for (let q = 0; q < 16; q++) { const tt = t + (q * B) / 4; if (tt < end - 0.03) hh(tt, 0.008, false, 9000); }
            }
          },
          // hype: trap. Half-time snare, kicks doubled by gliding 808s, hi-hat rolls, a dark glassy lead
          trap(mood, t0, t1, len, prev) {
            const prog = ['vi', 'IV', 'I', 'V'];
            if (prev === 'build' && mood === 'drive') crash(t0, 0.07);
            if (mood === 'resolve') {
              const c = chord('vi'); if (prev === 'drive') kik(t0, 0.38, 160, 48, 0.3);
              n808(t0, c.bass, Math.min(3.5, len), 0.3); glass(t0 + 0.05, c.notes[0] + 12, 0.05, 2.4);
              padTo(musicBus, t0, Math.max(1, len - 1.5), 'vi', 800, 0.009, 0.3);
              return;
            }
            if (mood === 'build') {
              padTo(musicBus, t0, len, 'vi', 650, 0.008, Math.min(1, len / 3));
              const end = t1 - B / 2; // a half-beat of silence before the drop
              for (let tt = t0; tt < end - 0.02;) { const p = (tt - t0) / len; hh(tt, 0.014 + 0.02 * p); tt += p < 0.5 ? B / 2 : p < 0.8 ? B / 4 : B / 8; }
              roll(Math.max(t0, end - 4 * B), end, 0.04, 0.16, (tt, g) => snr(tt, g, { tone: 210, fq: 2300, d: 0.1, lp: 9000, body: 0.3 }));
              n808(t0, chord('vi').bass, 2 * B, 0.24); riser(t0, end, 0.06);
              return;
            }
            for (let k = 0; t0 + k * bar < t1 - 0.05; k++) {
              const t = t0 + k * bar, c = chord(prog[k % prog.length]), end = Math.min(t + bar, t1), at = (beat) => t + beat * B;
              padTo(musicBus, t, Math.min(bar, end - t) + 0.05, prog[k % prog.length], 900, 0.007, 0.2);
              if (mood === 'tense' || mood === 'air') { n808(t, c.bass, 2 * B, 0.22); continue; }
              const kicks = k % 2 ? [0, 0.75, 2.5] : [0, 1.5, 2.75];
              kicks.forEach((b, j) => {
                if (at(b) >= end - 0.05) return; const next = j + 1 < kicks.length ? kicks[j + 1] : 4;
                kik(at(b), 0.36, 165, 50, 0.2); tick(at(b), 0.05);
                n808(at(b), c.bass, (next - b) * B, 0.3, mood === 'drive' && k % 4 === 3 && j === kicks.length - 1 ? c.bass + 12 : null);
              });
              if (at(2) < end - 0.05) { snr(at(2), 0.2, { tone: 200, fq: 2200, d: 0.18, lp: 9000, body: 0.4 }); clap(at(2), 0.12); }
              for (let q = 0; q < 8; q++) {
                const tt = t + (q * B) / 2; if (tt >= end - 0.03) break;
                if (q >= 6 && k % 2) { const div = k % 4 === 3 ? 8 : 6; for (let z = 0; z < div / 2; z++) hh(tt + (z * B) / div, 0.02 + z * 0.003); }
                else hh(tt, q % 2 ? 0.018 : 0.03);
              }
              if (!(k % 2) && at(3.5) < end - 0.05) hh(at(3.5), 0.022, true);
              if (mood === 'drive') { const tones = c.notes.map((m) => m + 12); [0, null, 2, null, 1, 3, null, 2].forEach((p, q) => { if (p !== null && t + (q * B) / 2 < end - 0.05) glass(t + (q * B) / 2, tones[p], 0.032, 0.7); }); }
            }
          },
          // studio: UK garage. A shuffled 2-step beat, organ stabs, a hopping sub bass and chopped vocals
          garage(mood, t0, t1, len, prev) {
            const prog = ['vi', 'IV', 'I', 'iii'], sw = 0.3;
            if (prev === 'build' && mood === 'drive') crash(t0, 0.07);
            if (mood === 'resolve') {
              const c = chord('I'); if (prev === 'drive') kik(t0, 0.36, 140, 48, 0.3);
              organ(orgBus, t0, c.notes.slice(0, 4), 2.6, 0.02); vox(t0 + 0.02, c.notes[2] + 12, 1.6, 0.3, 'oh'); sub(t0, Math.min(3, len), c.bass, 0.12);
              return;
            }
            if (mood === 'build') { // organ eighths through an opening filter, a snare roll and a riser
              const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 3; f.frequency.setValueAtTime(400, t0); f.frequency.exponentialRampToValueAtTime(5000, t1); f.connect(orgBus);
              for (let q = 0; t0 + (q * B) / 2 < t1 - B / 2; q++) organ(f, t0 + (q * B) / 2, chord(prog[Math.floor(q / 8) % 4]).notes.slice(1, 4), B * 0.3, 0.02);
              roll(Math.max(t0, t1 - 4 * B), t1, 0.03, 0.12, (tt, g) => snr(tt, g, { tone: 220, fq: 2000, d: 0.09, lp: 8000, body: 0.3 }));
              riser(t0, t1, 0.05);
              return;
            }
            for (let k = 0; t0 + k * bar < t1 - 0.05; k++) {
              const t = t0 + k * bar, c = chord(prog[k % prog.length]), end = Math.min(t + bar, t1);
              const s16 = (q) => t + (q * B) / 4 + (q % 2 ? (sw * B) / 4 : 0), ok = (q) => s16(q) < end - 0.04;
              if (mood === 'tense' || mood === 'air') { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900; f.connect(orgBus); organ(f, t, c.notes.slice(1, 4), Math.min(bar, end - t), 0.02); sub(t, Math.min(bar, end - t), c.bass, 0.07); continue; }
              for (const q of [0, 10]) if (ok(q)) kik(s16(q), 0.38, 140, 48, 0.28);
              for (const q of [4, 12]) if (ok(q)) { snr(s16(q), 0.15, { tone: 230, fq: 2100, d: 0.13, lp: 9000, body: 0.35 }); clap(s16(q), 0.09); }
              for (const q of [7, 15]) if (ok(q)) rim(s16(q), 0.05);
              for (let q = 1; q < 16; q += 2) if (ok(q)) hh(s16(q), 0.022);
              for (const q of [2, 6, 10, 14]) if (ok(q)) hh(s16(q), 0.012, true);
              for (const [q, dm, l] of [[0, 0, 0.75], [3, 12, 0.5], [6, 0, 0.5], [10, 0, 0.75], [14, 7, 0.5]]) if (ok(q)) bass(s16(q), c.bass + dm, l * B, 0.26, 'sine', 900, sat);
              for (const q of [2, 7, 10, 13]) if (ok(q)) organ(orgBus, s16(q), c.notes.slice(1, 4), B * 0.35, 0.016);
              if (mood === 'drive') for (const [j, q] of [[0, 5], [1, 11]]) if (ok(q)) vox(s16(q), c.notes[(k + j) % 4] + 12, B * 0.45, 0.28, (k + j) % 2 ? 'ah' : 'oh');
            }
          },
        };
      })();

      let secs = [...score.sections].sort((a, b) => a.at - b.at).map((s) => ({ ...s }));
      // many short sections (a reference track's structure) change on bar lines, counted from the drop
      const snap = score.snap ?? (DROP != null || secs.length > 3 ? 'bar' : false);
      if (snap && snap !== 'bar' && snap !== 'beat') throw new Error(`trailerkit: score snap must be "bar", "beat" or false (got "${snap}")`);
      if (snap) {
        const g = (snap === 'beat' ? 60 : 240) / score.bpm, o = DROP ?? 0;
        for (const s of secs) s.at = s.at <= 0 ? 0 : Math.max(0, o + Math.round((s.at - o) / g) * g);
        secs = secs.filter((s, i) => i + 1 >= secs.length || secs[i + 1].at > s.at + 1e-6); // the later of two on one bar wins
      }
      if (DROP != null) { // the arrangement comes in at full on the drop
        const near = secs.find((s) => Math.abs(s.at - DROP) < 60 / score.bpm);
        if (near) near.at = DROP; else secs.push({ at: DROP, mood: 'drive' });
        secs.sort((a, b) => a.at - b.at);
        const di = secs.findIndex((s) => s.at === DROP), crashed = secs[di].mood === 'drive' && secs[di - 1]?.mood === 'build' && genre !== 'cinematic' && genre !== 'lofi';
        if (RUNUP && RUNUP[1] - RUNUP[0] > 0.3) { // the genre's own sweep into the gap
          if (genre === 'lofi') { const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.setValueAtTime(N(chord('I').bass + 24), RUNUP[0]); o.frequency.exponentialRampToValueAtTime(N(chord('I').bass), RUNUP[1]);
            const g = ctx.createGain(); g.gain.setValueAtTime(0, RUNUP[0]); g.gain.linearRampToValueAtTime(0.03, RUNUP[1] - 0.1); g.gain.linearRampToValueAtTime(0, RUNUP[1]); o.connect(g); g.connect(musicBus); o.start(RUNUP[0]); o.stop(RUNUP[1] + 0.05); }
          else if (GEN?.sweep) GEN.sweep(RUNUP[0], RUNUP[1]);
          else riser(RUNUP[0], RUNUP[1], genre === 'cinematic' ? 0.05 : 0.08);
        }
        if (GEN) GEN.impact(DROP, crashed);
        else { kick(DROP, 0.46); if (!crashed) crash(DROP, 0.09); const o = ctx.createOscillator(); o.frequency.value = N(chord('I').bass); const g = ctx.createGain(); env(g, DROP, 0.005, 0.05, 1.2, 0.22); o.connect(g); g.connect(musicBus); o.start(DROP); o.stop(DROP + 1.4); }
      }
      secs.forEach((s, i) => {
        if (!MOODS.includes(s.mood)) throw new Error(`trailerkit: unknown score mood "${s.mood}" (use ${MOODS.join(', ')})`);
        const t0 = s.at, t1 = i + 1 < secs.length ? secs[i + 1].at : DURATION, len = t1 - t0;
        if (len <= 0) return;
        if (GEN) { if (s.mood !== 'none') GEN[genre](s.mood, t0, t1, len, secs[i - 1]?.mood); return; }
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

  global.Trailerkit = { create, defineStyle, defineBand, bands: () => Object.keys(BANDS), rng, ease: easeFn, spring, MOODS, GENRES, STYLES: Object.keys(STYLES), version: '0.15.0' };
  global.Trailerkit.captionChunks = captionChunks;
})(window);
