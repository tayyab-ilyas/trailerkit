---
name: trailerkit
description: Make a launch video, demo video, product promo, trailer or explainer for this project with trailerkit. Use when the user asks for a video about their product, app, CLI, library, extension or site (for a launch, Product Hunt, a README, social posts or a landing page), or asks to change, re-time, re-score or re-render one in trailerkit/, including one scene of it in plain words ("make the pricing scene punchier").
---

# trailerkit: launch videos from this codebase

You make a short launch video for the project you are in. The video is one HTML page, `trailerkit/video.html`, built from the trailerkit runtime and rendered to MP4 by the trailerkit CLI. You do the thinking (what the product is, what story sells it, what the UI looks like); the runtime does the motion and sound.

CLI: `{{CLI}}`

Files you work with (all relative to the project root):

| Path | What it is |
| --- | --- |
| `trailerkit/storyboard.json` | The plan you write and the user approves. Format: [storyboard.md](storyboard.md). |
| `trailerkit/video.html` | The video. Start from [template.html](template.html). |
| `trailerkit/runtime/` | The runtime (`trailerkit.js`, `trailerkit.css`). Don't edit it. |
| `trailerkit/out/` | Stills, contact sheets and MP4s (git-ignored): `video.mp4`, and `video-vertical.mp4` (1080×1920) when the user wants a vertical cut. |

