# The product's real motion

The rebuilt UI in `video.html` should move the way the product moves: its own entrance, hover states, transitions and loaders, with their real timing and easing. [reanimate](https://github.com/NiazMorshed2007/reanimate) (MIT) records an animation on a live page and writes it down as a spec: one row per element per property, with start, duration, from → to and easing. `{{CLI}} motion` turns that spec into timeline rows, and `reel.motion()` plays them in the video. This step is optional.

## When to use it

- The product has a page you can load (a live site, a preview deploy, a local dev server), or the user gives you a screen recording of it.
- Use it only for the user's own product. Never capture someone else's site, even as a reference. Fonts, images and code on any page belong to their owners; the video uses the project's own assets.
- Use it when reanimate is installed (a `reanimate` skill is available, or the user points you to it) or the user asks for the product's real motion. Otherwise invent restrained motion with the blocks in [components.md](components.md), as before.
- Capture only the moments a beat shows: the hero entrance on the opening shot, the hover on the button the cursor visits, the loader before the result. Not the whole site.

## Capturing with reanimate

Follow reanimate's own SKILL.md (scope, capture, spec). For a video:

- **Fidelity**: motion-faithful (its default). Timing within 80 ms and the same easing family is what the video needs; the look comes from your rebuilt page.
- **Viewport**: the size the product is shown at in the video, usually `1440x900` or `1920x1080`.
- **Trigger**: `load` for an entrance, `hover --target "<selector>"` for a hover state, `click --target …` for a press or a menu, `none` for a loop or loader (capture two or three periods), `scroll` for a scroll reveal.
- **`--clock virtual`** makes every frame exact and every capture identical. Use it for anything driven by JavaScript.
- **`--track "<selectors>"`** on every element that moves, so `easing.ts` can fit what `inspect.json` doesn't list.

```bash
bun <reanimate>/scripts/capture.ts --url https://the-product.example --out .reanimate/hero/ref \
  --viewport 1440x900 --trigger load --duration 2000 --clock virtual --track "h1, .lead, .cta"
bun <reanimate>/scripts/capture.ts --url https://the-product.example --out .reanimate/cta-hover/ref \
  --viewport 1440x900 --selector ".hero" --target ".cta" --trigger hover --duration 800 \
  --clock virtual --fps 50 --wait-before 2000 --track ".cta"
```

Then read the sheets and write `.reanimate/<name>/spec.md` with its template (Timeline table: `# | element | property | from → to | start ms | duration ms | easing | stagger / repeat | source`), as reanimate says. Fill the Structure table's selector column: the converter uses it to find each element. You don't need reanimate's build and verify rounds; the video page is the clone, and you verify it with snap (below).

Where the numbers come from, best first:

1. `ref/inspect.json › animations`: CSS animations and Web Animations API animations, with exact delays, durations, keyframes and easings. CSS transitions appear there only while they run, so a finished hover isn't listed.
2. The product's stylesheet: a hover's `transition` and its `:hover` rule give the duration, easing and end values exactly (`transition: transform .2s cubic-bezier(.2,.8,.2,1), border-color .2s` with `:hover { transform: translateY(-1px); border-color: #9a9894 }`). `inspect.json › nodes` lists each element's `transition` and a hovered capture's end state, but not every property (it leaves out `border-color`).
3. `easing.ts` on `track.json`, for motion that is driven by JavaScript (GSAP, Framer Motion, springs). It reports overshoot and settle time for springs.

## Converting it

```bash
{{CLI}} motion .reanimate/hero/ref/inspect.json --name hero --out trailerkit/motion.js
{{CLI}} motion .reanimate/cta-hover/spec.md --out trailerkit/motion.js
```

It reads reanimate's `spec.md` (Timeline and Structure tables), its `inspect.json`, a capture folder (`.reanimate/<name>`), or a JSON list of rows. Each capture is added to `trailerkit/motion.js` under its name, next to the ones already there: `window.TRAILERKIT_MOTION = { hero: { trigger, source, rows }, … }`. A spec row with a "?" is an error: read the frames first. A row for a canvas or WebGL channel is skipped with a note; rebuild that in the page and drive it with `reel.onFrame`.

A row is `{ sel, prop, from, to, delay, dur, ease }`, times in seconds from the trigger. You can write rows by hand in the same form. `ease` is a GSAP name (`power2.out`), a CSS keyword (`ease-out`), `cubic-bezier(…)`, `steps(n)`, `linear(…)`, or a spring: `{ stiffness, damping, mass }` or the measured `{ overshoot: 0.1, settle: 0.6 }`. `prop` is any CSS property, a transform function (`translateY`, `scale`, `rotate`) or `transform` with CSS transform strings. Optional: `stagger` (seconds between the elements `sel` matches), `nth` (only the nth match), `repeat` (`-1` loops to the end of the video), `yoyo`, `repeatDelay`, `hold: false`.

## Playing it in the video

```html
<script src="motion.js"></script>
<script>
const M = window.TRAILERKIT_MOTION;
reel.start(() => {
  // the product's own entrance on the opening shot; the product's selectors point at this page's
  const ready = reel.motion(M.hero, 0.4, { map: { 'h1#hero-h': '#title', 'p.hero__lead': '#lead' } });
  // the cursor arrives on the button, then its real hover transition plays; it leaves at 4.2
  reel.motion.hover('#cta', ready + 0.8, M['cta-hover'], { cursor: 0.6, out: 4.2, map: { '.hero a.btn--ghost': '#cta' } });
});
</script>
```

- **Everything is placed on the timeline.** Never let the product's motion play on its own: no CSS `animation` or `transition` left on the rebuilt elements, no autoplay, no scroll triggers, no `requestAnimationFrame` loops, no `Date` or `Math.random`. Remove the product's `transition` rules from the copied CSS so a style change doesn't animate on its own. A scroll reveal becomes a tween at the time the video scrolls to it; a loop becomes `repeat: -1`.
- **Map the selectors.** The rows name the product's elements (`h1#hero-h`, `div.hero__actions`). Pass `map` to point them at the rebuilt page's, or reuse the product's ids and classes in the rebuild. A row whose element is missing is an error.
- **A hover follows the cursor.** The cursor arrives first, then the hover tween starts (`cursor: 0.6` glides it there, arriving at `at`). With `out`, the cursor leaves and the transition runs back the way CSS runs it: from where it got to, with the same ease. Pass `leave` rows when the way back differs.
- **Elements hold their from-state** until their motion starts (an entrance starts hidden, as on the real page). `hold: false` leaves an element as it is until then.
- **Timing.** The captured timing is the product's: don't stretch it to fill a beat. `speed` scales it when the camera is zoomed in and a fast transition would be missed (`speed: 0.5` plays it at half speed); say so to the user. Small motion (a 1 px lift) only reads with the camera close: frame the element with `camera.move` first.
- `reel.motion()` returns the time its last row ends: put the next beat's moment after it.

## Checking it

Snap the frames where the motion happens, a few hundredths of a second apart, and look at them:

```bash
{{CLI}} snap trailerkit/video.html 0.4 0.6 0.8 1.2 4.0 4.1 4.3 --out-dir trailerkit/out
```

- Entrances: the elements start where the product starts them, in the same order, with the same stagger, and come to rest in place.
- Hovers: nothing changes before the cursor arrives, the change is visible when it does, and it runs back after the cursor leaves.
- The page errors snap prints include a row whose element is missing or whose ease can't be read; fix every one.

## Telling the user

Say which motions came from their product (entrance, hover, loader) and from where (the URL), the converter's notes, and anything you approximated: a spring fitted from frames, a slowed `speed`, a canvas effect rebuilt by hand.
