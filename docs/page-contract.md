# Page contract

A trailerkit video is a single HTML page. The renderer opens it with `?render=1`, waits for it to be ready, then seeks it frame by frame and screenshots each frame. Anything the page draws at time `t` ends up in the video, so the page must be fully deterministic in `t`.

The page sets `window.trailerkit`:

| Field | Type | Meaning |
| --- | --- | --- |
| `W`, `H` | number | Frame size in px, e.g. `1920×1080` or `1080×1920`. |
| `DURATION` | number | Length in seconds. |
| `seek(t)` | function | Puts every element in its state at time `t` (seconds). Must not depend on wall-clock time or earlier seeks. May return a promise (e.g. while a `<video>` seeks); the renderer waits for it. |
| `ready` | boolean | Set to `true` once fonts are loaded and `seek` works. |
| `music` | object (optional) | The page's music choice, see below. Defaults to `{ mode: 'generate' }` if the page has a music stem, else `none`. |
| `stems.music()` | async function (optional) | The generated score as a base64 WAV, or `null`. |
| `stems.sfx()` | async function (optional) | The sound effects (clicks, whooshes, typing) as a base64 WAV, or `null`. |
| `cuts()` | function (optional) | The times of the page's hard cuts, for motion blur (below). The runtime reports instant changes to large elements and camera jumps. |
| `voice` | object (optional) | The voiceover, `{ src, gain }` (`reel.voice(map)` sets it). `src` is relative to the page. The renderer mixes it and ducks the music under it; `--voice none` leaves it out. |
| `voiceMap` | object (optional) | The voice map (`voicemap.js`): the renderer writes subtitles from it next to the MP4. |
| `voiceReport()` | function (optional) | The page's checks on its voice (cuts inside words, the drop mid-line); the renderer prints them. |
| `scenes()` | function (optional) | The page's scenes, `[{ id, at, end }]` in time order (`reel.scene` adds them): one per storyboard beat, by the beat's `id`. `trailerkit beats`, `snap --beat` and `render --beat` find a beat's times here first, then in the storyboard. |
| `syncMap` | object (optional) | The beat map the page was built on (`reel.react(map)` sets it); the renderer then measures the finished video against it. |

With `render --beat <id>` the renderer seeks only that beat's frames and mixes the whole soundtrack as usual, then keeps the beat's slice of it (with a 20 ms fade at each end), so the preview sounds as the beat will in the full video. It writes no subtitles.

With `?render=1` the page must not autoplay or show controls, and it should not build audio until a stem is asked for. Without it, the page can play itself in a browser for previews.

## Frame size

`render --vertical`, `--size WxH` and `--formats 16:9,9:16` (and `snap` with the same flags) ask the page for a frame size by adding `size=WxH` to the query, e.g. `?render=1&size=1080x1920`, and open the browser at that size. A page made with `Trailerkit.create()` uses it unless it pins its own size by passing `width` or `height`; it then sets `W` and `H` to match, adds `tk-portrait`, `tk-square` or `tk-landscape` to `.tk-stage`, and lays itself out for that shape (see "Vertical and square" in [components.md](components.md)). If `W` and `H` don't come back as asked, the renderer stops with an error rather than render a 16:9 frame under a vertical name. Without a size flag nothing is added to the query, so the page renders at its own size, as before.

Names: `--out` (default `out/video.mp4`) names the 16:9 cut; other shapes get a suffix: `video-vertical.mp4` (9:16), `video-square.mp4` (1:1), `video-4x5.mp4`, `video-1280x720.mp4`. Snap writes `snaps-vertical/` and `sheet-vertical.png` next to the 16:9 stills. `--formats` renders each size in turn, one browser at a time. The MCP `render` and `snap` tools take the same sizes as `size`.

A page made with `Trailerkit.create()` is also a HyperFrames composition: the `.tk-stage` element carries `data-composition-id`, `data-start`, `data-duration`, `data-width` and `data-height`, and the paused master timeline is registered as `window.__timelines[<composition id>]`. Inside HyperFrames the page does not play itself, and seeking that timeline draws the whole frame. See [hyperframes.md](hyperframes.md).

## Music and effects

The soundtrack comes in two stems so that music can be swapped without losing the effects, which are timed to the animation.

`music` is `{ mode, src, start, gain }`:

| `mode` | Music | Notes |
| --- | --- | --- |
| `generate` | the page's `stems.music()` | Composed to the timeline; nothing to license. |
| `track` | the audio file at `src` (relative to the page) | Starts `start` seconds into the file. You need the rights to use it. |
| `none` | no music | Effects only. |

`gain` scales the music (default `1`). The renderer's `--music`, `--music-start` and `--music-gain` flags override the page's choice, and `--no-sfx` drops the effects.

