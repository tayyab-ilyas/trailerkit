# storyboard.json

The storyboard is the plan for the video. Write it before building, show it to the user, and keep it in sync with `video.html`. The CLI reads `beats` to decide where to take stills (`snap --storyboard`).

```json
{
  "style": "classic",
  "product": {
    "name": "Patchpost",
    "promise": "Release notes from your commits",
    "audience": "Maintainers who ship often and hate writing changelogs",
    "surface": "cli",
    "evidence": ["README.md: 'Writes release notes from your git history'", "bin/patchpost.js"]
  },
  "brand": {
    "ink": "#17181d", "paper": "#f7f6f2", "accent": "#c6f36b",
    "display": "Instrument Serif", "ui": "Inter",
    "logo": "assets/logo.svg"
  },
  "format": { "width": 1920, "height": 1080, "duration": 24 },
  "music": { "mode": "generate", "bpm": 96, "key": "F", "genre": "pop" },
  "beats": [
    { "id": "hook",    "at": 0,    "end": 5.2,  "role": "hook",    "mood": "tense",   "caption": ["You shipped 48 commits", "Now write the release notes"], "shows": "empty stage, captions only" },
    { "id": "command", "at": 5.2,  "end": 9.6,  "role": "moment",  "mood": "lift",    "caption": "One command", "shows": "terminal: npx patchpost, four lines of output", "camera": "zoom 1.3 on the terminal" },
    { "id": "draft",   "at": 9.6,  "end": 16.0, "role": "moment",  "mood": "lift",    "caption": "A first draft, ready to polish", "shows": "browser: draft page, title typed, summary streams in, highlight", "camera": "zoom 1.55 on the title field, then the summary" },
    { "id": "publish", "at": 16.0, "end": 19.0, "role": "proof",   "mood": "lift",    "caption": "Published where your users look", "shows": "click Publish, toast", "camera": "drift to the toast" },
    { "id": "end",     "at": 19.0, "end": 24.0, "role": "end",     "mood": "resolve", "shows": "wipe to end card: logo, name, tagline 'Release notes from your commits', 'npx patchpost · free for open source'" }
  ]
}
```

## Fields

| Field | Required | Notes |
| --- | --- | --- |
| `style` | no | `classic` (default), `keynote`, `pitch`, `hype` or `studio`; see [styles.md](styles.md). The checks use its lengths. |
| `product.name`, `promise`, `audience`, `surface` | yes | `surface`: `cli`, `web`, `extension`, `desktop`, `api`, `mobile`. |
| `product.evidence` | yes | Where in the repo each claim comes from. Keeps the video honest. |
| `brand` | yes | Colours and fonts from the code; `logo` is a file path or a short description of a mark you will draw in HTML/SVG. |
| `format` | yes | `width`, `height`, `duration` in seconds; `cuts`: the shapes to render, e.g. `["16:9", "9:16"]` for a vertical cut for social posts too (`render --formats 16:9,9:16`). Plan the beats for the 16:9 frame and say in `shows` what changes on the tall one when it isn't obvious. |
| `music` | yes | `mode`: `generate`, `track` (add `src`, `start`) or `none`; `bpm`, `key` and `genre` for the generated score. The style sets a tempo and a genre (`pop`, `cinematic`, `lofi`, `trap`, `garage`); write them here so the user sees what it will sound like. With a reference track, paste the block `trailerkit music` prints: it adds `scale` (`major` or `minor`), `drop` (seconds) and `ref`: `{ "src": "song.mp3", "start": 0 }`, the track's path relative to this file. The check warns if `ref.src` doesn't exist. |
| `beats[]` | yes | In time order, covering 0 → `duration` without gaps. |
| `beats[].id` | yes | A short, unique name for the beat (`hook`, `pricing`, `dark-mode`): letters, digits, `-` and `_`. The page's block for it is `reel.scene('<id>', at, end, …)`, and `beats`, `snap --beat <id>` and `render --beat <id>` find it by this name (see [revise.md](revise.md)). Older storyboards without ids still work; their beats go by number. |
| `beats[].at`, `end` | yes | Seconds. |
| `beats[].role` | yes | `hook`, `problem`, `moment`, `proof`, `end`. |
| `beats[].mood` | yes | Score mood: `tense`, `lift`, `build`, `drive`, `air`, `resolve`, `none`. Consecutive beats with the same mood become one score section. |
| `beats[].caption` | no | A string or a list of strings shown in order. No full stop at the end, and no beat repeats the previous beat's caption. |
| `beats[].vo` | no | The voiceover: a sentence, or a list of sentences said one after another inside the beat. Spoken, short, and not the caption read aloud; see [voice.md](voice.md). The check flags a line that won't fit its beat. |
| `voice` | with `vo` | `{ "provider": "elevenlabs", "voice": "Eric" }`: the provider (`elevenlabs` or `kokoro`), the voice's name or id, and optionally `model` and `settings` (`speed`, `stability`, `style`). `trailerkit voice` reads it. |
| `beats[].shows` | yes | What is on screen and what happens, in plain words. |
| `beats[].camera` | for `moment` and `proof` | Where the camera goes: close in on the click that matters (1.4–2.2×), then back. The check asks for it on every `moment` and `proof` beat. |
