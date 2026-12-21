# Styles

A style is a directing preset: how fast the video moves, how text arrives, how the camera behaves, how scenes change and what the music does. Pick one before storyboarding, put it in `storyboard.json` (`"style": "keynote"`) and pass it to the runtime (`Trailerkit.create({ style: 'keynote', … })`). The runtime then defaults every block to the style. You still pass explicit options where a moment needs them.

The style changes the direction, never the product. Every style still uses the product's real colours, fonts, UI and copy, and every rule in [style.md](style.md) applies unless the style below says otherwise.

| Style | Feels like | Length | Beats | Music |
| --- | --- | --- | --- | --- |
| `classic` | A friendly product demo: captions over the real UI | 20–35 s | 2.5–5 s | `pop`, 96 bpm, `tense` → `lift` → `resolve` |
| `keynote` | A calm product film: big quiet type, lots of space | 25–40 s | 3.5–6 s | `cinematic`, 72 bpm, `air` → `resolve` |
| `pitch` | A demo-day pitch: plain, direct, before → after | 30–45 s | 3–6 s | `lofi`, 100 bpm `lift` low under the voice of the captions, or `none` |
| `hype` | A trailer: fast cuts on the beat, kinetic type | 15–25 s | 1–2.5 s | `trap`, 124 bpm, `build` → `drive` → `resolve` |
| `studio` | A motion designer's promo: 3D type, tilted UI, graphic transitions | 25–50 s | 2–5 s | `garage`, 120 bpm, `build` → `drive` → `resolve` |

Each style also sets the score's genre, the band that plays its moods (`pop`, `cinematic`, `lofi`, `trap`, `garage`), so the five styles sound different as well as look different. `score: { genre }` overrides it; see [components.md](components.md#score).

## Choosing

If the user names a style, use it. "Apple style" or "minimal" means `keynote`, "YC" or "demo day" means `pitch`, "high energy" or "trailer" means `hype`, and "motion design", "After Effects look", "3D" or a reference to a motion designer's promo means `studio`. Otherwise suggest one in the storyboard step, with one line on why, and let them change it:

- Polished consumer apps, design tools and anything with a beautiful UI: `keynote`.
- B2B, infrastructure, devtools with a clear pain, or a video for investors or a launch post: `pitch`.
- CLIs, games, social clips and launches that need energy: `hype`.
- Developer tools and products with a strong two-colour brand, when the launch post is the main showcase and the user wants it to look designed rather than recorded: `studio`.
- When unsure, or the product needs explaining step by step: `classic`.

## classic

The default, described in [style.md](style.md). Captions enter `up` with a soft pocket behind them. Camera moves take 0.8–1.4 s with `power2.inOut`, and the end card arrives on an accent sweep.

- **Energy:** a demo is not a screen recording. Give the ground the brand's colour so the window stands out, frame the click that matters at 1.8–2.5×, and punch in (`camera.punch`) on it.
- **Screen effects** (`fx.js`, loaded as in `studio`) carry the scene changes, on bar lines: `fx.zoom` into the feature on the score's `drop`, `fx.whip` between shots of the same window, a light `fx.shake` (amount 6–10) on the main click, and `fx.leak` over the end card. No glitch, invert or flashes.
- **Music:** for a lively demo, `score: { drop: bar(2), sections: [{ at: 0, mood: 'build' }, { at: bar(2), mood: 'drive' }, { at: END_CARD, mood: 'resolve' }] }` at 100–110 bpm, with the feature arriving on the drop. Render with `--motion-blur 4`.

## keynote

Calm, confident, expensive. Each frame holds one thing, and the product is the hero.

