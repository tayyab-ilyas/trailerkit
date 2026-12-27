# trailerkit studio: the contract

`trailerkit studio [page]` opens a local editor: the video page next to a timeline. This file is the
interface between its four parts, so each can be built on its own. Keep to it; when a part needs a
change here, say so in its report instead of drifting.

| Part | Files | Owner |
|---|---|---|
| Edit format | `lib/edit.mjs`, `tests/edit.test.mjs` | done (shared, don't change signatures) |
| Runtime | `runtime/trailerkit.js` | runtime agent |
| Render | `lib/render.mjs`, `lib/audio.mjs`, `lib/scenes.mjs`, `lib/hyperframes.mjs`, `render`/`snap`/`beats` in `bin/trailerkit.mjs`, MCP `render`/`snap` | render agent |
| Server | `lib/studio.mjs`, `studio` in `bin/trailerkit.mjs`, MCP `studio_*` tools in `lib/mcp.mjs`, `skill/studio.md` | server agent |
| Editor UI | `studio/index.html`, `studio/*.css`, `studio/*.js` | UI agent |

No new dependencies. No build step: the UI is plain ES modules served as they are. Node 22.12+.

## 1. The edit (`edit.json`)

A non-destructive layer over the page, in `edit.json` next to it (`trailerkit/video.html` →
`trailerkit/edit.json`). The page is never rewritten by the studio; its own timeline is the
**native** timeline. `lib/edit.mjs` validates it and does the time maths.

```json
{
  "version": 1,
  "clips": [
    { "scene": "hook", "in": 0, "out": 4.5, "speed": 1 },
    { "scene": "product", "in": 5, "out": 19, "speed": 1.25 },
    { "scene": "end", "in": 19, "out": 24, "speed": 1 }
  ],
  "text": { "#hero-title": "Ship it in one command" },
  "style": "keynote",
  "score": { "preset": "low-orbit" },
  "mute": { "sfx": false, "music": false, "voice": false }
}
```

- **clips**: the ranges of the native timeline that play, in order. `in`/`out` are page seconds,
  `speed` 0.25–4. `scene` is the id of the scene the range came from (a label; null for a range
  outside any scene). The edited video is the clips back to back: duration Σ (out − in) / speed.
  An empty list means the whole page, as it is. Every boundary between clips is a hard cut, unless
  the next clip continues the previous one (same speed, `in` = previous `out`).
- **warp(T)**: video time → page time. Inside clip k starting at C_k: `in_k + (T − C_k) · speed_k`.
  A time on a boundary belongs to the clip that starts there.
- **unwarp(p)**: page time → every video time showing it (none if cut, two if used twice). Events
  scheduled at page time p (sound effects, camera moves, voice lines, score sections) appear at
  each of those times.
- **text**: `{ key: "new text" }`, keys from the runtime's `texts()` list (never invented by the
  UI). Applied before the page's `build()`, so split and typed text uses the new words.
- **style**: a style name (built-in or from an installed pack); null keeps the page's.
- **score**: `{ preset }` (an installed score pack preset, resolved by the server/renderer with
  `lib/packs.mjs` `scoreFromPreset`), and/or score fields `genre`, `bpm`, `key`, `scale`, and `drop`
  (seconds of the **edited** video). Null keeps the page's.
- **mute**: drop the sound effects, the music or the voice from preview and render. `media: true`
  drops the footage's own sound (written only when on, so an edit without footage is unchanged).
- **footage** (a media clip): `{ "media": "media/demo.mp4", "in": 2, "out": 9.5, "speed": 1,
  "scene": null, "fit": "contain" | "cover" }` plays a video file instead of a range of the page;
  `in`/`out` are seconds of the file. `media` is a path relative to the page's folder (forward
  slashes, no `..`, no absolute path or URL; .mp4, .webm or .mov); `scene` is always null.
  `validateEdit(e, { native, media: { path: seconds } })` checks `out` against the file's length when
  it is known (the server and the renderer probe the files with ffmpeg). In the maths a media clip
  takes `(out − in) / speed` like any clip; under it the page holds: `warp(T)` gives the page time
  where the page clip before it ends (before any page clip, where the next one starts; with none, 0),
  and `mediaAt(T)` gives `{ k, media, t, fit, speed }` (null on a page clip). `unwarp` never lands in
  footage (the page's end maps to the last *page* clip's end); every boundary of a media clip is a
  cut, unless the next clip continues the same file. Page events (sound effects, camera, voice,
  captions) map only to page clips; the score runs on through footage (each media clip takes the
  mood the page holds), so the beat continues under it.

