# launchreel

Drop it into any project and get a launch video.

[![launchreel's own launch video, made with launchreel](docs/media/launchreel-promo.gif)](docs/media/launchreel-promo.mp4)

**[▶ Watch the 31-second launch video, with sound](docs/media/launchreel-promo.mp4).** It was made with launchreel, and it shows a real run: the skill making a video for [fzf](https://github.com/junegunn/fzf) (an unofficial demo) from that repo's README and source. Both videos are in [examples/](examples/).

A launchreel video is one HTML page: your product's UI rebuilt with its real styles, animated on a timeline, with a soundtrack synthesized in code (nothing to license). The renderer seeks that page frame by frame in a headless browser and encodes an MP4, so the output is identical on every machine and never drops frames.

> Status: early. The renderer, the building blocks and the agent skill work, and the skill has made two real videos (below). Next: publishing to npm.

## Make a video for your project

```sh
npx launchreel-cli init     # in your project's root
```

(Until the package is on npm, run `node path/to/launchreel/bin/launchreel.mjs init` from a clone.)

This installs a skill for your coding agent in `.claude/skills/launchreel/` and the runtime in `launchreel/runtime/`. Then ask the agent: *"make a launch video for this project"*. It reads your code, writes a storyboard (`launchreel/storyboard.json`) for you to approve, builds `launchreel/video.html` from your product's real UI and styles, checks its own frames, and renders `launchreel/out/video.mp4`.

The skill is written for Claude Code; other agents can follow `.claude/skills/launchreel/SKILL.md` directly.

## Write a page

A video page loads `runtime/launchreel.css` and `runtime/launchreel.js`, lays out the product UI in HTML, and schedules the story:

```js
const reel = Launchreel.create({ duration: 24 });
reel.backdrop();
reel.start(() => {
  reel.caption('#hook', 0.4, 2.5);
  reel.appear('#app', 2.8, { sound: 'whoosh' });
  reel.cursor.move(3.4, 0.8, '#publish');
  reel.cursor.click(4.3, '#publish');
});
```

[examples/starter](examples/starter/index.html) is a complete 24-second video that uses every block; [docs/components.md](docs/components.md) is the API.

## Render a page

Needs Node 20+ and Chrome, Edge, Chromium or Brave (or set `BROWSER_PATH`). ffmpeg comes with the install.

```sh
npm install
node bin/launchreel.mjs render examples/starter/index.html --out out/starter.mp4
node bin/launchreel.mjs snap examples/starter/index.html 1 6.5 13 22   # stills + out/sheet.png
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
2. Building blocks: camera, cursor, captions, typing, terminal and browser frames, transitions, sound effects and a sectioned score. ✅ See [docs/components.md](docs/components.md).
   - Port the Margin Notes example onto the blocks.
3. Agent skill: scan the project → storyboard → build the page → snap, review, fix → render. ✅ (`launchreel init`, `snap --storyboard`)
4. Prove it on projects other than the first example. ✅ fzf ([examples/fzf](examples/fzf)) and launchreel itself ([examples/launchreel](examples/launchreel)).
5. Publish `launchreel-cli` to npm.
6. Bundle GSAP and fonts so renders work offline.

## License

MIT, see [LICENSE](LICENSE). The text-motion helpers are adapted from [Bang Motion](https://github.com/bangtutorial/bang-motion) (MIT); see [NOTICE](NOTICE).

The fzf example is an unofficial demo of [junegunn/fzf](https://github.com/junegunn/fzf) (MIT); it is not affiliated with or endorsed by the fzf project.
