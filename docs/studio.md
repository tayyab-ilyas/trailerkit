# trailerkit studio

`trailerkit studio` opens a local editor for a video page: the page in a player, a timeline under
it, and an inspector beside it. Cut, reorder and retime scenes, change the words on screen, swap
the style or the score, then render. What the timeline can't do, you ask your coding agent from the
same window.

```sh
npx @txyyxb/trailerkit studio                 # trailerkit/video.html in this project
npx @txyyxb/trailerkit studio path/to/page.html --port 4600 --no-open
npx @txyyxb/trailerkit studio --demo           # a sample video, nothing of yours needed
```

`--demo` copies a sample video (Formwell, a made-up form builder) into `./trailerkit-demo` (or the
folder you name) and opens it with a few sample suggestions on its timeline, so you can try the
review (Before and After, variants, taking some steps of one) before you have a video of your own.

It runs on your machine only (127.0.0.1), needs the same Chrome and Node as `render`, and works
offline once the page's own files are local.

## What you can do

- **Play and scrub.** The preview is the page itself, seeked to the exact frame, so what you see is
  what renders. Space plays, J/K/L shuttle, ← → step a frame (Shift: a second), I/O set a loop.
- **Cut and reorder.** Each scene is a clip on the Scenes track. Drag a clip to move it (the rest
  closes up), drag its edges to trim (the preview shows the frame under the edge), S splits at the
  playhead, Delete removes it, ⌘D duplicates. Shift- or ⌘-click selects several clips (or drag a
  box from empty space on the Scenes track); dragging one of them moves them all, in their order,
  as one edit.
- **Retime.** Set a clip's speed (0.25×–4×) in the inspector or Alt-drag its edge. Sound effects
  stay sharp, the score is re-planned for the new length, and the voice is retimed without changing
  its pitch.