With `--music song.mp3 --sync` the renderer fits the page to the track. It reads `window.trailerkit.score` (`{ bpm, drop, sections }`, which the runtime fills in from the page's score) for the beat grid the page was built on and its drop (`score.drop`, else the first `build` → `drive` change). It then analyses the song, seeks the page at `rate` page-seconds per video-second (the song's tempo over the page's, at the nearest beat octave, between 0.8 and 1.25; otherwise 1) and starts the song so the page's drop lands on the first song drop that leaves room for the whole video. Effects are retimed to match with `atempo`, which keeps their pitch.

With `--motion-blur N` (2–16) the renderer seeks `N` times per frame, spread over the shutter (`--shutter`, default 0.5 of a frame, centred on the frame's time), and blends them, so fast moves blur like a camera's. A page needs nothing extra for it, since `seek(t)` already takes any time; rendering takes about `N` times as long. When a hard cut falls inside a frame's shutter, the frame's sub-frames all stay on its own side of the cut (`cuts()`), so cuts stay crisp instead of blending into a one-frame dissolve.

For a page with a `syncMap`, the renderer also measures how the finished picture moves with the song: the frames where the picture changes sharply (cuts, slams, the frame hitting with the kick) are compared with the song's beats, half-beats and strong hits, and the result is reported with the render: the share of accents on the music, and the big ones off it.

With `--music-ref song.mp3` the renderer analyses the song and sets `window.__trailerkitScore` (a `score` object: `bpm`, `key`, `scale`, `genre`, `sections`, `drop`) before the page loads; the runtime uses it in place of the page's own `score`, so the generated stem follows the song's structure. Opened in a browser, the page plays its own `score`.

How the renderer mixes:

- **Your track** is level-matched to -17 LUFS (where the generated score sits) so a loud master doesn't bury the effects, trimmed to the video, faded in (0.4 s) and out (up to 1.5 s), and ducked under the effects.
- **A mix with music** is brought to -14 LUFS, the level YouTube, X and LinkedIn play at, with one gain measured over the whole mix, so builds and drops keep their contrast.
- **Effects only** keep their authored level behind a limiter; normalizing sparse effects would make them blast.

Previews in the browser play the same choice (`?music=none`, `?src=song.mp3&start=12&gain=.8`), but the track's level there is only approximate.

## The studio's edit

`trailerkit studio` edits a video without rewriting its page: its changes live in `edit.json` next to the page (the format is in [studio/CONTRACT.md](../studio/CONTRACT.md)). The renderer and the studio set it as `window.TRAILERKIT_EDIT` before the page's scripts run, and a page made with `Trailerkit.create()` applies it:

- **clips** (ranges of the page's own timeline, in order, each at a speed): `DURATION`, the stage's `data-duration` and the audio stems take the edited length; `seek(T)` shows the page at the page time the clip under `T` plays; sound effects play once per showing of their time (none if it was cut) at their own length; the score's sections and drop follow the clips; `cuts()` adds the cuts between clips; `scenes()` reports each clip's scene in video time.
- **text**: new words for the page's text elements, put in before `build()`, so split and typed text uses them.
- **style**: replaces the page's style.
- **mute**: `stems.sfx()` / `stems.music()` return `null`, and the preview leaves them (and the voice) out.
- **footage** (media clips: a video file in the page's folder, e.g. a screen recording): shown over the whole stage, on black, while the clip plays; `seek(T)` waits for the file's frame, and the page holds still underneath. The renderer mixes the file's own sound for those ranges (`mute.media` drops it).

The page's own code is unchanged by an edit: `reel.DURATION` and every time the page schedules stay in page time. Without an edit nothing changes.

With `?studio=1` the page shows no controls, does not autoplay and takes no keys, and `window.trailerkit.studio` describes it for the studio's timeline: `tracks()` (scenes, clips, camera moves, effects, sound effects, cuts, score, voice, captions, video clips and editable texts, in video time; fx.js effects record themselves: zoom, whip and shake with the camera moves, the rest in `fx`), `native` (the page's own duration and scenes), `warp(T)` / `unwarp(p)` between video and page time, `seekNative(p)` and in-page `play(from)` / `pause()` / `playing()`.

In `render`, `snap` and `beats`: before the page's scripts run, the renderer sets `TRAILERKIT_EDIT` and, when the edit names a score preset or score fields, `window.__trailerkitScore`, made for the page's own length (the runtime places it through the clips and applies the edit's `score.drop`, which is in edited seconds). When the edit's style or score needs a pack's files (`trailerkit/packs/`, else the installed packs) and the page doesn't load them, the renderer adds them right after the page's `trailerkit.js` tag, as the studio does. The voice (`voice.wav`) is cut to the clips with `atrim` and retimed with `atempo` (pitch kept), and the subtitles follow it; a line in a cut range is left out. `--no-edit` (MCP: `edit: false`) ignores the file, `--edit <file>` uses another. A page whose `DURATION` doesn't come back as the clips' length has a runtime from before the studio, and the render stops rather than mix a voice that no longer matches. `export --hyperframes` refuses while there is an edit, unless `--no-edit`.

With `TRAILERKIT_PROGRESS=1`, `render` prints `progress <frame> <frames>` lines (one per 1 % or more) in place of its frame counter, and `done <file>` for each file it wrote.

See [examples/margin-notes/index.html](../examples/margin-notes/index.html) for a full page (GSAP timeline, Web Audio score and effects).
