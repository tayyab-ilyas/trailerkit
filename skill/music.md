# Cutting the video to the user's own song

When the user brings their own track, the song is the edit. Don't build the video first and then
lay the song under it: a video timed to a generated score and played over a real song feels like
background music, however well the tempo matches. Build the page from the song's beat map instead,
so every cut, entrance and camera move sits on something the viewer hears.

First, tell the user once, plainly: they need the rights to use the song where they post the video
(a commercial song needs a sync licence; YouTube, X, Instagram and TikTok detect copyrighted music
and may mute, claim or remove the video), and the generated score or a reference track
(`--music-ref`) are free to use anywhere. Never alter, pitch-shift, distort or otherwise disguise a
song to get it past copyright detection, even if asked.

## 1. Read the song

```sh
{{CLI}} music song.mp3 --duration 45 --map trailerkit/beatmap.js
```

(MCP: `analyze_music` with `file`, `duration` and `map`.) Without `--start`, the window starts so
the song's first drop that fits lands two bars in, after a short intro for the hook. Pass `--start`
to choose another part of the song; it is snapped to the song's time, not yours. The summary lists:

- **drops**: the impact of each drop (the beat where the kick and crash land, not the loudness ramp
  before it). The first one is the title; the last one in the window is the end card.
- **sections**: quiet, mid and loud stretches, with edges on bar lines. Quiet means calm motion and
  space; loud means the most motion, the biggest type and the fastest cuts.
- **phrases**: every four bars, counted from the drop. Change scenes here, and only here: a scene
  change on a phrase line feels inevitable; one bar late feels wrong.
- **downbeats** (bar lines): camera moves and the big entrances inside a scene.
- **hits**: every kick (`low`), snare, clap and voice (`mid`) and hat or cymbal (`high`) with its
  strength 0-1. The strong ones are listed; the map has them all.

Plan the storyboard on it: one scene per phrase (8 s at 120 bpm), the hook in the intro, the title
on the first drop, the end card on the last. Fit the length to the song, not the other way round:
end on a bar line. Read the beats' rhythm too: claps on 2 and 4 are where type accents go; a
syncopated bass is not a kick to cut on.

If the summary starts with **WARNING no steady beat**, the track has no groove to cut to (speech, a
voice-over, free-time music): its beats are guesses. Tell the user, and either cut on the hits and
sections only (no camera hits on a grid) or ask for a track with a beat.

## 2. Build on the map

```html
<script src="beatmap.js"></script>
<script>
const MAP = window.TRAILERKIT_BEATMAP;
const reel = Trailerkit.create({
  style: 'studio', duration: MAP.downbeats.at(-1), score: false, sfx: false,
  music: { mode: 'track', src: '../song.mp3', start: MAP.start },   // relative to the page
});
const rx = reel.react(MAP);
const D = rx.downbeats;                       // D[0] = 0; D[2] is the first drop, two bars in
rx.kick({ min: 0.45, amount: 0.02 });         // the frame hits with each strong kick
</script>
```

`sfx: false`: the song carries the sound; effects over a real recording sound pasted on. The preview
plays the track from `start`, so open the page and watch it with the sound on.

Times come from the map, never from seconds you typed: `rx.drops[0]`, `rx.phrase(2)`, `D[7]`,
`rx.beats`, `rx.hits('mid', { from, to, min: 0.6 })`. The rules that make it feel cut to the song:

- **Start moves on the beat.** A camera move or an entrance that *starts* on a beat with a fast
  out-ease (`expo.out`) reads as hitting it. One that eases in and lands on the beat reads late.
- **Land transitions on the line.** `fx.stairs(null, { mid: rx.phrase(1) })` and `fx.dots(null,
  { mid: D[9] })` start early so the screen is covered exactly on the bar line; so do `fx.whip`,
  `fx.zoom` and `fx.slices`, whose cut falls at `mid`. A hard cut goes straight on it.
- **Black before a drop.** Half a beat of black (or a frozen frame) before the drop, then the
  title or end card on the drop with a flash and a burst: the drop lands on silence.
- **Accelerate into a phrase.** In the bar before a scene change, cut faster: every two beats,
  then every beat.
- **Let small things answer the hits.** `rx.pulse(target, { band })` scales an element with each
  hit, on top of its own animation; `prop: '--name'` drives a CSS variable instead (dot size,
  glow, brightness). Kick for weight, claps for type accents, hats for shimmer. Keep amounts small
  (2-4 % on type, up to 20 % on decoration); `energy` scales them with the section, so quiet
  stretches stay calm.
- **Put cascades on hits.** Chips, list items or terminal lines appear one per beat or one per
  clap (`rx.hits('mid', …)`), not on a fixed stagger.
- **Build into the last drop.** In the bars before it, let something fill on the hits (a progress
  bar stepping on each kick) and the camera push in slowly; it completes on the drop.
- **Show the music once.** A scene that draws the song itself (its level scrolling under a
  playhead, a step grid lighting with the real kicks and snares) makes the sync visible.

## 3. Check it

`window.trailerkit.syncReport()` in the preview's console counts the timeline's events that start
on a beat or a hit and lists the ones that don't; captions just after a cut and staggered letters
are fine, a camera move or a slam off the beat is not.

Render with `{{CLI}} render trailerkit/video.html` (add `--motion-blur 6` for the final `studio` or `hype` render; no `--sync`: the page is
already on the song's time). The render measures the finished video against the map: the share of
the picture's accents (cuts, slams, the frame's kicks) on a beat, a half-beat or a strong hit, and
the big ones that miss. A video cut this way scores 70 % or more, with its big accents on beats;
a page laid over a song scores about 30 %. A big accent off the music is fine when it is a
transition's sweep whose cover lands on a bar line; a cut or slam there is early or late, so fix
it. Then look at the frames around each drop and phrase line in the MP4 itself.
