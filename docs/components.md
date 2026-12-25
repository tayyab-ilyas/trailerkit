# Building blocks

`runtime/trailerkit.js` and `runtime/trailerkit.css` give a video page its camera, cursor, text motion, UI motion, transitions and soundtrack. A page then only has to describe its product UI (as HTML and CSS) and its timeline. [examples/starter/index.html](../examples/starter/index.html) uses every block.

## Page skeleton

```html
<link rel="stylesheet" href="runtime/trailerkit.css">
<script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>
<script src="runtime/trailerkit.js"></script>

<div class="tk-stage">
  <div class="tk-world"> <!-- product UI; the camera moves this layer --> </div>
  <div class="tk-hud">   <!-- captions and end card; fixed to the screen --> </div>
</div>

<script>
const reel = Trailerkit.create({ duration: 24 });
reel.backdrop();
reel.start(() => {
  // schedule everything here, in seconds: one scene per storyboard beat
  reel.scene('hook', 0, 3, (s) => {
    reel.caption('#c1', s.at + 0.4, s.end - 0.5);
  });
});
</script>
```

Both files are classic scripts, not modules, so the page also works when opened straight from disk. All timings are absolute seconds on one GSAP timeline (`reel.tl`); anything GSAP can do, you can add to it.

## Scenes

| Call | What it does |
| --- | --- |
| `scene(id, at, end, build)` | One storyboard beat's block: `id` is the beat's `id` in storyboard.json, `at` and `end` its times. `build(s)` runs at once with `s = { id, at, end, dur, mid }` and schedules the beat. Call it inside `start()`. Returns `s`. |

Give every beat its own scene, and take every time inside it from `s.at` and `s.end`, the voice map (`vo.word('…').at`, `vo.pause(k)`) or the beat grid (`beat()`, `bar()`, a beat map), never from where the previous scene stopped. Then one scene can be rewritten, made longer or moved without shifting the others ([skill/revise.md](../skill/revise.md)). Something two scenes share (an element list both animate, a measured rect) goes above the scenes, inside `start()`.

The renderer reads the scenes (`window.trailerkit.scenes()`): `trailerkit beats page.html` lists them next to the storyboard's beats and says where the two disagree, `snap page.html --beat <id>` takes five stills across one scene (three under a second) and a sheet of it (`sheet-<id>.png`), and `render page.html --beat <id>` renders just that scene, with its slice of the soundtrack, to `<out>-<id>.mp4`. A beat can be named by its id, its number, or words from its caption or line. Pages without scenes still render; their beats come from the storyboard.

**Rules that keep renders identical:** schedule everything on `reel.tl` (no `setTimeout`, CSS animations or `Math.random`; use `reel.rng(seed)`), and measure layout with `reel.rect()` inside the `start()` callback, where the camera is at rest.

## `Trailerkit.create(options)`