Functions (`lib/edit.mjs`): `validateEdit(e, { native })`, `emptyEdit()`, `isEmptyEdit(e)`,
`layout(clips, native)`, `editDuration`, `warp`, `unwarp`, `clipCuts`, `clipsFromScenes(scenes,
native)`, `loadEdit(pagePath, { native })`, `saveEdit(pagePath, edit, { native })`, `editPath`.
The runtime mirrors `layout`/`warp`/`unwarp`/`clipCuts` in the browser: keep them identical.

## 2. Runtime (`runtime/trailerkit.js`)

**Injection.** Before the page's scripts run, the renderer and the studio set:

- `window.TRAILERKIT_EDIT`: the normalised edit (or absent: no edit).
- `window.__trailerkitScore`: the resolved score when the edit names a preset or score fields
  (already supported by the runtime; it replaces the page's score).

`create()` then:

1. Uses `EDIT.style` in place of `opts.style` (if the style exists; else throws the usual error).
2. Applies `EDIT.text` in `start()` before `build()`: for each key, the element `texts()` names gets
   `textContent` = the new text (leaf text elements only).
3. Applies the clips: `DURATION` (what `api.DURATION`, the stage's `data-duration` and the audio
   report) becomes the edited length; `seek(T)` seeks the native timeline at `warp(T)`; sound
   effects are re-placed with unwarp (one per showing, dropped if cut); score sections and the drop
   are re-placed (each clip takes the mood playing at its `in`, at its start; equal neighbours
   merge; the native drop maps to its first showing unless `EDIT.score.drop` is set); `cuts()`
   includes the clip cuts; `scenes()` returns the **edited** scenes (each clip with a `scene` id
   reports `{ id, at, end }` in video time; a scene used twice reports its first clip).
   With a speed ≠ 1, sound effects keep their own length (they are placed, not stretched).
4. Applies `EDIT.mute` to the stems (`stems.sfx()` / `stems.music()` return null when muted) and
   to the preview's own playback.

**Studio mode** (`?studio=1`): no preview bar, no autoplay, no keyboard handlers; the page fills
its frame (the studio scales the iframe). It adds `api.studio`:

```js
api.studio = {
  version: 1,
  tracks(),      // the timeline description below, in edited (video) time
  native: { duration, scenes: [{ id, at, end }] },   // the page's own timeline, before the edit
  warp(T), unwarp(p),
  seekNative(p), // seek the page's own timeline at page time p (for trimming: show the frame at a
                 // clip's new in/out while its edge is dragged); the next seek(T) returns to video time
  play(from), pause(), playing(),   // optional: in-page playback with its own audio (the UI may
                                    // instead drive seek() from its own clock; see §4)
  live(on),               // footage: while the UI's clock plays at 1×, seek(T) lets a media clip's
                          // <video> run (with its sound) instead of seeking it each frame
  showMedia(src, t, fit), // footage: show a frame of a file (a media clip's trim) until the next seek(T)
};
```

**Footage.** An edit with media clips gets one layer next to the stage (`.tk-footage`, the
stage's size and place, above everything, black, a `<video>` per file loaded relative to the page,
`object-fit` per `fit`), shown while a media clip plays. `seek(T)` there resolves only once the file
has seeked to `in + (T − start) · speed` and the frame is presented (`seeked`, then
`requestVideoFrameCallback` or two animation frames), so renders are frame-exact; the page holds
still underneath. Every file loads before `ready`; one that can't be read is an error. The preview
and studio playback play it in sync (unmuted unless `mute.media`). Pages without media clips get no
layer.

`tracks()` returns (every time in video seconds, sorted):

```js
{
  duration, W, H, shape, style,
  scenes:   [{ id, at, end, clip }],                 // clip = index into edit clips (or null)
  clips:    [{ scene, in, out, speed, start, len, media?, fit? }], // layout(); the whole page when no clips
  camera:   [{ at, dur, kind, zoom, x, y, target }], // kind: fit|move|punch|reset|set, or fx.zoom|fx.whip|fx.shake
  fx:       [{ at, dur, kind, target }],             // fx.js effects that are not frame moves (below)
  sfx:      [{ at, type, dur }],
  cuts:     [t],
  score:    { bpm, key, scale, genre, drop, sections: [{ at, end, mood }] } | null,
  voice:    { src, lines: [{ text, at, end, words: [{ w, at, end }] }] } | null,
  captions: { at, end } | null,
  media:    [{ id, src, at, dur }],                  // video clips on the page
  texts:    [{ key, text, tag, scene }],             // editable text, keys stable across reloads
}
```

Camera moves are recorded where the `camera.*` methods schedule them (kind = the method's name,
`target` a selector string when one was passed). The fx.js effects (`runtime/fx.js`) record
themselves through `reel.__record(kind, at, dur, extra)`, which does nothing outside `?studio=1`:
the moves of the whole frame join `camera` as `fx.zoom` (zoom = its depth, x/y its point),
`fx.whip` and `fx.shake` (zoom, x and y null); every other timed effect goes in `fx` with kind =
its name: `glitch`, `slices`, `expose`, `invert`, `leak`, `stairs`, `burst`, `dots`, `orbit`,
`tilt`, `swing`, `tiles`, `typeline`, `pill` and `lens` (one per `focus()`). `extrude`, `cubes` and
`halftone` are not on the timeline (they have no time). Both lists go through the edit like the
sound effects: an effect whose start is cut is dropped, one in a range used twice shows twice, and
`dur` is divided by the clip's speed. `texts` keys: `#id` when the element has an id,
`[data-tk-text="name"]` when it has that attribute, else a path such as
`.tk-world>div:nth-of-type(2)>h1:nth-of-type(1)` from the stage, collected before `build()`.
`scene` is the scene whose time range first animates the element, or null.

Without `?studio=1` and without an edit, behaviour and output stay exactly as today.

## 3. Render (`lib/render.mjs` and friends)

- `render`, `snap` and `beats` apply `edit.json` next to the page when there is one (printing
  `applying edit.json: N clips, …`), by injecting `TRAILERKIT_EDIT` (and the resolved score) with
  `evaluateOnNewDocument`, and using the edited duration and scenes. `--no-edit` ignores it.
  `--edit <file>` uses another file. MCP `render`/`snap` take `edit: boolean` (default true).
- Footage: each media clip's file must be there and its clips inside it (else the render stops).
  Its own sound is mixed in (`lib/media.mjs`): each clip's range of the file, `atempo` for its
  speed, delayed to its start, brought to about −16 LUFS, the music ducked a little under it (a
  lighter, slower duck than the voice's); not with `mute.media`, nor under `--sync`. The voice is
  silent under footage.
- Voice follows the clips: each clip plays its range of `voice.wav` at its speed (ffmpeg
  `atrim` + `atempo`, which keeps pitch), joined in order; muted when `mute.voice`. Captions and
  `voice.srt` follow the same mapping.
- `--music <file> --sync` with an edit: fit the edited video (its duration and re-placed score).
- `export --hyperframes` with a non-empty edit: refuse with "the studio's edit isn't baked into
  the page: ask your agent to bake edit.json, or export with --no-edit".
- Progress: `render` already prints frame progress; keep a machine-readable line when
  `TRAILERKIT_PROGRESS=1`: `progress <frame> <frames>` on stdout, one per ≥1 % step, and
  `done <path>` at the end. The server parses these.

## 4. Server (`lib/studio.mjs`, `trailerkit studio`)

`trailerkit studio [page] [--port 4600] [--host 127.0.0.1] [--no-open]`. `page` is the video page
or its folder (default: `trailerkit/video.html`, then `index.html` in the given folder). Listens on
127.0.0.1 only (refuse other hosts unless `--host` is given), prints the URL, opens the browser
unless `--no-open`. State lives in `<page dir>/.trailerkit/studio/` (history, thumbs, requests);
the server writes a `.gitignore` containing `*` there.

Static:
- `GET /` → `studio/index.html`; `GET /studio/<file>` → files in `studio/` (the package's).
- `GET /page/<path>` → files in the page's folder, path-traversal safe (no `..`, no absolute,
  resolved path must stay inside). For the page itself, the HTML gets, as the first thing in
  `<head>`: `<script>window.TRAILERKIT_EDIT=…;window.__trailerkitScore=…</script>` and the script
  and style tags of an edit's pack style or score band that the page doesn't already load (served
  from `GET /packs/<path>` out of the project's `trailerkit/packs/`). Loaded with `?studio=1`, it
  also gets `<script>window.__trailerkitPageHash="<pageHash>"</script>`: the fingerprint of what was
  served (see `pageHash` below).
- `GET /renders/<file>` → finished renders.

API (JSON; errors are `{ error }` with a 4xx/5xx status):
- `GET /api/project` →
  `{ version, page, dir, title, storyboard|null, edit, revision, native: { duration }|null,
     styles: [{ name, source: "builtin"|"<pack>", genre }],
     scores: [{ name, source: "builtin"|"<pack>", genre, bpm, key }],   // built-ins: key null (the page's own key stays)
     locked: [{ name, kind: "style"|"score", pack, buy }],   // Pro items not installed: buy links
     formats: ["16:9","9:16","1:1"], renders: [...], pageHash }`
  `pageHash` is a fingerprint of the page: its HTML, its folder's files the page could load (html,
  css, js, json, images, fonts, audio, video, svg; size and time; not `out/`, `voice-cache/`,
  `node_modules/`, dotfiles, folders holding a Chrome profile, `edit.json`, `.trailerkit/`), the files it loads from outside the folder (relative
  script and stylesheet URLs, `/runtime/`) and the package's runtime.
  `native.duration` comes from the page (the UI reports it once loaded with
  `POST /api/native { duration, scenes }` so the server can validate clips).
- `PUT /api/edit { edit, revision }` → validate, write `edit.json`, push history →
  `{ edit, revision }`; `409 { error, edit, revision }` when `revision` is stale.
- `POST /api/undo`, `POST /api/redo` → `{ edit, revision, canUndo, canRedo }`. History keeps the
  last 200 edits on disk.
- `GET /api/events` (Server-Sent Events): `page` `{ files, pageHash }` (a file the page could load changed,
  the same set `pageHash` covers; 200 ms after the last write, at most one a second, none when the
  hash is unchanged), `edit` `{ revision }` (changed by someone else; `{ error, revision }` when
  edit.json on disk doesn't parse or validate, the last good edit stays in force; `{ fixed: true,
  revision }` once it is valid again), `render` `{ id, state: queued|running|done|failed, frame, frames, progress, file, error }`,
  `thumbs` `{ t, url }`, `request` `{ id, state, note }`.
- `POST /api/render { format, beat?, motionBlur? }` → `{ id }`. One render at a time (queue the
  rest). Spawns `node bin/trailerkit.mjs render <page> --out <page dir>/out/studio-<stamp>.mp4
  [--size …]` with `TRAILERKIT_PROGRESS=1`. `GET /api/renders` → `[{ id, state, file, url,
  format, at, duration }]`. `DELETE /api/render/<id>` cancels a queued or running one and
  replies with its final state `{ state: "failed", cancelled: true }`; the partial MP4 is deleted. A
  render in a final state never goes back to a live one.
- `GET /api/thumbs?every=0.5&w=320[&size=1080x1920]` → `{ hash, size, W, H, complete, urls: [{ t,
  url }] }` frames of the **native** timeline (the UI maps them through the clips), made in a
  headless browser in the background, announced by `thumbs` events (`{ hash, t, url }`, then
  `{ hash, done }`) as they land. `size` loads the page with `?size=` (as the preview does for 9:16
  and 1:1), so the frames have that shape; without it, the page's own size. Cached by `pageHash`,
  `every`, `w`, `size` and the edit's look; the 8 most recently used sets are kept, so switching
  formats back and forth reuses them.
- Footage: `PUT /api/media?name=<file>` with the video's bytes (`Content-Type: video/*` or
  `application/octet-stream`, up to 2 GB, .mp4/.webm/.mov, readable by ffmpeg) → `{ path, name,
  bytes, duration, width, height, hasAudio, video, url }`; written to `<page dir>/media/<safe name>`
  (a taken name gets `-2`, `-3`…) through a dot-file renamed when complete. `GET /api/media` →
  `{ dir, files: [{ path, name, bytes, duration, width, height, hasAudio, … }] }`. `GET
  /api/media/thumbs?path=&every=1&w=160` → `{ path, duration, width, height, urls: [{ t, url }] }`,
  filmstrip frames made with ffmpeg (cached by the file's size and time). The files are served by
  `/page/media/<file>` with ranges. `PUT /api/edit` checks media clips against their files (400 when
  one is missing or a clip runs past its end).
- `GET /api/stems/<music|sfx>?key=<hash>` → `200` with the WAV (`audio/wav`), or `204` (no body)
  when nothing is cached for that key. `PUT /api/stems/<music|sfx>?key=<hash>` with the WAV **bytes**
  as the body (`Content-Type: audio/wav`, up to 256 MB, must be RIFF/WAVE) → `{ name, key, bytes }`.
  `key` is 16–64 hex digits. Stored as `.trailerkit/studio/stems/<name>-<key>.wav`; the 8 most
  recently used of each stem are kept. The server never makes stems: the UI computes the key
  (`studio/stems.js`: a hash of `pageHash` as the page reported it, `Trailerkit.version`, the
  edit the page was loaded with — the clips as the video they play, the style, the mute and, for
  the music, the score — the score the server injected, and the page's timing: its duration and
  `tracks().score` or `tracks().sfx`), tries the cache, else calls `stems.music()`/`stems.sfx()`
  and uploads the result.
- `POST /api/ask { text, scene?, at?, selection? }` → `{ id, runner? }`: a request for the coding agent,
  stored in `requests.json` as `{ id, text, scene, at, selection, state: pending, created }`.
  `GET /api/requests` → the list. `DELETE /api/requests/<id>` dismisses one (409 while its agent is
  running).

Agent runner (`lib/agentrun.mjs`): the studio can run the user's own coding-agent CLI on a request,
with that CLI's own sign-in. trailerkit never asks for, reads, stores or passes an API key, and never
reads credential files.
- `GET /api/agents` → `{ providers: [{ id, name, installed, signedIn: true|false|null, version,
  experimental, signInHint, installHint, warning }], settings, root, running, queued }`. Detection
  (`<cli> --version`, and `claude auth status --json`'s `loggedIn`, `codex login status`,
  `cursor-agent status`) is cached for 60 s; `?refresh=1` runs it again. Providers: `claude`
  (tested), `codex`, `gemini`, `opencode`, `cursor-agent` (experimental).
- `GET /api/settings`, `PUT /api/settings { agent: "manual"|<id>, autoRun, timeoutMin }` →
  the settings, stored in `settings.json`: `{ agent, autoRun, timeoutMin, consented: [ids] }`.
  Default `{ agent: "manual", autoRun: false, timeoutMin: 20 }`: nothing runs until the user turns
  an agent on (the UI asks first; turning it on adds it to `consented`). `trailerkit studio --agent
  <id>` does the same from the command line.
- With an agent on, `POST /api/ask` starts it (the answer has the request's `runner`).
  `POST /api/requests/<id>/run { agent? }` runs or re-runs one (403 if that agent was never turned
  on); `POST /api/requests/<id>/cancel` stops a running one (the process tree: `taskkill /T /F` on
  Windows) or takes a queued one out of the queue. One run at a time; the rest wait.
- A request gets `runner: { agent, name, pid, queued, started, finished, exit, session, cancelled,
  timedOut, log: [last 200 { kind: "text"|"tool"|"status", text, t }] }`. Its state goes pending
  (queued) → working → done (the CLI exited 0 with a result; its last paragraph becomes `note`) or
  failed (`note` is the error, or the end of its stderr; Stop and the time limit end here too).
  The `request` event carries `{ id, state, note, kind, runner (no log), event? }`, one per
  progress line. The full output goes to `runs/<id>.log`; the guide the agent gets (the skill's
  studio.md and revise.md) to `runs/system.md`. A run stops at `timeoutMin` and when the server
  closes; a request left working by a studio that stopped is marked failed on the next start.
- The agent runs in the project (the folder holding `trailerkit/`, else the page's folder), with the
  request, its scene, `at`/`pageAt`, selection and page path in the prompt, told not to call
  `studio_resolve` (the runner answers for it) and to end with a one-paragraph summary.

MCP (`lib/mcp.mjs`): `studio_requests { dir }` → pending requests, oldest first;
`studio_resolve { dir, id, state: "done"|"failed", note }` → updates it (the studio sees a
`request` event). `skill/studio.md` tells the agent how to work them: read the request, change
the page with the one-scene workflow (`revise.md`), check it with `snap --beat`, resolve it.
"Bake" is a request too: rewrite the page so it plays the edit natively, then reset edit.json.

## 5. Editor UI (`studio/`)

Plain ES modules, no framework, no build, no CDN (it must work offline). Talks only to §4. It
loads the page in a same-origin iframe at `/page/<page>?studio=1` and calls
`iframe.contentWindow.trailerkit` directly (`seek`, `ready`, `studio.tracks()`, `stems`).

Playback: the UI owns the clock. It decodes `stems.music()` and `stems.sfx()` (WAV base64) and the
voice (`tracks().voice.src`, mapped through the clips) with Web Audio, starts them together and
seeks the page every animation frame to the clock's time. While scrubbing: seek only, no audio
(or a short audio scrub blip). The page is deterministic, so any frame is exact.

After any edit is saved, the page reloads (the runtime applies the edit at load), keeping the
playhead; each stem's key is computed again: the same key keeps the stem playing, else it comes
from `/api/stems`, else from the page (and goes to the cache). A stem made for another page or edit
is silent from the moment the edit changes until its replacement is in, so the preview never plays
the old sound. So preview and render are the same frames and the same sound.
The timeline itself updates at once while dragging (it has `lib/edit.mjs`'s maths, copied into
`studio/edit.js`); the preview shows the frame under the drag with `seekNative`, and reloads when
the drag ends. Reload into a second, hidden iframe and swap when it is ready, so the picture never
blanks.
