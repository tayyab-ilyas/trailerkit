# Review checklist

Run after every `snap --storyboard`. Look at the contact sheet image itself, not at the code. Each cell is labelled with its time and beat. Write down every failure, fix them all, then snap again.

## Every frame

- [ ] Nothing important is cut off by the frame edge (captions, buttons being clicked, the toast, the end card). Check the last beats of a growing editor or terminal most closely: as code or output is added, the first lines leave the top or the newest leave the bottom.
- [ ] No text overlaps other text. Captions sit in empty space or on their pocket, never over the element being acted on.
- [ ] All text is readable at this size. If you have to squint at the 640 px cell, it is too small; zoom the camera in or enlarge the UI.
- [ ] No blank or near-blank frame outside the hook (empty windows, a panel that hasn't appeared yet, an area waiting for streamed text).
- [ ] The UI looks like the product: right colours, fonts, copy, spacing. No placeholder text, no "Lorem", no broken layout.

## Not a slideshow

These checks are adapted from the [bang-motion](https://github.com/bangtutorial/bang-motion) skill (MIT). A video that passes everything above can still feel like a deck played on autoplay; these catch it.

- [ ] Pause on any cell: could it be a slide in a company deck as it is? Then rework the beat.
- [ ] At most two levels of text in a frame: one line, plus at most one small label. An eyebrow + title + body is a slide. Text inside the product's UI doesn't count; it reads as a picture.
- [ ] No beat is a panel fading in over the last one. Every change of scene is carried by something: the camera moves, an object passes the lens, the UI opens or closes, a split line crosses, a cut lands on the beat.
- [ ] The backdrop moves in every beat and has at least two layers (a gradient or light that drifts, plus grain or texture); it is never one flat colour. A change of ground colour has a visible trigger.
- [ ] The camera changes shot size on what tells the story: it closes in (1.4–2.2) on the important click or field, then pulls back to the result. Not on every click, and never a whip that shows the edge of the stage.
- [ ] Two captions in a row differ in size, entry direction or position.
- [ ] Captions enter slower than they leave (in 0.7–1.3 s, out 0.35–0.55 s).
- [ ] The transitions vary: not one transition at every cut. The most expensive effect is used once, for one special moment.
- [ ] No text below 30 px on the 1080 stage, except inside the product's UI.
- [ ] **Vertical cut** (`snap --vertical`, `sheet-vertical.png`): nothing cut off at the sides; captions, the moment and the end card's name and tagline inside the safe area (not in the top 12% or bottom 20%); no caption over the action; UI text still 18 px or more after the zoom; the 16:9 sheet unchanged.

## Beat start, middle, end

- [ ] **Start**: the previous beat has cleared or is clearing; the camera is already heading to this beat's subject.
- [ ] **Middle**: the subject of the beat is centred and large; the caption for the beat is fully in.
- [ ] **End**: the result of the beat is visible (output printed, toast shown, field filled) before the next beat takes over.
- [ ] When the cursor acts, it is visible and its tip is on the target.

## Whole video

- [ ] The hook caption is fully readable by 2.0 s.
- [ ] Every caption stays at least `0.8 + words / 3` seconds; no two captions overlap.
- [ ] The end card is fully in (logo, name, tagline, small line) and holds 3.5 s or more.
- [ ] The CLI printed no page errors.
- [ ] Every claim is true of the repo (check against `product.evidence`).

## Common fixes

| Symptom | Fix |
| --- | --- |
| Element cut off at the edge | Move the camera target (`dx`/`dy`) or lower the zoom. |
| Caption over busy UI | Move it to an empty corner, or move the camera so the corner is empty. |
| Code or terminal output grows past the frame | Keep each window short enough for its final content, or follow the newest lines with the camera (`camera.move` to the last line, `dy` up). |
| Text too small | Zoom 1.3–1.6 on it, or raise the UI's font size. |
| Something visible before it should be | Use `appear`/`pop` (they hide the element until `at`, and show it even if CSS sets `visibility: hidden`) or `tl.set(el, {opacity: 0}, 0)`. |
| Dead moment | Start the next camera move or entrance 0.3 s earlier. |
| Everything happens at once | Spread entrances 0.15–0.4 s apart. |
