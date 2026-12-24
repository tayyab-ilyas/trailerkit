# What makes a launch video good

Read this before storyboarding, and again before the review pass. These are rules, not suggestions; break one only with a reason you can state. They describe the `classic` style; the other styles in [styles.md](styles.md) change the pacing, captions, camera and music, and say where they differ. Story, look and truth rules apply to every style.

## Story

- **Shape: problem → product → proof → name.** A 2–5 second problem the audience recognises, 2–4 product moments, then the end card. One idea per beat. This is `classic`'s shape; every style in [styles.md](styles.md) has its own concept, and two videos for one product should not share a skeleton.
- **Hook in the first 2 seconds.** The first caption names the pain or the payoff in the viewer's words ("You shipped 48 commits"), never the product name and never "Introducing…".
- **Show, then say.** Every product beat shows the thing happening on screen (a command runs, a button is clicked, a result appears). The caption names what the viewer just saw; it does not describe a feature list.
- **Three moments, not ten.** Pick the three most visual, most valuable moments. Everything else goes in the README.
- **End on the name.** End card: logo + name, then a tagline of 3–7 words, then one small line (how to get it: `npx name`, "For Chrome and Edge", a URL). Hold it at least 3.5 s.
- **Length: 20–35 s** for social and Product Hunt, up to 50 s for a README walkthrough. Shorter is better.

## Captions

- **3–6 words**, sentence case, no full stop on fragments, no emoji, no exclamation marks.
- **On screen for at least** `0.8 + words / 3` seconds. Two captions never overlap in time.
- **One at a time, placed in empty space**: top-left, bottom-left or centred over a quiet frame. Never over the thing the cursor is acting on. When a window fills the frame, find where it is empty at that moment: lists, code and terminal output are left-aligned and mostly short, so the right half is usually free. If nothing is free, move the camera to make room (look a little higher to open a band at the top).
- **Banned words**: introducing, revolutionary, seamless(ly), supercharge, game-changer, effortless(ly), unleash, elevate, next-level, cutting-edge, AI-powered (say what it does instead).
- Use `lg` (104 px) for hook and problem captions over an empty stage, `sm` (64 px) over UI.

## Motion and camera

- **The camera serves the action.** Zoom in (1.3–1.8) on what is being typed or clicked; pull back (1.0) to show where it fits. Move 0.8–1.4 s with `power2.inOut`; slower `sine.inOut` drifts while a beat plays out.
- **Never cut the camera while the cursor travels.** Move the camera first, or together with the cursor.
- **The cursor moves like a person**: 0.5–0.9 s per move, lands, pauses 0.2–0.4 s, then clicks. It is hidden in beats without interaction.
- **Text enters with motion, UI enters with weight**: captions use the caption doors; windows use `appear` (with `sound: 'whoosh'`); toasts and menus `pop`.
- **Beats overlap by 0.2–0.5 s**: the next camera move starts while the last caption leaves. No dead frames, no moment where nothing moves.
- **Rhythm**: vary beat lengths (a 2.5 s beat after a 5 s one). With the generated score at 96 bpm a bar is 2.5 s; landing big moments near bar lines (multiples of 2.5 s after a `lift` starts) feels musical.

## Look

- **Use the product's real colours, fonts and copy.** The video must look like the product, not like a template.
- **Two typefaces at most**: a display face for captions and the product's UI face.
- **Restraint**: no 3D spins, glitch effects (except as `hype` uses them: short hits on the music, see styles.md), rainbow gradients, lens flares, confetti, neon glows, or stock "tech" backgrounds. The backdrop stays quiet but never still: a soft gradient or light that drifts, with grain, never one flat colour. The product is the colour.
- **Readable at phone size**: UI text 18 px or more at 1080p, captions 64 px or more.
- **Vertical (1080×1920)**: one page makes both cuts (`render --vertical`, or `--formats 16:9,9:16`). On the tall frame, stack what sat side by side, drop sidebars, make the window about 900 px wide so the camera can still close in, and put captions at the top of the safe area (`top: var(--tk-safe-top)`) with the action below them. Keep key content (captions, the moment, the end card's name and tagline) out of the top 12% and the bottom 20%, where TikTok, Reels and Shorts draw their own UI (`reel.safe`). A phone shows the vertical frame full width, so its type reads about 1.8× larger than the same pixels in a 16:9 video: captions of 80–96 px, UI text 18 px or more after the zoom. Pace it a little faster and hook in the first second; most people watch it muted, so a voiceover needs its subtitles (`vo.captions`).

## Sound

- Every visible interaction has a sound (the blocks add most of them). Use `whoosh` on big camera moves and window entrances, `rise` on success, `chime` on the end card.
- Problem beats get the `tense` mood; the product gets `lift`; the end card sits on `resolve`.

## Truth

- No invented metrics, users, ratings, testimonials, press, awards or customer logos. Numbers must come from the repo (a benchmark in the README, a real count) or be obviously sample data inside the product UI.
- No real people's names or faces, and no other companies' brands or logos.
