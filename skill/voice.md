# Voiceover

A voice turns a teaser into a walkthrough: it says the sentence the captions can only point at. In
trailerkit the voice is not laid over a finished video. It is generated first, and the video is cut
to it: every line and every word has a time in the voice map, and the page reads its timing from
there. Scene changes fall in the pauses, the important click lands on the word that names it, and
the music drops under each line and comes back up between them.

## When to offer it

Ask the user once, with the music question at the storyboard step: no voice (captions and music),
or a voiceover.

- `classic`, `keynote` and `pitch`: offer it. A voice suits a walkthrough, a demo for YouTube or
  LinkedIn, a what's-new video.
- `hype` and `studio`: built on the music. If the user wants a voice, keep it to two or three short
  punch lines (the hook, the reveal, the end card), never over the drop.
- Muted feeds play without sound: a video with a voice gets burned-in captions (`reel.captions()`)
  whenever it is meant for social feeds, and always when it is vertical.

The voice comes from ElevenLabs (the best voices; word timings come with the audio) or, without an
account, a local voice (`--provider kokoro`, free, after `npm install kokoro-js`; word timings are
estimated). ElevenLabs reads the key from the environment: `ELEVENLABS_API_KEY`. If it isn't set,
tell the user to set it in their shell (or in the MCP client's `env` block). Never ask them to paste
a key into the chat, and never write one into a file.

## Writing the lines

Each beat that speaks gets a `vo` in the storyboard: one sentence, or a list of short sentences said
one after another inside the beat.

- **Spoken, not written.** Say it the way a founder would to a friend: "Describe the form you need.
  Formwell builds it while you watch." Short sentences, plain words, contractions. No lists, no
  semicolons, no brackets, no URLs read aloud (say "one command", show the command).
- **The voice and the captions do different jobs.** A caption is the 2–5 word anchor ("One
  command"); the line is the sentence around it ("Install it with one command, then ask your
  agent."). Never read the caption aloud word for word. On a beat with spoken subtitles, drop the
  beat's caption so they don't stack.
- **Name what's on screen as it happens.** If the beat shows a click on Share, the line says
  "share" and the click lands on that word.
- **Fit the beat.** About 2.7 words per second of beat for `classic` (keynote 2.3, pitch 2.9,
  hype 3.1, studio 2.7), less 0.6 s of breath. `check_storyboard` (or `snap --storyboard`) flags a
  line that won't fit, before anything is generated. A line that runs long makes the beat longer;
  don't cram it.
- **Leave silences.** The hook can open on picture alone; the hero moment can land in a pause; the
  end card says the name and the tagline once, after the logo lands, not over it.
- The rules in [style.md](style.md) apply: no "introducing", "seamless", "next-level" and the rest.

## The voice

Pick one voice for the video, by the style, and say which in the storyboard (`"voice": { "provider":
"elevenlabs", "voice": "Eric" }`). Run `{{CLI}} voice --list` for the account's voices. Keep the voice files in the video page's folder (`trailerkit/`, next to the storyboard, the default): the page loads `voice.wav` from there. Starting
points among ElevenLabs' stock voices:

| Style | Voice | Why |
| --- | --- | --- |
| `classic` | Eric, Sarah | warm and conversational |
| `keynote` | George, Daniel, Lily | calm, low, unhurried |
| `pitch` | Chris, Matilda | plain and direct, like demo day |
| `hype` | Liam, Charlie | energetic, pushed |
| `studio` | Brian, Laura | confident, a little stylised |

Each style also sets the delivery (stability, expressiveness, speed) and the lead from a beat's
start to its line. `--speed 0.95` slows the style's pace by 5% for a voice that sounds rushed.

## Generating it

After the user approves the storyboard (show the lines and the voice in the storyboard table):

```sh
{{CLI}} voice trailerkit/storyboard.json
```

(MCP: `generate_voice` with `storyboard`.) It writes `voice.wav`, `voicemap.js` and `voice.srt` next
to the storyboard, and prints every line with its times, the pauses to cut in, and checks: a line
that runs past its beat, one spoken too fast, the drop landing mid-sentence. Fix the storyboard
(shorten the line, lengthen the beat, move the drop) and run it again. Lines are cached by their
text, voice and settings, so only the lines that changed are generated again (with their
neighbours, whose context changed). Each generated character uses the user's ElevenLabs credits:
don't regenerate just to try something without asking.

Then make the storyboard follow the voice: where a line ended later than planned, move the next
beat's `at` (and everything after it) to the line's pause. The voice sets the timing now.

## Building the page on it

```html
<script src="voicemap.js"></script>
```

```js
const vo = reel.voice(window.TRAILERKIT_VOICEMAP);
```

- **Scene changes go in pauses.** Use `vo.pause(k)` (the silence after line k: `at`, `end`, `mid`).
  A wipe that starts on `pause.at` and lands by `pause.end` reads as the voice handing over. A cut in
  the middle of a word is the one thing that always sounds wrong; `vo.report()` and the render flag it.
- **Moments land on words.** `vo.word('share').at` is when "share" starts: the click, the toast, the
  punch-in land there (an entrance can start 0.1–0.2 s before so it settles on the word).
- **Type along with the voice.** When the line describes what's being typed, start typing on its
  first word and finish on its last (`vo.line(k).at`, `vo.line(k).end`).
- **Captions:** `reel.captions()` burns the spoken words into the picture, a few at a time with the
  word being said lit, cut at phrase boundaries, phone-sized and in the title-safe area. Turn them
  on by default for a social cut (X, LinkedIn, Instagram, TikTok autoplay muted) and for every
  vertical video, where they sit in the lower third (`position: 'top'` for the upper third if the
  lower third holds the UI). On a beat that speaks with captions on, drop the beat's own caption so
  the two don't stack; keep the end card clean with `to:` (the end card's `at`). For a YouTube or
  website cut with a voice, captions are optional: the `.srt` is there for the platform's own. If the
  user wants both cuts from one page, leave `reel.captions()` out and render the social cut with
  `--captions`. Snap a few spoken moments and check that no caption covers the thing being
  clicked; move them (`position`) if one does. Options and styling: components.md, "Captions".
- **Music under the voice.** Keep the generated score, with its sections following the beats as
  usual. Put the score's drop (`score.drop`) in a pause, ideally right after the line that sets up
  the reveal, so the line lands, the room goes quiet for a beat, and the drop hits. The renderer
  ducks the music under every line and lets it back up in the pauses; you don't automate levels.
- With the user's own song (a beat map, `reel.react`), lines start on bar lines where you can: the
  voice map gives their lengths, the beat map the bar lines.

Snap the beats you built: `snap` (and `render`) print the page's voice checks:
cuts inside words, lines overlapping, the drop mid-line, lines spoken too fast. Fix every note.

## Rendering

`render` picks the voice up from the page: it mixes `voice.wav` at a steady speech level, ducks the
music under it, and writes subtitles next to the MP4 (`video.srt`). `--captions` burns captions into
a page that has none (MCP: `captions: true`); `--no-captions` renders without the page's own. `--voice none` renders without
it, `--voice-gain 1.2` sets its level. Tell the user which voice was used, that the subtitles file is
there for YouTube and LinkedIn uploads, and anything you couldn't check (you can't hear it: ask them
to listen to the levels and the pronunciation of the product's name).
