# The agentic studio: the contract

trailerkit studio becomes an editor where you and your coding agent work on the same timeline. The
agent reads the timeline, changes it with the same operations the editor uses, looks at the
result, and **proposes**. You review a proposal on the timeline (before/after, change by change)
and accept or reject it. This file is the interface between the parts, like `CONTRACT.md` is for
the studio itself; keep to it, and say so in your report when a part needs a change here.

| Part | Files | Owner |
|---|---|---|
| Operations | `studio/ops.js`, `tests/ops.test.mjs` | done (shared; don't change signatures) |
| Proposals and agent tools | `lib/proposals.mjs`, `lib/studio.mjs` (proposal routes), `lib/mcp.mjs` (`studio_*` tools), `lib/agentrun.mjs` (prompt, MCP config), `skill/studio.md`, `bin/trailerkit.mjs` | core agent |
| Review UI | `studio/review.js` (new), `studio/review.css` (new), small hooks in `studio/app.js`, `studio/timeline.js`, `studio/inspector.js`, `studio/api.js`, `studio/dev/mock-server.mjs` | UI agent |
| Footage | edit format, runtime, render and UI for real video clips (§6) | footage agent |

No new dependencies, no build step, Node 22.12+. Never run a real `claude -p` in tests.

## 1. Operations (`studio/ops.js`)

Pure ES module; the UI imports it as `./ops.js`, Node as `../studio/ops.js`. `ctx` is
`{ native, scenes: [{ id, at, end }], texts: [{ key, text, scene? }] }`.

- `applyOps(edit, ops, ctx)` → `{ edit, summaries }`. All or nothing; throws
  `op N (kind): message` naming what's wrong and what exists.
- Ops (clip = a position counting from 1, a scene id, `"scene#2"`, or `{ scene, n }`):
  `trim {clip, in?, out?}` (page s) · `speed {clip, speed}` · `length {clip, seconds}` ·
  `move {clip, to | before | after}` · `split {at}` (video s) · `delete {clip}` ·
  `duplicate {clip}` · `insert {scene | in+out, position?, speed?}` · `text {key, value|null}` ·
  `style {name|null}` · `score {score|null}` · `mute {track: sfx|music|voice, on?}` ·
  `replace {edit}`.
- `diffEdits(a, b, ctx)` → `{ changes: [{ kind, summary, clip?, key?, track? }], before, after }`.
  Kinds: added, removed, split, moved, trimmed, speed, text, style, score, mute.
- `timelineRows(edit, ctx)`, `describeTimeline(edit, ctx)` (text for an agent), `baseClips`,
  `clipLabels`, `resolveClip`.

## 2. What the page told the studio (`native.json`)

The UI already posts `POST /api/native { duration, scenes }` once the page loads; the server keeps
it in `.trailerkit/studio/native.json`. It now also carries `texts: [{ key, text, scene }]` (from
`api.studio.tracks().texts`, the page's own words, never the edited ones) and `style`, `score`
(the page's own, for the agent's information). Agents read it through `studio_state`; when it is
missing, the tools say "open the page in trailerkit studio once".

## 3. Proposals

Stored in `.trailerkit/studio/proposals.json` as `{ "proposals": [ … ] }`, written by the MCP
tools (with or without a studio running) and by the server. One proposal:

```json
{
  "id": "p3", "group": "g1", "title": "Tighter hook", "note": "why, in a sentence or two",
  "author": "Claude Code", "request": "r2", "base": 14,
  "ops": [{ "op": "speed", "clip": "hook", "speed": 1.4 }],
  "edit": { "version": 1, "clips": [ … ], "text": {}, "style": null, "score": null, "mute": { … } },
  "changes": [{ "kind": "speed", "summary": "Sped up hook: 1× → 1.4×" }],
  "before": 44.48, "after": 42.9,
  "state": "open", "created": "2026-12-27T03:00:00.000Z", "decided": null, "accepted": null
}
```

- `edit` is the whole candidate edit; `ops` (optional) are the steps that made it from `base`
  (the studio revision it was made against, null when no studio was running). `changes`, `before`
  and `after` come from `diffEdits(base edit, edit)`.
- `group`: proposals made together as alternatives ("variants"). Their titles are the variant
  names. Accepting one marks the rest of its group `rejected`.
- `state`: `open` → `accepted` | `rejected` | `superseded` (withdrawn by its author with `studio_edit`
  `replaces: [ids]` or `studio_withdraw`; the new ones carry `replaces`, the old ones a `reason`). `accepted` holds the indexes of the ops taken when
  only some were (else null).
- Helpers (`lib/proposals.mjs`): `readProposals(dir)`, `addProposals(dir, list)` (assigns ids
  `p<n>` and `g<n>`), `setProposal(dir, id, patch)`; `dir` is the page's folder.

Server (`lib/studio.mjs`):

- `GET /api/proposals` → the list (newest last).
- `POST /api/proposals { title, note?, ops? | edit?, variants?: [{ title, note?, ops | edit }] }`
  → creates one proposal (or a group) against the current edit and revision. The UI uses it for
  "save as a variant".
- `POST /api/proposals/<id>/accept { ops?: [indexes] }` → when the current revision is still `base`,
  saves `edit` (or, with `ops`, the base edit plus only those ops) as a normal edit (history,
  undo, SSE `edit`). When the edit moved on since `base`, re-applies the proposal's ops to the
  current edit; when it has no ops, or they no longer apply, answers `409 { error, proposal }`
  ("the timeline changed since this was proposed: …"). Marks it accepted, its group's others
  rejected.
- `POST /api/proposals/<id>/reject`, `DELETE /api/proposals/<id>`.
- SSE `proposal` `{ id, state, proposal }` whenever one is added or changes; the server watches
  `proposals.json` so proposals written by the MCP server appear live.
- `GET /api/proposals/<id>/preview` is not needed: the UI previews `proposal.edit` directly.

## 4. Agent tools (MCP, `lib/mcp.mjs`)

- `studio_state { dir }` → the timeline as text (`describeTimeline`), the page's scenes, open
  requests and open proposals, plus the same as JSON in a second text block.
- `studio_edit { dir, ops, title, note?, request?, apply?: false, variants?: [{ title, note?, ops }] }`
  → validates with `applyOps` against the current `edit.json` and `native.json`, then records a
  proposal (or a group of variants), and answers with the changes and the new length. `apply: true`
  writes `edit.json` directly instead (a running studio records it as an undoable outside change);
  only when the user asked for it outright.
- `studio_look { dir, at: [video seconds], proposal?, width? }` → frames of the edited video (the
  current edit, or a proposal's), returned as MCP image content, so the agent sees what it did.
  Uses the existing snap path with an edit file.
- `studio_proposals { dir }` → proposals and their states, so the agent learns what was accepted.
- `studio_withdraw { dir, ids, reason? }` → takes back the caller's own open proposals (decided ones
  stay; another author's are refused). `studio_edit` takes `replaces: [ids]` to withdraw drafts in the
  same call as their replacements.
- `studio_requests` / `studio_resolve` stay; `studio_resolve` accepts `proposals: [ids]` and the
  request then lists them.

## 5. Review UI

- **Suggestions**: open proposals appear in the inspector column above the Ask box (a count badge
  on the Ask header when collapsed). Each card: title, author, request it answers, the change list
  (`changes[].summary`), the length change ("44.5 s → 42.9 s"), and Review / Accept / Reject.
  Variants show as one card with tabs (A, B, C …).
- **Review mode** (Review, or a click on a card): a bar above the timeline, "Reviewing *Tighter
  hook* · 3 changes · 44.5 s → 42.9 s · Before / After · Accept · Reject · Esc". The preview and the
  timeline show the proposal's edit (After) or the current one (Before), switching instantly
  (`B` toggles). Changed clips are outlined in the accent colour with a small tag (sped up, moved,
  trimmed, new); removed clips appear as ghosts at their old place in Before. Editing is paused
  while reviewing; Esc leaves.
- **Partial accept**: when the proposal has ops, the change list has a checkbox per op ("take only
  these"); Accept sends the chosen indexes.
- **Requests** link to the proposals made for them, and the running request's progress shows
  "proposed *Tighter hook*" when one lands.
- **Save as variant**: the current edit can be stored as a proposal ("My cut N") so two cuts can
  be compared.

As built (`studio/review.js`, `studio/review.css`):

- **After** loads `/page/<page>?studio=1&edit=<json>` in the preview's second frame; the server
  validates that edit and injects it instead of the saved one, without saving it (400 when it does
  not validate). Before is the main frame, so `B` swaps instantly.
- **Marks**: changed clips get an accent outline and a tag (new, moved, trimmed, split, 1.4×, text);
  removed clips are red hatched ghosts in Before and a "− name" seam in After; untouched clips dim.
  Footage clips are matched by file, as `ops.js` does.
- **Panel**: "Reviewing · Suggestion n of m", the note, the request it answers ("You asked"), the
  `steps` with checkboxes (Accept reads "Accept 2 of 3" and sends `{ ops: [indexes] }`), and text
  changes as old/new lines.
- **Keys**: Esc leaves, B before/after, Enter accepts, ↑/↓ step through the changes, 1–9 pick a
  variant. They are in the shortcut sheet (`?`).
- **Decisions**: Accept shows a toast with "Undo <undoLabel>" (and the topbar's Undo tooltip uses
  it); Reject hides the card at once and is sent after a 5 s Undo window. A 409 shows "The timeline
  changed since this was proposed" and "Review against the current edit", which re-diffs on the
  client and takes only the steps that still apply. A whole-edit proposal (no ops) reviewed that
  way is saved as a normal, undoable edit.
- **Not yet**: undoing an accepted proposal reverts the edit but leaves the proposal "accepted"
  (there is no reopen route).

## 6. Footage (real video clips)

A clip may play a video file instead of a range of the page:
`{ "media": "media/demo.mp4", "in": 2.0, "out": 9.5, "speed": 1, "scene": null, "fit": "contain" }`
where `in`/`out` are seconds of the file. The file lives inside the page's folder. The runtime
shows it full-frame over the page while the clip plays and seeks it deterministically (render
waits for the frame); the page holds still underneath. The renderer mixes the file's own audio for
those ranges (`mute.media` mutes it). The studio imports a file (button or drop) into
`<page dir>/media/` and adds the clip; the timeline draws it like a scene clip in its own colour,
with frames from the file. Ops: `insert { media, in, out, position?, speed? }` (the footage agent
extends `studio/ops.js` for this; that one change to ops is allowed).

As built (the details are in `CONTRACT.md` §1–4):

- **Ops.** `insert { media, in?, out?, position?, speed?, fit? }`: without `in`/`out` the whole file
  (its length from `ctx.media`, `{ path: seconds }`, which agents' tools should pass; without it
  `out` is required). `trim` on footage is in seconds of the file, clamped to `ctx.media`. A clip
  reference may be a file name (`"demo.mp4"`, `"demo.mp4#2"`); labels and summaries use the file's
  base name ("Inserted demo.mp4 (demo.mp4 0–6) at position 4"); `describeTimeline` says
  `footage media/demo.mp4 0–6`. `mute { track: "media" }` mutes the footage's sound.
- **Under footage the page holds**: `warp(T)` returns where the previous page clip ends, so the
  page's camera, voice and effects stop and nothing is hidden or reset; the footage covers it. The
  score's mood holds too, so the generated music runs on under the footage.
- **Seek determinism**: the runtime's `seek(T)` resolves after `seeked` and the next presented
  video frame (`requestVideoFrameCallback`, or two animation frames when the frame didn't change);
  `lib/render.mjs`'s seek, rAF, seek loop needs no change. The file time gets 1 ms so float error
  never picks the frame before.
- **Preview sound**: the page's own `<video>` plays in sync (unmuted) while the studio's clock runs
  at 1× (`api.studio.live`), so footage is heard in preview from the same element that is shown;
  the studio's music ducks under it as the render does. Shuttle speeds and scrubbing seek it.
- **UI** (`studio/footage.js`): Import footage in the timeline toolbar and drop on the timeline;
  the clip goes in at the playhead (splitting the clip there), whole. Media clips are drawn in
  `#40c4ff` with sprocket marks and frames from `/api/media/thumbs`; the inspector shows the file,
  its length and size, Fit/Fill, timing in file seconds and the footage's sound switch.