- **Real footage.** Import footage (the timeline's toolbar, or drop a video on the timeline) puts a
  screen recording or product video in at the playhead, whole: it is copied to `media/` next to
  the page. Trim, move, split and retime it like a scene (its in and out are seconds of the file);
  the inspector sets Fit or Fill and its sound. The page holds still under it, the music plays on
  and ducks a little under the footage's sound, and the render mixes that sound in. MP4 (H.264) and
  WebM play everywhere; a .mov plays when it is H.264.
- **Change the words.** The inspector lists the texts in the selected scene; edit them in place.
- **Style and score.** Pick another style or score from the top bar. Pro styles and scores you
  haven't installed are listed with a link to get them ([packs](packs.md)).
- **Shape.** Preview 16:9, 9:16 or 1:1; the page lays itself out for each.
- **Sound.** Mute the music, the effects or the voice for the preview and the render.
- **Render.** The Render button renders the edited video to `out/` next to the page, with progress,
  and the drawer keeps the finished files.
- **Export for where it goes.** Each finished render has **Export**: a README GIF (under 10 MB), a
  Product Hunt gallery GIF (1270×760, under 3 MB), an X post, a LinkedIn post and a thumbnail
  (1280×720, plus 1200×630 for link previews). The same from the command line:
  `npx @txyyxb/trailerkit export out/video.mp4 --preset gif,ph-gif,x,linkedin,thumbnail` (or `all`;
  `render --export gif,x` does it right after a render). A GIF that is too big at 640 px gets a
  shorter loop (`--seconds` and `--max-mb` set it yourself); the thumbnail is the most detailed frame
  (`--at` picks one). For LinkedIn's square feed or a story, render that shape (1:1, 9:16) rather
  than cropping the 16:9 cut.
- **Notes.** Press M to pin a note where something should change ("the logo comes in late"); it shows
  as a flag on the ruler and in the Notes panel. **Address notes** sends the open ones to your agent
  as one request, and it answers each with its own suggestion, shown on that note. A note is done
  when you accept its suggestion (or tick it off).
- **Ask the agent.** Type what you want ("make the pricing scene punchier", "show dark mode here");
  it goes to your coding agent with the scene and moment you're on. Its status shows as it works.
- **Undo everything.** ⌘Z / ⇧⌘Z, across reloads; the history is kept on disk.

The timeline also shows what the page does: camera moves, sound effects and cuts, voice lines with
their words, and the score's sections with its drop. Snapping lands edits on beats, bars, cuts and
the drop (Shift turns it off). Press ? for every shortcut.

## How it works

The music and effects are made ahead of time: the server bakes each stem in its own headless
tab when the studio starts, after each edit and for every open suggestion, so the editor plays
them at once instead of synthesising them itself. The music lane shows how far a bake is.


The studio never rewrites your page. Its changes go to `edit.json` next to the page: the ranges of
the page's own timeline that play, in what order and at what speed, the new texts, the style, the
score and the mutes. The runtime applies that file when the page loads, and `render`, `snap` and
`beats` apply it too (`--no-edit` ignores it), so the preview and the MP4 match frame for frame.
Delete `edit.json` and you have the page as it was.

When you're happy with an edit, **Bake into page** shows what will be baked, then asks your agent to rewrite the page so it plays
the edit by itself, and then empties `edit.json`. Bake before `export --hyperframes`, which refuses
an unbaked edit.

The format is in [studio/CONTRACT.md](../studio/CONTRACT.md); what a page sees is in
[page-contract.md](page-contract.md#the-studios-edit).

## Problems the studio tells you about

- **edit.json has an error** (you or a tool wrote a broken file): a banner says what's wrong, and the
  studio keeps your last good edit. Fix the file, or press Undo or Overwrite.
- **The page has an error** (a file the page loads broke): a banner names the file and line, with
  Copy and "Ask the agent to fix it". It clears on the next good load.
- **Offline**: an edit made while the studio server is down stays on screen as "not saved" and is
  saved when it comes back.

Only files the page could load (HTML, CSS, scripts, JSON, images, fonts, audio, video) reload the
preview; logs, notes, `out/` and the like don't. The format, playhead, zoom and loop are kept per
page in the browser.

## Requests for your agent

"Ask the agent" adds a request to `.trailerkit/studio/requests.json` next to the page. Your agent
reads them with the MCP tools `studio_requests` and `studio_resolve`, or from the shell:

```sh
npx @txyyxb/trailerkit studio requests
npx @txyyxb/trailerkit studio resolve r1 done "Tightened the pricing scene to 3 s"
```

The skill's `studio.md` tells it how to work them: find the scene, propose what the timeline can do
(below), change the page with the one-scene workflow only for what it can't, check it, and answer. The studio reloads when the page changes.
In Claude Code, keep a session open in the project and say "work my studio requests".

## Your agent on the timeline

Your coding agent works on the same timeline you do. It reads it, changes it with the same
operations the editor uses (trim, speed, move, split, delete, duplicate, insert, texts, style,
score, mutes), looks at the frames it made, and **proposes**. Nothing changes until you accept.

1. **It reads the timeline** with the MCP tool `studio_state`: the clips numbered in order with
   their times and speeds, the page's scenes, the texts on screen by key, your open requests and its
   open proposals.
2. **It proposes** with `studio_edit`: a title ("Tighter hook"), a one-line note, and a list of
   ops such as `{"op":"speed","clip":"hook","speed":1.4}`. For an open-ended ask ("make it
   punchier") it offers two or three **variants**, each a different idea; you pick one, and the
   others are set aside. A proposal made for one of your requests is listed on that request.
3. **It looks** with `studio_look`: frames of the proposal's edit on one contact sheet, rendered
   by the same page as the preview, so it can fix a bad cut before you see it.
4. **You decide** in the studio: each proposal shows what it changes, in words, and the length
   before and after. Accept it whole, take only some of its steps, or reject it. Accepting is one
   step in the history ("Undo Tighter hook"). If you changed the timeline in the meantime, the
   proposal's steps are applied again to what you have now; when they no longer fit (the clip it
   speeds up is gone), the studio says so and changes nothing.

The agent only edits the page's files for what the timeline can't do: new visuals, animation,
layout. `studio_proposals` tells it what you accepted. Proposals live in
`.trailerkit/studio/proposals.json`; the agent can write them whether the studio is running or not,
and a running studio shows them as they land. The studio learns the page's scenes and texts the
first time it shows the page, so open the page in the studio once before the agent proposes.

From the shell (for agents without MCP, and for scripts):

```sh
npx @txyyxb/trailerkit studio state --dir trailerkit
npx @txyyxb/trailerkit studio propose '[{"op":"speed","clip":1,"speed":1.5}]' --title "Faster open" --dir trailerkit
npx @txyyxb/trailerkit studio proposals --dir trailerkit
```

When the studio runs your agent on a request (below), the run gets the `trailerkit` MCP server and
a prompt that says to start with `studio_state` and to propose, with variants for open-ended asks.
Its answer names the proposals it made.

## Let the studio run your agent

The studio can start your coding agent itself, so a request is worked the moment you send it. It
runs the agent's own CLI in your project with the sign-in that CLI already has: Claude Code signed
in with your Claude plan, Codex with ChatGPT, and so on. trailerkit never asks for, reads, stores or
passes an API key, and doesn't look at credential files.

Pick the agent in the ask box (**Run with**). The list shows what is installed and signed in. The
first time you turn one on, the studio says what it will do and asks you to confirm; nothing runs
until you do. Or start the studio with it:

```sh
npx @txyyxb/trailerkit studio --agent claude      # manual (the default) turns it off again
```

Each request then shows what the agent is doing (reading, editing, running `snap`), how long it has
been at it, a **Stop** button, and its answer when it's done. A failed run shows the end of its
error and **Retry**. One request runs at a time; the rest wait their turn. A run stops after 20
minutes, and when you close the studio.

| Agent | What the studio runs | Status |
|---|---|---|
| Claude Code | `claude -p --output-format stream-json --verbose --permission-mode acceptEdits --permission-prompts none --allowedTools … --mcp-config <this install's trailerkit mcp> --strict-mcp-config` with the request on stdin and the skill's `studio.md` as `--append-system-prompt-file` | tested |
| Codex | `codex exec --json --sandbox workspace-write --skip-git-repo-check -c mcp_servers.trailerkit.… -C <project> -`, the trailerkit MCP server for the run with its tools pre-approved | experimental |
| Gemini CLI | `gemini --output-format stream-json --approval-mode auto_edit --allowed-mcp-server-names trailerkit -p …`, the MCP server in a settings file for the run (your machine's system settings, if any, plus it) and the folder trusted for the run; edits only, so it can't run `snap` itself | experimental |
| opencode | `opencode run --format json …` with a per-run config: the MCP server, edits yes, the shell only for trailerkit | experimental |
| Cursor Agent | `cursor-agent -p --output-format stream-json --force [--trust] [--approve-mcps] …` (its CLI has no edits-only mode, so it can also run commands; it reads MCP servers only from `.cursor/mcp.json`, so it works through `trailerkit studio …` in the shell) | experimental |

The experimental ones follow each CLI's current documentation but haven't been run against a
signed-in account yet; if one misbehaves, its full output is in the run's log (below).

For Claude Code the run may read and edit files inside the project and run trailerkit
(`npx @txyyxb/trailerkit …`, or the `trailerkit` MCP server's tools); anything else would need a
permission prompt, and in this mode every prompt is answered no. It never uses `--bare` (which
ignores your sign-in) or skips permissions. The run works in the project folder (the one holding
`trailerkit/`), and its full output is kept in `.trailerkit/studio/runs/<id>.log`.

If you'd rather work requests in your own session, leave it on **Manual**: they wait in
`requests.json` for your agent, as below.

## Files

| Path (next to the page) | What it is |
|---|---|
| `edit.json` | The edit. Commit it with the page if you want to keep it. |
| `media/` | Footage you imported (the videos the edit's media clips play). Commit it with `edit.json`. |
| `.trailerkit/studio/` | History, thumbnails, cached music and effects, requests, the agent's `proposals.json`, your `notes.json`, `native.json` (the page's own timeline and texts), `settings.json` (the agent to run) and `runs/` (each run's log). Ignored by git (it writes its own `.gitignore`). |
| `out/studio-*.mp4` | Renders started from the studio, and their exports (`-gif.gif`, `-x.mp4`, `-thumbnail.jpg`, …). |