References, read when you reach that step: [style.md](style.md) (what makes it good, read before storyboarding), [styles.md](styles.md) (the style presets: classic, keynote, pitch, hype, studio), [components.md](components.md) (the API), [review.md](review.md) (the checklist), [voice.md](voice.md) (a voiceover the video is cut to), [motion.md](motion.md) (the product's real motion, captured with reanimate), [revise.md](revise.md) (changing one scene of a finished video), [studio.md](studio.md) (requests from the timeline editor), [example.html](example.html) (a complete 24-second video), [page-contract.md](page-contract.md) (music modes and the render contract).

## Workflow

### 1. Understand the product (read, don't guess)

Read, in this order, until you can answer the questions below: README and docs, `package.json`/`pyproject.toml`/`Cargo.toml` (name, description, bin), the landing page or marketing copy if the repo has one, the main UI entry points and components, the styles (CSS variables, Tailwind config, theme files) and any logo or icon files.

Answer for yourself, with evidence from the repo:

- **Name** and the **one-line promise** (what changes for the user), in the project's own words where possible.
- **Audience**: who uses it, and the pain they have before it.
- **Surface**: how people use it: `cli`, `web` app, browser `extension`, `desktop` app, `api`/library, `mobile`. This decides the frames you use.
- **Three moments** that can be *shown*, not described: a command and its output, a click and its result, a before and after. Prefer the moments the README leads with.
- **Brand**: ink, paper and accent colours, fonts, logo, taken from the code. If there is no brand, pick a restrained palette and say so.

Do not invent features, numbers, testimonials, customer logos or press quotes. Every claim in the video must be true of this repo. Example data in the UI (file names, users, commits) should be plausible and clearly sample data, never real people or real companies.

### 2. Storyboard, then stop for approval

First pick the **style** from [styles.md](styles.md): `classic`, `keynote` (calm, Apple-like), `pitch` (demo-day, YC-like), `hype` (fast, on the beat) or `studio` (a motion designer's promo: 3D type, tilted UI, graphic wipes), or a premium style from an installed pack, if styles.md ends with a "Premium styles" section (offer those only when it does). Use the one the user asked for; otherwise choose the one that fits the product and say why. The style sets the length, beat lengths, caption length, camera, transitions and music, so read its section before writing beats.

Write `trailerkit/storyboard.json` following [storyboard.md](storyboard.md), the rules in [style.md](style.md) and the style's section. Default to 1920×1080 and generated music, at the style's length (20–35 seconds for `classic`). One page renders every shape, so a vertical 1080×1920 cut for TikTok, Reels, Shorts and phone-first posts costs a layout pass, not a second video: offer it, and list the shapes in `format.cuts`.

**A reference track.** If the user names a song or a track whose feel they want, shape the score on it before you write beats. With the file:

```sh
{{CLI}} music path/to/song.mp3 --duration <video length> --style <style>
```

(Without `--start`, it picks the part of the song that puts its biggest moment, a drop into the loudest section, about a third of the way in, and skips a quiet intro; pass `--start 30` to choose another part. `--genre` picks the band yourself; otherwise it's matched to the song.) If the printed tempo looks wrong, such as half speed for a fast trap or garage song, or the user says the song is faster, run it again with `--bpm <tempo>`. If `confidence.bpm` is below 0.15 (no drums, or loose timing), the score keeps the style's tempo and genre and takes only the key, scale, energy and drop. It analyses the song locally and prints its tempo, key, major or minor, sections and drop; a `score` object for the page; a `music` block for the storyboard; and the strong-beat times. Put the `music` block in the storyboard as printed, and line the beats up with it: big cuts, scene changes and the hero moment on the listed strong beats, the biggest one on the drop. The score keeps the song's structure only. The video contains none of its audio and none of its melody; it is trailerkit's score in the genre closest to the song, so it will feel related, not identical. Tell the user that in one sentence.

If they name a song but have no file, ask for one. If they'd rather not, choose the tempo, key, major or minor, and genre by ear from what they describe ("dark, around 140, builds into a drop at 10 s"), say what you chose, and carry on.

Then show the user the style (and the others in one line each, so they can switch), a short table (time, beat, what's on screen, caption) and the music plan, and ask for changes. **Wait for their answer before building**, unless they already told you to go ahead without checking. Ask them here, once, whether they want generated music, their own track (`--music song.mp3`, they need the rights) or none, whether the video should have a voiceover (offer it for `classic`, `keynote` and `pitch`; see [voice.md](voice.md)), and whether they also want the vertical cut for social posts (default: 16:9 only; say yes for a social launch). With a voice, the table gets a column for each beat's spoken line, and you name the voice.

**A voiceover.** Write each speaking beat's `vo` line following [voice.md](voice.md). After the user approves, generate it (`{{CLI}} voice trailerkit/storyboard.json`, or the MCP tool `generate_voice`); it writes `trailerkit/voicemap.js` with every line's and word's times. Move the beats to fit the voice where a line ran long, then build the page on the voice map: scene changes in its pauses, moments on the words that name them.

**Their own track.** Any audio file works, but tell the user once, plainly, that they need the rights to use it where they post the video (a commercial song needs a sync licence, and YouTube, X, Instagram and TikTok detect copyrighted music and may mute, claim or remove the video), and that the generated score or a reference track (`--music-ref`) are free to use anywhere. Then cut the video to the song, following [music.md](music.md): `{{CLI}} music song.mp3 --duration <length> --map trailerkit/beatmap.js` writes the song's beat map (beats on the actual hits, bar lines, phrases, drops, every kick, snare and hat), and the page is built on it with `reel.react(map)`: scenes change on its phrases, the title and end card land on its drops, motion answers its hits, and the page plays the track itself. Don't build on a generated score and lay the song under it. (`--music song.mp3 --sync` still fits an existing page to a song, tempo and drop only, when there is no time to recut it.) Never alter, pitch-shift, distort or otherwise disguise a song to get it past copyright detection, even if asked; offer the generated score or `--music-ref` instead.

### 3. Build the page

Copy [template.html](template.html) to `trailerkit/video.html` and fill it in:

1. **Style and theme**: pass the storyboard's style to `Trailerkit.create({ style, … })`. For `studio`, also load `runtime/fx.css` and `runtime/fx.js` and call `const fx = TrailerkitFX.install(reel)` for its blocks (see the "Studio effects" section of [components.md](components.md)). Theme the `.tk-stage` variables with the brand colours and fonts. For a dark product (most CLIs and developer tools) add the `dark` class to `.tk-stage` first.
2. **Rebuild the product UI** in the world layer as static HTML and CSS: the screens your beats need, nothing more. Copy the real markup structure, class names' visual result, copy text, spacing and colours from the components you read, scaled for 1080p (UI text 18–28 px, so it reads on a phone). Simplify: drop navigation and chrome that no beat touches. Never screenshot or iframe the live app; it must be rebuilt so it stays sharp under camera zoom.
3. **Put it in a frame**: `tk-terminal` for CLIs, `tk-browser` for web apps and extensions (the extension's own UI goes on top of a page), `tk-window` for desktop apps, an editor-like `tk-window` plus `tk-terminal` for libraries and APIs.
4. **Schedule the beats** inside `reel.start(() => { … })`: one `reel.scene('<id>', at, end, (s) => { … })` per beat, with the beat's `id`, `at` and `end` from the storyboard. Inside a scene, take every time from `s.at` and `s.end` (or the voice map or beat grid), never from where the previous scene stopped, so one scene can later be redone alone ([revise.md](revise.md)). Use the blocks in [components.md](components.md); reach for raw GSAP on `reel.tl` only for product-specific motion.
   **Both shapes** (when `format.cuts` has `9:16`): don't pass `width`/`height` to `create()`; the renderer picks the frame. Lay out the 16:9 frame first, then add `.tk-portrait` rules that rebuild it tall (stacked panels with `.tk-split`, no sidebar, a window about 900 px wide, captions at `top: var(--tk-safe-top)`), and branch camera targets, zooms and fixed points with `reel.pick(landscape, portrait)` or `if (reel.portrait)`. Aim the camera at elements, not coordinates, so it follows the layout. See "Vertical and square" in [components.md](components.md); [example.html](example.html) does it.
5. **Voice** (if the video has one): load `voicemap.js` and call `const vo = reel.voice(window.TRAILERKIT_VOICEMAP)`; take the times of scene changes, clicks and reveals from `vo.pause(k)`, `vo.word('…').at` and `vo.line(k)` rather than typing seconds, as [voice.md](voice.md) shows.
6. **The product's own motion** (optional; only when reanimate is installed or the user asks, and only for the user's own product): capture its entrance, hover states and transitions from its live site or a screen recording, convert them with `{{CLI}} motion` and play them with `reel.motion()` and `reel.motion.hover()`, following [motion.md](motion.md). Otherwise the blocks above set the motion.
7. **Score**: map beat moods to `score.sections` at the style's tempo (`tense` for the problem, `lift` for the product, `resolve` under the end card; `keynote` uses `air`, `hype` uses `build` then `drive`). With a reference track, paste the `score` object `{{CLI}} music` printed instead (it carries `bpm`, `key`, `scale`, `genre`, `sections` and `drop`), and schedule the big moments on the strong-beat times it listed. With a voice, put the score's `drop` in a pause between lines.

### 4. Review loop (at least once, at most three rounds)

```sh
{{CLI}} snap trailerkit/video.html --storyboard trailerkit/storyboard.json --out-dir trailerkit/out
```

This saves a still at the start, middle and end of every beat and a labelled contact sheet at `trailerkit/out/sheet.png`. **Open the sheet image and look at it.** With a vertical cut, snap it too (add `--vertical`; it writes `sheet-vertical.png`) and review both: on the tall frame, nothing cut off at the sides, nothing key in the top 12% or bottom 20%, no caption over the action, no text too small to read on a phone. Go through [review.md](review.md), fix what fails, and snap again. For a doubtful moment, snap the exact seconds: `{{CLI}} snap trailerkit/video.html 7.4 7.6 --out-dir trailerkit/out`. Page errors are printed by the CLI; fix every one. With a voice, snap also prints the page's voice checks (cuts inside words, the drop mid-line); fix every one.

### 5. Render and hand over

```sh
{{CLI}} render trailerkit/video.html --out trailerkit/out/video.mp4
```

Add `--music path/to/song.mp3 --sync` for the user's own track (it plays the song itself, so they need the rights; `--sync` fits the video to it, `--music-start 12` picks the part yourself), or `--music none`. To re-shape an existing page's score to a reference track without editing it, add `--music-ref path/to/song.mp3` (and `--music-start`): the generated score follows the song's structure and none of its audio is used. For the vertical cut too, add `--formats 16:9,9:16`: it renders `video.mp4` and then `video-vertical.mp4` (or `--vertical` for the vertical one alone). Rendering takes about 5 seconds per second of video, per shape. For `studio` and `hype`, render the final video with `--motion-blur 6` for camera-like blur on fast moves (it takes about six times as long, so leave it off while you iterate). A page with a voice is mixed with it automatically (the music ducks under each line) and gets subtitles next to the MP4 (`video.srt`). Then tell the user where the MP4 is, how long it is, the music and the voice used, and how to preview the page in a browser (open `trailerkit/video.html`; `?debug=1` adds a scrub bar). Mention anything you could not verify, such as how the audio sounds.

## Changing an existing video

Read `storyboard.json` and `video.html` first. Keep the storyboard and the page in sync: if you move a beat, move its block, its captions and its score section. Snap the beats you touched before rendering again.

**One scene, in plain words** ("make the pricing scene punchier", "scene 3: show the dark mode instead", "make the demo shorter", "swap these two"): follow [revise.md](revise.md). In short: `{{CLI}} beats trailerkit/video.html` to find the beat the user means, change only that beat's storyboard entry and its `reel.scene` block, run `voice` again only if its line changed (the other lines come from the cache), check it with `{{CLI}} snap trailerkit/video.html --beat <id> --out-dir trailerkit/out`, and render the whole video once at the end.

**From the studio.** `{{CLI}} studio` opens a timeline editor next to the video; its trims, reorders, speeds, texts, style and score go to `trailerkit/edit.json`, which preview and `render` apply over the page. What the timeline can't do, the user sends you as requests: list them with `{{CLI}} studio requests` (MCP: `studio_requests`), work each with the one-scene workflow, and answer it, following [studio.md](studio.md). Read `edit.json` before you change times in a page that has one.
