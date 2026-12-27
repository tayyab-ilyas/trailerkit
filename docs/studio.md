# trailerkit studio

`trailerkit studio` opens a local editor for a video page: the page in a player, a timeline under
it, and an inspector beside it. Cut, reorder and retime scenes, change the words on screen, swap
the style or the score, then render. What the timeline can't do, you ask your coding agent from the
same window.

```sh
npx @txyyxb/trailerkit studio                 # trailerkit/video.html in this project
npx @txyyxb/trailerkit studio path/to/page.html --port 4600 --no-open
```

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
- **Change the words.** The inspector lists the texts in the selected scene; edit them in place.
- **Style and score.** Pick another style or score from the top bar. Pro styles and scores you
  haven't installed are listed with a link to get them ([packs](packs.md)).
- **Shape.** Preview 16:9, 9:16 or 1:1; the page lays itself out for each.
- **Sound.** Mute the music, the effects or the voice for the preview and the render.
- **Render.** The Render button renders the edited video to `out/` next to the page, with progress,
  and the drawer keeps the finished files.
- **Ask the agent.** Type what you want ("make the pricing scene punchier", "show dark mode here");
  it goes to your coding agent with the scene and moment you're on. Its status shows as it works.
- **Undo everything.** ⌘Z / ⇧⌘Z, across reloads; the history is kept on disk.

The timeline also shows what the page does: camera moves, sound effects and cuts, voice lines with
their words, and the score's sections with its drop. Snapping lands edits on beats, bars, cuts and
the drop (Shift turns it off). Press ? for every shortcut.

## How it works

The studio never rewrites your page. Its changes go to `edit.json` next to the page: the ranges of
the page's own timeline that play, in what order and at what speed, the new texts, the style, the
score and the mutes. The runtime applies that file when the page loads, and `render`, `snap` and
`beats` apply it too (`--no-edit` ignores it), so the preview and the MP4 match frame for frame.
Delete `edit.json` and you have the page as it was.

When you're happy with an edit, **Bake into page** asks your agent to rewrite the page so it plays
the edit by itself, and then empties `edit.json`. Bake before `export --hyperframes`, which refuses
an unbaked edit.

The format is in [studio/CONTRACT.md](../studio/CONTRACT.md); what a page sees is in
[page-contract.md](page-contract.md#the-studios-edit).

## Requests for your agent

"Ask the agent" adds a request to `.trailerkit/studio/requests.json` next to the page. Your agent
reads them with the MCP tools `studio_requests` and `studio_resolve`, or from the shell:

```sh
npx @txyyxb/trailerkit studio requests
npx @txyyxb/trailerkit studio resolve r1 done "Tightened the pricing scene to 3 s"
```

The skill's `studio.md` tells it how to work them: find the scene, change it with the one-scene
workflow, check it with `snap --beat`, and answer. The studio reloads when the page changes.
In Claude Code, keep a session open in the project and say "work my studio requests".

## Files

| Path (next to the page) | What it is |
|---|---|
| `edit.json` | The edit. Commit it with the page if you want to keep it. |
| `.trailerkit/studio/` | History, thumbnails, cached music and effects, and requests. Ignored by git (it writes its own `.gitignore`). |
| `out/studio-*.mp4` | Renders started from the studio. |
