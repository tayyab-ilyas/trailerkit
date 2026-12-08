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
  // schedule everything here, in seconds
  reel.caption('#c1', 0.4, 2.5);
});
</script>
```

Both files are classic scripts, not modules, so the page also works when opened straight from disk. All timings are absolute seconds on one GSAP timeline (`reel.tl`); anything GSAP can do, you can add to it.

**Rules that keep renders identical:** schedule everything on `reel.tl` (no `setTimeout`, CSS animations or `Math.random`; use `reel.rng(seed)`), and measure layout with `reel.rect()` inside the `start()` callback, where the camera is at rest.

## `Trailerkit.create(options)`

| Option | Default | Meaning |
| --- | --- | --- |
| `duration` | required | Length in seconds. |
| `width`, `height` | `1920`, `1080` | Frame size. Use `1080`×`1920` for vertical video. |
| `breathe` | `0.006` | Slow camera "breathing" (scale wobble); `0` turns it off. |
| `score` | lift, then resolve for the last 5.5 s | Generated music, or `false` for none. See [Score](#score). |
| `music` | `{ mode: 'generate' }` | Default music choice; see [page-contract.md](page-contract.md#music-and-effects). |

## Layout and camera

| Call | What it does |
| --- | --- |
| `rect(target)` | World-space `{x, y, w, h, cx, cy}` of an element or selector. |
| `pt(target, {dx, dy})` | A point: an element's centre, or `{x, y}`, offset by `dx`/`dy`. |
| `camera.set(target, {zoom, dx, dy})` | Frame `target` from the first frame. |
| `camera.move(at, dur, target, {zoom, dx, dy, ease})` | Move/zoom the camera to `target`. |
| `camera.reset(at, dur)` | Back to the whole stage. |

## Cursor

| Call | What it does |
| --- | --- |
| `cursor.place(at, target)` | Jump there (use `at = 0` for the starting spot). |
| `cursor.show(at)` / `cursor.hide(at)` | Fade in/out. |
| `cursor.move(at, dur, target, {dx, dy, ease})` | Glide there; the arrow's tip lands on the point. |
| `cursor.click(at, target, {dx, dy})` | Press, ripple and click sound. |

## Text

| Call | What it does |
| --- | --- |
| `caption(el, at, out, {enter, exit, pocket})` | A line on the hud. `enter`: `up` `left` `right` `words` `fade`. `exit`: `up` `down` `left` `fade`. `out = null` keeps it. Text in `.txt` spans animates; icons and other children just appear. A soft paper "pocket" keeps it readable over busy UI (`pocket: false` to drop it). |
| `title(el, at, {enter})` | Same motion for any element, without a pocket, and it stays. |
| `type(el, text, at, {dur, cps, hide})` | Types text with key sounds; `hide` hides a placeholder. Returns the end time. |
| `text(el, at, value)` | Changes an element's text at `at` (a status, a count, a label); scrubbing back restores it. GSAP's `tl.set` can't do this. |
| `blink(el, at, until)` | Blinks a caret. |
| `stream(el, at, dur)` | Reveals the element's words one by one, like a streamed AI answer. |
| `count(el, at, dur, from, to, {format})` | Counts a number up. |
| `marker(el, at, {dur})` | Highlighter sweep over an element with class `tk-marker`. |

Caption sizes: add `sm`, `lg` or `xl`; `center` centres it horizontally.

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
| `wipe(at, {color, dur})` | The accent colour sweeps across the screen; cut to the end card under it. |
| `backdrop({grain})` | Two slow light pools and moving film grain behind everything. |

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
| `resolve` | bright tonic (softer after `drive`) | the end card |
| `none` | silence | — |

`key` is any major key (`C`, `F#`, `Bb`, …). Line sections up with your story beats, and let the end card start on a `resolve`.

**Cut on the beat.** `beat(n, from)` and `bar(n, from)` return the time of the n-th beat or bar after `from`, on the score's tempo: `wipe(bar(10))` lands the wipe on the downbeat of bar 10. At 118 bpm a bar is 2.03 s.

## Credits

The text-motion helpers are adapted from the [Bang Motion](https://github.com/bangtutorial/bang-motion) skill starter (MIT). See [NOTICE](../NOTICE).
