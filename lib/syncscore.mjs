// How well a rendered video moves with its music: the picture's accents (frames where it changes
// sharply: cuts, slams, kicks of the frame) against the music's (beats and strong hits). A check
// for the agent, run on the MP4 itself, so it measures what the viewer sees.
import { spawnSync } from 'node:child_process';
import ffmpegStatic from 'ffmpeg-static';

const ffmpeg = process.env.FFMPEG_PATH ?? ffmpegStatic;

/** Mean absolute difference between consecutive frames (0-255), at the video's frame rate, from a 160x90 grey copy. */
export function motionCurve(video, fps = 30) {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', video, '-vf', `fps=${fps},scale=160:90,format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
  const px = 160 * 90, n = Math.floor(r.stdout.length / px), d = new Float64Array(n);
  for (let f = 1; f < n; f++) { let s = 0; const a = (f - 1) * px, b = f * px; for (let i = 0; i < px; i++) s += Math.abs(r.stdout[b + i] - r.stdout[a + i]); d[f] = s / px; }
  return d;
}

/**
 * Picture accents: frames whose change stands well above the frames around them (a local peak,
 * twice the median of the second around it, and above a floor).
 */
export function accents(d, fps = 30, { floor = 2.5 } = {}) {
  const out = [], w = Math.round(fps / 2);
  for (let f = 1; f + 1 < d.length; f++) {
    if (d[f] < floor || d[f] < d[f - 1] || d[f] < d[f + 1]) continue;
    const win = [...d.slice(Math.max(0, f - w), f + w + 1)].sort((a, b) => a - b), med = win[win.length >> 1];
    // a new accent rises from its own valley: a bump on the tail of a bigger one (a fade that a
    // zoom nudges on its way out) is that accent still settling, not a second one
    let j = f - 1; while (j > 0 && d[j - 1] < d[j]) j--;
    if (d[f] >= 2 * med + 0.5 && d[f] - d[j] >= 0.4 * d[f]) out.push({ t: f / fps, v: d[f] });
  }
  return out;
}

/**
 * Scores picture accents against a beat map: how many land within `tol` (a frame and a half) of a
 * beat, a strong hit or a half-beat, and when the others (and the big ones among them: cuts, slams,
 * wipes) happen. A transition that covers the screen on a bar line still shows its sweep off it.
 */
export function syncScore(video, map, { fps = 30, tol = 1.5 / 30 } = {}) {
  const d = motionCurve(video, fps), acc = accents(d, fps);
  const strong = ['low', 'mid', 'high'].flatMap((b) => map.hits[b].filter((h) => h.v >= 0.5).map((h) => h.t));
  // a frame shows the result of time t, so an accent at frame f is a change that happened in (f-1, f]
  const near = (arr, t) => arr.reduce((m, x) => Math.min(m, Math.abs(x - t)), Infinity);
  const halves = map.beats.slice(0, -1).map((t, i) => (t + map.beats[i + 1]) / 2);
  const rows = acc.map((a) => { const t = a.t - 0.5 / fps; return { t: +a.t.toFixed(3), v: +a.v.toFixed(1), beat: near(map.beats, t), hit: near(strong, t), half: near(halves, t) }; });
  const onBeat = rows.filter((r) => r.beat <= tol), onHit = rows.filter((r) => r.beat > tol && r.hit <= tol);
  const onHalf = rows.filter((r) => r.beat > tol && r.hit > tol && r.half <= tol), off = rows.filter((r) => r.beat > tol && r.hit > tol && r.half > tol);
  const big = rows.filter((r) => r.v >= 12);
  return {
    accents: rows.length, onBeat: onBeat.length, onHit: onHit.length, onHalfBeat: onHalf.length, off: off.length,
    share: rows.length ? +((rows.length - off.length) / rows.length).toFixed(2) : 0,
    bigAccents: big.length, bigOnBeat: big.filter((r) => r.beat <= tol).length, bigOff: big.filter((r) => off.includes(r)).map((r) => r.t),
    offAt: off.map((r) => r.t),
  };
}

/** One line on a sync score, for the CLI and the MCP render result. */
export function describeSync(s) {
  const pct = Math.round(s.share * 100);
  let line = `on the music: ${pct}% of the picture's accents land on a beat, a hit or a half-beat (${s.onBeat} on beats, ${s.onHit} on hits, ${s.onHalfBeat} on half-beats, ${s.off} off); ${s.bigOnBeat} of ${s.bigAccents} big ones (cuts, slams, wipes) on a beat.`;
  if (s.bigOff.length) line += ` Big ones off the music at ${s.bigOff.map((t) => t.toFixed(2) + ' s').join(', ')}: a transition's sweep is fine if its cover lands on the line; a cut or slam there is late or early.`;
  return line;
}
