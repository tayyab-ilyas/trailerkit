# HyperFrames

[HyperFrames](https://github.com/heygen-com/hyperframes) is an open-source framework that renders HTML
compositions to video. A trailerkit page is also a HyperFrames composition, and `trailerkit export`
writes it as a HyperFrames project folder that you can preview, edit and render with the `hyperframes`
CLI or HyperFrames Studio.

## Export a page

```sh
trailerkit export examples/starter/index.html --hyperframes out/starter-hf
cd out/starter-hf
npx hyperframes preview                    # a live preview server; opens it in HyperFrames Studio
npx hyperframes render --output video.mp4  # renders it with HyperFrames
```

The `hyperframes` CLI needs Node 22.19 or newer, FFmpeg and FFprobe; `npx hyperframes doctor` checks
them.

`export` takes the same sound options as `render`: `--music generate|none|<file>`, `--music-ref`,
`--music-start`, `--music-gain`, `--no-sfx`, `--voice <voice.wav>|none` and `--voice-gain`. MCP clients
pass `hyperframes: "<dir>"` to the `render` tool (see [mcp.md](mcp.md)).

The folder it writes:

| File | What it is |
| --- | --- |
| `index.html` | The page. The stage is the composition root, with the `<audio>` clips inside it. |
| `vendor/` | The runtime and any other file the page loads from outside its own folder. |
| the page's own files | Images, fonts, scripts and maps under the page's folder, at the same paths. |
| `audio/soundtrack.wav` | The score, effects and voiceover, mixed as `render` mixes them. |
| `audio/music.*`, `audio/effects.wav` | With your own track: the song as it is, and everything else mixed without it. |
| `audio/voice.srt` | The subtitles, when the page has a voiceover. |
| `hyperframes.json`, `meta.json` | The HyperFrames project files. |

The export opens the page in a browser to find every file it loads, so files a script asks for are
copied too. If a script builds a path that the export moved to `vendor/`, it prints a note, because the
script still asks for the old path.

## How the page fits the HyperFrames contract

Every page made with `Trailerkit.create()` does this, exported or not:

- The `.tk-stage` element gets `data-composition-id` (`trailerkit` unless the page sets one),
  `data-start="0"`, `data-duration`, `data-width` and `data-height`.
- The paused master timeline is registered as `window.__timelines[<composition id>]` once the page has
  built it.
- When the page runs inside HyperFrames, every seek of that timeline also draws the camera, the cursor,
  captions, `reel.onFrame` callbacks, the effects, `reel.react` and `reel.voice`. A page opened on its
  own still plays and renders as before.

The export also inlines the page's local stylesheets as `<style>` elements in their place. A HyperFrames
render joins all `<style>` elements into one sheet ahead of the `<link>`ed ones, which would otherwise
put the runtime's defaults over the page's own theme.

## Sound

With generated music or none, the score, the effects and the voiceover are mixed and mastered as
`render` does it, to one WAV that plays from the start: `<audio data-start="0" data-volume="1">`.

With your own track (`--music song.mp3 --music-start 12`), the song is copied into the project and
placed with `data-media-start` at the start you gave, at the level `render` gives it, with a short fade
in and out. The effects and voice are a second clip. HyperFrames sums the clips, so the song is not
ducked under the effects and voice the way `render` ducks it.

HyperFrames keeps its output under -1 dBTP and lowers the whole mix when the clips peak above it, so a
render can come out a little quieter than trailerkit's -14 LUFS.

## What does not carry over

- `--sync`, `--motion-blur`, `--shutter` and `--frames` are render options; `export` refuses them.
- The sound is baked. If you change the timing in HyperFrames, the effects and music do not move with
  it; change the page and export again.
- HyperFrames sees one composition with one timeline. The scenes inside a trailerkit page are not
  separate clips in Studio.
- `audio/voice.srt` is written, but HyperFrames does not attach it to the video.
- HyperFrames draws a `<video>` only from its timing attributes, and leaves an untimed one blank.
  So the export bakes each `reel.clip()` video into `tk-clips/<id>.mp4`, as long as the whole video:
  the clip's first frame until it starts, the clip at its speed, then its last frame to the end. It
  plays that file from `data-start="0"`, so every frame matches the runtime. The `<video>` has to be
  written in the page with an `id`, and played by one clip; the export says when one can't be timed.