| Option | Default | Meaning |
| --- | --- | --- |
| `duration` | required | Length in seconds. |
| `style` | `classic` | The directing preset: `classic`, `keynote`, `pitch` or `hype`. See [Styles](#styles). |
| `width`, `height` | `1920`, `1080`, or the renderer's `?size=` | Frame size. Leave them out so `render --vertical` (or `--size`, `--formats`) can choose the frame; passing either pins the page to that size. See [Vertical and square](#vertical-and-square). |
| `breathe` | the style's (`0.006` for classic) | Slow camera "breathing" (scale wobble); `0` turns it off. |
| `score` | the style's tempo and mood, then resolve for the last 5.5 s | Generated music, or `false` for none. See [Score](#score). |
| `music` | `{ mode: 'generate' }` | Default music choice; see [page-contract.md](page-contract.md#music-and-effects). `{ mode: 'track', src, start }` plays the user's song (the preview plays it too). |
| `sfx` | `true` | `false` drops every sound effect: for a video cut to the user's own song, where the song carries the sound. |

## Layout and camera

| Call | What it does |
| --- | --- |
| `rect(target)` | World-space `{x, y, w, h, cx, cy}` of an element or selector. |
| `pt(target, {dx, dy})` | A point: an element's centre, or `{x, y}`, offset by `dx`/`dy`. |
| `camera.set(target, {zoom, dx, dy})` | Frame `target` from the first frame. |
| `camera.move(at, dur, target, {zoom, dx, dy, ease})` | Move/zoom the camera to `target`. |
| `camera.reset(at, dur)` | Back to the whole stage. |
| `camera.punch(at, target, {zoom, dur, sound})` | A fast punch-in that lands hard (zoom 1.3, 0.35 s, `expo.out`); for `hype`. |
| `camera.fit(at, dur, target, {pad, min, max, zoom, dx, dy, ease})` | Frame `target` so it fills the safe area (`reel.safe`) with `pad` (0.04) to spare, centred in it; `dur` 0 sets it. Returns the zoom (clamped to `min` 1 … `max` 2.4). The same call frames the same element on a 16:9 and a 9:16 frame. |
| `fitZoom(target, {pad, min, max})` | The zoom `camera.fit` would use, to pass to `move` or `punch`. |

## Vertical and square

One page makes every cut. `trailerkit render page.html --vertical` renders it at 1080×1920 for TikTok, Reels and Shorts (to `video-vertical.mp4`); `--size 1080x1080` (or `9:16`, `1:1`, `4:5`) picks any frame, and `--formats 16:9,9:16` renders both in turn. `snap` takes the same flags. For this to work, `create()` must not pin `width` and `height`.

| | What it is |
| --- | --- |
| `reel.portrait`, `reel.square` | `true` when the frame is taller than wide (9:16, 4:5), or square. |
| `reel.shape`, `reel.aspect` | `'landscape'`, `'portrait'` or `'square'`; `W / H`. |
| `reel.pick(landscape, portrait, square = portrait)` | The value for this frame's shape: `camera.move(at, 1, pick({ x: 1060, y: 250 }, '#prompt'), { zoom: pick(1.4, 1.2) })`. |
| `reel.safe` | Where key content stays clear of the platform's own UI, in px: `{ top, bottom, left, right, x, y, w, h, cx, cy }`. On a tall frame the top 12% (status bar, account line) and the bottom 20% (caption, buttons, progress bar) are left out, plus 6% at the sides; on other frames a 5% margin. Also on the stage as `--tk-safe-top`, `--tk-safe-bottom`, `--tk-safe-left`, `--tk-safe-right`, with `--tk-w` and `--tk-h`. |
| `reel.fit(el, {x, y, width, height, max})` | Scales a frame (or any element) laid out at its own size to fit a box, centred in it: by default the safe area, never above its own size (`max` 1). It uses the CSS `scale` property, so `appear`, `pop` and GSAP transforms still compose with it. Call it in `start()` before measuring. |
| `.tk-portrait`, `.tk-square`, `.tk-landscape` | On `.tk-stage`: branch the page's CSS on the shape, e.g. `.tk-portrait #app{left:90px;top:300px;width:900px;height:1240px}`. |
| `.tk-split` | Side by side on a wide frame, stacked on a tall or square one (`--tk-gap`, 48px). |
| `.tk-caption.top`, `.tk-caption.bottom` | Puts a caption at the top (or bottom) edge of the safe area. |

What adapts by itself on a tall or square frame (a 16:9 frame is unchanged): captions wrap inside the safe width with balanced lines instead of running off the side, and `center` stays centred; on 9:16 the caption sizes step down (80, `sm` 60, `lg` 96, `xl` 120 px), which still reads larger on a phone than 16:9 type does. Voiceover subtitles (`vo.captions`) sit above the bottom safe area. The accent `wipe` and the `backdrop` light pools cover the tall frame. A top-level `tk-browser`, `tk-window` or `tk-terminal` that is still laid out wider than the frame (a page written for 16:9 only) is scaled with `fit()` so it is at least whole; `data-fit="none"` keeps it as laid out, for a camera that pans across it. Screen effects (`fx.*`) and `camera.reset` already use the frame's size.

Laying a page out for both: write the 16:9 layout, then a block of `.tk-portrait` rules that rebuild it tall: drop sidebars and chrome no beat touches, make the window about 880–900 px wide so the camera can still zoom in (UI text 18 px or more after the zoom), stack panels that sat side by side (`.tk-split`), and move captions to `top: var(--tk-safe-top)` with the action below them. In `start()`, use `pick()` (or `if (reel.portrait)`) for camera targets, zooms, `dy` offsets and fixed points, and aim at elements rather than coordinates where you can, since they move with the layout. Keep the end card's name and tagline inside `reel.safe` (stack the logo over the name). Then snap both shapes and read both sheets. [The starter](../examples/starter/index.html) does all of this. Preview the vertical cut in a browser with `?size=1080x1920`.

## Cursor

| Call | What it does |
| --- | --- |
| `cursor.place(at, target)` | Jump there (use `at = 0` for the starting spot). |
| `cursor.show(at)` / `cursor.hide(at)` | Fade in/out. |
| `cursor.move(at, dur, target, {dx, dy, ease})` | Glide there; the arrow's tip lands on the point. |
| `cursor.click(at, target, {dx, dy})` | Press, ripple and click sound. |

## Styles

`create({ style })` sets the defaults of the blocks below and adds the class `tk-style-<name>` to the stage, which sets the caption type. Options you pass explicitly win. How to direct each style (story, pacing, caption length) is in the skill's `styles.md`.

| | `classic` | `keynote` | `pitch` | `hype` |
| --- | --- | --- | --- | --- |
| Caption enter / exit | `up` / `up`, pocket | `rise` / `fade` | `cut` / `cut` | `slam` / `cut` |
| Caption type | 500 | 600, tight, larger `lg`/`xl` | 700, left-aligned | 800, very tight, `.caps` |
| Camera ease | `power2.inOut` | `expo.inOut` | `power3.inOut` | `expo.inOut`, plus `camera.punch` |
| `appear` | y 40, 0.6 s | y 70, scale 0.96, 1.2 s | 0.2 s, no movement | scale 0.86, 0.35 s |
| `wipe` | `sweep` | `fade` | `cut` | `slam` |
| Grain / breathe | 0.07 / 0.006 | 0.04 / 0.003 | 0.05 / 0 | 0.09 / 0.01 |
| Score | 96 bpm, `lift`, `pop` | 72 bpm, `air`, `cinematic` | 100 bpm, `lift`, `lofi` | 124 bpm, `drive`, `trap` |
| Effects level | 100% | 55% | 90% | 100% |

`studio` uses captions `rise` / `cut` (800, `plate` over UI), `expo.inOut`, `appear` scale 0.92 in 0.5 s, `wipe` `slam`, grain 0.05, breathe 0.008, 120 bpm `drive` in the `garage` genre, effects 100%; its transitions and 3D blocks come from `fx.js` (below).

`Trailerkit.STYLES` lists the names; `reel.style` is the page's style.

`Trailerkit.defineStyle(name, { extends, … })` registers a style from a pack ([docs/packs.md](https://github.com/tayyab-ilyas/trailerkit/blob/main/docs/packs.md)): the defaults of the built-in style it `extends`, with the ones it names replaced. Its look is the pack's CSS on `.tk-style-<name>`. `Trailerkit.defineBand(name, { band(kit), runup })` registers a score band from a pack, which `score.genre` (or a style's `genre`) can then name; `Trailerkit.bands()` lists them.

## Text

| Call | What it does |
| --- | --- |
| `caption(el, at, out, {enter, exit, pocket})` | A line on the hud. `enter`: `up` `left` `right` `words` `fade` `rise` `slam` `cut`. `exit`: `up` `down` `left` `fade` `cut`. Both default to the style's. `out = null` keeps it. Text in `.txt` spans animates; icons and other children just appear. A soft paper "pocket" keeps it readable over busy UI (`pocket: false` to drop it). |
| `title(el, at, {enter})` | Same motion for any element, without a pocket, and it stays. |
| `kinetic(el, at, out, {every, enter, sound})` | Kinetic type: the element's words land one at a time in the same spot, each replacing the last, `every` seconds apart (default one beat of the score). The last stays until `out` (`null` keeps it). Returns when the last word lands. |
| `type(el, text, at, {dur, cps, hide})` | Types text with key sounds; `hide` hides a placeholder. Returns the end time. |
| `text(el, at, value)` | Changes an element's text at `at` (a status, a count, a label); scrubbing back restores it. GSAP's `tl.set` can't do this. |
| `blink(el, at, until)` | Blinks a caret. |
| `stream(el, at, dur)` | Reveals the element's words one by one, like a streamed AI answer. |
| `count(el, at, dur, from, to, {format})` | Counts a number up. |
| `marker(el, at, {dur})` | Highlighter sweep over an element with class `tk-marker`. |

Caption sizes: add `sm`, `lg` or `xl`; `center` centres it horizontally. `caps` sets it in capitals, and `plate` puts it on a solid accent block (for captions over busy or light UI without a pocket). `<span class="tk-eyebrow">Problem</span>` before the `.txt` span adds a small uppercase label above the line. Use it rarely: a label, a caption and a body line in one frame read as a slide (see the review checklist).

## UI motion

| Call | What it does |
| --- | --- |
| `appear(el, at, {y, scale, dur, sound})` | Rises into place; hidden until `at`, then shown even if CSS sets `visibility: hidden`. `sound: 'whoosh'` adds a whoosh. |
| `pop(el, at, {x, y, soft})` | Pops in (menus, toasts, popovers) with a pop sound; hidden until `at`, then shown like `appear`. |
| `vanish(el, at, {y, dur})` | Fades out. |
| `press(el, at)` | Button press with a click sound. |
| `draw(path, at, dur)` | Draws an SVG path or line (charts). |
| `flash(at, target)` | White camera flash over an element (a screenshot or snip). |

## Frames

Write the markup, and `create()` adds the window chrome:

```html
<div class="tk-browser" data-url="acme.example/dashboard"> …page… </div>
<div class="tk-window" data-title="Settings"> …app… </div>
<div class="tk-terminal" data-title="~/acme"><div class="tk-term-body"></div></div>
```

`terminal(el)` returns `{ cmd(at, text, {prompt, dur}), out(at, lines, {stagger, sound}), clear(at) }`. `cmd` types a command and returns when it finishes; `out` prints lines, which may contain `<span class="tk-ok|tk-dim|tk-warn|tk-err">`; `clear` empties the screen.

A full-screen terminal UI (a TUI, an interactive prompt) goes in its own `position:absolute` layer inside the terminal, over `.tk-term-body`, with one hidden child per screen state that you switch with `tl.set(el, {display: …}, at)`. See how `examples/fzf` shows fzf narrowing as each key is typed.

## Key caps

```html
<div class="tk-keys" id="keys" style="left:50%;top:470px;transform:translateX(-50%)"><span>Ctrl</span><span>R</span></div>
```

Show them with `pop('#keys', at)` just before the shortcut's effect, and `vanish('#keys', at)` before the result appears, so they never cover it.

## Video clips

```html
<video id="rec" src="assets/recording.webm"></video>
```

`clip(el, at, {from, dur, rate})` plays a `<video>` in sync with the timeline: from `at` for `dur` seconds, starting `from` seconds into the file. Renders seek it to the exact time of every frame, so it never drifts; previews just play it. Use it for real screen recordings or a finished video inside a frame. WebM (VP9) is the safest format in headless browsers; the clip's own audio is ignored.

## Transitions and backdrop

| Call | What it does |
| --- | --- |
| `wipe(at, {kind, color, dur})` | Covers the screen to cut to the end card. `kind`: `sweep` (the accent sweeps across), `fade` (through the paper colour), `cut` (paper, instantly), `slam` (the accent closes in from the middle); defaults to the style's. |
| `backdrop({grain})` | Two slow light pools and moving film grain behind everything. |

## Studio effects

`runtime/fx.js` and `fx.css` add the motion-design blocks the `studio` style uses. They work in any style. Load them after the core and install them on the reel:

```html
<link rel="stylesheet" href="trailerkit/runtime/fx.css">
<script src="trailerkit/runtime/fx.js"></script>
<script> const reel = Trailerkit.create({ style: 'studio', duration: 34 }); const fx = TrailerkitFX.install(reel); </script>
```

| Call | What it does |
| --- | --- |
| `fx.typeline(target, text, at, out, {cps, lead})` | Types a headline into the target's `.txt` with a thick bar cursor that blinks before and after; hides it at `out`. Returns when typing ends. |
| `fx.stairs(at, {dur, steps, dir, colors, mid})` | Staircase wipe: bands with stepped edges cross the screen in the accent, white and `--tk-second`. `dir: -1` runs left to right. Returns `{ at, mid, end }`: swap scenes at `mid`. Pass `mid` (and `at` null) to have the screen covered exactly then, on a bar line. |
| `fx.dots(at, {x, y, size, color, dur, mid})` | Halftone transition: dots grow from (x, y) until they cover the screen, then shrink away to reveal. Returns `{ at, mid, end }`; `mid` as for stairs. |
| `fx.burst(at, {x, y, rays, color, bg, dur})` | Speedlines fly out from a point over an optional flash of `bg`. |
| `fx.tilt(target, at, dur, from, to, {ease, persp})` | Turns an element in 3D between poses `{ rx, ry, rz, z, x, y, scale }` (degrees, px). |
| `fx.orbit(target, at, dur, {color, turns, tilt, pad, behind})` | Two glowing streaks orbit the element on a tilted ellipse, passing behind it so they frame it without crossing its text. `behind: false` draws a flatter ring in front, for windows with nothing to read. The camera carries it. |
| `fx.extrude(target, {depth, side, glow})` | Makes text a solid 3D block with stacked offset layers in `side` (default `--tk-second`). |
| `fx.swing(target, at, {dur, ry, rx, z})` | The element swings in from a 3D angle and settles (use on extruded titles). |
| `fx.cubes(container, {n, seed, colors, size})` | Floating, turning 3D cubes in the brand colours near the container's edges. |
| `fx.tiles(target, at, {stagger})` | Each character snaps in inside its own accent box, like a decoded string. |
| `fx.pill(target, at)` | A rounded chip opens from its centre: a tagline, a URL, an install command. |
| `fx.lens({shape, feather, angle})` | Depth of field: blurs the world outside a focus area, so one thing stays sharp like a real lens. Returns `{ focus(at, dur, {on, x, y, r, blur, ease}) }`: `on` follows an element through camera moves and tilts, `r` is the sharp radius in frame pixels, `blur` the blur outside it (0 turns it off). `shape: 'band'` blurs above and below a band instead (tilt-shift, turned by `angle`). Captions on the hud stay sharp. |
| `fx.halftone({fade})` | A dotted gradient field in `--tk-second` behind the stage. `fade: 'dark'` for product scenes. Or add `<div class="tkfx-halftone">` (or `tkfx-halftone dark`) inside a scene. |

### Screen effects

These act on the whole frame, like effects in an editor, in any style. Each is computed from the timeline's time, so a scrub, a snap and a render show the same frame; several at once combine (a shake during a zoom). They move the world and the hud together and leave the backdrop in place. The transitions return `{ at, mid, end }`: pass `mid` (a bar line, a drop) to centre the cut on it, and swap scenes at the returned `mid`.

| Call | What it does |
| --- | --- |
| `fx.whip(at, {dir, dur, dist, blur, mid})` | Whip pan: the frame flies off in `dir` (`left`, `right`, `up`, `down`) under directional blur, and the next scene flies in from the other side. 0.42 s. |
| `fx.zoom(at, {x, y, depth, blur, expose, dur, mid})` | Zoom through: dives into (x, y) as the frame blurs and brightens; the next scene lands from a close zoom and settles. 0.5 s. |
| `fx.slices(at, {bands, dist, color, seed, dur, mid})` | The frame cuts into horizontal bands that slide apart in alternate directions over `color` (default `--tk-paper`), and the next scene slides back together. 0.6 s. |
| `fx.glitch(at, {dur, rgb, slices, jitter, rate, bands, seed})` | Digital glitch: slices jump sideways, red and blue split by `rgb` px, the frame jitters and flickers at `rate` per second, dying away over `dur` (0.35 s). `slices: 0, jitter: 0` leaves a clean chromatic-aberration hit. |
| `fx.shake(at, {dur, amount, rotate, freq, seed})` | Camera shake that settles over `dur` (0.5 s): `amount` px, `rotate` degrees. |
| `fx.expose(at, {dur, peak})` | Overexposure: brightness to `peak` and back, like a flashbulb. Counts as a flash. |
| `fx.invert(at, {frames, fps})` | A negative frame (2 frames at 30 fps). Counts as a flash. |
| `fx.leak(at, {dur, from, colors, opacity})` | Warm light leaks across the frame from `from` (`left` or `right`) and fades, screened over the picture. 1.4 s. |

Flashes (`expose`, `invert`, `flash()`) stay under the photosensitivity limit (WCAG 2.3.1): at most 3 in any second. Render with `--motion-blur` and whips and zooms get real streaks.

Theme: `--tk-second` (the second brand colour) and `--tk-glow` (the light ring). Under `tk-style-studio`, `.tk-marker` is a solid accent bar with dark text. When scenes are full-frame layers, switch them with `opacity`, not `visibility`: `fx.tiles` and `fx.swing` make their own element visible, which shows through a hidden parent.

## Theme

For a dark product add `class="tk-stage dark"`: dark paper, light ink, a dark caption pocket and grain that shows on black. Then override CSS variables on `.tk-stage`: `--tk-ink`, `--tk-paper`, `--tk-accent`, `--tk-mark` (highlighter), `--tk-pocket`, `--tk-glow-1`, `--tk-glow-2`, `--tk-sans`, `--tk-display` (captions), `--tk-mono`.

## Sound

Most blocks add their own effects. Add more with `sfx(type, at, opts)`:

`click` · `key` · `pop` (`soft`) · `marker` (`dur`, `big`) · `whoosh` (`dur`) · `swell` (`dur`) · `fly` · `fold` · `shutter` · `fall` · `rise` (`up`) · `chime`

## Score

The generated score is a sequence of sections:

```js
Trailerkit.create({
  duration: 24,
  score: { bpm: 96, key: 'F', sections: [
    { at: 0,   mood: 'tense' },   // the problem: two dark chords
    { at: 5.2, mood: 'lift' },    // the product: I–iii–vi–IV, plucks, kick after ~3 s, hats after ~5 s
    { at: 19,  mood: 'resolve' }, // the end card: bright tonic, with a riser into it
  ] },
});
```

Moods:

| Mood | Sound | Use it for |
| --- | --- | --- |
| `tense` | two dark, slow chords | the problem |
| `lift` | I–iii–vi–IV, plucks; kick after ~3 s, hats after ~5 s | a calm product story |
| `build` | filtered arpeggio opening up, snare roll speeding up, riser | the seconds before a drop (a cold open) |
| `drive` | four-on-the-floor kick, claps, bassline, arpeggio, pumping pad; a crash when it follows `build` | an energetic product story, 110–124 bpm |
| `air` | soft pads and sparse bells, no drums | a calm product film (`keynote`), 66–80 bpm |
| `resolve` | bright tonic (softer after `drive`, a bell after `air`) | the end card |
| `none` | silence | — |

`bpm` is 60–180 (one decimal is kept). `key` is a note name: `C`, `C#`, `Db` … `B`, with `♯` and `♭` accepted too. `scale` is `'major'` (default) or `'minor'`; in minor the chords move to the same key's minor (I→i, IV→iv, V→VII, vi→VI and so on). A key like `'F# minor'` or `'am'` sets the scale as well. An unknown key or scale throws. Line sections up with your story beats, and let the end card start on a `resolve`.

**Drop.** `drop` is the time in seconds where the score hits. Half a beat before it the music cuts out (the effects keep playing); on it comes an impact in the genre's own sound, and the full arrangement plays from there. If no section starts at the drop, a `drive` section is added there. Use it on a `build` → `drive` change, and put your biggest cut on the same frame.

**Snap.** `snap` is `'bar'`, `'beat'` or `false`: mood changes move to the nearest bar (or beat) of a grid counted from the drop, so sections land on the music's downbeats even if your times are a little off. It defaults to `'bar'` when there's a drop or more than 3 sections, and to off otherwise.

```js
score: { bpm: 128, key: 'A', scale: 'minor', drop: 9.4, sections: [
  { at: 0, mood: 'build' }, { at: 9.4, mood: 'drive' }, { at: 24.5, mood: 'resolve' },
] }
```

**From a reference track.** `trailerkit music song.mp3 --duration 30 --style hype` (the genre is matched to the song's tempo, key and tone; add `--genre` to choose it, `--bpm` to set the tempo yourself, `--start` to pick the part of the song, `--json` for machine output) analyses a song locally and prints a `score` object in this shape (`bpm`, `key`, `scale`, `genre`, `sections`, `drop`) following the song's tempo, key, sections and drop, plus the strong-beat times to cut on. Without `--start` it picks the part of the song that puts its biggest moment about a third of the way into the video: a drop into the loudest section, else any drop, else the first rise to the loudest section. The printed `ref.start` says where. Loud commercial masters, which barely change level, are measured against their own loudest part. The analysis also reports how sure it is: when `confidence.bpm` is below 0.15 (no drums, or loose timing), the score keeps the style's own tempo and genre and takes only the key, scale, energy and drop. `confidence.pulse`, the share of beats that carry an attack, is for information only.

How close it gets, measured on trailerkit's own generated scores in all five genres (`tests/fixtures-gen/roundtrip.mjs`): the drop within 0.5 s in 20 of 20; the tempo within 1.5 bpm in 16 of 20 (the misses are three 140 bpm half-time scores read as 70, and a drumless cinematic one; pass `--bpm` for those); the key exactly right in 13 of 20, with the rest on a closely related key (the relative minor or major, a neighbouring chord, or the fifth). Only the structure is used: no audio or melody from the song. `trailerkit render page.html --music-ref song.mp3` applies the same analysis at render time, overriding the page's score through `window.__trailerkitScore`; the page's own `score` is the fallback when you open it in a browser.

**Genres.** `genre` picks the band that plays the moods. Each style sets its own, and `score: { genre: 'lofi', … }` overrides it. Every genre plays every mood, so the sections stay the same; the table of moods above describes `pop`. An unknown genre is an error, and `Trailerkit.GENRES` lists them.

| Genre | Default for | Sound |
| --- | --- | --- |
| `pop` | `classic` | warm pad, plucked arpeggio, four-on-the-floor kick and hats (the original sound) |
| `cinematic` | `keynote` | felt-piano broken chords over slow string swells and a sub drone; low cinematic hits instead of drums |
| `lofi` | `pitch` | swung boom-bap beat (from the second bar), Rhodes ninth chords with a tape wobble, vinyl crackle |
| `trap` | `hype` | half-time snare on 3, saturated 808s that glide up an octave every 4th bar, hi-hat triplet and 32nd rolls, a dark bell lead in `drive`; `build` ends on a half-beat of silence before the drop |
| `garage` | `studio` | UK garage 2-step: shuffled kick and clap, rim ghosts, organ-stab chords, hopping sub bass, chopped "oh/ah" vocals in `drive`; filter-swept organ in `build` |

**Mix.** `score: { mix: { drums, music, space } }` balances the band: the drums, everything else, and the reverb send, each a multiplier from 0 to 2 (a score pack's presets set it; see [docs/packs.md](https://github.com/tayyab-ilyas/trailerkit/blob/main/docs/packs.md)). Without `mix` the score is the default one.

**Cut on the beat.** `beat(n, from)` and `bar(n, from)` return the time of the n-th beat or bar after `from`, on the score's tempo: `wipe(bar(10))` lands the wipe on the downbeat of bar 10. At 118 bpm a bar is 2.03 s. After `reel.react(map)` they count the song's actual beats instead, and `kinetic()` spaces its words at the song's tempo.

## The user's own song

`trailerkit music song.mp3 --duration 45 --map trailerkit/beatmap.js` writes the song's beat map, and
`reel.react(window.TRAILERKIT_BEATMAP)` builds the page on it (the whole method is in the skill's
`music.md`). Everything is read from the map, so it scrubs and renders frame by frame.

| Call | What it does |
| --- | --- |
| `rx.beats`, `rx.downbeats`, `rx.phrases`, `rx.drops`, `rx.sections` | The song's grid in video time: beats placed on the actual hits, bar lines, 4-bar phrases (from the drop), drops on their impact, and `{ at, end, level }` sections (`low`, `mid`, `high`). The map's `steady` is false when the track has no beat to cut to (speech, a voice-over); its beats are then guesses. |
| `rx.bar(k)`, `rx.phrase(k)`, `rx.snap(t, kind)`, `rx.next(t, kind)` | The k-th bar line or phrase; the beat (or `'downbeats'`, `'phrases'`) nearest to t, or the first at or after it. |
| `rx.hits(band, {from, to, min})` | Hits of `'low'` (kick, bass), `'mid'` (snare, claps, voice) or `'high'` (hats, cymbals) as `{ t, v }`, v the strength 0-1. Put a cascade on them: one chip per clap. |
| `rx.onHit(band, fn, opts)` | Calls `fn(t, v, i)` for each hit, at build time. |
| `rx.level(band, t)`, `rx.impulse(band, t, {tau, min})`, `rx.energy(t)` | The band's smoothed level; a value that jumps on each hit and decays over `tau` s; the section's energy (0.45, 0.7, 1). For `onFrame` effects of your own. |
| `rx.pulse(target, {band, amount, from, to, tau, min, prop, smooth, energy})` | Elements answer a band every frame: their scale bumps by `amount` on each hit, on top of their own animation. `prop: '--name'` sets a CSS variable to 0-1 instead (dot size, glow, brightness); `smooth` follows the level instead of the hits. Scaled by the section's energy unless `energy: false`. |
| `rx.kick({band, amount, tau, min, from, to, nudge})` | The whole frame hits with the kick: a zoom about its centre (and a `nudge` drop in px) on top of the camera's own moves. Call it once, after the backdrop and fx layers exist. |

`window.trailerkit.syncReport()` lists how many of the timeline's moments start on a beat or a hit,
and those that don't.

## Voiceover

`trailerkit voice trailerkit/storyboard.json` speaks every beat's `vo` line with ElevenLabs (the
key comes from `ELEVENLABS_API_KEY`; `--voice Eric` picks the voice, `--provider kokoro` a local
one). Each line is cached, so only changed lines are generated again. It writes three files next to the storyboard: `voice.wav`,
the whole voiceover already placed in video time; `voicemap.js`, the time of every line and word;
and `voice.srt`, subtitles. Load the map like a beat map and hand it to `reel.voice()`:

```html
<script src="voicemap.js"></script>
<script>
const reel = Trailerkit.create({ duration: 30 });
const vo = reel.voice(window.TRAILERKIT_VOICEMAP);
reel.start(() => {
  const p = vo.pause(0);                      // the silence after the first line
  reel.tl.set('#scene2', { autoAlpha: 1 }, p.mid);      // change scenes there, never mid-sentence
  reel.camera.punch(vo.word('export').at, '#export');   // the punch lands on the word
  reel.captions();                                      // the spoken words burned in, the current one lit
});
</script>
```

The renderer sets the speech (measured without the pauses) 4 dB over the music it sits on, ducks the
music about 8 dB while a line is spoken, and writes the subtitles next to the MP4. See
[voice.md](voice.md#5-render). The preview plays the voice too, with the music ducked.
Everything is read from the map, so it scrubs and renders frame by frame.

| Call | What it does |
| --- | --- |
| `reel.voice(map, {gain, duck})` | Registers the voice for the render. `gain` (1) sets its level; `duck` (0.35) is how far the music drops under it in the preview (the render ducks it about 8 dB). A map with no lines changes nothing. |
| `vo.lines`, `vo.words` | The lines `{ i, beat, role, text, at, end, words }`, and every word `{ w, at, end, line }` in one list. `at` is the first sound, `end` the last. |
| `vo.line(k)` | Line k, or the first line of a beat role: `vo.line('reveal')`. |
| `vo.word(text, {line, nth})` | The first (or nth) word that matches, case and punctuation ignored, optionally in line k: `{ w, at, end, line }`. Throws if there is none. Land a punch, a click or a reveal on its `at`. |
| `vo.pause(k)` | The silence after line k, `{ at, end, mid }`; the last one runs to the end of the video. Cut here. |
| `vo.speaking(t)` | The line spoken at t, or -1. |
| `vo.captions({mode, from, to, position, className})` | The older single-line subtitles (prefer `reel.captions`, below): a line at a time. `mode: 'words'` lights each word as it is spoken: spoken words full, the current one in `--tk-vo-accent` (default `#ff5a1f`), the rest dimmed. `'line'` shows the whole line. `position: 'top'` moves them up. |
| `vo.report()` | Timing problems, as `{ notes }`: a hard cut inside a word, a line that runs into the next, the score's drop while a line is spoken, and a line of 6 or more words spoken faster than the style allows (words per second from its first sound to its last: classic 4.3, keynote 3.6, pitch 4.5, hype 4.8, studio 4.3). Line numbers are the indices `vo.line(k)` takes. |

`snap` and `render` print the report (`window.trailerkit.voiceReport()`). Fix every note: a cut inside a
word sounds like a mistake, and a drop under a line buries both. Captions are white on a soft dark
scrim, so they read on light and dark scenes; style them with `.tk-vo` (`.tk-vo .w`, `.w.on`,
`.w.now`) and set `--tk-vo-accent` on `.tk-stage`.

### Captions

`reel.captions(options)` burns the voice into the picture: the spoken line a few words at a time on
the hud, with the word being said lit. It reads the map `reel.voice()` registered, so call it after
that (in `start()`), and it is drawn from the frame's time alone, so it scrubs and renders frame by
frame. Videos on social feeds autoplay muted: give every social cut and every vertical video captions.

```js
const vo = reel.voice(window.TRAILERKIT_VOICEMAP);
reel.start(() => {
  // ...the scenes...
  reel.captions();                                   // phone-sized, bottom, current word lit
  // reel.captions({ position: 'top', maxWords: 4 }); // or placed and cut shorter
});
```

| Option | Default | What it does |
| --- | --- | --- |
| `position` | `'bottom'` | `'bottom'`, `'top'` or `'center'`. Bottom and top sit inside the title-safe area (9% of the height in from the edge). On a vertical video (height over width) `'bottom'` is in the lower third, 24% up, clear of the feed's own buttons and caption, and `'top'` is 14% down. |
| `size` | `'md'` | `'sm'`, `'md'`, `'lg'`: 56, 64 or 80 px at 1080p; 64, 80 or 96 px on a 1080×1920 video (scaled with the frame's short side). A number is a size in px. Keep it at 56 px or more. |
| `highlight` | `true` | Lights the word being said in `--tk-cc-accent` (default `--tk-accent`) and dims the words still to come. `false` shows the chunk plain. |
| `maxWords` | 7 (5 vertical) | The most words on screen at once. |
| `from`, `to` | `0`, end | Only show captions inside this window (skip the end card, say). |
| `accent` | | A colour for the lit word, instead of `--tk-cc-accent`. |
| `className` | | Extra classes on the caption box. |

Chunks break where a reader expects: at the end of a sentence, at a pause in the voice, then into the
fewest chunks that fit, balanced, at a comma or before "for", "with" or "and", never after "the" or
"a". A chunk takes at most two rows; one too wide for the frame (a long word) shrinks to fit. A
chunk appears just before its first word and holds half a second after its last, or until the next
chunk takes over; in the pauses between lines the screen is clear. The text is the script's own
(`vo` in the storyboard), with its punctuation and capitals.

The type is the page's `--tk-display` on a dark plate, so it reads on light and dark scenes, and it
follows the style: `keynote` is lighter and softer, `pitch` squarer, `hype` heavy capitals and
`studio` heavy, both with the spoken word on an accent plate like a caption plate. Restyle it with
`.tk-cc` (the box), `.tk-cc-chunk` (the plate is its `::before`), `.tk-cc-row`, and `.w`, `.w.on`
(spoken) and `.w.now` (being said). Over beats that speak, drop the beat's own caption so the two
don't stack.

It returns `{ el, chunks, at(t) }`: the box, the chunks with their times
(`{ line, words: [{ text, at, end }], br, in, out, joined }`) and the chunk on screen at `t` (or -1).
`Trailerkit.captionChunks(map.lines, { maxWords, rowChars })` is the same cutting as a pure function.

`render --captions` adds captions with these defaults to a page that has a voice but none of its
own; `--no-captions` leaves out the page's own (`reel.captions` and `vo.captions`). They reach the
page as `?captions=1` / `?captions=0`. The `.srt` next to the MP4 is written either way.

## The product's real motion

`trailerkit motion <spec.md|inspect.json|rows.json> --out trailerkit/motion.js [--name NAME]` turns an animation captured from the product with [reanimate](https://github.com/NiazMorshed2007/reanimate) into rows, and writes them as `window.TRAILERKIT_MOTION = { <name>: { trigger, source, rows } }` (other names already in the file are kept). The method is in the skill's `motion.md`.

```html
<script src="motion.js"></script>
<script>
reel.start(() => {
  const ready = reel.motion(window.TRAILERKIT_MOTION.hero, 0.4, { map: { 'h1#hero-h': '#title' } });
  reel.motion.hover('#cta', ready + 0.8, window.TRAILERKIT_MOTION['cta-hover'], { cursor: 0.6, out: 4.2 });
});
</script>
```

A row is `{ sel, prop, from, to, delay, dur, ease }`: one element and one property, times in seconds from the motion's start.

| Field | Meaning |
| --- | --- |
| `sel` | The element: a selector (every match animates) or an element. `nth` picks one match. |
| `prop` | A CSS property (`opacity`, `border-color`, `clip-path`, `--var`), a transform function (`translateX`, `translateY`, `scale`, `rotate`, `skewX`) or `transform` with CSS transform strings (`translateY(18px)` to `none`), which are split into GSAP's translate, rotate, skew and scale. `%` on `translateX`/`Y` is of the element's size. |
| `from`, `to` | The values. Without `from`, the tween starts from whatever the element shows then. |
| `delay`, `dur` | Seconds after `at`, and the length. A spring's `dur` defaults to the time it takes to settle. |
| `ease` | A GSAP ease (`power2.out`), a CSS keyword (`ease`, `ease-out`, `step-end`), `cubic-bezier(x1, y1, x2, y2)`, `steps(n, end / start / jump-none / jump-both)`, `linear(0, 0.6 30%, 1)`, reanimate's named curves (`easeOutExpo`), or a spring: `{ stiffness, damping, mass, velocity }` (Framer Motion's defaults: 100, 10, 1, 0), `{ overshoot: 0.1, settle: 0.6 }` as measured from frames (settle: seconds until it stays within 2 %), or `spring(300, 20, 1)`. Default `linear`. |
| `stagger` | Seconds between the elements `sel` matches. |
| `repeat`, `yoyo`, `repeatDelay` | A loop. `repeat: -1` repeats it on the timeline until `opts.until` (default: the end of the video). |
| `hold` | `false` leaves the element as it is until the row starts. By default each element shows the from-state of its first motion from the start of the video, as a CSS animation with `fill: both` does. |

| Call | What it does |
| --- | --- |
| `motion(spec, at, {map, speed, root, until, hold})` | Places the rows (a list, or `{ rows }`) at `at`. `map` points the product's selectors at the page's (`{ 'div.hero__actions': '#actions' }`, or a function). `speed: 0.5` plays it at half speed. `root` limits the selectors to one element. Returns the time the last row ends. A selector that matches nothing, or an ease it can't read, throws. |
| `motion.hover(target, at, spec, {out, leave, cursor, map, speed})` | The product's hover transition on `target`, starting at `at` when the cursor arrives; rows without `sel` apply to the target. `cursor: 0.6` (or `{ dur, dx, dy, ease }`) glides the cursor there first, arriving at `at`. `out`: the cursor leaves and the transition runs back as CSS runs it, from where it got to, with the same ease, over the same share of its duration (the rows need a `from`). `leave`: rows for the way back instead. Returns the time the last tween ends. |
| `motion.ease(ease, dur)`, `Trailerkit.ease(ease, dur)` | One of the eases above as a function of progress (0-1), for your own tweens: `reel.tl.to(el, { x: 40, ease: reel.motion.ease('cubic-bezier(.2,.8,.2,1)') }, 3)`. |
| `motion.spring(o)`, `Trailerkit.spring(o)` | A spring: `{ value(t), duration, zeta, ease(dur) }`; `value(t)` is its position (0 to 1) t seconds in. |

Everything is placed on the timeline, so it scrubs and renders like the rest. Remove the product's own `transition` and `animation` rules from the rebuilt CSS: a CSS transition would animate the timeline's changes on the browser's clock.

## Credits

The text-motion helpers are adapted from the [Bang Motion](https://github.com/bangtutorial/bang-motion) skill starter (MIT). See [NOTICE](../NOTICE).
