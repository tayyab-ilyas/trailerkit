# Working with trailerkit studio

`{{CLI}} studio` opens a local editor next to the video: the page in a player, and a timeline the user trims, reorders and speeds up, with the texts, the style and the score to change. Those changes don't touch the page. They go to `trailerkit/edit.json`, a layer over it that the studio's preview and `render` both apply. You work on the same timeline: you read it, **propose** changes made of the editor's own operations, look at the result, and the user accepts or rejects each proposal in the studio. What the timeline can't do ("show the dark mode here", "bake my edit into the page"), you do in the page's files. The user sends you **requests** from the studio. This file is how you work them.

## Propose on the timeline

Anything the edit can express goes on the timeline as a proposal, never straight into the page or `edit.json`: cuts, trims, order, speed, the texts on screen, the style, the score, muting the effects, music or voice.

1. **Read it**: `studio_state` with `dir` (shell: `{{CLI}} studio state --dir trailerkit`). It numbers the clips, gives their video and page times, lists the texts by key and shows the open proposals. If it says the studio doesn't know the page yet, ask the user to open it in the studio once, or work in the page's files.
2. **Propose**: `studio_edit` with `dir`, a `title` the user reads ("Tighter hook"), a one-line `note` (why), the `ops`, and `request` when it answers one. For an open-ended ask ("make it punchier", "another feel") pass 2–3 `variants` instead, each a different idea with its own title and ops; the user picks one. Shell: `{{CLI}} studio propose '<ops JSON>' --title "…" --request r2 --dir trailerkit`.
3. **Look**: `studio_look` with `dir` and `proposal` (its id): frames of that edit on one sheet. If a frame reads badly (a cut mid-move, a text that overflows), propose a better one with `replaces: [the old ids]`, so the user sees only finished proposals, never your drafts (`studio_withdraw` takes one back).
4. **Summarise**: name each proposal (id and title) and what it does. `studio_proposals` tells you later which the user accepted.

`apply: true` (shell `--apply`) writes `edit.json` at once instead; only when the user asked for exactly that.

**Notes.** The user pins notes on the timeline ("the logo comes in late" at 0:02); `studio_state` lists the open ones with their id, time and scene. A "notes" request asks you to address them: answer **each** with its own proposal (or one set of variants when a note is open-ended) and pass `answers` with the note's id (shell `--answers n2`), so the studio shows it on that note. Keep each proposal to what its note asks, so the user can take some and leave others.

| Op | Example | Notes |
| --- | --- | --- |
| `trim` | `{"op":"trim","clip":3,"in":4.2,"out":9}` | page seconds; either end |
| `speed` | `{"op":"speed","clip":"hook","speed":1.4}` | 0.25–4 |
| `length` | `{"op":"length","clip":2,"seconds":3}` | retimes the clip to last that long |
| `move` | `{"op":"move","clip":"proof","to":1}` | or `before` / `after` another clip |
| `split` | `{"op":"split","at":12.5}` | video seconds |
| `delete`, `duplicate` | `{"op":"delete","clip":4}` | |
| `insert` | `{"op":"insert","scene":"demo","position":2}` | or `in` + `out` (page seconds); optional `speed` |
| `text` | `{"op":"text","key":"#title","value":"Ship faster"}` | keys from `studio_state`; `null` restores the page's |
| `style` | `{"op":"style","name":"keynote"}` | `null`: the page's own |
| `score` | `{"op":"score","score":{"genre":"trap","bpm":124}}` | or `{"preset":"low-orbit"}`; `null`: the page's own |
| `mute` | `{"op":"mute","track":"music"}` | `sfx`, `music` or `voice`; `"on": false` unmutes |

