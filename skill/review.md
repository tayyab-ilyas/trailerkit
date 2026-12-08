# Review checklist

Run after every `snap --storyboard`. Look at the contact sheet image itself, not at the code. Each cell is labelled with its time and beat. Write down every failure, fix them all, then snap again.

## Every frame

- [ ] Nothing important is cut off by the frame edge (captions, buttons being clicked, the toast, the end card). Check the last beats of a growing editor or terminal most closely: as code or output is added, the first lines leave the top or the newest leave the bottom.
- [ ] No text overlaps other text. Captions sit in empty space or on their pocket, never over the element being acted on.
- [ ] All text is readable at this size. If you have to squint at the 640 px cell, it is too small; zoom the camera in or enlarge the UI.
- [ ] No blank or near-blank frame outside the hook (empty windows, a panel that hasn't appeared yet, an area waiting for streamed text).
- [ ] The UI looks like the product: right colours, fonts, copy, spacing. No placeholder text, no "Lorem", no broken layout.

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