- **Story:** name the change in the hook, not the pain: "Release notes, written for you." Use three moments, then the end card. There is no problem beat; at most, one quiet line of tension.
- **Captions:** 2–5 words, `lg` or `xl`, centred over empty paper, *or* `sm` beside the product, never over it. They enter with `rise` and leave with `fade` (the defaults). Hold each one for `1.2 + words / 2.5` seconds. Use one caption at a time, with long pauses where only the product moves.
- **Type:** the display face at weight 600 with tight tracking (the style's CSS does this). A clean grotesque reads best (the product's own, or Inter). Avoid serif display faces unless the brand uses one.
- **Layout:** one thing per frame: a detail of the product in close-up, or the whole window with lots of air (at most 70% of the frame) and a soft long shadow. Save the whole window for late in the video; a small window in the middle of every shot is a slide. The ground is quiet but never still: one soft light that drifts over paper (or near-black for dark products), with fine grain (`backdrop()` does this).
- **Camera:** slow and continuous. Moves last 1.6–2.4 s with `expo.inOut` (the default), and a `sine.inOut` drift runs while something plays out. Go close by moving slowly to 1.7–2.5× on one detail at a time (a line of the commit list, the title, the Publish button), never by a punch-in cut.
- **Motion:** UI enters with `appear` (1.2 s, `expo.out`). Show one interaction at a time. The cursor is optional; if you use it, it moves slowly (0.9–1.2 s).
- **Lens:** `fx.lens()` (load `fx.js` as in `studio`) keeps the detail the shot is about sharp and lets the rest of the window go soft (`blur` 7–9), and opens up (`blur: 0`) when the whole window is seen. Pull focus with the camera, never against it.
- **Transitions:** `wipe(at)` fades through the paper colour. Between screens, cross-fade or move the camera instead of cutting. No whips, glitches or flashes; `fx.leak` may cross the frame once on the moment that matters and warm the end card.
- **End card:** the name alone, large, with the tagline appearing a beat later. The small "how to get it" line is optional. Hold it 4 s or more. Sound: `chime` (the style plays effects at 55%).
- **Music:** `score: { bpm: 72, sections: [{ at: 0, mood: 'air' }, { at: END, mood: 'resolve' }] }`, played by the `cinematic` genre (felt piano, string swells, no drums). No `tense` or `build`. For one moment that should land (the click that ships it), put a `drop` on it with `drive` from there: the music holds its breath and low cinematic hits come in. Render with `--motion-blur 4`.

## pitch

A founder explaining the product in thirty seconds: no tricks, every frame earns its place. Inspired by demo-day pitches, but never claim an affiliation.

