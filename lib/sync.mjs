// Fits a video page to the user's own track: render --music song.mp3 --sync.
//
// A page is built on its score's beat grid (score.bpm, and score.drop for the big moment). To make
// it sit on a real song, the renderer plays the page a little faster or slower so its beats land on
// the song's beats, and picks the part of the song so the page's drop lands on one of the song's
// drops. Nothing is cut or reordered: every frame of the page is used, only the clock changes.

const RATE_MIN = 0.8, RATE_MAX = 1.25;
const r3 = (v) => Math.round(v * 1000) / 1000;

/** The page's big moment: score.drop, else the first build → drive change, else none. */
export function pageDrop(score) {
  if (!score) return null;
  if (Number.isFinite(score.drop)) return score.drop;
  const s = score.sections ?? [];
  for (let i = 1; i < s.length; i++) if (s[i].mood === 'drive' && s[i - 1].mood === 'build') return s[i].at;
  return null;
}

/**
 * @param {{ bpm:number, drop?:number|null, duration:number }} page  the page's tempo, drop and length (page seconds)
 * @param {{ bpm:number, beats:number[], downbeats:number[], drops:number[], duration:number, confidence?:{bpm:number} }} song  analyzeMusic() of the whole track
 * @param {{ start?:number }} [opts]  start: where in the song to begin (snapped to the nearest downbeat)
 * @returns {{ rate:number, duration:number, start:number, songBpm:number, dropAt:number|null, songDrop:number|null, notes:string[] }}
 *   rate: page seconds per video second; duration: the video's length; start: where the song starts.
 */
export function planSync(page, song, { start } = {}) {
  const notes = [];
  // the song's beat octave nearest the page's tempo (a 70 bpm half-time read of a 140 bpm song is the same grid)
  let songBpm = song.bpm || 0, rate = 1;
  if (songBpm > 0 && page.bpm > 0) {
    const cand = [songBpm / 2, songBpm, songBpm * 2].reduce((a, b) => (Math.abs(Math.log(b / page.bpm)) < Math.abs(Math.log(a / page.bpm)) ? b : a));
    const r = cand / page.bpm;
    if (r >= RATE_MIN && r <= RATE_MAX) { rate = r; songBpm = cand; }
    else notes.push(`the song (${r3(song.bpm)} bpm) is too far from the page's ${page.bpm} bpm to match beats, so only the drop is lined up`);
  } else notes.push('no clear beat in the song, so only the drop is lined up');
  if (song.confidence && song.confidence.bpm < 0.15) notes.push(`the song's tempo reading is unsure (confidence ${song.confidence.bpm}); check that the cuts feel on the beat`);

  const duration = page.duration / rate;
  const room = (s) => s >= 0 && s + duration <= song.duration + 0.05;
  const nearestDownbeat = (t) => (song.downbeats?.length ? song.downbeats.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a)) : t);
  const dropAt = page.drop != null ? page.drop / rate : null;

  let s = null, songDrop = null;
  if (start != null) {
    s = Math.max(0, nearestDownbeat(start));
    if (dropAt != null) { const d = (song.drops ?? []).find((x) => Math.abs(x - (s + dropAt)) < 0.6); if (d != null) { songDrop = d; s = d - dropAt; } }
  } else if (dropAt != null) {
    // the first song drop the page's drop can land on with the whole video inside the song
    songDrop = (song.drops ?? []).find((d) => room(d - dropAt)) ?? null;
    if (songDrop != null) s = songDrop - dropAt;
    else notes.push(song.drops?.length ? 'none of the song\'s drops leave room for the whole video, so it starts on a downbeat instead' : 'the song has no clear drop, so the video starts on a downbeat');
  }
  if (s == null) {
    // no drop to align: start on the downbeat before the song's first drop's build, or the first downbeat
    const first = (song.drops ?? [])[0];
    const want = first != null && dropAt != null ? first - dropAt : (song.downbeats ?? [])[0] ?? 0;
    s = Math.max(0, nearestDownbeat(want));
    while (!room(s) && s > 0) s = Math.max(0, s - 240 / (songBpm || 120));
  }
  if (s + duration > song.duration + 0.05) notes.push(`the song ends ${r3(s + duration - song.duration)} s before the video; the last part plays without music`);
  return { rate: r3(rate) === 1 ? 1 : rate, duration, start: r3(Math.max(0, s)), songBpm: r3(songBpm), dropAt: dropAt == null ? null : r3(dropAt), songDrop, notes };
}

export const RIGHTS_NOTICE = 'You are using your own music. You need the rights to use it where you post the video '
  + '(for a commercial song, a sync licence). YouTube, X, Instagram, TikTok and others detect copyrighted music and may mute, claim or remove the video.';