A clip is its number in `studio_state` (counting from 1) or a scene id (`"demo#2"` is that scene's second clip). Ops run in order, each on the result of the one before, all or nothing; a failed op says which and why, and nothing is stored.

**When the studio started you.** The user can let the studio run their coding agent on each
request. Then your prompt starts with "A request from trailerkit studio" and holds that one request
(its id, words, scene, time and selection): work just that one with the steps below, but skip
`studio_resolve`. The studio marks it working and, when you exit, done with your last paragraph as
the note (or failed). Finish with one short paragraph naming your proposals and what you changed
in the files. Your shell is limited to `{{CLI}}` commands in that run.

## Read the requests

Through the MCP server: `studio_requests` with `dir` set to the project. From the shell:

```sh
{{CLI}} studio requests              # open requests, oldest first (--json: every request, all fields)
```

Each request has:

| Field | What it is |
| --- | --- |
| `id` | `r1`, `r2`, … Use it to answer. |
| `kind` | `change` (the user's words) or `bake` (see below). |
| `text` | What the user wants, in their words. |
| `scene` | The id of the scene they were on: the `reel.scene('<id>', …)` block in the page and the beat in `storyboard.json`. |
| `at` | Where the playhead was, in seconds of the **edited** video. `pageAt` is the same moment in the page's own timeline when edit.json has clips; use that one to find it in the page. |
| `selection` | What they had selected, when anything: a text (`key`, as in `edit.json` texts: `#id`, `[data-tk-text="name"]` or a path from the stage), a clip, or a region of the frame. |
| `revision` | The edit's revision when they asked. |

Work them oldest first, one at a time, unless one request replaces another.

## Work one

1. **Say you're on it**: `studio_resolve` with `state: "working"` (shell: `{{CLI}} studio resolve <id> working`). The studio shows it.
2. **Find the moment**: the scene by `scene`, else the beat whose `at`–`end` holds `pageAt` (or `at` when there is no `pageAt`). `studio_state` shows the clips and texts (`{{CLI}} beats trailerkit/video.html` lists the beats). A text the user already changed in `edit.json` wins over the page's, and a clip may cut part of the scene.
3. **Timeline first**: what the edit can do, propose as above (`request` set to the request's id), with variants for a vague ask, and look at it. **Then the page**, only for what the edit can't do (new visuals, animation, layout, a camera move), with the one-scene workflow in [revise.md](revise.md): only that scene's block, its markup and CSS, and its storyboard entry. Vague asks get a concrete change within the style ("punchier": tighter clips and a faster cut on the timeline, a closer camera on the moment in the page).
4. **Keep edit.json pointing at the same footage.** Clips are ranges of page time. If you made a scene longer or shorter, add the same Δ to the `in` and `out` of every clip after the change (clips carry their `scene` id; match on it), and leave the clips' order and speeds as they are. If you changed a text that edit.json also changes, drop that key from its `text`. The studio picks up the file as soon as you write it.
5. **Check it**: `{{CLI}} snap trailerkit/video.html --beat <id> --out-dir trailerkit/out` (MCP: `preview_beat`) and look at the sheet. It applies edit.json, as the studio does.
6. **Answer**: `studio_resolve` with `state: "done"`, a one-line `note` the user reads in the studio (what you proposed and what changed: "Proposed p4 *Fast cut* and p5 *Hold the demo*; beat 3 `share`: the camera pushes in on the link") and `proposals` with their ids. If you couldn't do it, `state: "failed"` and why, in one line. Shell: `{{CLI}} studio resolve <id> done "<note>"`.

The studio reloads the page when its files change, so the user sees your change without doing anything. Don't render the whole video for a request; the user renders from the studio.

## Bake

A `bake` request means: make the page play the edit by itself, then empty the edit. It carries the `edit` to bake and the page's `native` timeline (its duration and scenes). Do it when the user is done with the timeline and wants the page to be the source again, for an export to HyperFrames, or before more agent work on the times.

1. **Clips → scene times.** Lay the clips end to end: clip k starts at Σ (out − in) / speed of the clips before it. For each clip with a `scene`, give that `reel.scene` block its new `at` (the clip's start) and `end` (start + (out − in) / speed), and put the blocks in the new order. Then the inside of each block:
   - **Trimmed at the head** (`in` after the scene's own `at`): the first `in − at` seconds are cut. Moments in them that leave a state the rest needs become `tl.set(…, s.at)`; the others go.
   - **Trimmed at the tail** (`out` before its `end`): drop what starts after the new end; end what straddles it at `s.end`.
   - **Speed ≠ 1**: divide every offset from `s.at` and every duration inside the block by the speed (`s.at + 1.2` at speed 1.5 becomes `s.at + 0.8`). Sound effects keep their length.
   - **A scene used twice** gets a second block with a new id (`<id>-2`); **a clip without a scene** (a range outside any block) is shared setup: keep what it shows, timed to the clip.
   Update `Trailerkit.create({ duration })` to the edited length, the score's `sections` and `drop` (each section moves with the scene it sits under; `edit.score.drop`, when set, is already in video time) and `storyboard.json` (each beat's `at`, `end`, its order and `format.duration`).
2. **Texts**: write each `edit.text` value into the element its key names.
3. **Style**: `create({ style })` gets `edit.style`; a pack's style also needs its CSS and script tags in the head (guide "styles").
4. **Score**: a `preset` → `{{CLI}} pack score <preset> --duration <edited length>` and paste its `score` (and its band's script tag, if it prints one); score fields (`genre`, `bpm`, `key`, `scale`) go into `create({ score })`.
5. **Mutes**: `sfx` → `create({ sfx: false })` or drop the effect calls; `music` → `score: false`; `voice` → remove the `reel.voice(…)` line (keep its files).
6. **Voice**: with a voiceover and clips that moved or cut lines, run `{{CLI}} voice trailerkit/storyboard.json` after the storyboard has the new times (lines come from the cache), and re-time the scenes on the new voice map.
7. **Reset the edit**: write `trailerkit/edit.json` as `{ "version": 1, "clips": [] }`. Then check that the page plays what the edit played: `{{CLI}} beats trailerkit/video.html` (no notes) and `{{CLI}} snap trailerkit/video.html --storyboard trailerkit/storyboard.json --out-dir trailerkit/out`, and look at the sheet.
8. **Answer** with `done` and a note: how many scenes moved, the new length, anything you couldn't bake (a mute, a scene used twice).

## Keep up

When the user says they're working in the studio, read the requests when you finish each piece of work and before you report back, and work any new ones. If they ask you to keep an eye on it, check every 30 seconds or so (`sleep 30`, then `{{CLI}} studio requests`) until they say stop or nothing has come in for ten minutes.
