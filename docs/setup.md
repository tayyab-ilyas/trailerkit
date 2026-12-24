# Setup

Everything trailerkit needs to make a video, from the one-line install to the optional pieces: a
voiceover, the product's captured motion, your own song and a HyperFrames export.

## What you need

| | Why | How |
| --- | --- | --- |
| Node 22.12 or newer | The CLI, the renderer and the MCP server | `node -v` |
| Chrome, Edge, Chromium or Brave | Each frame is rendered in a headless browser | Found automatically; otherwise set `BROWSER_PATH` to its binary |
| FFmpeg | Encoding and the audio mix | Bundled (`ffmpeg-static`); set `FFMPEG_PATH` to use your own |
| An internet connection while rendering | Pages load GSAP and Google Fonts from a CDN | Bundling them for offline renders is on the [roadmap](../README.md#roadmap) |

## 1. Install it in your project

In your project's root:

```sh
curl -fsSL https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/install.sh | sh     # macOS, Linux
```

```powershell
irm https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/install.ps1 | iex           # Windows
```

The script checks that Node is 22.12 or newer and stops with how to get it if not; it never installs
Node or asks for sudo or admin rights. Then it runs `npx @txyyxb/trailerkit@latest init`, prints the
`claude mcp add` line if Claude Code is installed (it doesn't run it), and runs `trailerkit doctor`.
`TRAILERKIT_DIR` installs into another folder instead of the current one. To read the script before
running it, open [install.sh](../install.sh) or [install.ps1](../install.ps1).

Without the script, the same install is:

```sh
npx @txyyxb/trailerkit init
```

Either way, `init` writes two things:

- the agent skill, in `.claude/skills/trailerkit/`;
- the runtime, in `trailerkit/runtime/`. These are the building blocks a video page is made of.

It also writes `trailerkit/.gitignore`, which keeps renders and generated voice lines out of git.

Nothing is added to your `package.json`. Then ask your coding agent: *"make a launch video for this
project"*. It works in five steps:

1. It reads the code and writes `trailerkit/storyboard.json`.
2. It stops for your approval.
3. It builds `trailerkit/video.html` from your real UI and styles.
4. It checks its own frames on a contact sheet.
5. It renders `trailerkit/out/video.mp4`.

After you upgrade trailerkit, run `init --force` to replace the skill and runtime with the new
version's. Without `--force`, `init` keeps the files that are already there.

The skill is written for Claude Code. Other agents can follow `.claude/skills/trailerkit/SKILL.md`
directly, or use the MCP server.

## 2. Or connect it as an MCP server

Any MCP client can make videos through the same steps as tools:

```sh
claude mcp add trailerkit -- npx -y @txyyxb/trailerkit mcp      # Claude Code
```

```json
{ "mcpServers": { "trailerkit": { "command": "npx", "args": ["-y", "@txyyxb/trailerkit", "mcp"] } } }
```

The second snippet is for Claude Desktop, Cursor, and other clients that use an `mcpServers` block.
Config for VS Code, Windows and environment variables, and the list of tools, are in
[mcp.md](mcp.md).

## 3. Check that rendering works

```sh
npx @txyyxb/trailerkit doctor          # in your project's root; --json for a script
```

`doctor` prints one line per piece, `ok` or `missing`, with the fix for each one missing: Node, a
browser, ffmpeg and the skill in this project, which are needed, and kokoro-js and
`ELEVENLABS_API_KEY`, which are only for a voiceover. It says whether the key is set and never
prints it. It exits 1 if something needed is missing. Over MCP it is the `doctor` tool.

To try a real render, from a clone of the repository:

```sh
npm install
node bin/trailerkit.mjs snap examples/starter/index.html 1 6.5 13   # stills + out/sheet.png, a few seconds
node bin/trailerkit.mjs render examples/starter/index.html --out out/starter.mp4
```

A render takes about 5 s per second of video, and `--motion-blur N` multiplies that by N. If the
browser isn't found, set `BROWSER_PATH`. Open any page in a browser to preview it with sound;
`?debug=1` adds a scrub bar.

## Optional pieces

Each of these adds to a video, and none of them is needed to make one.

### A voiceover (ElevenLabs, or a free local voice)

1. Get an API key at [elevenlabs.io](https://elevenlabs.io). The free tier works to try it; the
   paid tiers allow commercial use.
2. Put the key in your shell's environment, never in a file the project commits:

   ```sh
   export ELEVENLABS_API_KEY=...          # PowerShell: $env:ELEVENLABS_API_KEY = "..."
   trailerkit voice --list                # check it: the voices on your account
   ```

   For the MCP server, put it in the client's `env` block. The server only reads it from its
   environment.
3. Generated lines are cached in `trailerkit/voice-cache/`, so each line is paid for once.
   `init` adds it to `trailerkit/.gitignore`.

Without an account, `--provider kokoro` uses a local voice after `npm install kokoro-js`. It is
free, but the install is about 400 MB, it runs slower than real time on a CPU, and its word timings
are estimated. Writing lines, choosing a voice and how the mix sits are covered in
[voice.md](voice.md).

### The product's real motion (reanimate)

[reanimate](https://github.com/NiazMorshed2007/reanimate) records an animation on your live site and
writes it down as a spec. `trailerkit motion` turns that spec into timeline rows for
`reel.motion()`. reanimate runs with [Bun](https://bun.sh) and has its own agent skill; install it
by following its README. When the trailerkit skill sees reanimate is available, it offers to capture
the entrance and hover states the storyboard shows. Use it on your own product only. The method is
in [skill/motion.md](../skill/motion.md).

### Your own song

```sh
trailerkit music song.mp3 --duration 45 --map trailerkit/beatmap.js
```

This writes the song's beat map. The agent then cuts the video to it with `reel.react(map)`. You
need the rights to the song where you post the video; the generated score needs none. See the
[README](../README.md#music).

### HyperFrames

`trailerkit export page.html --hyperframes out/hf` writes a [HyperFrames](https://github.com/heygen-com/hyperframes)
project. The `hyperframes` CLI needs Node 22.19 or newer, FFmpeg and FFprobe; `npx hyperframes
doctor` checks them. On a machine with little memory, render with `npx hyperframes render --workers
2`, because its default opens many browsers at once. See [hyperframes.md](hyperframes.md).

## Troubleshooting

Start with `npx @txyyxb/trailerkit doctor`: it finds most of these and prints the fix.

| What happens | What to do |
| --- | --- |
| Anything is missing, or you're not sure what is | Run `doctor` in your project's root and follow the fix on each `missing` line. |
| `No Chrome, Edge, Chromium or Brave found` | Install one of them, or set `BROWSER_PATH` to its binary. `doctor` shows which one it found. |
| `ffmpeg not found` | The bundled ffmpeg wasn't downloaded (an install with `--ignore-scripts`). `doctor` prints the fix: `npm rebuild ffmpeg-static`, or set `FFMPEG_PATH`. |
| The install script stops at Node | It needs Node 22.12 or newer and prints where to get it. Install Node, open a new terminal and run it again. |
| Text renders in a fallback font | The render is offline, or the font is blocked. Check the page loads in a normal browser. |
| An MCP client can't start the server on Windows | Use `"command": "cmd", "args": ["/c", "npx", "-y", "@txyyxb/trailerkit", "mcp"]`. |
| `ElevenLabs needs an API key` | Set it in the shell that runs `trailerkit`, or in the MCP client's `env` block, then start the client again. `doctor` says whether it is set. |
| The voice reads a line too fast | `trailerkit voice` prints it. Cut words from the line, or pass `--speed 0.95`. Only that line is generated again. |
| `snap` or `render` prints the page's errors | The page threw while seeking. Fix the first error; the rest usually follow from it. |
| A render is slow | Motion blur multiplies the time by its sub-frames. Leave it off while iterating and turn it on for the final render. |
