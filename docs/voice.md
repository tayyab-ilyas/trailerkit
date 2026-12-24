# Voiceover

A trailerkit video can speak. The voice isn't laid over a finished video. It is generated first,
and the video is cut to it:

- every line and every word has a time in the voice map, and the page takes its timing from there;
- scene changes fall in the pauses;
- a click lands on the word that names it;
- the music drops under each line and comes back up between them.

This page is the guide for people. The agent follows [skill/voice.md](../skill/voice.md), and the
page API is in [components.md](components.md#voiceover). Setup, including the API key, is in
[setup.md](setup.md#a-voiceover-elevenlabs-or-a-free-local-voice).

## 1. Write the lines

Give each beat that speaks a `vo` line in `trailerkit/storyboard.json`: one sentence, or a list
of short sentences said one after another inside the beat.

```json
{ "at": 4.46, "end": 7.54, "role": "moment", "caption": "It reads your repo",
  "vo": "It reads your repo, colours and all." },
{ "at": 9.08, "end": 15.24, "role": "moment", "caption": "Rebuilds your UI / With its real motion",
  "vo": ["It rebuilds your UI in HTML.", "With the real motion from your site."] }
```

- **Write it to be spoken.** Use short sentences and plain words, and don't read URLs or lists
  aloud. The caption is the 2–5 word anchor; the line is the sentence around it. Never read the
  caption word for word.
- **Fit the beat.** That means about 2.7 words per second of beat for `classic`, 2.3 for
  `keynote`, 2.9 for `pitch`, 3.1 for `hype` and 2.7 for `studio`, less 0.6 s of breath.
  `snap --storyboard` (or the MCP `check_storyboard`) flags a line that won't fit before anything
  is generated.
- **Keep the drop clear.** On a video with a drop, no line should run over it.
- **Leave silences.** The hook can open on picture alone, and the end card says the name once,
  after the logo lands.

## 2. Pick a voice

```sh
trailerkit voice --list
```

This lists the voices on your account. Name the voice in the storyboard (`"voice": { "provider":
"elevenlabs", "voice": "Charlie" }`) or pass it as `--voice`. Starting points among ElevenLabs'
stock voices:

| Style | Voices |
| --- | --- |
| `classic` | Eric, Sarah |
| `keynote` | George, Daniel, Lily |
| `pitch` | Chris, Matilda |
| `hype` | Charlie, Liam |
| `studio` | Brian, Laura |

Hear two or three before you settle. Each voice generates its lines separately: switching voices
regenerates every line, but switching back reuses the cache.

## 3. Generate it

```sh
trailerkit voice trailerkit/storyboard.json --voice Charlie
```

It speaks every line and writes three files next to the storyboard (`--dir` to put them elsewhere):

| File | What it is |
| --- | --- |
| `voice.wav` | The whole voiceover, already placed in video time. |
| `voicemap.js` | The start and end of every line and every word, for `reel.voice()` in the page. |
| `voice.srt` | Subtitles. |

It also prints each line's time, the pauses to cut in, and checks:

- a line that runs past its beat;
- a line spoken faster than the style allows, measured in words per second from its first sound
  to its last (hype allows 4.8);
- a drop landing mid-line.

For a line that is too fast, cut words or pass `--speed 0.95`, which scales the style's speaking speed
(hype already speaks a little fast).

Lines are cached in `voice-cache/` by their text, voice and settings. Change one line and run it
again: only that line (and its neighbours, if its timing shifts) is generated again, and the page
re-times itself from the new map.

**Cost.** ElevenLabs charges by the character. A 45-second video with a dozen lines is about 500
characters for each full generation, which is small against any plan's monthly allowance.

## 4. Cut the page to it

```html
<script src="voicemap.js"></script>
<script>
const reel = Trailerkit.create({ style: 'hype', duration: 44.5 });
const vo = reel.voice(window.TRAILERKIT_VOICEMAP);
reel.start(() => {
  reel.tl.set('#scene2', { autoAlpha: 1 }, vo.pause(0).mid);   // change scenes in the silence
  reel.camera.punch(vo.word('export').at, '#export');           // the punch lands on the word
  reel.captions();                                               // captions burned in, word by word
});
</script>
```

`snap` and `render` print the page's voice report: a hard cut inside a word, a line running into
the next, the drop under a line. Fix every note.

## 5. Render

```sh
trailerkit render trailerkit/video.html --out trailerkit/out/video.mp4
```

The voice is in the page, so the render mixes it in and writes `video.srt` next to the MP4. The mix
is set like a produced voiceover:

- **The speech** is measured on its own, with the silences between lines left out, compressed
  lightly, and set 4 dB over the music it sits on. That is −13 LUFS over your own track, and over a
  generated score, the score's own level plus 4 dB. With no music it sits at −13 LUFS.
- **The music** ducks about 8 dB while a line is spoken and comes back up in the pauses, so the
  voice is about 12 dB clear of the music in the speech range.
- **The whole mix** is brought to −14 LUFS, the level YouTube, X and LinkedIn play at, with one
  fixed gain, so the drop keeps its punch.

`--voice-gain 1.2` lifts the voice, `--voice none` renders without it, and `--voice other.wav`
swaps in another take in video time. `export --hyperframes` mixes the voice the same way.

## Captions

Most social feeds start a video muted, so a video that speaks should also show what it says.
`reel.captions()` burns the voice into the picture: a few words at a time, the word being said lit
in the brand's accent, on a dark plate that reads on any scene.

```js
reel.captions();                                  // phone-sized (64 px at 1080p), bottom, title-safe
reel.captions({ position: 'top', maxWords: 4 });  // up top, shorter chunks
reel.captions({ highlight: false, size: 'lg' });  // plain and larger
```

- **Chunks follow the voice.** A chunk breaks at a sentence end or a pause first, then at a comma
  or before a phrase ("for", "with", "and"), never after "the". It shows just before its first word
  and clears in the pauses between lines.
- **Two rows at most**, and at least 56 px at 1080p, so it reads on a phone.
- **Vertical videos** (height over width) get bigger type (80 px at 1080×1920), at most five words,
  and sit in the lower third, clear of the feed's own buttons. `position: 'top'` puts them in the
  upper third.
- **The style carries over**: the page's display face, and in `hype` and `studio` heavy type with the
  spoken word on an accent plate.

You don't need to change the page to caption a render:

```sh
trailerkit render trailerkit/video.html --captions --out trailerkit/out/social.mp4
trailerkit render trailerkit/video.html --no-captions --out trailerkit/out/clean.mp4
```

`--captions` adds them, with the defaults, to a page that has a voice but no captions of its own;
`--no-captions` leaves the page's own out. `snap` and `export --hyperframes` take the same flags, and
the MCP `render` and `snap` tools take `captions: true | false`. The `.srt` next to the MP4 is
written either way, for platforms that show their own subtitles. The whole API is in
[components.md](components.md#captions).

## Without an ElevenLabs account

`--provider kokoro` speaks the lines with a local voice after `npm install kokoro-js`. It's free,
but the install is about 400 MB, it's slower than real time on a CPU, and its word timings are
estimated, so a word-exact cut is close rather than exact. `trailerkit voice --list --provider
kokoro` lists its voices.

## From an MCP client

The `generate_voice` tool does step 3 (`storyboard`, `provider`, `voice`, `model`, `speed`;
`list: true` lists voices), and `render` mixes the voice the page registers. See [mcp.md](mcp.md).

## An example

[examples/hero](../examples/hero/index.html) is trailerkit's own hero video: 13 lines in Charlie's
voice over trailerkit's generated score, with the page cut to the voice map. How it was made is in
[hero.md](hero.md).
