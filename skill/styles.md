# Styles

A style is a directing preset: how fast the video moves, how text arrives, how the camera behaves, how scenes change and what the music does. Pick one before storyboarding, put it in `storyboard.json` (`"style": "keynote"`) and pass it to the runtime (`Trailerkit.create({ style: 'keynote', … })`). The runtime then defaults every block to the style. You still pass explicit options where a moment needs them.

The style changes the direction, never the product. Every style still uses the product's real colours, fonts, UI and copy, and every rule in [style.md](style.md) applies unless the style below says otherwise.

| Style | Feels like | Length | Beats | Music |
| --- | --- | --- | --- | --- |
| `classic` | A friendly product demo: captions over the real UI | 20–35 s | 2.5–5 s | 96 bpm, `tense` → `lift` → `resolve` |
| `keynote` | A calm product film: big quiet type, lots of space | 25–40 s | 3.5–6 s | 72 bpm, `air` → `resolve` |
| `pitch` | A demo-day pitch: plain, direct, problem → proof | 30–45 s | 3–6 s | 100 bpm `lift` low under the voice of the captions, or `none` |
| `hype` | A trailer: fast cuts on the beat, kinetic type | 15–25 s | 1–2.5 s | 124 bpm, `build` → `drive` → `resolve` |

## Choosing

If the user names a style, use it. "Apple style" or "minimal" means `keynote`, "YC" or "demo day" means `pitch`, and "high energy" or "trailer" means `hype`. Otherwise suggest one in the storyboard step, with one line on why, and let them change it:

- Polished consumer apps, design tools and anything with a beautiful UI: `keynote`.
- B2B, infrastructure, devtools with a clear pain, or a video for investors or a launch post: `pitch`.
- CLIs, games, social clips and launches that need energy: `hype`.
- When unsure, or the product needs explaining step by step: `classic`.

## classic

The default, described in [style.md](style.md). Captions enter `up` with a soft pocket behind them. Camera moves take 0.8–1.4 s with `power2.inOut`, and the end card arrives on an accent sweep.

## keynote

Calm, confident, expensive. Each frame holds one thing, and the product is the hero.

- **Story:** name the change in the hook, not the pain: "Release notes, written for you." Use three moments, then the end card. There is no problem beat; at most, one quiet line of tension.
- **Captions:** 2–5 words, `lg` or `xl`, centred over empty paper, *or* `sm` beside the product, never over it. They enter with `rise` and leave with `fade` (the defaults). Hold each one for `1.2 + words / 2.5` seconds. Use one caption at a time, with long pauses where only the product moves.
- **Type:** the display face at weight 600 with tight tracking (the style's CSS does this). A clean grotesque reads best (the product's own, or Inter). Avoid serif display faces unless the brand uses one.
- **Layout:** lots of air. The product window covers at most 70% of the frame, floats on plain paper (white, or near-black for dark products) and casts a soft long shadow. No grain; `backdrop()` is optional and very faint.
- **Camera:** slow and continuous. Moves last 1.6–2.4 s with `expo.inOut` (the default), and a `sine.inOut` drift (zoom 1.0 → 1.08 over a whole beat) runs while something plays out. No punch-ins.
- **Motion:** UI enters with `appear` (1.2 s, `expo.out`). Show one interaction at a time. The cursor is optional; if you use it, it moves slowly (0.9–1.2 s).
- **Transitions:** `wipe(at)` fades through the paper colour. Between screens, cross-fade or move the camera instead of cutting.
- **End card:** the name alone, large, with the tagline appearing a beat later. The small "how to get it" line is optional. Hold it 4 s or more. Sound: `chime` (the style plays effects at 55%).
- **Music:** `score: { bpm: 72, sections: [{ at: 0, mood: 'air' }, { at: END, mood: 'resolve' }] }`. No `tense`, `build` or `drive`.

## pitch

A founder explaining the product in thirty seconds: no tricks, every frame earns its place. Inspired by demo-day pitches, but never claim an affiliation.

