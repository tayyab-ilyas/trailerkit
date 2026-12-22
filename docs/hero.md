# How the hero video was made

trailerkit's own hero video is a trailerkit page, [examples/hero](../examples/hero/index.html): 44.5
seconds in the `hype` style, on trailerkit's generated score, with an ElevenLabs voice. Its idea is
*the video makes itself*:

- a strip along the bottom is the video's own timeline (the scenes filling in, the score's
  waveform, the voice's lines, the playhead);
- the timecode in the corner is the real frame;
- the render scene counts the frame you are watching.

Every feature the video names is the real thing at work. This page walks through how it was built,
as a worked example of the whole pipeline. [Watch it](https://tayyab-ilyas.github.io/trailerkit/media/hero-hype-720.mp4).

## The files

| File | What it is | Made by |
| --- | --- | --- |
| `index.html` | The page: every scene, on one GSAP timeline | hand (an agent, following the skill) |
| `storyboard.json` | The beats, their captions and `vo` lines | hand |
| `score.js` | The score's options: genre, tempo, key, drop and sections | hand |
| `beatmap.js` | The score's beat map: the grid, every hit, each band's level per frame | `trailerkit music --map`, then the score's exact grid |
| `voice.mp3`, `voicemap.js`, `voice.srt` | The voiceover, every line and word's time, subtitles | `trailerkit voice` |
| `motion.js` | The landing page's real entrance and a hover, as timeline rows | reanimate, then `trailerkit motion` |
| `assets/` | The landing page's recording, the five style samples' clips, stills of the video itself | `trailerkit render`, `ffmpeg` |

## 1. The score

The score is generated, so there is nothing to license. Its options are in `score.js`:

```js
window.HERO_SCORE = { bpm: 155.94, key: 'F', scale: 'minor', genre: 'trap', drop: 2.924, snap: 'bar',
  sections: [ { at: 0, mood: 'build' }, { at: 2.924, mood: 'drive' }, { at: 38.32, mood: 'build' },
              { at: 39.87, mood: 'drive' }, { at: 42.95, mood: 'resolve' } ] };
```

The page passes it to `Trailerkit.create({ style: 'hype', duration, score: window.HERO_SCORE })`. A
two-bar build drops into the drive at 2.92 s. One bar of build at 38.3 s pulls the energy out for
the break, and the drive comes back for the end card.

The beat map gives the page the score's moments as data: `reel.react(map)` returns its downbeats,
its hits by band, and each band's level per frame. The score was rendered once to WAV and analysed
with `trailerkit music score.wav --map beatmap.js`. A trap score in half-time can read at half its
tempo, so the grid was set from the score's own tempo and drop, which are known exactly, and the
hits and levels were kept from the analysis. The page derives every time from that grid:

```js
const rx = reel.react(window.TRAILERKIT_BEATMAP);
const D = rx.downbeats, B = rx.beats;   // D[1] is the drop, D[24] the break, D[25] the return
// b(i, k): the k-th beat after bar i, read from the map's beats (a fraction lands between two)
```

## 2. The voice

Each speaking beat in `storyboard.json` has a `vo` line, at the `hype` pace (about 3.1 words a
second of beat), with no line over the drop or the break:

```json
{ "at": 4.463, "end": 7.541, "role": "moment", "caption": "It reads your repo",
  "vo": "It reads your repo, colours and all." }
```

```sh
trailerkit voice examples/hero/storyboard.json --voice Charlie --speed 0.95
```

The first run flagged two lines as spoken too fast. Splitting a long beat in two and slowing the
voice 5% fixed one of them. One short line is still slightly fast, and the report keeps noting it.
The 13 lines come to 24.6 s of speech in a 44.5 s video, and each regeneration cost about 500
characters.

The page loads the map and lands moments on words:

```js
const vo = reel.voice(window.TRAILERKIT_VOICEMAP);
const VL = vo.lines.find((l) => l.text.startsWith('Your repo in'));
const wt = VL.words.map((w) => w.at);   // the on-screen sentence lights word i at wt[i]
tr.cmd(vo.word('opens').at, 'npx @txyyxb/trailerkit export video.html --hyperframes hf');
```

The voice scene lights its sentence on screen word by word as Charlie says it. The export command
types on the word "opens".

## 3. The real motion

The rebuilt landing page in the "With its real motion" scene moves the way the live site does.
Its entrance and a button hover were captured with [reanimate](https://github.com/NiazMorshed2007/reanimate),
and `trailerkit motion` turned each capture into rows in `motion.js` (`hero` and `ghost-hover`):

```sh
trailerkit motion .reanimate/hero/ref/inspect.json --name hero --out motion.js
```

```js
reel.motion(MO.hero, D[5] + 0.05, { root: '#rmS' });   // the site's own entrance, on the downbeat
reel.motion.hover('#rmS a.btn--ghost', b(8, 1.5), MO['ghost-hover'].rows.map(({ sel, ...r }) => r),
  { out: b(8, 3.3), cursor: 0.45 });                   // the cursor arrives, the hover plays, it leaves
```

The scene places the recording of the live site next to the rebuild, so you can compare them. The
easing curve drawn beside them is the timeline's own.

## 4. Effects on the beat

Transitions cut on bar lines at their `mid`, and hits land on downbeats:

```js
fx.zoom(null, { mid: D[5], x: 960, y: 540, depth: 3.4 });  // zoom through into the next scene
fx.whip(null, { mid: D[8], dir: 'up', dur: 0.28 });
fx.glitch(MC[2], { dur: 0.32, rgb: 26, slices: 40, jitter: 8, seed: 4 });
fx.invert(MC[4]); fx.shake(MC[4], { dur: 0.45, amount: 22 });
```

The style montage plays each of the five style samples as a real video clip (`reel.clip`), one per
half bar, with a different effect on each cut.

## 5. Review

```sh
trailerkit snap examples/hero/index.html 0.9 3.4 5.2 6.9 8.3 9.9 11.4 13.9 17.4 20.6 23.0 28.4
```

The contact sheet was read scene by scene, then the page was fixed and snapped again. The same 12
stills became the "Checks its own work" scene. `render` also prints the sync report: 85% of the
picture's accents land on a beat, a hit or a half-beat.

## 6. Render

```sh
trailerkit render examples/hero/index.html --out out/hero.mp4 --motion-blur 4
```

It takes 1,334 frames, each blended from 4 sub-frames. The soundtrack has three layers: the score,
the effects, and the voice, set 4 dB over the score with the score ducked under each line. The
whole mix lands at −14 LUFS, and subtitles are written next to the MP4.

The same page opens in HyperFrames:

```sh
trailerkit export examples/hero/index.html --hyperframes out/hero-hf
cd out/hero-hf && npx hyperframes render --workers 2 --output hero.mp4
```

HyperFrames renders the same frames, without motion blur. See [hyperframes.md](hyperframes.md).
