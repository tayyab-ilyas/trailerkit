# Changing one scene

When the user asks for a change to part of a finished video in plain words ("make the pricing scene punchier", "scene 3: show the dark mode instead", "the bit where it says 'one command' drags", "hold the end card longer", "swap the last two scenes"), redo that scene and leave the rest as it is. Every beat has an `id` in `storyboard.json` and one block in the page:

```js
reel.scene('pricing', 16.0, 19.0, (s) => {   // the beat's id, at and end
  camera.move(s.at, 0.001, '#plans', { zoom: 1.3 });
  caption('#c4', s.at + 0.3, s.end - 0.3);
});
```

Every time inside a scene comes from `s.at` and `s.end`, the voice map (`vo.word('…').at`, `vo.pause(k)`) or the beat grid (`reel.beat`, `reel.bar`, a beat map), never from where the previous scene stopped. So you can rewrite one block without moving anything else.

## 1. Find the beat

```sh
{{CLI}} beats trailerkit/video.html
```

This lists every beat: number, id, times, role, caption and spoken line. Given the page, it also reads its `reel.scene` blocks and prints a `note:` wherever the page and the storyboard disagree. Match the user's words to one beat:

- **A name** ("the pricing scene"): the beat whose id, caption or `shows` says it.
- **A number** ("scene 3", "the third shot"): beat 3, counting the hook as 1. People often don't count a silent hook or a title card, so if the beat you land on doesn't fit what they describe, try the next one.
- **Words that are spoken or shown** ("where it says 'one command'"): the beat whose `vo` or caption has them.
- **What is on screen** ("the part with the toast"): the beat whose `shows` or page block has it.
- **A time** ("around 12 seconds"): the beat whose `at`–`end` holds it.

If two beats fit, ask which one, listing both in one line each. Otherwise, before you edit, say which beat you took: "Beat 3, `share` (13.9–15.0 s, 'Share it anywhere')". The CLI takes the same words: `--beat share`, `--beat 3` or `--beat "one command"`, and it says so when the words fit more than one beat.

**A page without scenes** (made before `reel.scene`): wrap each beat's block in `reel.scene('<id>', at, end, () => { … })` once, with the times it already uses, and add the ids to the storyboard. Change nothing else. Then run `beats` (no notes) and `snap --storyboard` to check that nothing moved. A block that sets up something a later block uses (an element list, a measured rect) moves above the scenes, inside `reel.start`.

## 2. Change only that beat

- **storyboard.json**: that beat's entry (`shows`, `caption`, `vo`, `camera`). Keep its `id`, `at` and `end` unless the request is about its length (below).
- **video.html**: that beat's `reel.scene` block, and markup or CSS that only it uses. Leave the other scenes, the shared setup and the score alone unless the request needs them. Show the user the new row of the storyboard table (time, what's on screen, caption, line) if the change is bigger than a tweak.
- Something that crosses the edge (an element that enters here and leaves in the next scene, a camera move that starts here): change its part in this scene only, and check the neighbour's first frame.

Vague asks get a concrete change within the style ([styles.md](styles.md)), named in one line when you report back. **Punchier**: a closer camera on the moment (1.6–2.2×) and back, a hard cut or the style's wipe on a beat instead of a fade, the key moment on a strong beat with a hit, fewer caption words. **Calmer**: longer eases, one camera move, more space around the moment. **Clearer**: a bigger UI, a closer camera, one thing happening at a time, the caption saying what changed. **Show X instead**: rebuild X from the product's code (read it first, as in step 1 of the workflow), in this scene only.

## 3. The voice, only if it changed

If you changed the beat's `vo`, or its times, speak it again:

```sh
{{CLI}} voice trailerkit/storyboard.json
```

Lines are cached, so only the changed line is generated (with ElevenLabs, only that line uses credits). The others come from the cache and keep their times, unless an earlier line got longer and pushed them: compare the printed times with the scene blocks that use them. Fix every note it prints: a line past its beat means shorter words or a longer beat. Don't run it for a change that doesn't touch speech.

## 4. Check it, then render once

```sh
{{CLI}} snap trailerkit/video.html --beat <id> --out-dir trailerkit/out
```

Five stills across the beat (start, a quarter in, the middle, three quarters, the end; three for a beat under a second) and a sheet of just that beat, `trailerkit/out/sheet-<id>.png`. **Open it and look**: is the change there, and does the beat pass [review.md](review.md)? Transitions straddle the edges, so also snap the end of the previous beat and the start of the next (`snap trailerkit/video.html <time> <time>`). For the timing and the sound, render the beat alone:

```sh
{{CLI}} render trailerkit/video.html --beat <id> --out trailerkit/out/video.mp4
```

It writes `trailerkit/out/video-<id>.mp4`: just that beat, with its slice of the soundtrack at the full video's level (about 5 seconds per second of beat). When every change is in, render the whole video once, as in step 5 of the workflow. With several changes, make them all first.

## Longer or shorter

"Make the demo scene shorter", "hold the end card longer":

1. **Storyboard**: change the beat's `end` by Δ, add Δ to the `at` and `end` of every beat after it, and to `format.duration`. Keep the cuts on the grid: with a generated score, Δ is a whole number of beats or bars (a beat is 60/bpm seconds); with the user's own track, the beat ends on the next or previous bar line or phrase in its beat map.
2. **Page**: change that scene's `end` and the `at` and `end` arguments of the scenes after it. Their bodies use `s.at`, so they move with them. Where a page takes its times from the grid (`bars(6)`, `D[12]`), move them by whole bars instead. Update `Trailerkit.create({ duration })` and the score's `sections` (the `resolve` under the end card) by the same Δ.
3. **Voice**: run `voice` again (every line comes from the cache), so the lines move with their beats.
4. **Check**: `beats` prints no notes, then `snap --storyboard` (everything after the beat moved), then render once.

## Swap two scenes

"Swap scenes 3 and 4":

1. **Storyboard**: swap the two entries, ids and all. Each keeps its own length, and the pair starts where the first one did: if beat 3 ran 5.0–9.0 and beat 4 ran 9.0–11.0, beat 4's entry now runs 5.0–7.0 and beat 3's 7.0–11.0. The beats after the pair don't move.
2. **Page**: give the two `reel.scene` blocks their new `at` and `end`, and move them so the file reads in time order. Then look for what depended on the old order: a scene that counts on what the previous one left on screen (which window is visible, where the camera is), the direction of a whip, a caption that now repeats the one before. Make each scene set up what it needs at `s.at` (`camera.move(s.at, 0.001, …)` for a cut, `tl.set(…, s.at)` to show its layer).
3. **Voice**: the lines go with their beats. If the narration leaned on the order ("Then it…"), fix the words; only those lines are generated again.
4. **Score**: if the two moods differ, move the score's sections with them.
5. **Check**: `beats`, `snap --storyboard`, then render once.

**Cutting a scene** is a shorter-by-its-length change: remove its entry and its block, and move the beats after it back. **Adding one** is the reverse: a new entry with a new `id`, a new `reel.scene` block, and the beats after it moved on.

## Tell the user

Which beat you changed (number, id, times), what changed in one sentence, whether the voice was generated again (and that the other lines came from the cache), and where the new MP4 is.

Through the MCP server: `list_beats` instead of `beats`, `preview_beat` instead of `snap --beat`, and `render` with `beat` instead of `render --beat`.