- **Story:** fixed chapters, each opened by an **eyebrow** label above the caption:
  `PROBLEM` (one line, the pain in numbers or a concrete scene) → `SOLUTION` (what it does, one sentence) → `DEMO` (two or three real moments) → `WHY IT WORKS` or `PROOF` (one fact from the repo: a benchmark, a supported platform list, "MIT licensed", a real count) → `GET IT` (the end card).
- **Captions:** 4–8 words (the one style where up to 8 is fine), weight 700, **left-aligned** at a fixed position (top-left, 110–130 px in) for the whole video. They appear and disappear with a `cut` (the defaults), and the eyebrow is a `<span class="tk-eyebrow">` before the `.txt` span. Each one is on screen for at least `1 + words / 3` seconds.
- **Numbers:** a big number is the strongest frame in this style. Use `count()` on a number from the repo. If the repo has none, use no numbers; never invent traction, users or revenue.
- **Layout:** slide-like. The UI sits right of centre or below the caption block, and the eyebrow and caption never move. No backdrop glow or grain.
- **Camera:** mostly still. Use a hard cut (set the camera with `camera.move(at, 0.001, …)`) to reframe between chapters. Within a beat, at most one short push (`power3.inOut`, 0.6–0.9 s).
- **Motion:** brisk and functional. `appear` is a near-cut (0.2 s). Typing and clicks play at normal speed so the demo reads as real.
- **Transitions:** hard cuts between chapters, and `wipe(at)` cuts to the end card on paper.
- **End card:** the `GET IT` eyebrow, the name, the install command or URL in mono, and an optional one-line "who it's for".
- **Music:** low, or `none`. With music: `lift` only, then `resolve`. Pass `music: { gain: 0.6 }` to keep it under the captions.

## hype

A trailer: it moves on the beat and lands every cut on a drum hit.

- **Story:** hook → three fast moments → name. The hook is a `kinetic()` phrase of 3–5 words, one word per beat, all caps (`caps` class, `xl`). After it, one word or a short phrase per beat.
- **Timing:** everything lands on the score's beat grid. With `bpm: 124` a beat is 0.48 s and a bar is 1.94 s. Use `reel.beat(n, from)` and `reel.bar(n, from)` for every time, and make beats 1–2 bars long. Start the `drive` on a bar line; the build before it is 1–2 bars.
- **Captions:** 1–4 words, `xl` over empty stage or `lg` over UI. Over light UI, add the `plate` class (a solid accent block with dark text) so the caption reads without a pocket. They enter with `slam` and leave with `cut` (the defaults). Each one holds at least 1 beat per word plus 1 beat. Kinetic words need at least one beat each.
- **Type:** weight 800, very tight tracking (the style's CSS), uppercase for kinetic words. One typeface.
- **Layout:** dark stage (`dark` class) unless the brand is light-only. The accent colour is used boldly, for the slam wipe and highlights. Grain is on.
- **Camera:** `camera.punch(at, target, { zoom })` lands on what matters: zoom 1.2–1.6, 0.35 s, on a beat. Between punches, `camera.move` with `expo.inOut` (0.5–0.8 s). Something moves on every beat.
- **Motion:** UI pops in (`appear`: 0.35 s, scale from 0.86). Type at 30–40 characters a second. `flash()` on a key result, at most twice.
- **Transitions:** cut on the beat; `wipe(at)` closes the accent in from the middle (the default for this style) for the end card, one beat before the `resolve` section.
- **Restraint still applies:** no glitch, RGB split, shake, spins or strobing. Energy comes from timing, not effects.
- **End card:** the name slams in on the downbeat of `resolve`, the tagline lands a beat later, and the install line a bar after that. Hold it 3 s or more.
- **Music:** `score: { bpm: 124, sections: [{ at: 0, mood: 'build' }, { at: bar(2), mood: 'drive' }, { at: END, mood: 'resolve' }] }`.

## Storyboard

Put the style at the top level: `{ "style": "hype", "product": …, "beats": … }`. `snap --storyboard` and `check_storyboard` check beat lengths, the video's length and caption lengths against the style.
