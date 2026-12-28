# MCP server

`trailerkit mcp` runs trailerkit as a [Model Context Protocol](https://modelcontextprotocol.io) server over stdio, so any MCP client can make launch videos with it: Claude Desktop, Claude Code, Cursor, VS Code, Windsurf and others. Clients without a skill system get the whole workflow from the server itself.

It needs Node 22.12+ and Chrome, Edge, Chromium or Brave for `snap` and `render` (set `BROWSER_PATH` if yours isn't found).

It's listed in the [official MCP registry](https://registry.modelcontextprotocol.io/v0/servers?search=trailerkit) as `io.github.tayyab-ilyas/trailerkit`, and on [Glama](https://glama.ai/mcp/servers/tayyab-ilyas/trailerkit), where you can browse its tools before installing it.

## Set it up

**Claude Code**

```sh
claude mcp add trailerkit -- npx -y @txyyxb/trailerkit mcp
```

(Claude Code also supports the skill directly: `npx @txyyxb/trailerkit init` in your project.)

**Claude Desktop** (`claude_desktop_config.json`), **Cursor** (`.cursor/mcp.json`) and other clients that use `mcpServers`:

```json
{
  "mcpServers": {
    "trailerkit": { "command": "npx", "args": ["-y", "@txyyxb/trailerkit", "mcp"] }
  }
}
```

On Windows, some clients need `"command": "cmd", "args": ["/c", "npx", "-y", "@txyyxb/trailerkit", "mcp"]`.

**VS Code** (`.vscode/mcp.json`):

```json
{
  "servers": {
    "trailerkit": { "type": "stdio", "command": "npx", "args": ["-y", "@txyyxb/trailerkit", "mcp"] }
  }
}
```

Add `"env": { "BROWSER_PATH": "/path/to/chrome" }` to any of these if the browser isn't found automatically. For a voiceover with ElevenLabs, add your key there too: `"env": { "ELEVENLABS_API_KEY": "…" }`. The server only reads it from its environment.

## Use it

Ask your agent to "make a launch video for this project", or start the **`launch_video`** prompt. The agent installs the files, reads your code, writes a storyboard and **stops for your approval**, builds the video page, reviews its own frames and renders an MP4.

Paths are absolute or relative to the server's working directory. Claude Code and Cursor start the server in your project; Claude Desktop does not, so give it absolute paths there (or say "my project at /path/to/app").

## Tools

| Tool | What it does |
| --- | --- |
| `init` | Installs the skill (`.claude/skills/trailerkit/`) and runtime (`trailerkit/runtime/`) into a project. Leaves files you changed alone unless `force` is true. |
| `doctor` | Checks Node 22.12+, a browser, ffmpeg and the skill in `project_dir` (default: the server's working directory), and the optional voice pieces: kokoro-js, and whether `ELEVENLABS_API_KEY` is set (never its value). One line per check, `ok` or `missing`, with the fix. The same as `trailerkit doctor`. |
| `guide` | Returns the instructions. `workflow` is the full process (with the CLI steps mapped to these tools); `style`, `styles` (the five style presets), `storyboard`, `review`, `music` (cutting a video to the user's own song), `voice` (a voiceover the video is cut to), `motion` (the product's real motion, captured with reanimate), `revise` (changing one scene of a finished video in plain words), `studio` (working requests from `trailerkit studio`), `components`, `page-contract`, `template` and `example` are its references. |
| `check_storyboard` | Checks a `storyboard.json`: gaps between beats, unknown roles, moods, style or music genre; the video, beat and caption lengths the style allows; banned words, full stops and repeated captions; `moment` and `proof` beats without a camera note; a short end card. |
| `snap` | Renders stills of the video page at every storyboard beat and/or given times, and **returns the contact sheet as an image** for the agent to review. Reports page errors. Sends progress. `captions` shows or hides burned-in captions as `render` does. `size` (`9:16`, `1:1`, `4:5` or `WxH`) snaps the page at another frame size, into `snaps-vertical/` and `sheet-vertical.png`. `edit` (default `true`) applies the studio's `edit.json` next to the page; `false` snaps the page as it is. |
| `analyze_music` | Analyses a reference track on this machine (`file`, and optionally `duration`, `start`, `style`, `genre`, and `bpm` to override the detected tempo): tempo, beat grid, key and major or minor, energy, sections and drop. Returns a `score` object for `Trailerkit.create`, the storyboard `music` block and the strong-beat times to cut on. The score follows the song's structure only; none of its audio or melody is used. For a video cut to the user's own track, pass `map` (e.g. `trailerkit/beatmap.js`): it writes the song's beat map (beats on the actual hits, bar lines, phrases, drops, every kick, snare and hat, and band levels per frame, in video time) for the page to load with `reel.react(window.TRAILERKIT_BEATMAP)`, and returns a summary to choreograph on and the rights reminder for the user. |
| `generate_voice` | Speaks every beat's `vo` line in the storyboard (`storyboard`; `provider` `elevenlabs` or `kokoro`, `voice`, `model`, `speed`) and writes `voice.wav`, `voicemap.js` (every line and word with its times, for `reel.voice` in the page) and `voice.srt` next to it. Lines are cached, so only changed lines are generated again. Returns the timings, the pauses to cut in, and checks: a line past its beat, one spoken too fast, the drop mid-line. `list: true` lists the voices. |
| `list_beats` | Lists a video's beats (`path`: `storyboard.json` or the page): number, id, times, role, caption and spoken line, to find the one scene the user means. Given the page, it also reads its `reel.scene` blocks and says where they and the storyboard disagree. |
| `preview_beat` | Snaps one beat of the page (`page`, `beat`: its id, its number, or words from its caption or line; optionally `storyboard`, `times`, `out_dir`): five stills across it (three under a second) and a sheet of just that beat, **returned as an image**. The fast check after changing one scene. |
| `render` | Starts rendering the page to MP4 in the background (about 5 s per second of video) and returns a job id. Music: `generate` (default), `none`, or a path to the user's own track, with `music_start` and `music_gain`. `music_ref` (a path to a reference track) re-shapes the page's generated score to that song's structure instead, reading the song from `music_start`; none of its audio is used. It can't be combined with music `none` or a track. `sync` (with `music` set to a file) fits the video to that track: the page's beats onto the song's and its drop onto one of the song's drops. Whenever the user's own track is used, the result reminds the agent to tell the user they need the rights to it. `motion_blur` (2–16 sub-frames, with `shutter`) blends sub-frames for camera-like motion blur, at that many times the render time. A page with a voiceover is mixed with it (the music ducks under each line) and gets subtitles next to the MP4; `voice` (`none` or another track) and `voice_gain` override it. `captions: true` burns captions of the spoken words into the picture on a page with a voice but none of its own (`false` leaves the page's own out; see [voice.md](voice.md#captions)). `hyperframes` (a folder) exports the page as a [HyperFrames](hyperframes.md) project instead of rendering it, with the same sound options; `out`, `fps`, `motion_blur`, `shutter`, `sync`, `beat` and `size` don't apply to it. `beat` (with an optional `storyboard`) renders just that beat, with its slice of the soundtrack, to `<out>-<id>.mp4`. `size` (`9:16` for the vertical cut, `1:1`, `4:5` or `WxH`) renders the same page at that frame, to `out/video-vertical.mp4` (and so on) unless `out` is given; render once per shape. One render or export at a time. `edit` (default `true`) applies the studio's `edit.json` next to the page (its clips, texts, style, score and mutes; the voice and subtitles follow the clips); `false` renders the page as it is, and a `hyperframes` export needs it while there is an edit. |
| `render_status` | Progress of a render job, or the finished MP4 with its duration, frame size, loudness and file size. `wait_seconds` (up to 55) waits for it to finish, sending progress. |
| `list_packs` | Lists the optional premium [packs](packs.md) installed on this machine: their styles and score presets. With `duration`, also returns the `score` each preset makes for a video that long. Packs are installed with the CLI (`trailerkit pack add`), not through the server, so a license key never passes through the chat. |
| `studio_requests` | Lists the open requests the user sent from `trailerkit studio`, the local timeline editor (`dir`: the project, the page's folder or the page; `all` adds the finished ones), oldest first: the words, the scene and time they were on, what they selected, and for a "bake" the edit to bake into the page. Guide topic `studio` says how to work them. |
| `studio_resolve` | Marks a studio request (`dir`, `id`, `state`: `working`, `done` or `failed`, a one-line `note`, and `proposals`: the `studio_edit` ids that answer it). The studio shows it at once. |
| `studio_state` | The studio's timeline as an agent reads it (`dir`): the clips numbered in order with their video and page times and speeds, the length, style, score and mutes, the page's scenes and texts (by key), and the open requests and proposals; then the same as JSON. |
| `studio_edit` | Changes the timeline with the editor's own operations (`ops`: trim, speed, length, move, split, delete, duplicate, insert, text, style, score, mute), as a **proposal** (`title`, `note`, `request`, and `answers`: the id of a note pinned on the timeline it answers) the user accepts or rejects in the studio; `variants` (2–6, each with its own `title` and `ops`) offers alternatives, of which the user accepts one. Answers with the changes in words and the length before and after, or the op that failed and the timeline it ran on. `apply: true` writes `edit.json` instead. See [studio.md](studio.md#your-agent-on-the-timeline). |
| `studio_look` | Frames of the edited video (`dir`; `proposal` for a proposal's edit; `at`: video seconds, default the middle of each clip; `width`, default 640) on one labelled contact sheet, **returned as an image**. |
| `studio_proposals` | The proposals and their states (`open`, `accepted`, possibly only some ops, `rejected`, or `superseded`), so the agent learns what the user decided. |
| `studio_withdraw` | Takes back the agent's own open proposals (`ids`, `reason`): the studio stops showing them. To replace drafts in one step, `studio_edit` takes `replaces: [ids]`. |

Renders are jobs rather than one long call because they take minutes and many clients time out requests after about a minute.

## Resources and prompt

- Every instruction document is also a resource: `trailerkit://docs/SKILL.md`, `style.md`, `styles.md`, `storyboard.md`, `review.md`, `music.md`, `voice.md`, `motion.md`, `revise.md`, `studio.md`, `components.md`, `page-contract.md`, `template.html`, `example.html`.
- `launch_video` (arguments `project_dir` and, optionally, `style`) is a prompt that walks the agent through the whole workflow.

## Develop

```sh
npm test                                   # drives the server over stdio with the MCP client
npx @modelcontextprotocol/inspector node bin/trailerkit.mjs mcp   # try it by hand
```

The server must never write to stdout outside the protocol; diagnostics go to stderr.
