/*!
 * trailerkit fx: motion-design blocks for the studio style. Load after trailerkit.js and install
 * on a reel:
 *   <link rel="stylesheet" href="fx.css">
 *   <script src="fx.js"></script>
 *   const fx = TrailerkitFX.install(reel);
 * Every block schedules on reel.tl, so it scrubs and renders frame by frame like the core blocks.
 * API reference: docs/components.md ("Studio effects").
 */
(function (global) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const $ = (s, r = document) => (typeof s === 'string' ? r.querySelector(s) : s);
  const el = (tag, cls, parent) => { const e = document.createElement(tag); if (cls) e.className = cls; if (parent) parent.appendChild(e); return e; };
  const svg = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; };
  const css = (name, fallback) => (getComputedStyle(document.querySelector('.tk-stage')).getPropertyValue(name).trim() || fallback);
  let uid = 0;

  function install(reel) {
    const { tl, hud, world, stage, rect, sfx, onFrame, W, H, rng } = reel;
    // tell the studio's timeline what was scheduled (page time): frame moves go with the camera
    // moves, the rest on the effects lane. Outside the studio (or an older runtime) it does nothing.
    const rec = typeof reel.__record === 'function' ? reel.__record : () => {};
    const cam = (kind, at, dur, extra) => rec('fx.' + kind, at, dur, { camera: true, ...extra });

    /**
     * Staircase wipe: bands with stepped edges cross the screen, one colour after another, like
     * blocks of pixels. Swap the scene underneath at the returned `mid`, when the screen is covered.
     * dir 1 moves right to left, -1 left to right. colors default to accent, white, then the second
     * brand colour (--tk-second).
     */
    function stairs(at, { dur = 0.9, steps = 7, dir = 1, colors, sound = true, mid } = {}) {
      colors ??= [css('--tk-accent', '#c6f36b'), '#ffffff', css('--tk-second', '#1d3fd6')];
      const sh = H / steps, sw = sh * 1.1, run = steps * sw, body = W + run + W * 0.6, span = body + run;
      const lag = dur * 0.12;
      // the last band covers the screen while its stepped left edge is past x = 0 and its right edge
      // past x = W; aim at the middle of that window (power2.inOut inverted)
      const xc = -run - (body - W - run) / 2, f = (W - xc) / (W + span);
      const p = f < 0.5 ? Math.sqrt(f / 2) : 1 - Math.sqrt((1 - f) / 2), cover = (colors.length - 1) * lag + p * dur;
      // mid: the moment the screen is covered (a bar line, a phrase); the transition starts before it
      if (mid != null) at = mid - cover;
      const pts = [];
      for (let k = 0; k < steps; k++) pts.push([k * sw, k * sh], [k * sw, (k + 1) * sh]);
      const right = pts.map(([x, y]) => [x + body, y]).reverse();
      const poly = [...pts, ...right].map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(',');
      colors.forEach((c, i) => {
        const b = el('div', 'tkfx-stairs', hud);
        Object.assign(b.style, { width: span + 'px', background: c, clipPath: `polygon(${poly})`, zIndex: 52 + i });
        const x0 = dir > 0 ? W : -span, x1 = dir > 0 ? -span : W;
        gsap.set(b, { x: x0, scaleX: dir > 0 ? 1 : -1 });
        tl.fromTo(b, { x: x0 }, { x: x1, duration: dur, ease: 'power2.inOut', immediateRender: false }, at + i * lag);
      });
      if (sound) sfx('whoosh', at - 0.05, { dur: dur + 0.2 });
      rec('stairs', at, (colors.length - 1) * lag + dur);
      return { at, mid: at + cover, end: at + (colors.length - 1) * lag + dur };
    }

    /**
     * Speedline burst: thin rays fly out from a point and fade, over a flash of colour. Use it to
     * open a scene or to land a word.
     */
    function burst(at, { x = W / 2, y = H / 2, rays = 56, color, bg, dur = 0.7, seed = 7, sound = true } = {}) {
      color ??= 'rgba(255,255,255,.9)';
      const box = el('div', 'tkfx-burst', hud);
      if (bg) box.style.background = bg;
      const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H }, box), r = rng(seed), R = Math.hypot(W, H);
      for (let i = 0; i < rays; i++) {
        const a = (i / rays) * Math.PI * 2 + r() * 0.08, w = 0.004 + r() * 0.012, r0 = R * (0.18 + r() * 0.2);
        const p = (ang, rad) => `${x + Math.cos(ang) * rad},${y + Math.sin(ang) * rad}`;
        svg('polygon', { points: `${p(a - w, R)} ${p(a + w, R)} ${p(a, r0)}`, fill: color }, s);
      }
      tl.set(box, { opacity: 0 }, 0);
      tl.fromTo(box, { opacity: 1 }, { opacity: 0, duration: dur * 0.6, ease: 'power2.in', immediateRender: false }, at + dur * 0.4);
      tl.fromTo(s, { scale: 0.7, transformOrigin: `${x}px ${y}px` }, { scale: 1.35, duration: dur, ease: 'expo.out', immediateRender: false }, at);
      if (sound) sfx('swell', at - 0.1, { dur: 0.5 });
      rec('burst', at, dur);
      return box;
    }

    /**
     * Halftone transition: a grid of dots grows from a point until it covers the screen, then
     * shrinks away from the same point to reveal the next scene. Swap the scene at the returned
     * `mid`, when the screen is covered.
     */
    function dots(at, { x = W / 2, y = H / 2, size = 54, color, dur = 1.1, sound = true, mid } = {}) {
      color ??= css('--tk-second', '#1d3fd6');
      if (mid != null) at = mid - dur / 2 - 0.01; // mid: the moment the dots cover the screen
      const box = el('div', 'tkfx-dots', hud), s = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H }, box), cs = [];
      const far = Math.hypot(Math.max(x, W - x), Math.max(y, H - y)), full = size * 0.75;
      for (let gy = size / 2; gy < H + size; gy += size) for (let gx = size / 2; gx < W + size; gx += size)
        cs.push([svg('circle', { cx: gx, cy: gy, r: 0, fill: color }, s), Math.hypot(gx - x, gy - y) / far]);
      // p runs 0 -> 1 (cover) -> 0 (reveal); a dot is full once p * 1.6 - d * 0.6 reaches 1
      const o = { p: 0 }, half = dur / 2;
      const paint = () => { for (const [c, d] of cs) { const k = Math.max(0, Math.min(1, o.p * 1.6 - d * 0.6)); c.setAttribute('r', (k * full).toFixed(1)); } };
      gsap.set(box, { opacity: 0 });
      tl.set(box, { opacity: 1 }, at);
      tl.fromTo(o, { p: 0 }, { p: 1, duration: half, ease: 'power2.out', immediateRender: false, onUpdate: paint }, at);
      tl.fromTo(o, { p: 1 }, { p: 0, duration: half, ease: 'power2.in', immediateRender: false, onUpdate: paint }, at + half + 0.02);
      tl.set(box, { opacity: 0 }, at + dur + 0.03);
      if (sound) { sfx('fly', at); sfx('fold', at + half); }
      rec('dots', at, dur);
      return { at, mid: at + half + 0.01, end: at + dur };
    }

    /**
     * Light ring: two glowing streaks orbit a window on a tilted ellipse, for `dur` seconds. By default
     * the ring passes behind the window, so it frames it and never crosses its text; behind: false
     * draws a flat ring in front instead (only over windows with nothing to read). The ring sits in
     * the window's parent, so the camera moves with it.
     */
    function orbit(target, at, dur, { color, turns = 1.2, tilt = -10, pad = 1.22, width = 7, behind = true, sound = true } = {}) {
      color ??= css('--tk-glow', '#8fe9ff');
      const t = $(target), host = t.parentNode, r = rect(t), h = host === world ? { x: 0, y: 0 } : rect(host), id = 'tkfxo' + uid++;
      const rx = (r.w / 2) * pad, ry = behind ? r.h * 0.66 : Math.max(70, r.h * 0.16);
      const box = el('div', 'tkfx-orbit');
      if (behind) host.insertBefore(box, t); else host.appendChild(box);
      Object.assign(box.style, { left: r.cx - h.x - rx - 40 + 'px', top: r.cy - h.y - ry - 40 + 'px', width: rx * 2 + 80 + 'px', height: ry * 2 + 80 + 'px', transform: `rotate(${tilt}deg)` });
      const s = svg('svg', { width: rx * 2 + 80, height: ry * 2 + 80 }, box), d = svg('defs', {}, s);
      const f = svg('filter', { id, x: '-20%', y: '-50%', width: '140%', height: '200%' }, d);
      svg('feGaussianBlur', { stdDeviation: width * 1.3, result: 'b' }, f);
      const m = svg('feMerge', {}, f); svg('feMergeNode', { in: 'b' }, m); svg('feMergeNode', { in: 'SourceGraphic' }, m);
      const L = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
      const rings = [0, 0.5].map((off, i) => {
        const e = svg('ellipse', { cx: rx + 40, cy: ry + 40, rx, ry, fill: 'none', stroke: i ? '#fff' : color, 'stroke-width': i ? width * 0.45 : width,
          'stroke-linecap': 'round', 'stroke-dasharray': `${L * 0.28} ${L * 0.72}`, filter: `url(#${id})` }, s);
        return [e, off];
      });
      const o = { p: 0 };
      tl.set(box, { opacity: 0 }, 0);
      tl.fromTo(box, { opacity: 0 }, { opacity: 1, duration: 0.25, immediateRender: false }, at);
      tl.fromTo(o, { p: 0 }, { p: 1, duration: dur, ease: 'none', immediateRender: false,
        onUpdate() { for (const [e, off] of rings) e.setAttribute('stroke-dashoffset', (-(o.p * turns + off) * L).toFixed(1)); } }, at);
      tl.to(box, { opacity: 0, duration: 0.3 }, at + dur - 0.3);
      if (sound) sfx('swell', at, { dur: Math.min(1.2, dur) });
      rec('orbit', at, dur, { target });
      return box;
    }

    /**
     * Perspective tilt: the element turns in 3D from one pose to another. A pose is
     * { rx, ry, rz, z, x, y, scale } in degrees and pixels. Hold a tilted pose by passing from = to.
     */
    function tilt(target, at, dur, from = {}, to = {}, { ease = 'expo.out', persp = 1800 } = {}) {
      const e = $(target), pose = (p) => ({ rotationX: p.rx ?? 0, rotationY: p.ry ?? 0, rotationZ: p.rz ?? 0, z: p.z ?? 0, x: p.x ?? 0, y: p.y ?? 0, scale: p.scale ?? 1, transformPerspective: persp });
      tl.fromTo(e, pose(from), { ...pose(to), duration: dur, ease, immediateRender: false }, at);
      rec('tilt', at, dur, { target });
    }

    /**
     * Extruded title: stacks offset copies of the text behind it so it reads as a solid 3D block,
     * lit from the top. Call once per element; animate it with tilt() or swing().
     */
    function extrude(target, { depth = 16, dx = 0.9, dy = 1.4, side, edge, glow } = {}) {
      const e = $(target); side ??= css('--tk-second', '#1d3fd6'); edge ??= 'rgba(0,0,0,.35)';
      const sh = []; for (let i = 1; i <= depth; i++) sh.push(`${(i * dx).toFixed(1)}px ${(i * dy).toFixed(1)}px 0 ${side}`);
      sh.push(`${(depth * dx + 2).toFixed(1)}px ${(depth * dy + 3).toFixed(1)}px 0 ${edge}`);
      if (glow) sh.push(`0 0 60px ${glow}`);
      e.style.textShadow = sh.join(',');
      e.classList.add('tkfx-extrude');
      return e;
    }
    /** The title swings in from a 3D angle and settles, with a slow push after. */
    function swing(target, at, { dur = 1.1, ry = -55, rx = 18, z = -600, sound = true } = {}) {
      const e = $(target);
      tl.set(e, { visibility: 'visible' }, at);
      // the perspective is in both ends, or GSAP would tween it to the element's current value
      tl.fromTo(e, { rotationY: ry, rotationX: rx, z, opacity: 0, transformPerspective: 1400 },
        { rotationY: 0, rotationX: 0, z: 0, opacity: 1, transformPerspective: 1400, duration: dur, ease: 'expo.out', immediateRender: false }, at);
      if (sound) sfx('whoosh', at - 0.2, { dur: 0.6 });
      rec('swing', at, dur, { target });
    }

    /**
     * Floating cubes: small 3D blocks in the brand colours drift and turn around a scene.
     * container: an element (positioned) to put them in. Returns the cubes' wrapper.
     */
    function cubes(container, { n = 9, seed = 3, colors, size = [50, 130], area } = {}) {
      colors ??= [css('--tk-accent', '#c6f36b'), css('--tk-second', '#1d3fd6'), '#ffffff'];
      const box = el('div', 'tkfx-cubes', $(container)), r = rng(seed), list = [];
      area ??= { x: 0, y: 0, w: W, h: H };
      for (let i = 0; i < n; i++) {
        const s = size[0] + r() * (size[1] - size[0]), c = el('div', 'tkfx-cube', box), col = colors[i % colors.length];
        c.style.width = c.style.height = s + 'px';
        // keep cubes near the edges so the middle stays clear for the title
        const side = i % 2 ? r() * 0.28 : 0.72 + r() * 0.28;
        const x = area.x + side * area.w, y = area.y + r() * area.h;
        for (const [k, tf] of [['f', `translateZ(${s / 2}px)`], ['b', `rotateY(180deg) translateZ(${s / 2}px)`], ['l', `rotateY(-90deg) translateZ(${s / 2}px)`],
          ['r', `rotateY(90deg) translateZ(${s / 2}px)`], ['t', `rotateX(90deg) translateZ(${s / 2}px)`], ['d', `rotateX(-90deg) translateZ(${s / 2}px)`]]) {
          const f = el('i', 'tkfx-face ' + k, c); f.style.transform = tf; f.style.background = col;
        }
        list.push({ c, x, y, s, a: r() * 360, b: r() * 360, sp: 8 + r() * 16, fl: 10 + r() * 22, ph: r() * 6 });
      }
      onFrame((t) => { for (const q of list) q.c.style.transform =
        `translate3d(${q.x - q.s / 2}px,${q.y - q.s / 2 + Math.sin(t * 0.8 + q.ph) * q.fl}px,0) rotateX(${q.a + t * q.sp}deg) rotateY(${q.b + t * q.sp * 0.7}deg)`; });
      return box;
    }

    /**
     * Character tiles: each character of the text sits in its own box and the boxes snap in one by
     * one, like a decoded string. The element's text is replaced by the tiles.
     */
    function tiles(target, at, { stagger = 0.06, sound = true } = {}) {
      const e = $(target), text = e.textContent; e.textContent = '';
      const ts = [...text].map((ch) => { const t = el('span', 'tkfx-tile', e); t.textContent = ch; return t; });
      tl.set(e, { visibility: 'visible' }, at);
      ts.forEach((t, i) => {
        tl.fromTo(t, { opacity: 0, scale: 0.4, y: 30 }, { opacity: 1, scale: 1, y: 0, duration: 0.28, ease: 'back.out(2.4)', immediateRender: false }, at + i * stagger);
        if (sound && i % 2 === 0) sfx('key', at + i * stagger, { k: i });
      });
      rec('tiles', at, ts.length ? (ts.length - 1) * stagger + 0.28 : 0, { target });
      return at + ts.length * stagger;
    }

    /**
     * Typed headline: types the text with a thick bar cursor that blinks before and after. The
     * element should hold an empty .txt span; the cursor is added after it.
     */
    function typeline(target, text, at, out, { cps = 16, lead = 0.6, sound = true } = {}) {
      const e = $(target), txt = $('.txt', e) || e, bar = el('i', 'tkfx-bar', e);
      txt.textContent = '';
      tl.set(e, { visibility: 'visible' }, Math.max(0, at - lead));
      const blinkUntil = (a, b) => { for (let t = a; t < b - 0.05; t += 0.5) { tl.set(bar, { opacity: 0 }, t + 0.25); tl.set(bar, { opacity: 1 }, Math.min(b, t + 0.5)); } };
      tl.set(bar, { opacity: 1 }, Math.max(0, at - lead));
      blinkUntil(Math.max(0, at - lead), at);
      const done = reel.type(txt, text, at, { cps, sound });
      blinkUntil(done, out);
      tl.set(e, { visibility: 'hidden' }, out);
      rec('typeline', Math.max(0, at - lead), out - Math.max(0, at - lead), { target });
      return done;
    }

    /** A pill label: a rounded chip that grows out from its centre, for a URL or a tagline. */
    function pill(target, at, { dur = 0.45, sound = true } = {}) {
      const e = $(target);
      tl.fromTo(e, { visibility: 'visible', clipPath: 'inset(0% 50% 0% 50% round 999px)', opacity: 1 },
        { clipPath: 'inset(0% 0% 0% 0% round 999px)', duration: dur, ease: 'expo.out', immediateRender: false }, at);
      if (sound) sfx('pop', at, { soft: true });
      rec('pill', at, dur, { target });
    }

    /** Halftone backdrop: a dotted gradient field in the second brand colour behind everything. */
    function halftone({ fade = 'radial', opacity = 1 } = {}) {
      const bg = el('div', 'tkfx-halftone ' + fade);
      stage.prepend(bg); bg.style.opacity = opacity;
      onFrame((t) => { bg.style.backgroundPosition = `${(t * 6) % 22}px ${(t * 3) % 22}px, 0 0`; });
      return bg;
    }


    /**
     * Lens: depth of field over the world. Everything outside the focus area is blurred, the way a
     * real lens keeps one plane sharp: a circle around a point (shape 'circle') or a band across the
     * frame (shape 'band', tilt-shift style, turned by `angle`). It sits between the world and the
     * hud, so captions stay sharp. Returns a controller; nothing is blurred until the first focus().
     *   const lens = fx.lens();
     *   lens.focus(at, dur, { on: '#field', r: 260, blur: 10 });  // follow an element (camera and tilt included)
     *   lens.focus(at, dur, { x: 960, y: 540, r: 2000, blur: 0 }); // open up again
     */
    function lens({ shape = 'circle', feather = 1.9, angle = 0 } = {}) {
      const box = el('div', 'tkfx-lens');
      if (hud.parentNode === stage) stage.insertBefore(box, hud); else stage.appendChild(box);
      const L = { blur: 0, x: W / 2, y: H / 2, r: Math.hypot(W, H), on: '' };
      const centre = (sel) => {
        const t = $(sel); if (!t) return null;
        const s = stage.getBoundingClientRect(), r = t.getBoundingClientRect(), k = W / s.width;
        return { x: (r.left + r.width / 2 - s.left) * k, y: (r.top + r.height / 2 - s.top) * k };
      };
      onFrame(() => {
        if (L.blur < 0.05) { box.style.visibility = 'hidden'; return; }
        const c = (L.on && centre(L.on)) || L, r = Math.max(1, L.r), f = r * feather;
        const mask = shape === 'band'
          ? `linear-gradient(${angle + 180}deg, #000 0, #000 ${c.y - f}px, transparent ${c.y - r}px, transparent ${c.y + r}px, #000 ${c.y + f}px, #000 100%)`
          : `radial-gradient(circle at ${c.x.toFixed(1)}px ${c.y.toFixed(1)}px, transparent 0, transparent ${r.toFixed(1)}px, #000 ${f.toFixed(1)}px)`;
        Object.assign(box.style, { visibility: 'visible', backdropFilter: `blur(${L.blur.toFixed(2)}px)`, webkitBackdropFilter: `blur(${L.blur.toFixed(2)}px)`, maskImage: mask, webkitMaskImage: mask });
      });
      return {
        /** Pull focus: tween the blur, radius and focus point over `dur` seconds from `at`. */
        focus(at, dur, { on, x, y, r, blur, ease = 'power2.inOut' } = {}) {
          if (on !== undefined) tl.set(L, { on: on || '' }, at);
          const to = {}; for (const [k, v] of Object.entries({ x, y, r, blur })) if (v != null) to[k] = v;
          tl.to(L, { ...to, duration: Math.max(0.001, dur), ease }, at);
          rec('lens', at, dur, { target: on || null });
        },
      };
    }

    // ---------------- screen effects ----------------
    // Glitch, whip, zoom, slices, shake, expose and invert act on the whole frame, like effects in an
    // editor. Each one is a pure function of the timeline's time: every frame, one stack composes
    // them into a single filter on the stage and one move of the world and hud together (the
    // backdrop stays put), so a scrub, a snap and a render all show the same frame.
    const POST = [], C = { x: W / 2, y: H / 2 };
    let pdefs = null, postOn = false, lastF = '', lastM = '';
    const hsh = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
    const filter = (attrs = {}) => {
      if (!pdefs) pdefs = svg('defs', {}, svg('svg', { class: 'tkfx-post', width: 0, height: 0 }, document.body));
      const id = 'tkfxp' + uid++;
      return svg('filter', { id, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', x: 0, y: 0, width: W, height: H, 'color-interpolation-filters': 'sRGB', ...attrs }, pdefs);
    };
    function post(item) {
      POST.push(item);
      if (!postOn) { postOn = true; hud.style.transformOrigin = '0 0'; onFrame(postFrame); }
    }
    function postFrame(t) {
      let s = 1, th = 0, dx = 0, dy = 0, px = C.x, py = C.y; const fs = [];
      for (const it of POST) {
        if (t < it.at || t >= it.end) continue;
        const o = it.frame(t, (t - it.at) / (it.end - it.at)); if (!o) continue;
        if (o.scale) { s *= o.scale; if (o.x != null) { px = o.x; py = o.y; } }
        th += o.rotate || 0; dx += o.dx || 0; dy += o.dy || 0;
        if (o.filter) fs.push(o.filter);
      }
      const f = fs.join(' ').trim();
      if (f !== lastF) { stage.style.filter = f; lastF = f; }
      // zoom by s about (px, py), turn by th about the centre, then shift by (dx, dy)
      const r = (th * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r), ax = (1 - s) * px - C.x, ay = (1 - s) * py - C.y;
      const tx = cs * ax - sn * ay + C.x + dx, ty = sn * ax + cs * ay + C.y + dy;
      const still = Math.abs(s - 1) < 1e-5 && Math.abs(th) < 1e-4 && Math.abs(tx) < 0.01 && Math.abs(ty) < 0.01;
      const m = still ? '' : `${tx.toFixed(2)}px ${ty.toFixed(2)}px|${th.toFixed(3)}deg|${s.toFixed(5)}`;
      if (m === lastM) return; lastM = m;
      const [T, R, S] = m ? m.split('|') : ['', '', ''];
      for (const e of [world, hud]) { e.style.translate = T; e.style.rotate = R; e.style.scale = S; }
    }
    // with `mid` (a bar line, a drop), centre the effect on it; returns { at, mid, end }
    const span = (at, dur, mid) => { if (mid != null) at = mid - dur / 2; return { at, mid: at + dur / 2 }; };
    const half = (p) => (p < 0.5 ? [0, p * 2] : [1, (p - 0.5) * 2]);   // [which half, progress in it]

    /**
     * Digital glitch: the frame tears into horizontal slices that jump sideways, the red and blue
     * channels split apart, and the picture jitters, flickering at `rate` per second and dying away
     * over `dur`. `slices: 0, jitter: 0` leaves a clean chromatic-aberration hit. Land it on a hit or
     * on a cut: `fx.glitch(D[4])`.
     */
    function glitch(at, { dur = 0.35, rgb = 16, slices = 120, jitter = 12, rate = 24, seed = 1, bands = 22, sound = false } = {}) {
      const f = filter(), n = svg('feTurbulence', { type: 'fractalNoise', baseFrequency: `0 ${(bands / H).toFixed(5)}`, numOctaves: 1, seed, result: 'n' }, f);
      const ct = svg('feComponentTransfer', { in: 'n', result: 'm' }, f);
      svg('feFuncR', { type: 'discrete', tableValues: '0.5 0.5 0 0.22 0.5 0.5 0.78 1 0.5 0.5' }, ct);
      svg('feFuncG', { type: 'linear', slope: 0, intercept: 0.5 }, ct);
      const dm = svg('feDisplacementMap', { in: 'SourceGraphic', in2: 'm', scale: 0, xChannelSelector: 'R', yChannelSelector: 'G', result: 'd' }, f);
      svg('feColorMatrix', { in: 'd', type: 'matrix', values: '1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0', result: 'r' }, f);
      const or = svg('feOffset', { in: 'r', dx: 0, result: 'r2' }, f);
      svg('feColorMatrix', { in: 'd', type: 'matrix', values: '0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0', result: 'g' }, f);
      svg('feColorMatrix', { in: 'd', type: 'matrix', values: '0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0', result: 'b' }, f);
      const ob = svg('feOffset', { in: 'b', dx: 0, result: 'b2' }, f);
      svg('feBlend', { in: 'r2', in2: 'g', mode: 'screen', result: 'rg' }, f);
      svg('feBlend', { in: 'rg', in2: 'b2', mode: 'screen' }, f);
      const url = `url(#${f.id})`;
      post({ at, end: at + dur, frame(t, p) {
        const k = Math.floor((t - at) * rate), e = (1 - p) ** 1.4, on = k === 0 || hsh(k * 3.1 + seed) > 0.28;
        if (!on || e < 0.02) return null;
        const sg = hsh(k * 7.7 + seed) > 0.5 ? 1 : -1;
        n.setAttribute('seed', String(seed * 97 + k));
        dm.setAttribute('scale', (slices * e * (0.6 + 0.8 * hsh(k + seed * 5))).toFixed(1));
        or.setAttribute('dx', (rgb * e * sg).toFixed(2)); ob.setAttribute('dx', (-rgb * e * sg).toFixed(2));
        return { filter: url, dx: jitter * e * (hsh(k * 2.3 + seed) * 2 - 1), dy: jitter * 0.3 * e * (hsh(k * 5.9 + seed) * 2 - 1) };
      } });
      if (sound) sfx('shutter', at);
      rec('glitch', at, dur);
      return { at, end: at + dur };
    }

    /**
     * Whip pan: the frame flies off in `dir` (left, right, up, down) under a streak of motion blur,
     * and the next scene flies in from the other side. Swap scenes at the returned `mid`; pass `mid`
     * to put that moment on a bar line. Renders with --motion-blur add real streaks.
     */
    function whip(at, { dur = 0.42, dir = 'left', dist, blur = 60, mid, sound = true } = {}) {
      ({ at, mid } = span(at, dur, mid)); const end = at + dur;
      const ax = dir === 'left' ? -1 : dir === 'right' ? 1 : 0, ay = dir === 'up' ? -1 : dir === 'down' ? 1 : 0;
      if (!ax && !ay) throw new Error(`trailerkit fx: whip dir "${dir}" (use left, right, up, down)`);
      dist ??= (ax ? W : H) * 0.95;
      const f = filter({ x: -W * 0.1, y: -H * 0.1, width: W * 1.2, height: H * 1.2 }), g = svg('feGaussianBlur', { stdDeviation: '0 0' }, f), url = `url(#${f.id})`;
      post({ at, end, frame(t, p) {
        const [h, u] = half(p), k = h ? -((1 - u) ** 3) : u ** 3, b = blur * (h ? (1 - u) ** 2 : u ** 2);
        g.setAttribute('stdDeviation', `${(b * Math.abs(ax)).toFixed(1)} ${(b * Math.abs(ay)).toFixed(1)}`);
        return { dx: ax * dist * k, dy: ay * dist * k, filter: b > 0.3 ? url : '' };
      } });
      if (sound) sfx('whoosh', at - 0.06, { dur: dur + 0.12 });
      cam('whip', at, dur);
      return { at, mid, end };
    }

    /**
     * Zoom through: the frame dives into (x, y) as it blurs and brightens, and the next scene lands
     * from a close zoom and settles. Swap scenes at `mid`.
     */
    function zoom(at, { dur = 0.5, x = W / 2, y = H / 2, depth = 3.2, blur = 14, expose = 0.5, mid, sound = true } = {}) {
      ({ at, mid } = span(at, dur, mid)); const end = at + dur;
      const f = filter(), g = svg('feGaussianBlur', { stdDeviation: 0 }, f), url = `url(#${f.id})`;
      post({ at, end, frame(t, p) {
        const [h, u] = half(p), w = h ? (1 - u) ** 3 : u ** 3, b = blur * w;
        g.setAttribute('stdDeviation', b.toFixed(2));
        const s = h ? 1 + (depth - 1) * 0.45 * w : 1 + (depth - 1) * w;
        return { scale: s, ...(h ? { x: C.x, y: C.y } : { x, y }), filter: `${b > 0.2 ? url : ''} brightness(${(1 + expose * w).toFixed(3)})` };
      } });
      if (sound) sfx('whoosh', at - 0.05, { dur: dur + 0.1 });
      cam('zoom', at, dur, { zoom: depth, x, y });
      return { at, mid, end };
    }

    /**
     * Slice transition: the frame cuts into horizontal bands that slide apart in alternate
     * directions, and the next scene slides back together from them. Swap scenes at `mid`.
     */
    function slices(at, { dur = 0.6, bands = 9, dist, color, seed = 4, mid, sound = true } = {}) {
      ({ at, mid } = span(at, dur, mid)); const end = at + dur; dist ??= W * 1.05;
      const f = filter();
      svg('feTurbulence', { type: 'fractalNoise', baseFrequency: `0 ${(bands / H / 1.6).toFixed(5)}`, numOctaves: 1, seed, result: 'n' }, f);
      const ct = svg('feComponentTransfer', { in: 'n', result: 'm' }, f);
      svg('feFuncR', { type: 'discrete', tableValues: '0 1 0 1 0 1 0 1 0 1 0 1' }, ct);
      svg('feFuncG', { type: 'linear', slope: 0, intercept: 0.5 }, ct);
      const dm = svg('feDisplacementMap', { in: 'SourceGraphic', in2: 'm', scale: 0, xChannelSelector: 'R', yChannelSelector: 'G', result: 'd' }, f);
      svg('feFlood', { 'flood-color': color ?? css('--tk-paper', '#000'), result: 'bg' }, f);
      const mg = svg('feMerge', {}, f); svg('feMergeNode', { in: 'bg' }, mg); svg('feMergeNode', { in: 'd' }, mg);
      const url = `url(#${f.id})`;
      post({ at, end, frame(t, p) {
        const [h, u] = half(p), w = h ? (1 - u) ** 3 : u ** 3;
        dm.setAttribute('scale', (2 * dist * w).toFixed(1));
        return w > 0.001 ? { filter: url } : null;
      } });
      if (sound) sfx('whoosh', at - 0.05, { dur: dur + 0.1 });
      rec('slices', at, dur);
      return { at, mid, end };
    }

    /** Camera shake: the frame jolts and settles over `dur` (an impact, a drop, a slam). */
    function shake(at, { dur = 0.5, amount = 20, rotate = 1.2, freq = 14, seed = 3 } = {}) {
      post({ at, end: at + dur, frame(t, p) {
        const e = (1 - p) ** 2, w = 2 * Math.PI * freq * (t - at);
        const n = (a, b) => Math.sin(w * a + seed * b) * 0.65 + Math.sin(w * a * 1.93 + seed * b * 2.1) * 0.35;
        return { dx: amount * e * n(1, 1), dy: amount * 0.8 * e * n(1.13, 2.7), rotate: rotate * e * n(0.87, 4.3), scale: 1 + 0.03 * e };
      } });
      cam('shake', at, dur);
      return { at, end: at + dur };
    }

    /** Overexposure: the frame blows out to white-hot and falls back, like a flashbulb on a beat. */
    function expose(at, { dur = 0.35, peak = 2.4 } = {}) {
      post({ at, end: at + dur, frame(t, p) {
        const e = (1 - p) ** 2; return { filter: `brightness(${(1 + (peak - 1) * e).toFixed(3)}) saturate(${(1 + 0.6 * e).toFixed(3)})` };
      } });
      rec('expose', at, dur);
      return { at, end: at + dur };
    }

    /** A negative flash for `frames` frames (at `fps`): hard, for hype hits. */
    function invert(at, { frames = 2, fps = 30 } = {}) {
      const end = at + frames / fps;
      post({ at, end, frame: () => ({ filter: 'invert(1) hue-rotate(180deg)' }) });
      rec('invert', at, end - at);
      return { at, end };
    }

    /**
     * Light leak: warm light burns across the frame from `from` (left or right) and fades, like film
     * running past a gate. It screens over the picture, so it never darkens anything.
     */
    function leak(at, { dur = 1.4, from = 'left', colors = ['#ff7a18', '#ff2d6f', '#ffd36b'], opacity = 0.9 } = {}) {
      const box = el('div', 'tkfx-leak'); stage.appendChild(box);
      const dir = from === 'right' ? -1 : 1;
      colors.forEach((c, i) => {
        const b = el('i', '', box), sz = [1500, 1100, 900][i % 3];
        Object.assign(b.style, { width: sz + 'px', height: sz + 'px', top: [-300, 300, -100][i % 3] + 'px', background: `radial-gradient(circle, ${c} 0%, transparent 62%)` });
        tl.fromTo(b, { x: dir > 0 ? -sz : W }, { x: dir > 0 ? W - sz * 0.2 : -sz * 0.8, duration: dur, ease: 'sine.inOut', immediateRender: false }, at + i * 0.08);
      });
      tl.fromTo(box, { opacity: 0 }, { opacity, duration: dur * 0.3, ease: 'power2.out', immediateRender: false }, at);
      tl.to(box, { opacity: 0, duration: dur * 0.45, ease: 'power2.in' }, at + dur * 0.55);
      rec('leak', at, dur);
      return { at, end: at + dur };
    }

    return { stairs, burst, dots, orbit, tilt, extrude, swing, cubes, tiles, typeline, pill, halftone, lens,
      glitch, whip, zoom, slices, shake, expose, invert, leak };
  }

  global.TrailerkitFX = { install, version: '0.2.0' };
})(window);