- **Story:** an argument in contrasts: the problem (the pain in numbers or a concrete scene) → what it does → two or three real moments → one fact from the repo (a benchmark, a supported platform list, "MIT licensed", a real count) → how to get it. Each point is a *before and after*: an afternoon vs 30 seconds, 48 raw commits vs 3 features and 5 fixes. Open in the middle of the problem, not on a title.
- **Captions:** 4–8 words (the one style where up to 8 is fine), weight 700, left-aligned. They appear and disappear with a `cut` (the defaults). One level of text: the chapters are the story, not labels on screen, so no eyebrow or kicker above the caption (eyebrow + caption + UI reads as a slide). Each one is on screen for at least `1 + words / 3` seconds.
- **Numbers:** a big number is the strongest frame in this style. Use `count()` on a number from the repo. If the repo has none, use no numbers; never invent traction, users or revenue.
- **Layout:** a split, not a slide. Before and after share the frame, divided by a line that moves (the product's mark makes a good handle), and each sweep of the line makes one point. The ground can change colour, but only when something on screen crosses it (the line, a wipe), with a drifting light and grain (`backdrop({ grain })`). Never a fixed template where only the text changes.
- **Camera:** mostly still. Use a hard cut (set the camera with `camera.move(at, 0.001, …)`) to reframe between points. Within a beat, at most one short push to the click that matters (1.4–2.2×, `power3.inOut`, 0.6–0.9 s), and a `camera.punch` (1.25–1.35×) as each big number lands.
- **Motion:** brisk and functional. `appear` is a near-cut (0.2 s). Typing and clicks play at normal speed so the demo reads as real.
- **Transitions:** the split line or an object carries each change; otherwise hard cuts on the bar line.
- **End card:** do the call to action for real: the install command typed and run, its result landing. Then the name and the command or URL in mono, and an optional one-line "who it's for". No eyebrow.
- **Music:** low, or `none`. With music: `lift` only, then `resolve`, played by the `lofi` genre (swung boom-bap, Rhodes chords, vinyl crackle); after a `tense` opening, a `drop` where the first split enters. Pass `music: { gain: 0.6–0.7 }` to keep it under the captions. No screen effects: the split line is the transition. Render with `--motion-blur 4`.

## hype

A trailer: it moves on the beat and lands every cut on a drum hit.

- **Story:** hook → three fast moments → name. The hook is a `kinetic()` phrase of 3–5 words, one word per beat, all caps (`caps` class, `xl`). After it, one word or a short phrase per beat.
- **Timing:** everything lands on the score's beat grid. With `bpm: 124` a beat is 0.48 s and a bar is 1.94 s. Use `reel.beat(n, from)` and `reel.bar(n, from)` for every time (on the user's own song, after `reel.react(map)`, they count the song's beats), and make beats 1–2 bars long. Start the `drive` on a bar line; the build before it is 1–2 bars.
- **Captions:** 1–4 words, `xl` over empty stage or `lg` over UI. Over light UI, add the `plate` class (a solid accent block with dark text) so the caption reads without a pocket. They enter with `slam` and leave with `cut` (the defaults). Each one holds at least 1 beat per word plus 1 beat. Kinetic words need at least one beat each.
- **Type:** weight 800, very tight tracking (the style's CSS), uppercase for kinetic words. A condensed display face (the brand's, or Anton) may set the kinetic words big enough to fill the frame edge to edge, in white, the accent or outline; the UI keeps the product's own face.
- **Layout:** dark stage (`dark` class) the whole way unless the brand is light-only. The accent colour is used boldly, for the slam wipe, highlights and a name hit at the drop. Grain is on. Never hold the whole product window calmly on screen: the UI appears as tight, tilted punch-in crops of the moment that matters (a command typed, a title typing, a highlight landing, a click).
- **Camera:** `camera.punch(at, target, { zoom })` lands on what matters: zoom 1.2–1.6, 0.35 s, on a beat. Between punches, `camera.move` with `expo.inOut` (0.5–0.8 s). Something moves on every beat.
- **Motion:** UI pops in (`appear`: 0.35 s, scale from 0.86). Type at 30–40 characters a second. `flash()` or a white flash frame on downbeats and key results.
- **Transitions:** scene changes on bar lines are screen effects from `fx.js` (load it as in `studio`): `fx.whip` (the frame flies off and the next scene flies in), `fx.zoom` (dive into the next subject) or `fx.slices` (bands slide apart and back). Pass `mid` (the bar line) and swap scenes at the returned `mid`. Never the same kind twice in a row; inside a scene, cut on the beat. `wipe(at)` closes the accent in from the middle for the end card, one beat before the `resolve` section.
- **Effects are punctuation:** `fx.glitch` (slices tear, RGB splits), `fx.shake`, `fx.expose` (a blown-out flash) and `fx.invert` answer the music's biggest moments: the drop (`shake` with `expose`), a hit at a scene's peak (`glitch` on `rx.hits('low', { min: 0.7 })`), a word that slams in. Keep them short (0.25–0.5 s), off text the viewer is still reading, and rare: 6–10 effect moments in a 30 s cut, with whole bars without one. `fx.leak` warms a held shot such as the end card. No spins. Flashes (`expose`, `invert`, white flash frames) count together under the photosensitivity limit (WCAG 2.3.1): at most 3 in any second, never a continuous strobe. Timing still comes first: an effect off the beat looks like a bug.
- **End card:** the name slams in on the downbeat of `resolve`, the tagline lands a beat later, and the install line a bar after that. Hold it 3 s or more.
- **Music:** `score: { bpm: 124, sections: [{ at: 0, mood: 'build' }, { at: bar(2), mood: 'drive' }, { at: END, mood: 'resolve' }] }`, played by the `trap` genre (808s, half-time snare, hi-hat rolls); land the biggest word on the drop after `build`'s half-beat of silence.

## studio

A motion designer's promo, like the ones made in After Effects: bold graphic scenes between the product shots, 3D type, UI tilted in perspective and transitions that are part of the design. It needs the fx blocks: load `fx.css` and `fx.js` after the core and call `const fx = TrailerkitFX.install(reel)` (API in components.md, "Studio effects").

- **Story:** typed hook → title drop on the score's `drop` (a `moment` in the storyboard) → three or four product moments, each opened by a graphic transition → one proof frame → end card. The hook is a question or a tension in 3–5 words, typed with `fx.typeline`. The title drop is the product name, extruded, with `fx.burst` and `fx.swing`, and the promise in an `fx.pill` a bar later.
- **Colour:** two brand colours at full strength. The accent is `--tk-accent`; the second colour (`--tk-second`) fills the type scenes as a halftone field. If the brand has one colour, use its darkest tint or near-black as the second. The product's UI keeps its own colours.
- **Scenes:** alternate *type scenes* (halftone field, extruded type, `fx.cubes`, `fx.tiles`) with *product scenes* (the real UI on a dark halftone field, tilted). Never put more than one product scene between two type scenes or transitions.
- **Captions:** 2–5 words, weight 800. Over a type scene, white, `lg`. Over the UI, use `plate` (dark text on the accent), always in a corner the UI leaves empty. They enter with `rise` and leave with `cut` (the defaults).
- **Type:** one grotesque at 800–900 for display, and the product's mono for code, tiles and commands. Extrude only the product name and at most one other word.
- **Camera:** product scenes enter tilted, with `fx.tilt` from 20–35° on Y settling to within 6° over 1.5–3 bars (`expo.out`). Inside a scene, `camera.move` with `expo.inOut` and at most one `camera.punch`. Alternate the tilt's direction from scene to scene.
- **Lens:** product scenes have depth of field. Create one `fx.lens()` and pull focus onto what the scene is about (`lens.focus(at, 0.8, { on: '#field', r: 400, blur: 8 })`): the rest of the UI goes soft, the way a real camera's lens would. Move the focus when the story moves (the next card, the button that's clicked), and turn it off (`blur: 0`) on type scenes. Keep the focus area wide enough that the text the caption is about stays sharp.
- **Render:** with `--motion-blur 6` (MCP: `motion_blur: 6`), so tilts, wipes and punches blur like a camera's. It renders six times slower: snap and review without it, and add it for the final render.
- **Motion:** at most one `fx.orbit` light ring, on the moment that matters most. Markers are solid accent bars (the style's CSS). `appear` is a quick scale from 0.92.
- **Transitions:** every scene change is a designed transition on a bar line: `fx.stairs` (staircase in accent, white and the second colour), `fx.dots` (halftone dots close and open, from the point of interest) or `fx.burst` (speedlines into a type scene); `fx.whip` and `fx.zoom` (screen effects, below in hype) suit a fast section. Swap scenes at the returned `mid`. Use each designed kind at least once, and never the same kind twice in a row.
- **Restraint:** no glitch, RGB split, shake or strobing. The design does the work.
- **End card:** a `fx.dots` transition from the last thing touched, then the logo, the extruded name with `fx.swing` among cubes, and the install command or URL in an `fx.pill`. Hold it 3.5 s or more. Sound: `chime`.
- **Music:** `score: { bpm: 120, sections: [{ at: 0, mood: 'build' }, { at: bar(2), mood: 'drive' }, { at: END_CARD, mood: 'resolve' }] }`, played by the `garage` genre (2-step shuffle, organ stabs, chopped vocals). The title drops on the `drive`.

## Storyboard

Put the style at the top level: `{ "style": "hype", "product": …, "beats": … }`. `snap --storyboard` and `check_storyboard` check beat lengths, the video's length and caption lengths against the style.
