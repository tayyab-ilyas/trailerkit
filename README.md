# launchreel

Drop it into any project and get a launch video.

A launchreel video is one HTML page: your product's UI rebuilt with its real styles, animated on a timeline, with a soundtrack synthesized in code (nothing to license). The renderer seeks that page frame by frame in a headless browser and encodes an MP4, so the output is identical on every machine and never drops frames.

> Status: early. The renderer works; the agent skill and the scene component library are next.

## Render a page

Needs Node 20+ and Chrome, Edge, Chromium or Brave (or set `BROWSER_PATH`). ffmpeg comes with the install.

```sh
npm install
node bin/launchreel.mjs render examples/margin-notes/index.html --out out/margin-notes.mp4
node bin/launchreel.mjs snap examples/margin-notes/index.html 1 5 13 30   # stills + out/sheet.png
```

Open the page directly in a browser to preview it with sound (`?debug=1` adds a scrub bar).

## Music

Every video gets sound effects timed to the animation. For music you choose:

```sh
launchreel render page.html                                   # generated score, nothing to license
launchreel render page.html --music song.mp3 --music-start 12 # your own track (you need the rights)
launchreel render page.html --music none                      # effects only
```

Your track is level-matched, faded and ducked under the effects; the final mix lands at -14 LUFS for social platforms. Details in [docs/page-contract.md](docs/page-contract.md#music-and-effects).

A page talks to the renderer through `window.launchreel`; see [docs/page-contract.md](docs/page-contract.md).

## Roadmap

1. Renderer CLI (cross-platform, contact sheets for review). ✅
   - Music choice: generated, your own track, or none, with effects on top. ✅
   - Beat detection for your own track, so cuts land on the beat.
2. Scene components: cursor, typing, camera, window frames, captions, transitions, audio presets.
3. Agent skill: scan the project → storyboard → build the page → snap, review, fix → render.
4. Prove it on projects other than the first example.
