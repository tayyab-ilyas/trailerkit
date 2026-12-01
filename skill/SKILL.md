---
name: launchreel
description: Make a launch video, demo video, product promo, trailer or explainer for this project with launchreel. Use when the user asks for a video about their product, app, CLI, library, extension or site (for a launch, Product Hunt, a README, social posts or a landing page), or asks to change, re-time, re-score or re-render one in launchreel/.
---

# launchreel: launch videos from this codebase

You make a short launch video for the project you are in. The video is one HTML page, `launchreel/video.html`, built from the launchreel runtime and rendered to MP4 by the launchreel CLI. You do the thinking (what the product is, what story sells it, what the UI looks like); the runtime does the motion and sound.

CLI: `{{CLI}}`

Files you work with (all relative to the project root):

| Path | What it is |
| --- | --- |
| `launchreel/storyboard.json` | The plan you write and the user approves. Format: [storyboard.md](storyboard.md). |
| `launchreel/video.html` | The video. Start from [template.html](template.html). |
| `launchreel/runtime/` | The runtime (`launchreel.js`, `launchreel.css`). Don't edit it. |
| `launchreel/out/` | Stills, contact sheets and MP4s (git-ignored). |

References, read when you reach that step: [style.md](style.md) (what makes it good, read before storyboarding), [components.md](components.md) (the API), [review.md](review.md) (the checklist), [example.html](example.html) (a complete 24-second video), [page-contract.md](page-contract.md) (music modes and the render contract).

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

Write `launchreel/storyboard.json` following [storyboard.md](storyboard.md) and the rules in [style.md](style.md). Default to 20–35 seconds, 1920×1080, generated music.

Then show the user a short table (time, beat, what's on screen, caption) plus the music plan, and ask for changes. **Wait for their answer before building**, unless they already told you to go ahead without checking. Ask them here, once, whether they want generated music, their own track (`--music song.mp3`, they need the rights) or none.

### 3. Build the page

Copy [template.html](template.html) to `launchreel/video.html` and fill it in:

1. **Theme** the `.lr-stage` variables with the brand colours and fonts. For a dark product (most CLIs and developer tools) add the `dark` class to `.lr-stage` first.
2. **Rebuild the product UI** in the world layer as static HTML and CSS: the screens your beats need, nothing more. Copy the real markup structure, class names' visual result, copy text, spacing and colours from the components you read, scaled for 1080p (UI text 18–28 px, so it reads on a phone). Simplify: drop navigation and chrome that no beat touches. Never screenshot or iframe the live app; it must be rebuilt so it stays sharp under camera zoom.
3. **Put it in a frame**: `lr-terminal` for CLIs, `lr-browser` for web apps and extensions (the extension's own UI goes on top of a page), `lr-window` for desktop apps, an editor-like `lr-window` plus `lr-terminal` for libraries and APIs.
4. **Schedule the beats** inside `reel.start(() => { … })`, one commented block per beat, times from the storyboard. Use the blocks in [components.md](components.md); reach for raw GSAP on `reel.tl` only for product-specific motion.
5. **Score**: map beat moods to `score.sections` (`tense` for the problem, `lift` for the product, `resolve` under the end card).

### 4. Review loop (at least once, at most three rounds)

```sh
{{CLI}} snap launchreel/video.html --storyboard launchreel/storyboard.json --out-dir launchreel/out
```

This saves a still at the start, middle and end of every beat and a labelled contact sheet at `launchreel/out/sheet.png`. **Open the sheet image and look at it.** Go through [review.md](review.md), fix what fails, and snap again. For a doubtful moment, snap the exact seconds: `{{CLI}} snap launchreel/video.html 7.4 7.6 --out-dir launchreel/out`. Page errors are printed by the CLI; fix every one.

### 5. Render and hand over

```sh
{{CLI}} render launchreel/video.html --out launchreel/out/video.mp4
```

Add `--music path/to/song.mp3 --music-start 12` for the user's own track, or `--music none`. Rendering takes about 5 seconds per second of video. Then tell the user where the MP4 is, how long it is, the music used, and how to preview the page in a browser (open `launchreel/video.html`; `?debug=1` adds a scrub bar). Mention anything you could not verify, such as how the audio sounds.

## Changing an existing video

Read `storyboard.json` and `video.html` first. Keep the storyboard and the page in sync: if you move a beat, move its block, its captions and its score section. Snap the beats you touched before rendering again.
