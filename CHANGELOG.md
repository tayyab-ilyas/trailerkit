# Changelog

All notable changes to trailerkit are listed here. Versions follow [semver](https://semver.org); while trailerkit is 0.x, a minor version may change the page contract or the runtime API.

Each version is released when a PR that bumps `version` in `package.json` is merged: it is staged on npm as [`@txyyxb/trailerkit`](https://www.npmjs.com/package/@txyyxb/trailerkit) for a maintainer to approve, and becomes a GitHub Release. Add your changes under the version's heading in that PR.

## [Unreleased]

## [0.15.0] - 2026-12-29

### Added
- **`trailerkit studio --demo`: try the studio in one command.** It copies a sample video (Formwell, a made-up form builder) into `./trailerkit-demo` (or the folder you name) and opens it with four sample suggestions to review, one of them a group of three variants. The copy carries its own runtime, so it renders anywhere.
- **Notes your agent answers.** Press **M** to pin a note on the timeline: a flag on the ruler and a line in the new Notes panel. **Address notes** sends the open notes as one request, and the agent answers each with its own suggestion (`studio_edit` takes `answers: "n2"`; shell `--answers`). `studio_state` lists the open notes. A suggestion's card and review quote the note it answers; a note the agent covered without a suggestion links to its reply.
- **Export presets for wherever the video goes.** `trailerkit export <video.mp4> --preset gif,ph-gif,x,linkedin,thumbnail` (or `all`), `render --export …`, and **Export** on each finished render in the studio:
  - `gif`: a README GIF under 10 MB;
  - `ph-gif`: a 1270×760 Product Hunt gallery GIF under 3 MB;
  - `x`: H.264/AAC inside 1920×1200, 2:20 at most;
  - `linkedin`: H.264/AAC at 30 fps;
  - `thumbnail`: 1280×720, and 1200×630 for link previews, from the most detailed frame.

  A GIF too big at its smallest width gets a shorter loop. Files go next to the video unless `--out-dir` is given.
- **Other agents in the Ask box get trailerkit's MCP tools.** Codex (`-c mcp_servers.trailerkit.*`, tools pre-approved), Gemini CLI (a per-run system settings file, the folder trusted for the run), opencode (an inline `mcp` entry) and Cursor (`--trust` and `--approve-mcps` where its CLI has them; MCP through the shell). These follow each CLI's docs and stay labelled experimental.

### Changed
- **The studio makes the sound in the background.** The server bakes the music and effects stems in a headless tab when the studio starts, after each edit, and for every open suggestion; the editor plays them from the cache, and the music lane shows "Making the score… N%". On a cold Windows install the music now plays about 10 s after start.

### Fixed
- **Renders as root on Linux** (Docker, most CI): Chromium won't start there with its sandbox, so every launch now adds `--no-sandbox` as root on Linux, or with `TRAILERKIT_NO_SANDBOX=1`.
- **A long video's generated score no longer times out.** Building the score for a 3-minute video takes minutes, past puppeteer's default 3-minute call limit (`Runtime.callFunctionOn timed out`); the renderer and the studio's browser now allow 30 minutes.
- **Pages with many `<video>` clips load reliably.** They were opened with `networkidle0`, which a page streaming many clips may never reach (`Navigation timeout of 30000 ms`). Pages now load on the load event, wait up to 10 s for the network to settle, then for `window.trailerkit.ready`, which already waits for every clip and font.
- **Closing the studio leaves nothing running.** Waits clear their timers and end on close, `close()` shuts the headless browser first, and no browser starts after close (a closed studio could keep its process alive for minutes).

## [0.14.0] - 2026-12-28

### Added
- **Your agent proposes edits on the studio's timeline, and you review them.** Agents change the timeline with the editor's own operations, as proposals: nothing changes until you accept. See "Your agent on the timeline" in [docs/studio.md](docs/studio.md) and the contract in [studio/AGENTIC.md](studio/AGENTIC.md).
  - New MCP tools:
    - `studio_state` reads the timeline: clips with their times, texts, style, score, requests and proposals.
    - `studio_edit` proposes ops, or 2–6 variants for an open-ended ask. Use `replaces` for drafts it refines, and `apply: true` only when you ask the agent outright to change the edit itself.
    - `studio_look` returns frames of the edited or proposed cut on one contact sheet, as an image.
    - `studio_proposals` and `studio_withdraw`.
    - CLI equivalents: `trailerkit studio state | propose | proposals`.
  - Ops: trim, speed, length, move, split, delete, duplicate, insert, text, style, score, mute and replace. Clips are named by position, scene id (`styles#2`) or file name, and a failed op says what exists.
  - **Review in the studio:**
    - Suggestions show as cards, with variants as tabs.
    - Review mode switches between Before and After instantly with `B`. Changed clips are outlined and tagged; removed clips show as ghosts.
    - Accept only some changes by unticking steps. Accepting is one undoable step ("Undo Tighter hook"), and accepting one variant rejects the others.
    - When the timeline has changed since a proposal was made, its steps are applied to the current edit, or the studio says which no longer apply.
  - When the studio runs Claude Code on a request, it gets these tools and is told to read the timeline first, propose variants for open-ended asks, check them with `studio_look`, and edit the page's files only for new visuals. The other agent CLIs use the `trailerkit studio` commands.
- **Footage: real video clips on the timeline.** Import an mp4, webm or mov (button or drop) into `media/` next to the page.
  - Footage clips are trimmed (in seconds of the file), sped up, moved and split like scenes, and the timeline draws their frames.
  - The runtime seeks each footage frame exactly for render, and the render mixes the file's own sound, ducking the music a little under it; `mute.media` mutes it.
  - Under footage the page holds still and the beat carries on. Pages without footage render exactly as before.
  - In `edit.json` a footage clip is `{ "media": "media/demo.mp4", "in", "out", "speed", "fit" }`; see [studio/CONTRACT.md](studio/CONTRACT.md).

### Fixed
- The studio's `requests.json` (and the new `proposals.json`) can no longer be wiped when two processes write at once on Windows: a file caught mid-rename is read again, and a busy lock is waited for.

## [0.13.0] - 2026-12-27

### Added
- **`trailerkit studio`: a local timeline editor for the video.** `trailerkit studio [page]` opens the page as the player, with a timeline under it and an inspector beside it, on 127.0.0.1. See [docs/studio.md](docs/studio.md).
  - The timeline has tracks for scenes (with filmstrips), camera moves, text, effects (sound effects, cuts and fx.js effects), the voice (with waveforms) and the music's sections with the drop. Edits snap to beats, bars, cuts and the drop.
  - Trim, reorder (one clip or several), split, delete, duplicate and change speed (0.25–4×); rewrite texts; swap the style and the score; mute music, effects or voice; switch between 16:9, 9:16 and 1:1. Undo and redo survive a restart.
  - Render from the studio, in the current format, with progress and a list of renders.
  - **Ask the agent:** a request goes to your coding agent over MCP (`studio_requests` and `studio_resolve`), or the studio runs your own signed-in agent CLI on it: Claude Code (verified), Codex, Gemini CLI, opencode and Cursor Agent (experimental). It's off until you turn it on, it can only edit the project and run trailerkit, and trailerkit never asks for or handles an API key. `trailerkit studio --agent <id>` picks one.
- **`edit.json`: non-destructive edits.** The studio writes its changes to `edit.json` next to the page and never rewrites the page. The runtime applies it, and so do `render`, `snap` and `beats`, so the preview and the MP4 match; the voice and the subtitles follow cuts and speed. `--no-edit` ignores it and `--edit <file>` uses another. "Bake into page" asks your agent to make the edit part of the page. The format is in [studio/CONTRACT.md](studio/CONTRACT.md).
- **Studio mode in the runtime:** with `?studio=1`, `api.studio` gives the page's tracks, its own timeline and the mapping between the two. fx.js effects are recorded there.
- The installed skill gains `studio.md`, for requests that come from the studio.

## [0.12.0] - 2026-12-25

### Added
- **Score packs can bring their own band.** `Trailerkit.defineBand(name, { band(kit), runup })` registers a band: its own instruments, drums and arrangements, played per section of the score. A pack preset names its band script with `band`, and `score.genre` (or a style's `genre`) can then name the band.
  - The kit hands a band the score's audio context, tempo, key and scale, the drop, the mix buses and the built-in synths and drums, so a band can reuse them or build its own.
  - `Trailerkit.bands()` lists the bands loaded on the page. An unknown genre now says to load the band's script.
  - `trailerkit pack score` prints the `<script>` tag for a preset's band, `init` lists it in the skill's `music.md`, and `music.script` in the storyboard points the page at it.
  - See "A preset with its own band" in [docs/packs.md](docs/packs.md). Scores Pro 1.1 uses it for six scores with their own bands, and needs trailerkit 0.12.0 or later.

### Changed
- **Preset arcs fit short videos.** A preset's resolve (`from_end`) is kept to the last quarter of the video, so a 12-second video still gets its build and drop before it resolves.
- **README:** the premium packs section describes Styles Pro 1.1 (five styles) and Scores Pro 1.1 (six scores).

## [0.11.2] - 2026-12-25

### Added
- **`trailerkit --version`** (or `-v`) prints the installed version.
- **After you buy a pack**, a short guide in [docs/packs.md](docs/packs.md#after-you-buy-a-pack): which zip goes with which key, the two commands, and how to move a key to another computer.

### Changed
- **Clearer pack messages.** A key for a different pack now says which pack it belongs to, and that each pack has its own key. A key from another store gets its own message. After `pack add`, the CLI says to run `init` again in each project.
- **The website moved to [trailerkit.xyz](https://trailerkit.xyz).** The README, `package.json` (`homepage`) and `server.json` (`websiteUrl`) point there, and the old address redirects. The README links the new guides and the premium packs.
- **npm keywords** add promo video, Product Hunt, video generator, vertical video, MCP and Cursor.

## [0.11.1] - 2026-12-25

### Changed
- **Pack licence keys are checked with Polar.** `lib/license-polar.mjs` uses Polar's customer-portal licence endpoints, which take no access token: the buyer's key is the credential. It is now the default provider.
  - A Polar key belongs to a licence-key benefit, so a pack's `licensing.product_ids` are benefit ids and `store_id` is the organisation id. A bundle with both benefits gives one key per pack.
  - A benefit without device activations is accepted on validation alone.
  - Lemon Squeezy stays for keys already sold there; it takes no new sellers and stops processing payments on 31 March 2027.
  - Packs that use Polar need trailerkit 0.11.1 or later. See [docs/packs.md](docs/packs.md).

## [0.11.0] - 2026-12-24

### Added
- **One-line install.** In your project's root, `curl -fsSL https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/install.sh | sh` (macOS, Linux) or `irm https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/install.ps1 | iex` (Windows).
  - It checks for Node 22.12+, runs `init`, then `doctor`, and prints the `claude mcp add` line when Claude Code is installed.
  - It never installs Node and never uses sudo.
- **`trailerkit doctor [dir] [--json]`** (MCP: `doctor`) checks Node, a browser, ffmpeg and the installed skill, plus kokoro-js and the ElevenLabs key as optional pieces. Each check prints one line, `ok` or `missing`, with the fix. The key is only ever reported as set or not set.
- **Captions burned into the video.** `reel.captions()` draws the spoken line from the voice map, a few words at a time.
  - The word being said is lit, the words to come are dimmed, and each style has its own look.
  - The text is phone-sized and set in a portrait layout on a vertical frame.
  - `render`, `snap` and `export` take `--captions` (add them to any page with a voice) and `--no-captions`. MCP: `captions` on `render` and `snap`.
  - `Trailerkit.captionChunks()` is the cutting logic as a pure function.
- **Change one scene in plain words.** Each beat's code is one block, `reel.scene(id, at, end, (s) => { … })`, with times from the storyboard, the voice map or the beat grid, so one scene can be rewritten without moving the others. Storyboard beats get an `id`.
  - `trailerkit beats <page|storyboard>` lists them.
  - `snap --beat <id>` gives five stills and a sheet of one beat.
  - `render --beat <id>` renders that beat alone, with its slice of the mix.
  - MCP: `list_beats`, `preview_beat`, and `beat` on `render`.
  - [skill/revise.md](skill/revise.md) is the method: map the request to one beat, edit only it, check it, then render once. The hero and starter examples are written this way.
- **Vertical and square cuts from the same page.** `render` and `snap` take `--vertical` (1080×1920), `--size` (`1:1`, `4:5`, `WxH`) and `--formats 16:9,9:16`, which renders each in turn.
  - Other shapes get a suffix (`video-vertical.mp4`), so the 16:9 file is never overwritten.
  - `reel.portrait`, `reel.pick(landscape, portrait, square)`, `reel.safe` (the area clear of TikTok, Reels and Shorts' own UI), `camera.fit()` and `.tk-split` let a page lay itself out for the frame.
  - Built-in captions, subtitles, backdrops and frames adapt by themselves.
  - MCP: `size` on `render` and `snap`. The starter and the skill's template work in both shapes.
- **Packs** (optional; [docs/packs.md](docs/packs.md)): premium style and score packs, distributed separately from the MIT core.
  - `trailerkit pack add <zip|dir|url> [--key KEY]`, `pack list`, `pack remove` and `pack score <preset>`. MCP: `list_packs`.
  - `init` copies installed packs into the project, so renders stay reproducible.
  - `Trailerkit.defineStyle()` lets a pack's style build on a built-in one, and `score.mix` sets the drums, music and space levels.
  - A paid pack's licence key is checked once, at `pack add`, through Lemon Squeezy. Nothing is checked at render time.

### Changed
- `package-lock.json` carries the package's own version again; it had been left at 0.9.1.

## [0.10.0] - 2026-12-22

### Added
- **Voiceover.** A video can speak, and it is cut to the voice. Each speaking beat in the storyboard gets a `vo` line. `trailerkit voice trailerkit/storyboard.json --voice NAME` (MCP: `generate_voice`) speaks them with ElevenLabs, and `--provider kokoro` uses a free local voice. It writes three files: `voice.wav`, already placed in video time; `voicemap.js`, the time of every line and word; and `voice.srt`. Lines are cached, so changing one regenerates only that one. Checks run before generating (a line too long for its beat) and after (a line spoken too fast, the drop landing mid-line).
- `reel.voice(map)` cuts the page to the voice. `vo.pause(k)` gives the silences to cut in, `vo.word('share').at` the word to land a click on, and `vo.captions({ mode: 'words' })` spoken subtitles, word by word. `vo.report()` flags a cut inside a word or a line running into the next. The render ducks the music under each line and writes subtitles next to the MP4; `--voice` and `--voice-gain` override the page's voice.
- **The product's real motion.** [reanimate](https://github.com/NiazMorshed2007/reanimate) captures an animation on your live site. `trailerkit motion <spec.md|inspect.json>` turns the capture into timeline rows (`window.TRAILERKIT_MOTION`), and `reel.motion(rows, at)` plays them in the video. Easings are read as CSS reads them (`cubic-bezier()`, `steps()`, `linear()`) or as springs. `reel.motion.hover(target, at, rows, { out, cursor })` plays a hover state: the cursor arrives, the transition runs, and it runs back when the cursor leaves. `Trailerkit.ease` and `Trailerkit.spring` give hand-written tweens the same easing. `skill/motion.md` is the method; use it on your own product only.
- **HyperFrames.** Every trailerkit page is also a [HyperFrames](https://github.com/heygen-com/hyperframes) composition. `trailerkit export page.html --hyperframes dir` (MCP: `render` with `hyperframes`) writes a project that `npx hyperframes preview` and `npx hyperframes render` open. It contains the page, the runtime, the page's files and the soundtrack mixed to WAV. Video clips are baked to the full timeline, so HyperFrames draws them frame for frame. [docs/hyperframes.md](docs/hyperframes.md) says what carries over.
- **Guides.** [docs/setup.md](docs/setup.md) covers requirements, install, the MCP server, the optional pieces (voice, reanimate, your own song, HyperFrames) and troubleshooting. [docs/voice.md](docs/voice.md) covers writing, generating and mixing a voiceover. [docs/hero.md](docs/hero.md) walks through how the hero video was made. The README has a list of the docs.
- [examples/hero](examples/hero/index.html), trailerkit's new hero video: "the video makes itself". It runs on trailerkit's generated trap score, with an ElevenLabs voice, the landing page's captured motion and a HyperFrames export scene. It is the video on the README and the website.

### Changed
- The voice sits where a produced voiceover does. The speech is measured without the pauses between lines and set 4 dB over the music it sits on: −13 LUFS over your own track, and the score's own level plus 4 dB over a generated score. Before, one-pass loudnorm counted the pauses and left the speech about 7 dB short, so it sank under a hot generated score. `render` and the HyperFrames export both use the new level.
- `init` adds `voice-cache/` to `trailerkit/.gitignore`, next to `out/`.

## [0.9.1] - 2026-12-21

### Added
- An entry for the [official MCP registry](https://registry.modelcontextprotocol.io), `io.github.tayyab-ilyas/trailerkit`: `package.json` carries the `mcpName` the registry verifies, and `server.json` is the entry (the npm package, run with `mcp` over stdio).

### Changed
- The README and the MCP guide are up to date for 0.9: the screen effects, the website, beat detection for your own track marked done, and `analyze_music`'s `map` and the guide's `music` topic in `docs/mcp.md`.

## [0.9.0] - 2026-12-21

### Added
- Screen effects in `fx.js`, for any style: `fx.whip` (whip pan), `fx.zoom` (zoom through) and `fx.slices` (bands slide apart) as transitions that cut on a bar line at their `mid`, and `fx.glitch` (slice tears and RGB split), `fx.shake`, `fx.expose`, `fx.invert` and `fx.leak` (light leak) as hits. They act on the whole frame, combine, and are computed from the timeline's time, so previews, snaps and renders match frame for frame. The `hype` skill now uses them as punctuation on the music, under the photosensitivity limit, instead of ruling them out.

## [0.8.1] - 2026-12-20

### Fixed
- On a page cut to your own song (`score: false`), `reel.beat()`, `reel.bar()` and `kinetic()` counted at a 96 bpm fallback instead of the song's tempo. After `reel.react(map)` they now count the song's actual beats.
- `skill/music.md` asked for `--motion-blur 4` on the final render; it now matches the skill (`--motion-blur 6` for `studio` and `hype`).
- A beat map could read a song at 2/3 (or 3/2, 4/3, 3/4) of its tempo: a 156 bpm trap beat whose hats run in dotted eighths read as 104 bpm, its grid explained almost none of the hits, and the map warned of no steady beat. Related tempos are now checked against where the kicks fall and switched to when they clearly explain the track better; on trailerkit's own scores, no track is off the beat any more (one was).

## [0.8.0] - 2026-12-20

### Added
- Motion blur. `trailerkit render --motion-blur N` (MCP: `motion_blur`) captures N sub-frames for each frame, spread over a shutter centred on the frame's time (`--shutter`, default 0.5 of a frame), and blends them, so tilts, wipes and punch-ins blur like a camera's. Off by default; a render takes about N times as long. Pages need no change.
- `fx.lens()`: depth of field for the studio blocks. It blurs the world outside a focus area and pulls focus with `lens.focus(at, dur, { on, r, blur })`, following an element through camera moves and 3D tilts; captions stay sharp. `shape: 'band'` gives a tilt-shift band.
- `skill/styles.md`: `studio` product scenes pull focus with `fx.lens`, and the final render uses `--motion-blur 6`.
- Fit a video to your own track. `trailerkit render page.html --music song.mp3 --sync` (MCP: `sync`) analyses the song, plays the page slightly faster or slower (within 0.8–1.25×) so its beats land on the song's, and starts the song where the page's drop lands on one of the song's drops. Effects are retimed with the page; nothing is cut. `window.trailerkit.score` now reports the page's `bpm`, `drop` and `sections` for this.
- A rights notice whenever your own track is used, in the CLI, the MCP render result and the README: trailerkit plays any audio you give it, but you need the rights to use it where you post.
- `skill/SKILL.md`: with the user's own track, the agent tells them about the rights once and never disguises a song to get past copyright detection.
- Cut a video to your own song. `trailerkit music song.mp3 --duration 45 --map beatmap.js` (MCP: `analyze_music` with `map`) writes the song's beat map in video time: beats placed on the actual hits, bar lines, 4-bar phrases, drops on their impact, every kick, snare and hat hit with its strength, and each band's level per frame. Without `--start`, the window starts on the bar line two bars before the first drop that fits. A track with no steady beat (speech, a voice-over, free-time music) is flagged in the map (`steady: false`) and with a warning, in place of a grid that looks confident and isn't.
- `reel.react(map)` builds a page on a beat map: the song's grid (`rx.phrase(k)`, `rx.drops`, `rx.hits('mid')`), `rx.pulse()` for elements that answer a band on top of their own animation, `rx.kick()` for a camera hit on the kick, and `rx.level`, `rx.impulse`, `rx.energy` for effects of your own. `window.trailerkit.syncReport()` counts the timeline's moments on and off the beat.
- `Trailerkit.create({ sfx: false })` drops the effects, for a page cut to a real song. `fx.stairs` and `fx.dots` take `mid`, the moment the screen is covered, so a transition lands on a bar line.
- `skill/music.md` (MCP guide topic `music`): how to cut a video to a song: scenes on phrases, moves that start on the beat, black before a drop, cascades on the claps, a build into the last drop.

- Motion blur keeps cuts crisp: the runtime reports its hard cuts (`window.trailerkit.cuts()`: instant changes to large elements, camera jumps) and a frame's sub-frames stay on its own side of a cut, instead of blending the two shots into a one-frame dissolve.
- A render of a page built on a beat map reports how the finished picture moves with the song: the share of its accents (cuts, slams, the frame's kicks) that land on a beat, a half-beat or a strong hit, and the big ones that miss.

### Fixed
- A video with no sound track given as music (`music`, `--music-ref`, `--music`) failed with ffmpeg's "Invalid argument"; it now says the file has no audio track.
- `fx.swing` animated the element's perspective along with its rotation, so a title could end up at a different size depending on how the timeline was seeked.

### Changed
- `--sync` reads the song with the new beat analysis: its beats and drops now sit on the actual hits. On a real song the old grid was 70 ms off the kicks at the median; the new one is under 1 ms off. Hits are timed on each band's waveform rather than the spectrum's 23 ms steps, and which side of the beat the grid takes is checked against the kick and snare pattern (1 and 3, 2 and 4) rather than taken from the tempo tracker, which can lock onto the off-beats of loud hats or an eighth-note bass: on trailerkit's own scores in five genres at four tempos, 18 of 20 now sit within about 10 ms of the true beats with the right downbeats, against 13 before.

## [0.7.0] - 2026-12-13

### Changed
- **Node 22.12 or newer is now required** (was Node 20). puppeteer-core 25 needs it, and Node 20 reached end of life in April 2026.
- puppeteer-core 24 → 25.19. Renders and contact sheets are unchanged.

### Security
- Fixes CVE-2026-102990 and two more advisories in `basic-ftp`, and the vulnerable `extract-zip` and `chromium-bidi`, all pulled in by puppeteer-core 24 (#27). `npm audit --omit=dev` now reports no vulnerabilities. trailerkit never connects to FTP, so practical exposure was low.

## [0.6.1] - 2026-12-13

### Fixed
- Reference tracks on loud commercial masters. A song mastered within a few dB from end to end never reached the "high" level, so its sections and drops were missed; the loudness scale is now measured down from the loud end.
- Without `--start`, the window now begins so that the first drop into the song's loudest part lands a third of the way in. A song with no drop uses its first rise to the loudest part instead of its quiet intro.
- `trailerkit music --start` analyses the whole song and picks the window, as `render --music-ref --music-start` does. Before, it cut the analysis and could give a different score.

## [0.6.0] - 2026-12-12

### Added
- Reference tracks. `trailerkit music <song>` (and the MCP `analyze_music` tool) analyses a song locally: tempo, beat grid, key and major or minor, energy curve, sections and drop. It prints a `score` to paste into the page, a storyboard `music` block and the strong-beat times to cut on. `trailerkit render --music-ref <song>` re-shapes an existing page's score to the song at render time. Only the structure is used; none of the song's audio or melody is in the video.
- `score.scale` (`'major'` or `'minor'`) and `score.drop` (seconds) in the runtime: before the drop, half a beat of silence; on it, an impact in the genre's sound, then the full arrangement. See `docs/components.md`.
- `score.snap` (`'bar'`, `'beat'` or `false`): mood changes land on the bar grid, counted from the drop. It is on by default when there's a drop or more than three sections, so existing pages sound the same.
- `check_storyboard` checks an optional `music.ref` (`src` must exist relative to the storyboard, `start` must be 0 or more).
- `skill/SKILL.md` and `skill/storyboard.md`: when the user names a song, analyse it before storyboarding and cut on its strong beats; without a file, pick tempo, key, mode and genre from their description.

### Fixed
- `Trailerkit.version` reported 0.3.0 since 0.4.0; it now matches the package, and a test keeps it that way.

## [0.5.0] - 2026-12-12

### Added
- `check_storyboard` and `snap --storyboard` catch slideshow habits, following the review checklist's "Not a slideshow" section: captions that end in a full stop, a caption repeated from the previous beat, `moment` and `proof` beats with no `camera` note, and an unknown `music.genre`.

### Changed
- `keynote` and `pitch` now default to faint grain (0.04 and 0.05), so their backdrop is never one still colour. Pass `backdrop({ grain: 0 })` for none.
- The `fade` caption doors (keynote's exit) add a soft blur in and out, so every caption that moves gets motion blur.
- `skill/styles.md`: `pitch` is an argument in before-and-after contrasts on a moving split, with one level of text and no eyebrow labels; `keynote` goes close on one detail at a time with slow camera moves.
- `skill/storyboard.md`: documents `music.genre`; the example drops its full stops; `camera` is expected on `moment` and `proof` beats.
- `docs/mcp.md`: lists the `styles` guide topic and resource, `launch_video`'s `style` argument and the full set of storyboard checks.

## [0.4.0] - 2026-12-12

### Added
- Score genres. `score.genre` picks the band that plays the moods, and each style sets its own: `classic` plays `pop` (the sound from before, unchanged), `keynote` `cinematic`, `pitch` `lofi`, `hype` `trap` and `studio` `garage`. Every genre plays every mood, so storyboards don't change, and an explicit `genre` still wins. An unknown genre throws; `Trailerkit.GENRES` lists them. See `docs/components.md`.
- `skill/review.md`: a "Not a slideshow" checklist, adapted from [bang-motion](https://github.com/bangtutorial/bang-motion) (MIT): at most two text levels, scene changes carried by the camera or an object, a backdrop that always moves, shot sizes that follow the important click, varied transitions with one special moment, and no text under 30 px.

### Changed
- The style demos are redone so each style has its own concept, look and music: `examples/starter` (classic) demos one feature fully, `keynote` is a product film of close-ups, `pitch` argues before and after on a moving split line, `hype` is a collage cut on the beat, and `studio` flies through a 3D world built on the logo.
- `skill/style.md` and `skill/styles.md`: the backdrop stays quiet but never still, each style names its genre, and `hype` keeps flashes to 3 a second at most (WCAG 2.3.1).

## [0.3.0] - 2026-12-12

### Added
- Style presets. A style sets the pacing, how captions enter and leave, the camera ease, scene transitions, grain and the music. Choose one with `Trailerkit.create({ style })` and `"style"` in `storyboard.json`: `classic` (the default, as before), `keynote` (calm, big quiet type), `pitch` (demo day, problem then proof), `hype` (fast cuts on the beat) and `studio` (motion-design promo: 3D type, tilted UI, graphic transitions). Every block defaults to the active style, and explicit options still win. The stage gets the class `tk-style-<name>`.
- `skill/styles.md`: how to choose a style and the rules for each one. It is installed with the skill, available from the MCP `guide` tool (topic `styles`) and as a resource.
- `runtime/fx.js` and `fx.css`, motion-design blocks that work in any style: `typeline`, `stairs`, `dots`, `burst`, `tilt`, `orbit`, `extrude`, `swing`, `cubes`, `tiles`, `pill` and `halftone`. Install them with `TrailerkitFX.install(reel)`; see `docs/components.md`.
- Caption options: the `rise` entrance, `plate` (the caption on a solid accent block) and `.tk-eyebrow` labels. Wipes gain the `fade`, `cut` and `slam` kinds, and the score gains the `air` mood.
- The MCP `launch_video` prompt takes an optional `style`.
- Examples: `examples/styles/` has a storyboard and page in the `hype`, `keynote`, `pitch` and `studio` styles.

### Changed
- `check_storyboard` and `snap --storyboard` check the style: the video length, the length of moment and proof beats, and the caption word limit each depend on it. An unknown style gets a warning.
- `init` installs every file in `runtime/`, so `fx.js` and `fx.css` are installed too.

## [0.2.2] - 2026-12-08

### Fixed
- `appear()` and `pop()` now show an element that CSS hides with `visibility: hidden`. They used to animate only its opacity, so the element never appeared and the frame stayed blank. Seeking back before the entrance hides it again.

### Changed
- When `.claude/skills` is a symlink that git checked out as a file, `init` now also gives the Windows command for a directory junction (`mklink /J`), which needs neither Developer Mode nor an admin shell.
- The review checklist asks the agent to check growing editors and terminals for lines cut off at the frame edge, and says how to fix it.

## [0.2.1] - 2026-12-08

### Fixed
- `init` (CLI and MCP tool) no longer fails with `ENOTDIR` in projects that link `.claude/skills` to another folder with a symlink checked out with git symlinks off, the default on Windows: git writes the link as a small file. `init` now says so, with the commands to restore the link, and writes nothing. Any other file standing where a folder is needed gets a plain error too.

## [0.2.0] - 2026-12-02

### Added
- MCP server: `trailerkit mcp` runs trailerkit over stdio for Claude Desktop, Claude Code, Cursor, VS Code and other MCP clients, including clients without skills. Add `{ "command": "npx", "args": ["-y", "@txyyxb/trailerkit", "mcp"] }` to the client's MCP config; setup for each client is in [docs/mcp.md](https://github.com/tayyab-ilyas/trailerkit/blob/main/docs/mcp.md).
  - Tools: `init`, `guide` (the workflow with CLI steps mapped to tools, and every reference), `check_storyboard`, `snap` (returns the contact sheet as an image for the agent to review) and `render` + `render_status` (renders run as background jobs, so long ones don't time out the client; the status reports duration, size and loudness).
  - The docs as resources (`trailerkit://docs/<file>`) and a `launch_video` prompt that runs the whole workflow, stopping for storyboard approval.
- `npm test`: drives the MCP server over stdio with the official MCP client.

### Changed
- `snap` reports progress and returns the paths of its stills (library API).
- The renderer no longer lets ffmpeg write to stdout.
- The environment variable that overrides the command written into the skill is now `TRAILERKIT_CLI` (was `LAUNCHREEL_CLI`).

## [0.1.2] - 2026-12-02

### Changed
- The README works on npmjs.com: the preview GIF and video links are absolute, and it shows npm version, license and changelog badges.
- The README explains how releases are made, and `CHANGELOG.md` ships in the package.
- Releases are automated: merging a PR that bumps the version publishes to npm with provenance and creates the GitHub Release.

## [0.1.1] - 2026-12-02

First release to use (0.1.0 was published by mistake with a wrong `npx` command).

### Added
- `trailerkit init`: installs the agent skill into `.claude/skills/trailerkit/` and the runtime into `trailerkit/runtime/`. Ask your coding agent to "make a launch video for this project".
- The agent skill: reads the repo, writes `storyboard.json` and waits for your approval, builds the video page from your product's real UI and styles, reviews its own contact sheets, and renders. Includes style rules, a storyboard format, a review checklist and a page template.
- `trailerkit render`: deterministic frame-by-frame rendering to MP4 in headless Chrome, Edge, Chromium or Brave, on Windows, macOS and Linux.
- `trailerkit snap`: stills and a labelled contact sheet; `--storyboard` snaps the start, middle and end of every beat and checks the storyboard (gaps, unknown roles or moods, long captions, banned words, a short end card).
- Runtime building blocks: camera, cursor, captions and text motion, typing, `text()`, streamed text, counters, highlighter, appear/pop/press, browser/window/terminal frames, key caps, `clip()` for real video, wipe, flash, backdrop, dark theme, `beat()`/`bar()` timing.
- Sound: synthesized effects, and a generated score built from sections (`tense`, `lift`, `build`, `drive`, `resolve`) in any major key and tempo. Nothing to license.
- Music choice at render time: generated, your own track (`--music song.mp3`, level-matched, faded and ducked under the effects) or none. Mixes land near -14 LUFS with their dynamics intact.
- Examples: unofficial demos of fzf, Uptime Kuma and Dark Reader made by the skill, a starter, and trailerkit's own launch video.

### Fixed
- `init` takes the `npx` command it writes into the skill from `package.json`, so agents always run this package. 0.1.0 wrote `npx trailerkit`, a name this project doesn't own; don't use 0.1.0.

[Unreleased]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.15.0...HEAD
[0.15.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.11.2...v0.12.0
[0.11.2]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.11.1...v0.11.2
[0.11.1]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.9.1...v0.10.0
[0.9.1]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.1.2...v0.2.0
[0.1.2]: https://github.com/tayyab-ilyas/trailerkit/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/tayyab-ilyas/trailerkit/releases/tag/v0.1.1
