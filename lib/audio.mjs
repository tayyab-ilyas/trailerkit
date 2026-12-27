// Builds the ffmpeg inputs and filter graph that mix a video's soundtrack.
//
// Music modes:
//   generate  the page's own score (its `music` stem), used as authored
//   track     the user's audio file: level-matched, trimmed from `start`, faded in and out,
//             and ducked under the effects so clicks and whooshes stay audible
//   none      no music
// Effects (the page's `sfx` stem) play on top in every mode unless turned off.
// A voiceover (trailerkit voice) sits on top of everything: brought to a steady speech level with
// light compression, and the music ducks under it while it speaks and comes back up in the pauses.
// A mix with music is brought to -14 LUFS, the level YouTube, X and LinkedIn play at, with one
// fixed gain measured over the whole mix (two passes), so builds and drops keep their contrast.
// Effects alone are too sparse to normalize (it would boost them ~16 dB), so they keep
// their authored level with the same small lift the full mix gets, behind a limiter.

import { spawnSync } from 'node:child_process';

export const MUSIC_MODES = ['generate', 'track', 'none'];

// A commercial track is mastered far louder than a generated bed. Bring it to the level the
// generated score sits at (-16.5 LUFS in the example) so the balance against the effects is the
// one the page was designed with, whatever the source's mastering.
export const TRACK_LUFS = -17;
export const TARGET_LUFS = -14;
// pass 1 measures; pass 2 applies the gain and catches peaks
export const MEASURE = 'ebur128=framelog=quiet';
export const finalGain = (db) => `volume=${db.toFixed(2)}dB,alimiter=limit=0.84:level=false,aresample=48000`;
const SFX_ONLY = 'volume=2.5dB,alimiter=limit=0.84:level=false,aresample=48000';
// speech sits well above the music bed (about 10 dB under a line, as voiceovers are mixed); the
// duck takes the music down while a line is spoken and lets it back up in the pauses
const VOICE_LUFS = -13;
// A voiceover is mostly silence between its lines, which one-pass loudnorm can't level (it left the
// speech ~9 dB short). So the speech is measured (silence is gated out), brought to -20 LUFS, where
// the compressor works on its peaks without crushing it, measured again, and lifted to VOICE_LUFS
// with one exact gain in front of a limiter.
const VOICE_PRE = -20;
const VOICE_COMP = 'acompressor=threshold=0.125:ratio=2.5:attack=8:release=160:makeup=1';
const voicePre = (lufs) => `highpass=f=70,volume=${(VOICE_PRE - lufs).toFixed(2)}dB,${VOICE_COMP}`;

/** Integrated loudness (LUFS) of an audio file; silence is gated out, so for a voiceover it is the speech level. Null if it can't be read. */
export function measureLufs(ffmpeg, file) {
  const res = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-af', MEASURE, '-f', 'null', '-'], { encoding: 'utf8' });
  const I = Number((String(res.stderr).match(/Integrated loudness:\s*I:\s*(-?[\d.]+) LUFS/) || [])[1]);
  return Number.isFinite(I) && I > -70 ? I : null;
}

/** How to level a voiceover file: its speech level and the gain after compression that lands it on VOICE_LUFS. Null if it is silent. */
export function voiceLevel(ffmpeg, file) {
  const lufs = measureLufs(ffmpeg, file);
  if (lufs == null) return null;
  const res = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-af', `aresample=48000,aformat=channel_layouts=mono,${voicePre(lufs)},${MEASURE}`, '-f', 'null', '-'], { encoding: 'utf8' });
  const I = Number((String(res.stderr).match(/Integrated loudness:\s*I:\s*(-?[\d.]+) LUFS/) || [])[1]);
  return { lufs, makeup: Number.isFinite(I) && I > -70 ? VOICE_LUFS - I : VOICE_LUFS - VOICE_PRE };
}
// about 8 dB off the music under a line (measured on a dense trap track; more sounds like it cut out)
const DUCK = 'sidechaincompress=threshold=0.03:ratio=3:attack=25:release=450:knee=4:makeup=1';
// footage's own sound (an edit's media clips) sits a little under a voice, and the music gives way
// to it a little (a few dB, slower), so the beat goes on under a screen recording's clicks or speech
export const MEDIA_LUFS = -16;
const MEDIA_DUCK = 'sidechaincompress=threshold=0.05:ratio=2:attack=40:release=600:knee=4:makeup=1';
/** The gain (dB) that brings footage's sound to MEDIA_LUFS, from its measured level; 0 when silent. Kept within ±12 dB. */
export const mediaGain = (lufs) => (lufs == null ? 0 : Math.max(-12, Math.min(12, MEDIA_LUFS - lufs)));

