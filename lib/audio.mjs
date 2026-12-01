// Builds the ffmpeg inputs and filter graph that mix a video's soundtrack.
//
// Music modes:
//   generate  the page's own score (its `music` stem), used as authored
//   track     the user's audio file: level-matched, trimmed from `start`, faded in and out,
//             and ducked under the effects so clicks and whooshes stay audible
//   none      no music
// Effects (the page's `sfx` stem) play on top in every mode unless turned off.
// A mix with music is brought to -14 LUFS, the level YouTube, X and LinkedIn play at, with one
// fixed gain measured over the whole mix (two passes), so builds and drops keep their contrast.
// Effects alone are too sparse to normalize (it would boost them ~16 dB), so they keep
// their authored level with the same small lift the full mix gets, behind a limiter.

export const MUSIC_MODES = ['generate', 'track', 'none'];

// A commercial track is mastered far louder than a generated bed. Bring it to the level the
// generated score sits at (-16.5 LUFS in the example) so the balance against the effects is the
// one the page was designed with, whatever the source's mastering.
const TRACK_LUFS = -17;
export const TARGET_LUFS = -14;
// pass 1 measures; pass 2 applies the gain and catches peaks
export const MEASURE = 'ebur128=framelog=quiet';
export const finalGain = (db) => `volume=${db.toFixed(2)}dB,alimiter=limit=0.84:level=false,aresample=48000`;
const SFX_ONLY = 'volume=2.5dB,alimiter=limit=0.84:level=false,aresample=48000';

/**
 * @param {object} o
 * @param {number} o.duration          video length in seconds
 * @param {number} o.firstInput        ffmpeg input index the audio inputs start at
 * @param {string|null} o.sfxWav       path to the effects stem, or null
 * @param {{mode:string, wav?:string|null, src?:string, start?:number, gain?:number}} o.music
 * @param {string} [o.final]          last stage of a mix with music: MEASURE (pass 1) or finalGain(db) (pass 2)
 * @returns {{ args: string[], filter: string|null, measurable: boolean }} extra input args and a filter graph ending in [aout]
 */
export function mixPlan({ duration, firstInput, sfxWav, music, final = MEASURE }) {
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

  if (sfx && mus) chains.push(`${sfx}${mus}amix=inputs=2:normalize=0:duration=longest,${final}[aout]`);
  else if (mus) chains.push(`${mus}${final}[aout]`);
  else if (sfx) chains.push(`${sfx}${SFX_ONLY}[aout]`);
  else return { args, filter: null };

  return { args, filter: chains.join(';'), measurable: !!mus };
}
