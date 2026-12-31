# trailerkit

[![npm version](https://img.shields.io/npm/v/@txyyxb/trailerkit?color=ff5a1f&label=npm)](https://www.npmjs.com/package/@txyyxb/trailerkit)
[![license](https://img.shields.io/npm/l/@txyyxb/trailerkit?color=141414)](https://github.com/tayyab-ilyas/trailerkit/blob/main/LICENSE)
[![changelog](https://img.shields.io/badge/changelog-latest-141414)](https://github.com/tayyab-ilyas/trailerkit/blob/main/CHANGELOG.md)
[![website](https://img.shields.io/badge/website-trailerkit.xyz-ff5a1f)](https://trailerkit.xyz/)
[![tayyab-ilyas/trailerkit MCP server](https://glama.ai/mcp/servers/tayyab-ilyas/trailerkit/badges/score.svg)](https://glama.ai/mcp/servers/tayyab-ilyas/trailerkit)

**The agentic video editing harness/studio that runs with a single command.** Your coding agent makes the first cut of a launch video from your repo, then proposes edits on a timeline you review.

[![trailerkit's hero video, made with trailerkit: the video makes itself, from the prompt and the repo to its own score, voice and render](https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/docs/media/trailerkit-hype.gif)](https://trailerkit.xyz/media/hero-hype-720.mp4)

**[▶ Watch the 45-second video, with sound](https://trailerkit.xyz/media/hero-hype-720.mp4).** It was made with trailerkit, and it shows how it was made: the prompt, the repo, the storyboard, the landing page rebuilt with its real motion, the score, the five styles, the voice, the contact sheet, the render and the HyperFrames export. Along the bottom runs its own timeline, and the timecode is the real frame. The music is trailerkit's generated trap score and the voice is ElevenLabs, with the video cut to both. Its page is [examples/hero](examples/hero/index.html), and [docs/hero.md](docs/hero.md) walks through how it was built. The [original 30-second launch video](https://github.com/tayyab-ilyas/trailerkit/blob/main/docs/media/trailerkit-promo.mp4) shows the skill's videos for three open-source projects, a CLI ([fzf](examples/fzf)), a web app ([Uptime Kuma](examples/uptime-kuma)) and a browser extension ([Dark Reader](examples/darkreader)), each built from that repo's README and source (unofficial demos). The [website](https://trailerkit.xyz/) plays all of them and the five styles.

A trailerkit video is one HTML page: your product's UI rebuilt with its real styles and motion, animated on a timeline, with a soundtrack synthesized in code (nothing to license) and, if you want one, a voiceover the video is cut to. The renderer seeks that page frame by frame in a headless browser and encodes an MP4, so the output is identical on every machine and never drops frames.

> Status: early (0.x). The renderer, the building blocks and the agent skill work, and the skill has made real videos for three projects (above). Published on npm as [`@txyyxb/trailerkit`](https://www.npmjs.com/package/@txyyxb/trailerkit).

## From zero to a finished video

The whole path, in the order you'll take it:

1. **Try it in one command.** `npx @txyyxb/trailerkit studio --demo` copies a sample video into `./trailerkit-demo` and opens the studio on it, with a few suggestions waiting on the timeline. Nothing of your own needed.
2. **Set it up in your project.** `npx @txyyxb/trailerkit init` installs the skill for your coding agent and the runtime, and `npx @txyyxb/trailerkit doctor` checks Node, the browser and ffmpeg. For Claude Desktop, Cursor, VS Code, Codex and other MCP clients, add the server instead: `npx -y @txyyxb/trailerkit mcp` ([below](#from-any-mcp-client), [docs/mcp.md](docs/mcp.md)).
3. **Get the first cut.** Ask your agent: *"make a launch video for this project"*. It reads the code, writes `trailerkit/storyboard.json` and waits for your yes, rebuilds your UI as one HTML page with its real styles, checks its own frames on a contact sheet, and renders `trailerkit/out/video.mp4` with a generated score. When it shows you the storyboard, ask for a [style](#pick-a-style), a [voiceover](#voiceover) with captions, or a vertical cut.
4. **Edit it with your agent.** `npx @txyyxb/trailerkit studio` opens the video on a timeline. Ask in plain words (*"the opening is slow"*), and the agent comes back with two or three versions as suggestions. Press B to flip Before and After, accept a whole version or only some of its steps, and undo it like any edit. Pin a note with M where something should change, and **Address notes** has the agent answer each one with its own suggestion.
5. **Edit it by hand.** On the same timeline: trim, reorder, split and speed up scenes, rewrite the words on screen, swap the style or the score, drop in your own footage, and preview 9:16 or 1:1. It all goes to `edit.json` next to the page, which `render` applies too; the page itself is never rewritten.
6. **Render and export.** Press Render in the studio, or run `npx @txyyxb/trailerkit render trailerkit/video.html --formats 16:9,9:16`. Then `npx @txyyxb/trailerkit export trailerkit/out/video.mp4 --preset all` makes a README GIF, a Product Hunt GIF, an X post, a LinkedIn post and thumbnails from it.

**Bring your own agent.** Pick it under **Run with** in the studio's ask box: Claude Code, or Codex, Gemini CLI, opencode and Cursor Agent (experimental), each with the sign-in it already has and no API key. Or leave it on Manual and any MCP client works the requests and proposes edits through `studio_edit`. Details: [docs/studio.md](docs/studio.md).

## Make a video for your project

In your project's root:

```sh
curl -fsSL https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/install.sh | sh     # macOS, Linux
```

```powershell
irm https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/install.ps1 | iex           # Windows
```

The script checks for Node 22.12+, runs `npx @txyyxb/trailerkit init`, then `trailerkit doctor`, which checks the browser and ffmpeg and says how to fix anything missing. Or skip the script: `npx @txyyxb/trailerkit init`.

This installs a skill for your coding agent in `.claude/skills/trailerkit/` and the runtime in `trailerkit/runtime/`. Then ask the agent: *"make a launch video for this project"*. It reads your code, writes a storyboard (`trailerkit/storyboard.json`) for you to approve, builds `trailerkit/video.html` from your product's real UI and styles, checks its own frames, and renders `trailerkit/out/video.mp4`.

**Change one scene in plain words**: *"make the pricing scene punchier"* or *"scene 3: show the dark mode instead"*. The agent redoes only that beat (`reel.scene`), re-voices only its line, previews it with `trailerkit snap --beat <id>` and renders once at the end.

The skill is written for Claude Code; other agents can follow `.claude/skills/trailerkit/SKILL.md` directly. Requirements, the MCP setup, the API key for a voice and troubleshooting are in [docs/setup.md](docs/setup.md).

### Pick a style

Every video is made in one of five styles. Name one in your request (*"make a launch video in the keynote style"*), or let the agent suggest one when it shows you the storyboard.

| Style | Sample (click to watch with sound) | Feels like | Music | Length |
| --- | --- | --- | --- | --- |
| `classic` | [![The classic style](https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/docs/media/styles/classic.gif)](https://trailerkit.xyz/media/styles/classic.mp4) | One feature demoed start to finish: the camera follows the clicks that matter | pop | 20–35 s |
| `keynote` | [![The keynote style](https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/docs/media/styles/keynote.gif)](https://trailerkit.xyz/media/styles/keynote.mp4) | A product film: one light in the dark, the app in quiet close-ups | cinematic | 25–40 s |
| `pitch` | [![The pitch style](https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/docs/media/styles/pitch.gif)](https://trailerkit.xyz/media/styles/pitch.mp4) | Before and after on a moving split line, plain and direct like demo day | lo-fi | 30–45 s |
| `hype` | [![The hype style](https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/docs/media/styles/hype.gif)](https://trailerkit.xyz/media/styles/hype.mp4) | A trailer cut on the beat: one huge word per beat, punch-in crops | trap | 15–25 s |
| `studio` | [![The studio style](https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/docs/media/styles/studio.gif)](https://trailerkit.xyz/media/styles/studio.mp4) | A motion designer's promo: a flight through tilted 3D UI | garage | 25–50 s |

The style sets the pacing, captions, camera, transitions and music; your product's own UI, colours and fonts stay. Each sample is a different made-up product in its own colours, so you can see how far a style stretches: Formwell, a form builder (classic); Palettro, a colour app (keynote); Queuebird, a job queue (pitch); Zapcut, a video shrinker (hype); and Kitebase, feature flags (studio). The pages are in [examples/styles](examples/styles), and the classic one is [examples/starter](examples/starter/index.html). All five use 0.9's screen effects where the style allows them and are rendered with motion blur. How each one is directed: [skill/styles.md](skill/styles.md).

### From any MCP client

trailerkit is also an MCP server, for Claude Desktop, Cursor, VS Code and other clients without skills. Add it to your client's MCP config, then ask for a launch video (or use the `launch_video` prompt):

```json
{ "mcpServers": { "trailerkit": { "command": "npx", "args": ["-y", "@txyyxb/trailerkit", "mcp"] } } }
```

It gives the agent the workflow and tools to install, check the storyboard, snap frames (it sees the contact sheet as an image) and render. Setup for each client and the tool reference: [docs/mcp.md](docs/mcp.md).

## Write a page

A video page loads `runtime/trailerkit.css` and `runtime/trailerkit.js`, lays out the product UI in HTML, and schedules the story:

```js
const reel = Trailerkit.create({ duration: 24 });
reel.backdrop();
reel.start(() => {
  reel.caption('#hook', 0.4, 2.5);
  reel.appear('#app', 2.8, { sound: 'whoosh' });
  reel.cursor.move(3.4, 0.8, '#publish');
  reel.cursor.click(4.3, '#publish');
});
```

[examples/starter](examples/starter/index.html) is a complete 25-second video in the classic style (Formwell, a made-up form builder) that uses most blocks, with a drop and screen effects; [docs/components.md](docs/components.md) is the API. [examples/whats-new](examples/whats-new/index.html) is trailerkit's own 41-second what's-new video in the studio style, with depth of field (`fx.lens`) and motion blur.

**Screen effects** (`runtime/fx.js`) work in any style: `fx.whip`, `fx.zoom` and `fx.slices` are transitions that cut on a bar line at their `mid`, and `fx.glitch`, `fx.shake`, `fx.expose`, `fx.invert` and `fx.leak` are hits for the drop and the big beats. Like everything else they are computed from the timeline's time, so the preview, the contact sheet and the render match frame for frame. The `hype` style uses them as punctuation on the music, under the photosensitivity limit (no more than three flashes a second). See [docs/components.md](docs/components.md#screen-effects).

## Render a page

Needs Node 22.12+ and Chrome, Edge, Chromium or Brave (or set `BROWSER_PATH`). ffmpeg comes with the install.

```sh
npm install
node bin/trailerkit.mjs render examples/starter/index.html --out out/starter.mp4
node bin/trailerkit.mjs snap examples/starter/index.html 1 6.5 13 22   # stills + out/sheet.png
```

Open the page directly in a browser to preview it with sound (`?debug=1` adds a scrub bar).

### Edit it in the studio

`trailerkit studio` opens the video in a local editor: a timeline of its scenes, camera, effects, voice and score, with the page as the player. Trim, reorder, split and retime scenes, change the words on screen, swap the style or score, render, and send what the timeline can't do to your coding agent.

```sh
npx @txyyxb/trailerkit studio          # trailerkit/video.html
npx @txyyxb/trailerkit studio --demo   # try it on a sample video first
```

Pin notes where something should change (M) and let your agent address them all, one suggestion per note. Export a finished render for where it goes: a README or Product Hunt GIF, X, LinkedIn and a thumbnail (`npx @txyyxb/trailerkit export out/video.mp4 --preset all`).

Edits go to `edit.json` next to the page, which the preview and `render` both apply, so the page itself is never rewritten. See [docs/studio.md](docs/studio.md).

Your coding agent works on the same timeline: over MCP it reads it (`studio_state`), proposes changes made of the editor's own operations, with two or three variants for an open-ended ask (`studio_edit`), and looks at the frames it made (`studio_look`). You accept or reject each proposal in the studio, all of it or some of its steps, and undo it like any other edit. See [Your agent on the timeline](docs/studio.md#your-agent-on-the-timeline).

The studio can also run your coding agent on each request itself (Claude Code, and experimentally Codex, Gemini CLI, opencode and Cursor Agent), with the sign-in that agent already has: no API key. Pick it under **Run with** in the ask box, or start with `--agent claude`. See [Let the studio run your agent](docs/studio.md#let-the-studio-run-your-agent).

### Open it in HyperFrames

A trailerkit page is also a [HyperFrames](https://github.com/heygen-com/hyperframes) composition. `export` writes it as a HyperFrames project, with the runtime, the page's files and the soundtrack mixed to WAV:

```sh
node bin/trailerkit.mjs export examples/starter/index.html --hyperframes out/starter-hf
cd out/starter-hf && npx hyperframes preview   # or: npx hyperframes render --output video.mp4
```

What carries over and what doesn't (motion blur, `--sync`): [docs/hyperframes.md](docs/hyperframes.md).

## Music

Every video gets sound effects timed to the animation. For music you choose:

```sh
trailerkit render page.html                                   # generated score, nothing to license
trailerkit render page.html --music song.mp3 --music-start 12 # your own track (you need the rights)
trailerkit render page.html --music song.mp3 --sync           # your own track, with the video fitted to its beat and drop
trailerkit render page.html --music none                      # effects only
trailerkit render page.html --motion-blur 6                   # camera-like motion blur on fast moves (6x slower)
trailerkit render page.html --formats 16:9,9:16               # the 16:9 cut and a vertical one for TikTok, Reels and Shorts (video-vertical.mp4)
```

Your track is level-matched, faded and ducked under the effects; the final mix lands at -14 LUFS for social platforms. Details in [docs/page-contract.md](docs/page-contract.md#music-and-effects).

**Cut to your song.** For a video that moves with your track rather than over it, the agent builds the page on the song itself. `trailerkit music song.mp3 --duration 45 --map trailerkit/beatmap.js` reads the song on your machine and writes its beat map: beats placed on the actual hits (within a few milliseconds), bar lines and 4-bar phrases, drops on their impact, and every kick, snare and hat with its strength. The page calls `reel.react(map)`: scenes change on the phrases, the title and end card land on the drops, the frame hits with the kick, type accents land on the claps and the background shimmers with the hats. See [docs/components.md](docs/components.md#the-users-own-song).

With `--sync`, trailerkit fits an existing page to your track instead: it plays the page slightly faster or slower (up to 25%) so its beats land on the song's, and starts the song where the page's drop lands on one of the song's drops. Only the tempo and the drop line up; the rest of the video was timed to its own score.

> **Your music, your responsibility.** trailerkit will play any audio file you give it, but it can't give you the right to use it. A commercial song needs a sync licence for a launch video, and YouTube, X, Instagram, TikTok and others detect copyrighted music and may mute, claim or remove the video. The generated score and `--music-ref` (below) are free to use anywhere.

### Shape the score on a reference track

If there's a song you want the video to feel like but can't license, give trailerkit the file and it shapes the generated score on it:

```sh
trailerkit music song.mp3 --duration 30 --style pitch       # analyse it: prints a score to paste, a storyboard music block, strong beats
trailerkit render page.html --music-ref song.mp3 --music-start 12  # or re-shape an existing page's score to it
```

The analysis runs on your machine and reads the song's structure: tempo and beat grid, key and whether it's major or minor, the energy curve, its sections and the drop. The score takes those and nothing else. None of the song's audio is in the video, and neither is its melody: the music is trailerkit's own score, in the genre closest to the song (by tempo, key and tone), following the same shape. `--start` / `--music-start` picks which part of the song the video follows. Without it, trailerkit picks the part that puts the song's biggest moment about a third of the way in: a drop into its loudest section, or else the first rise to it, never a quiet intro. `--genre` picks the band yourself (`pop`, `cinematic`, `lofi`, `trap`, `garage`), and `--bpm 140` sets the tempo yourself when the detected one is off (a half-time song can read at half speed). `--music-ref` can't be combined with `--music none` or your own track, since it re-shapes the generated score. Cut on the strong beats it lists, and the video moves with the song you had in mind. Agents can do the same through the MCP `analyze_music` tool.

A page talks to the renderer through `window.trailerkit`; see [docs/page-contract.md](docs/page-contract.md).

## Voiceover

A video can have a voice, and the video is cut to it. Give the storyboard's beats a `vo` line, then:

```sh
export ELEVENLABS_API_KEY=...                      # from elevenlabs.io; read only from the environment
trailerkit voice trailerkit/storyboard.json --voice Charlie
trailerkit voice --list                            # the voices on your account
```

It speaks every line with ElevenLabs and writes three files: `voice.wav`, the whole voiceover already placed in video time; `voicemap.js`, the start and end of every line and every word; and `voice.srt`. The page loads the map with `reel.voice(map)` and takes its timing from it: scene changes fall in the pauses, a click lands on the word that names it (`vo.word('share').at`), and `vo.captions({ mode: 'words' })` lights each word as it's said. Change a line and run it again: only that line (and its neighbours) is generated again, and the page re-times itself. The renderer measures the speech without the pauses between lines and sets it 4 dB over the music it sits on, whether that is your track or a generated score. It ducks the music about 8 dB under every line, lets it back up in the pauses, and writes subtitles next to the MP4.

Each style reads differently (hype faster and pushed, keynote calm and low). The checks catch a line too long for its beat before anything is generated, and after it, a line spoken too fast, a cut in the middle of a word, or the drop landing mid-sentence. [examples/voice](examples/voice/index.html) is the classic Formwell sample cut to a voiceover, and [examples/hero](examples/hero/index.html) is the hero video above. The full guide: [docs/voice.md](docs/voice.md). Without an ElevenLabs account, `--provider kokoro` uses a free local voice after `npm install kokoro-js` (about 400 MB; slower than real time on a CPU, and its word timings are estimated).

## The product's real motion

The rebuilt UI can move the way the product does. [reanimate](https://github.com/NiazMorshed2007/reanimate) records an animation on your live site (an entrance, a hover, a loader) and writes it down as a spec, one row per element per property; trailerkit turns that into tweens on the video's timeline:

```sh
trailerkit motion .reanimate/hero/ref/inspect.json --name hero --out trailerkit/motion.js
trailerkit motion .reanimate/cta-hover/spec.md --out trailerkit/motion.js
```

The page plays them with `reel.motion(window.TRAILERKIT_MOTION.hero, 0.4, { map })`, and a hover with `reel.motion.hover('#cta', 3, rows, { cursor: 0.6, out: 4.2 })`: the cursor arrives, the button's own transition plays, and it runs back when the cursor leaves. Easings are read as CSS reads them (`cubic-bezier()`, `steps()`, `linear()`) or as springs, and everything sits on the timeline, so it scrubs and renders frame by frame. Use it on your own product only. The method is in [skill/motion.md](skill/motion.md).

## Premium packs

trailerkit is free and MIT licensed, and stays that way. Optional paid packs add more looks and sounds:

- **[Styles Pro](https://buy.polar.sh/polar_cl_EpwQ8dVeEMcyfO0rByxJWLkwhIh7ChJnMSpTX20ZUUQ)** ($19): twelve more styles, each with its own motion: aurora (light and frosted glass, for AI apps), phosphor (a glowing monitor, for CLIs), sticker (a die-cut scrapbook, for social apps), ledger (a financial broadsheet), noir (black-and-white crime cinema, for security tools), arcade (an original 16-bit game), swiss (grid poster typography), papercut (a paper diorama), mercury (liquid chrome), clay (soft pastel), blueprint (a technical drawing) and riso (a two-ink print).
- **[Scores Pro](https://buy.polar.sh/polar_cl_qHqTvp4Od1iSrMKmoQXLVZ4IhXfDbuiUNOlxh2wFqEC)** ($15): sixteen scores, each with its own band of instruments: deep house, filter house, liquid drum & bass, hyperpop, amapiano, stomp-clap folk, epic trailer, tech keynote, chiptune, noir jazz, cinematic, pop, lo-fi jazz, trap, synthwave and future bass. Hear them on [the packs page](https://trailerkit.xyz/packs/).
- **[Both packs](https://buy.polar.sh/polar_cl_81h6QB8oj2E20BGS3C7mcH5Ss3CS26fppbKoG2zaGcQ)** ($25).

Each is a one-time purchase: a zip and a licence key for up to 3 computers. Install with `trailerkit pack add` ([docs/packs.md](docs/packs.md#after-you-buy-a-pack)). Payments go through Polar.

## Documentation

- [docs/setup.md](docs/setup.md): requirements, install, the MCP server, the optional pieces and troubleshooting.
- [docs/components.md](docs/components.md): the building blocks a page is made of.
- [docs/page-contract.md](docs/page-contract.md): how a page talks to the renderer.
- [docs/voice.md](docs/voice.md): writing, generating and mixing a voiceover.
- [docs/studio.md](docs/studio.md): the studio, a local timeline editor for a video.
- [docs/hyperframes.md](docs/hyperframes.md): opening a page in HyperFrames.
- [docs/mcp.md](docs/mcp.md): the MCP server and its tools.
- [Guides](https://trailerkit.xyz/guides/): making a [Product Hunt launch video](https://trailerkit.xyz/guides/product-hunt-launch-video/), a [CLI demo](https://trailerkit.xyz/guides/cli-demo-video/), [TikTok, Reels and Shorts cuts](https://trailerkit.xyz/guides/vertical-video-tiktok-reels-shorts/), and [setup for Claude Code and MCP clients](https://trailerkit.xyz/guides/claude-code-video/).
- [docs/packs.md](docs/packs.md): premium style and score packs — optional, sold separately; the core stays MIT.
- [docs/hero.md](docs/hero.md): how the hero video was made, step by step.
- [skill/](skill/SKILL.md): the agent skill: the workflow, the styles, music, voice, motion and review.

## Roadmap

1. Renderer CLI (cross-platform, contact sheets for review). ✅
   - Music choice: generated, your own track, or none, with effects on top. ✅
   - Beat detection for your own track, so cuts land on the beat. ✅ (`trailerkit music --map`, `render --sync`)
2. Building blocks: camera, cursor, captions, typing, terminal and browser frames, transitions, sound effects and a sectioned score. ✅ See [docs/components.md](docs/components.md).
   - Styles: classic, keynote, pitch, hype and studio presets. ✅
   - Port the Margin Notes example onto the blocks.
3. Agent skill: scan the project → storyboard → build the page → snap, review, fix → render. ✅ (`trailerkit init`, `snap --storyboard`)
4. Prove it on projects other than the first example. ✅ fzf, Uptime Kuma and Dark Reader (in [examples/](examples/)), and trailerkit's own promo ([examples/trailerkit](examples/trailerkit)) and hero ([examples/hero](examples/hero)).
5. Publish to npm. ✅ [`@txyyxb/trailerkit`](https://www.npmjs.com/package/@txyyxb/trailerkit), released from GitHub Releases.
6. Bundle GSAP and fonts so renders work offline.
7. Voiceover: generated speech the video is cut to ([#52](https://github.com/tayyab-ilyas/trailerkit/issues/52)). ✅ ElevenLabs and a local voice, the voice map, ducking, spoken subtitles and checks. Next: fitting the generated score to the voice, then your own recording, aligned to its script.
8. The product's real motion, captured with reanimate and replayed on the timeline (`trailerkit motion`, `reel.motion`). ✅
9. HyperFrames: every page is a HyperFrames composition, and `export --hyperframes` writes a project. ✅

## Releases

Versions follow [semver](https://semver.org) (0.x for now, so minor versions may break things), and every change is listed in [CHANGELOG.md](CHANGELOG.md).

**Merging a PR that bumps the version releases it, after a maintainer approves it on npm.** In the PR, change `version` in `package.json` and both versions in `server.json` (the [MCP registry](https://registry.modelcontextprotocol.io) entry; `npm test` checks they match), and add a `## [x.y.z]` section to `CHANGELOG.md`; the [CI check](.github/workflows/ci.yml) confirms the version is new and shows "Merging this PR releases vX.Y.Z". On merge, the [release workflow](.github/workflows/release.yml) stages the version on npm with [provenance](https://docs.npmjs.com/generating-provenance-statements) (`npm stage publish`, so nothing is public until a maintainer approves it with 2FA), tags `vX.Y.Z` and creates a GitHub pre-release from the CHANGELOG section. Once the version is approved and live on npm, the pre-release becomes a full release and "Latest" goes to the highest released version. That check runs hourly, but GitHub often delays scheduled runs, so after approving run `gh workflow run release.yml` to promote it right away. Then publish the new version to the MCP registry with [`mcp-publisher`](https://github.com/modelcontextprotocol/registry): `mcp-publisher login github` and `mcp-publisher publish`. PRs that don't touch the version just merge.

## License

MIT, see [LICENSE](LICENSE). The text-motion helpers are adapted from [Bang Motion](https://github.com/bangtutorial/bang-motion) (MIT); see [NOTICE](NOTICE).

The fzf, Uptime Kuma and Dark Reader examples are unofficial demos of [junegunn/fzf](https://github.com/junegunn/fzf), [louislam/uptime-kuma](https://github.com/louislam/uptime-kuma) and [darkreader/darkreader](https://github.com/darkreader/darkreader) (all MIT). They are not affiliated with or endorsed by those projects.
