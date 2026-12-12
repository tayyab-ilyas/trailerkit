// Synthetic audio fixtures for the reference-track analyser (lib/musicref.mjs), generated at test
// time with ffmpeg's aevalsrc so no audio is checked in. Every fixture is a pure function of its
// parameters (no noise sources), so the same call always writes the same bytes.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import ffmpegStatic from 'ffmpeg-static';

export const ffmpeg = process.env.FFMPEG_PATH ?? ffmpegStatic;
export const hasFfmpeg = !!ffmpeg && existsSync(ffmpeg); // missing after npm ci --ignore-scripts

const RATE = 44100;
const n = (x) => (Math.round(x * 1e6) / 1e6).toString(); // short, stable numbers in expressions
const midiHz = (m) => 440 * 2 ** ((m - 69) / 12);

/** Write `expr` (an aevalsrc expression of t) as a mono 16-bit WAV of `dur` seconds. */
function render(file, expr, dur) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi',
    '-i', `aevalsrc=exprs='${expr}':s=${RATE}:d=${n(dur)}`, '-ac', '1', '-c:a', 'pcm_s16le', file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg failed for ${file}: ${r.stderr || r.error}`);
  return file;
}

/* ---- building blocks: each returns an expression of t ---- */

// A kick on every beat (pitch-dropping sine, 50 ms decay) and a short click on top; the bar's first
// beat is accented so a downbeat is detectable. Beats fall at exactly k * 60 / bpm.
function kickExpr(bpm, { gain = 0.8, accent = true } = {}) {
  const P = n(60 / bpm), p = `mod(t,${P})`, bar = `mod(floor(t/${P}),4)`;
  const kick = `sin(2*PI*(55*${p}+2.4*(1-exp(-${p}*35))))*exp(-${p}*18)`;
  const click = `0.35*sin(2*PI*2600*${p})*exp(-${p}*220)`;
  const acc = accent ? `(0.7+0.3*eq(${bar},0))` : '1';
  return `${n(gain)}*${acc}*(${kick}+${click})`;
}

// One note: a few harmonics, so chroma has a little of what a real instrument gives.
const noteExpr = (m) => { const f = n(midiHz(m)); return `(sin(2*PI*${f}*t)+0.4*sin(4*PI*${f}*t)+0.15*sin(6*PI*${f}*t))`; };

// Chords held `len` s each and cycled: an attack and release per chord so changes do not click.
function chordsExpr(chords, { len = 2, gain = 0.12 } = {}) {
  const c = `mod(floor(t/${len}),${chords.length})`, q = `mod(t,${len})`;
  const env = `min(1,${q}*25)*min(1,(${len}-${q})*25)`;
  let body = '0';
  for (let i = chords.length - 1; i >= 0; i--) body = `if(eq(${c},${i}),${chords[i].map(noteExpr).join('+')},${body})`;
  return `${n(gain)}*${env}*(${body})`;
}

/* ---- keys: a cadence in each key, the bass doubling the root an octave or two down ---- */
// Triads as MIDI numbers (C4 = 60). Minor keys use the harmonic minor V, so the leading tone is there.
export const KEYS = {
  'C major':  { key: 'C',  mode: 'major', chords: [[36, 60, 64, 67], [41, 60, 65, 69], [43, 59, 62, 67], [36, 60, 64, 67]] },
  'A minor':  { key: 'A',  mode: 'minor', chords: [[45, 57, 60, 64], [38, 57, 62, 65], [40, 56, 59, 64], [45, 57, 60, 64]] },
  'F# minor': { key: 'F#', mode: 'minor', chords: [[42, 61, 66, 69], [47, 62, 66, 71], [49, 61, 65, 68], [42, 61, 66, 69]] },
  'Eb major': { key: 'Eb', mode: 'major', chords: [[39, 63, 67, 70], [44, 63, 68, 72], [46, 62, 65, 70], [39, 63, 67, 70]] },
};

// Pitch-class names that mean the same key, so 'D#' and 'Eb' both pass.
const PC = { C: 0, 'B#': 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, Fb: 4, F: 5, 'E#': 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, Cb: 11 };
export const pitchClass = (name) => PC[String(name).trim().replace('♯', '#').replace('♭', 'b')];

/* ---- fixtures ---- */

/** Kick-and-click track at `bpm`, `dur` s long. */
export const clickTrack = (dir, bpm, dur = 16) => render(join(dir, `click-${bpm}.wav`), kickExpr(bpm), dur);

/** A I-IV-V-I (or i-iv-V-i) cadence held 2 s per chord, cycled for `dur` s. */
export const chordTrack = (dir, name, dur = 16) =>
  render(join(dir, `chords-${name.replace('#', 's').replace(/\W+/g, '-')}.wav`), chordsExpr(KEYS[name].chords), dur);

/** 8 s of a quiet pad, then a loud section at 124 bpm (kick + louder pad): the drop is at 8.0 s. */
export function dropTrack(dir, { at = 8, dur = 16, bpm = 124 } = {}) {
  const pad = chordsExpr(KEYS['A minor'].chords, { gain: 1 });
  return render(join(dir, 'drop.wav'), `if(lt(t,${at}),0.012*${pad},${kickExpr(bpm, { gain: 0.6 })}+0.06*${pad})`, dur);
}

/** 30 s in two halves: a quiet pad with a soft click (low), then kick + full pad (high) from 15 s. */
export function twoSectionTrack(dir, { split = 15, dur = 30, bpm = 100 } = {}) {
  const pad = chordsExpr(KEYS['C major'].chords, { gain: 1 });
  return render(join(dir, 'two-section.wav'),
    `if(lt(t,${split}),0.015*${pad}+${kickExpr(bpm, { gain: 0.05 })},0.06*${pad}+${kickExpr(bpm, { gain: 0.6 })})`, dur);
}