/**
 * @param {object} o
 * @param {number} o.duration          video length in seconds
 * @param {number} o.firstInput        ffmpeg input index the audio inputs start at
 * @param {string|null} o.sfxWav       path to the effects stem, or null
 * @param {{mode:string, wav?:string|null, src?:string, start?:number, gain?:number}} o.music
 * @param {{wav:string, gain?:number}|null} [o.voice] the voiceover track (voice.wav), already in video time
 * @param {{wav:string, gainDb?:number}|null} [o.media] the footage's own sound (media clips), in video time
 * @param {string} [o.final]          last stage of a mix with music: MEASURE (pass 1) or finalGain(db) (pass 2)
 * @param {boolean} [o.keepFinal]     give effects alone that last stage too (an effects stem that plays beside a separate music track)
 * @returns {{ args: string[], filter: string|null, measurable: boolean }} extra input args and a filter graph ending in [aout]
 */
export function mixPlan({ duration, firstInput, sfxWav, music, voice = null, media = null, final = MEASURE, keepFinal = false }) {
  const D = duration.toFixed(3);
  const args = [];
  const chains = [];
  let idx = firstInput;
  let sfx = null;
  let mus = null;

  if (sfxWav) {
    args.push('-i', sfxWav);
    chains.push(`[${idx++}:a]aresample=48000,aformat=channel_layouts=stereo,apad,atrim=0:${D}[sfx]`);
    sfx = '[sfx]';
  }

  const gain = music.gain ?? 1;
  if (music.mode === 'generate' && music.wav) {
    args.push('-i', music.wav);
    chains.push(`[${idx++}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${gain},apad,atrim=0:${D}[mus]`);
    mus = '[mus]';
  } else if (music.mode === 'track') {
    const start = Math.max(0, music.start ?? 0);
    const fadeOut = Math.min(1.5, duration / 3);
    if (start) args.push('-ss', String(start));
    args.push('-i', music.src);
    chains.push(
      `[${idx++}:a]aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=${TRACK_LUFS}:TP=-2,aresample=48000,volume=${gain},` +
        `atrim=0:${D},afade=t=in:d=0.4,afade=t=out:st=${(duration - fadeOut).toFixed(3)}:d=${fadeOut.toFixed(3)},apad,atrim=0:${D}[mus]`,
    );
    mus = '[mus]';
    if (sfx) {
      // duck the track under the effects
      chains.push('[sfx]asplit=2[sfxmix][sfxkey]', '[mus][sfxkey]sidechaincompress=threshold=0.02:ratio=5:attack=5:release=280:makeup=1[musd]');
      sfx = '[sfxmix]';
      mus = '[musd]';
    }
  }

  let med = null;
  if (media?.wav) {
    args.push('-i', media.wav);
    chains.push(`[${idx++}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${(media.gainDb ?? 0).toFixed(2)}dB,apad,atrim=0:${D}[med]`);
    med = '[med]';
    if (mus) {
      chains.push('[med]asplit=2[medmix][medkey]', `${mus}[medkey]${MEDIA_DUCK}[musm]`);
      med = '[medmix]';
      mus = '[musm]';
    }
  }

  let vo = null;
  if (voice?.wav) {
    args.push('-i', voice.wav);
    // a steady speech level whatever the provider's loudness, low rumble off, peaks held in: from the
    // measured level (voice.level, voiceLevel()), or one-pass loudnorm when it wasn't measured
    const L = voice.level;
    const level = L ? `${voicePre(L.lufs)},volume=${L.makeup.toFixed(2)}dB,alimiter=limit=0.89:level=false` : `loudnorm=I=${VOICE_LUFS}:TP=-3:LRA=7,${VOICE_COMP}`;
    chains.push(
      `[${idx++}:a]aresample=48000,aformat=channel_layouts=mono,${level},aresample=48000,` +
        `volume=${voice.gain ?? 1},aformat=channel_layouts=stereo,apad,atrim=0:${D}[vo]`,
    );
    vo = '[vo]';
    if (mus) {
      chains.push('[vo]asplit=2[vomix][vokey]', `${mus}[vokey]${DUCK}[musv]`);
      vo = '[vomix]';
      mus = '[musv]';
    }
  }

  const parts = [sfx, mus, med, vo].filter(Boolean);
  if (!parts.length) return { args, filter: null };
  const joined = parts.length > 1 ? `${parts.join('')}amix=inputs=${parts.length}:normalize=0:duration=longest,` : parts[0];
  if (mus || vo || med || keepFinal) chains.push(`${joined}${final}[aout]`);
  else chains.push(`${sfx}${SFX_ONLY}[aout]`);

  return { args, filter: chains.join(';'), measurable: !!(mus || vo || med || keepFinal) };
}
