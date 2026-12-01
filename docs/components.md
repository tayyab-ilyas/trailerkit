# Building blocks

`runtime/launchreel.js` and `runtime/launchreel.css` give a video page its camera, cursor, text motion, UI motion, transitions and soundtrack. A page then only has to describe its product UI (as HTML and CSS) and its timeline. [examples/starter/index.html](../examples/starter/index.html) uses every block.

## Page skeleton

```html
<link rel="stylesheet" href="runtime/launchreel.css">
<script src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>
<script src="runtime/launchreel.js"></script>

<div class="lr-stage">
  <div class="lr-world"> <!-- product UI; the camera moves this layer --> </div>
  <div class="lr-hud">   <!-- captions and end card; fixed to the screen --> </div>
</div>

<script>
const reel = Launchreel.create({ duration: 24 });
reel.backdrop();
reel.start(() => {
  // schedule everything here, in seconds
  reel.caption('#c1', 0.4, 2.5);
});
</script>
```

Both files are classic scripts, not modules, so the page also works when opened straight from disk. All timings are absolute seconds on one GSAP timeline (`reel.tl`); anything GSAP can do, you can add to it.

**Rules that keep renders identical:** schedule everything on `reel.tl` (no `setTimeout`, CSS animations or `Math.random`; use `reel.rng(seed)`), and measure layout with `reel.rect()` inside the `start()` callback, where the camera is at rest.

## `Launchreel.create(options)`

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
| `blink(el, at, until)` | Blinks a caret. |
| `stream(el, at, dur)` | Reveals the element's words one by one, like a streamed AI answer. |
| `count(el, at, dur, from, to, {format})` | Counts a number up. |
| `marker(el, at, {dur})` | Highlighter sweep over an element with class `lr-marker`. |

Caption sizes: add `sm`, `lg` or `xl`; `center` centres it horizontally.

## UI motion

| Call | What it does |
| --- | --- |
| `appear(el, at, {y, scale, dur, sound})` | Rises into place; hidden until `at`. `sound: 'whoosh'` adds a whoosh. |
| `pop(el, at, {x, y, soft})` | Pops in (menus, toasts, popovers) with a pop sound; hidden until `at`. |
| `vanish(el, at, {y, dur})` | Fades out. |
| `press(el, at)` | Button press with a click sound. |
| `draw(path, at, dur)` | Draws an SVG path or line (charts). |
| `flash(at, target)` | White camera flash over an element (a screenshot or snip). |

## Frames

Write the markup, and `create()` adds the window chrome:

```html
<div class="lr-browser" data-url="acme.example/dashboard"> …page… </div>
<div class="lr-window" data-title="Settings"> …app… </div>
<div class="lr-terminal" data-title="~/acme"><div class="lr-term-body"></div></div>
```

`terminal(el)` returns `{ cmd(at, text, {prompt, dur}), out(at, lines, {stagger, sound}), clear(at) }`. `cmd` types a command and returns when it finishes; `out` prints lines, which may contain `<span class="lr-ok|lr-dim|lr-warn|lr-err">`; `clear` empties the screen.

A full-screen terminal UI (a TUI, an interactive prompt) goes in its own `position:absolute` layer inside the terminal, over `.lr-term-body`, with one hidden child per screen state that you switch with `tl.set(el, {display: …}, at)`. See how `examples/fzf` shows fzf narrowing as each key is typed.

## Key caps

```html
<div class="lr-keys" id="keys" style="left:50%;top:470px;transform:translateX(-50%)"><span>Ctrl</span><span>R</span></div>
```

Show them with `pop('#keys', at)` just before the shortcut's effect, and `vanish('#keys', at)` before the result appears, so they never cover it.

## Transitions and backdrop

| Call | What it does |
| --- | --- |
| `wipe(at, {color, dur})` | The accent colour sweeps across the screen; cut to the end card under it. |
| `backdrop({grain})` | Two slow light pools and moving film grain behind everything. |

## Theme

For a dark product add `class="lr-stage dark"`: dark paper, light ink, a dark caption pocket and grain that shows on black. Then override CSS variables on `.lr-stage`: `--lr-ink`, `--lr-paper`, `--lr-accent`, `--lr-mark` (highlighter), `--lr-pocket`, `--lr-glow-1`, `--lr-glow-2`, `--lr-sans`, `--lr-display` (captions), `--lr-mono`.

## Sound

Most blocks add their own effects. Add more with `sfx(type, at, opts)`:

`click` · `key` · `pop` (`soft`) · `marker` (`dur`, `big`) · `whoosh` (`dur`) · `swell` (`dur`) · `fly` · `fold` · `shutter` · `fall` · `rise` (`up`) · `chime`

## Score

The generated score is a sequence of sections:

```js
Launchreel.create({
  duration: 24,
  score: { bpm: 96, key: 'F', sections: [
    { at: 0,   mood: 'tense' },   // the problem: two dark chords
    { at: 5.2, mood: 'lift' },    // the product: I–iii–vi–IV, plucks, kick after ~3 s, hats after ~5 s
    { at: 19,  mood: 'resolve' }, // the end card: bright tonic, with a riser into it
  ] },
});
```

Moods: `tense`, `lift`, `resolve`, `none`. `key` is any major key (`C`, `F#`, `Bb`, …). Line sections up with your story beats, and let the end card start on a `resolve`.

## Credits

The text-motion helpers are adapted from the [Bang Motion](https://github.com/bangtutorial/bang-motion) skill starter (MIT). See [NOTICE](../NOTICE).
