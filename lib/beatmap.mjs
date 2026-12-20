// Beat maps: what a page needs to move with the user's own track.
//
// analyzeMusic (musicref.mjs) finds a song's tempo, sections and drops well enough to shape a
// generated score. Cutting picture to a real recording needs more: beats placed on the actual
// hits (tens of milliseconds matter), the right downbeat (which beat is "one"), drops on the
// impact rather than on the loudness ramp before it, and the hits themselves, band by band, so
// motion can answer the kick, the snare and the hats. This module adds that on top of the analysis.
//
// Deterministic: the same file and window always give the same map.
import { resolve, dirname } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { analyzeMusic, decode, fft, SR, N, HOP, FPS, tf, ft, at } from './musicref.mjs';

const BANDS = { low: [30, 150], mid: [150, 4000], high: [5000, 11000] };
const MIN_GAP = { low: 0.18, mid: 0.12, high: 0.08 };
// Spectral flux peaks a little before a sound's attack lands in the analysis window's centre: on
// click tracks with exact beat times (tests/fixtures-gen) hits read 25, 19 and 14 ms early in the
// low, mid and high bands at every tempo. Hit times are corrected by that latency.
export const LATENCY = { low: 0.025, mid: 0.019, high: 0.014 };
const r3 = (v) => Math.round(v * 1000) / 1000;
const r2 = (v) => Math.round(v * 100) / 100;

/** Per-band onset hits ({t, v}, v 0-1) and energy envelopes (analysis frames) of a whole song. */
export function bandHits(file) {
  const x = decode(resolve(file));
  const frames = Math.max(0, Math.floor((x.length - N) / HOP) + 1), bins = N / 2 + 1, hz = SR / N;
  const idx = Object.fromEntries(Object.entries(BANDS).map(([k, [a, b]]) => [k, [Math.max(1, Math.ceil(a / hz)), Math.min(bins - 1, Math.floor(b / hz))]]));
  const flux = {}, energy = {};
  for (const k in BANDS) { flux[k] = new Float64Array(frames); energy[k] = new Float64Array(frames); }
  const win = new Float64Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const re = new Float64Array(N), im = new Float64Array(N);
  let prev = new Float64Array(bins);
  for (let f = 0; f < frames; f++) {
    const o = f * HOP; for (let i = 0; i < N; i++) { re[i] = x[o + i] * win[i]; im[i] = 0; }
    fft(re, im);
    const mag = new Float64Array(bins); for (let k = 0; k < bins; k++) mag[k] = Math.hypot(re[k], im[k]);
    for (const [b, [a, z]] of Object.entries(idx)) {
      let fl = 0, en = 0;
      for (let k = a; k <= z; k++) { const d = Math.log1p(10 * mag[k]) - Math.log1p(10 * prev[k]); if (d > 0) fl += d; en += mag[k] * mag[k]; }
      flux[b][f] = fl; energy[b][f] = Math.sqrt(en);
    }
    prev = mag;
  }
  const hits = {};
  for (const b in BANDS) {
    // a hit is a peak of the band's flux that stands above its local mean (0.35 s each side) and
    // reaches a fifth of the band's loud hits (its 98th percentile)
    const fl = flux[b], w = Math.round(FPS * 0.35), pre = new Float64Array(frames + 1);
    for (let i = 0; i < frames; i++) pre[i + 1] = pre[i] + fl[i];
    const ex = new Float64Array(frames);
    for (let i = 0; i < frames; i++) { const lo = Math.max(0, i - w), hi = Math.min(frames, i + w + 1); ex[i] = Math.max(0, fl[i] - 1.2 * (pre[hi] - pre[lo]) / (hi - lo)); }
    const top = [...ex].sort((a, c) => a - c)[Math.floor(frames * 0.98)] || 1;
    const list = [];
    for (let i = 1; i + 1 < frames; i++) {
      if (ex[i] < 0.2 * top || ex[i] < ex[i - 1] || ex[i] < ex[i + 1]) continue;
      // sub-frame peak position (parabola through the three samples)
      const a = ex[i - 1], c = ex[i + 1], den = a - 2 * ex[i] + c, d = den ? 0.5 * (a - c) / den : 0;
      const t = tf(i + Math.max(-0.5, Math.min(0.5, d))) + LATENCY[b], v = Math.min(1, ex[i] / top);
      const last = list.at(-1);
      if (last && t - last.t < MIN_GAP[b]) { if (v > last.v) list[list.length - 1] = { t, v }; continue; }
      list.push({ t, v });
    }
    hits[b] = list;
  }
  return { duration: x.length / SR, frames, hits, energy };
}

/**
 * Places the beat grid on the hits: fits tempo and phase together to the kick and snare hits
 * (so a long song doesn't drift), nudges each beat towards the hits around it (for played,
 * unquantised music), moves each drop onto its impact, and makes the drop's beat a downbeat.
 */
export function refineGrid(a, h) {
  const out = { bpm: a.bpm, beats: [...a.beats], downbeats: [...a.downbeats], drops: [...a.drops], shift: 0 };
  if (!(a.bpm > 0) || a.beats.length < 8) return out;
  const anchors = [...h.hits.low.map((x) => ({ t: x.t, w: x.v })), ...h.hits.mid.map((x) => ({ t: x.t, w: 0.5 * x.v }))];
  const SIG = 0.022, WIN = 0.07;
  const fit = (period, phase) => { let s = 0; for (const p of anchors) { const d = ((p.t - phase) % period + period) % period, e = Math.min(d, period - d); if (e < 0.08) s += p.w * Math.exp(-(e * e) / (2 * SIG * SIG)); } return s; };
  // the tracker's phase at a given period: the circular mean of its beats, so the search stays
  // near the beats it chose (a free search locks onto syncopated kicks and bass in 2-step, trap, funk)
  const phaseOf = (period, beats) => { let c = 0, sn = 0; for (const b of beats) { const ang = (2 * Math.PI * (b % period)) / period; c += Math.cos(ang); sn += Math.sin(ang); } return ((Math.atan2(sn, c) / (2 * Math.PI)) * period + period) % period; };
  const search = (centre) => {
    let best = { s: -1, period: 60 / a.bpm, phase: centre(60 / a.bpm) };
    for (let bpm = a.bpm - 0.4; bpm <= a.bpm + 0.4001; bpm += 0.01) {
      const period = 60 / bpm, c = centre(period);
      for (let ph = c - WIN; ph <= c + WIN; ph += 0.002) { const s = fit(period, ph); if (s > best.s) best = { s, period, phase: ph }; }
    }
    return best;
  };
  // the tracker's beats read ~20 ms early for the same reason (calibrated on the same click tracks)
  const tracked = a.beats.map((t) => t + 0.02);
  let best = search((P) => phaseOf(P, tracked));
  // half-beat check: kicks on nearly every off-beat and rarely on the beat mean the tracker took the
  // off-beats (four-on-the-floor heard on the wrong side); then search around the other side
  const cover = (P, ph) => {
    const strong = h.hits.low.filter((x) => x.v >= 0.3); if (!strong.length) return 0;
    let n = 0, hit = 0;
    for (let t = ((ph % P) + P) % P; t < h.duration; t += P) { n++; const lo = t - 0.035, hi = t + 0.035; if (strong.some((x) => x.t >= lo && x.t <= hi)) hit++; }
    return n ? hit / n : 0;
  };
  const on = cover(best.period, best.phase), off = cover(best.period, best.phase + best.period / 2);
  let flipped = false;
  if (off >= 0.6 && off > on + 0.25) { const half = best.period / 2; best = search((P) => (phaseOf(P, tracked) + half) % P); flipped = true; }
  const P = best.period, phase = ((best.phase % P) + P) % P;
  const grid = []; for (let t = phase; t < h.duration; t += P) grid.push(t);
  // per-beat nudge for played, unquantised music: the median offset of strong kicks within 25 ms
  // over the 8 beats around each beat (needs three of them, so one stray hit can't move a beat)
  const off2 = grid.map((t) => {
    let m = null; for (const x of h.hits.low) { if (x.v < 0.3) continue; const e = x.t - t; if (Math.abs(e) < 0.025 && (m == null || Math.abs(e) < Math.abs(m))) m = e; if (x.t > t + 0.03) break; }
    return m;
  });
  const beats = grid.map((t, i) => {
    const near = off2.slice(Math.max(0, i - 4), i + 5).filter((v) => v != null).sort((x, y) => x - y);
    return near.length >= 3 ? t + near[Math.floor(near.length / 2)] : t;
  });
  const nearestBeat = (t) => { let k = Math.round((t - phase) / P); k = Math.max(0, Math.min(beats.length - 1, k)); return k; };
  // drops: the beat with the biggest impact (kick, crash and snare together) from 0.3 s before the
  // loudness jump to 0.8 s after it. The first drop's beat is "one"; a later drop prefers a bar
  // line, since choruses start on "one" (and a fill's last kick can outscore the crash on its own)
  const at35 = (band, t) => h.hits[band].reduce((m, x) => (Math.abs(x.t - t) < 0.035 ? Math.max(m, x.v) : m), 0);
  const impact = (t) => at35('low', t) + 0.8 * at35('high', t) + 0.4 * at35('mid', t);
  const pick = (d, bonus) => {
    let bestK = null, bestS = -1;
    for (let k = nearestBeat(d - 0.3); k <= nearestBeat(d + 0.8); k++) {
      const t = beats[k]; if (t == null || t < d - 0.35 || t > d + 0.85) continue;
      const s = impact(t) + bonus(k); if (s > bestS) { bestS = s; bestK = k; }
    }
    return bestS > 0.5 ? bestK : nearestBeat(d);
  };
  let one;
  const dropK = [];
  a.drops.forEach((d, i) => {
    if (i === 0) { const k = pick(d, () => 0); dropK.push(k); one = k % 4; }
    else dropK.push(pick(d, (k) => (k % 4 === one ? 0.5 : 0)));
  });
  if (one == null) {
    // no drops: the beat phase whose hits carry the most crashes and kicks
    const score = [0, 0, 0, 0];
    for (const x of [...h.hits.high, ...h.hits.low]) score[nearestBeat(x.t) % 4] += x.v * x.v;
    one = score.indexOf(Math.max(...score));
  }
  const drops = [...new Set(dropK)].map((k) => beats[k]);
  const downbeats = beats.filter((_, i) => i % 4 === one);
  return {
    bpm: Math.round((60 / P) * 100) / 100, beats, downbeats, drops,
    shift: r3(beats[nearestBeat(a.beats[0])] - a.beats[0]), flipped,
  };
}

/** The whole-song analysis with a refined grid and the band hits: what --sync and beatMap work from. */
export function analyzeTrack(file) {
  const a = analyzeMusic(file), h = bandHits(file), g = refineGrid(a, h);
  return { ...a, ...g, bands: h };
}

/**
 * The beat map of the part of `file` a video uses, in video time (0 = `start` in the song).
 * Without `start`, the window puts the first drop that fits `lead` seconds in (default: two bars).
 * Returns { src, start, duration, fps, bpm, key, scale, beats, downbeats, phrases, drops,
 *   sections, hits: {low, mid, high: [{t, v}]}, env: {low, mid, high: [level per frame]} }.
 */
export function beatMap(file, { start, duration, fps = 30, lead, track } = {}) {
  const T = track ?? analyzeTrack(file);
  const bar = 240 / T.bpm;
  if (start == null) {
    const len = duration ?? 30, want = lead ?? 2 * bar;
    const d = T.drops.find((x) => x - want >= 0 && x - want + len <= T.duration);
    // on the song's own bar line before the drop, so the video's first frame is a downbeat
    const db = d != null ? T.downbeats.filter((x) => x <= d - want + bar / 4).at(-1) : null;
    start = db ?? (d != null ? d - want : (T.downbeats[0] ?? 0));
  }
  const len = Math.min(duration ?? T.duration - start, T.duration - start);
  // half a frame of slack at the start: a beat a millisecond before the first frame is on it
  const inWin = (t) => t >= start - 0.5 / fps && t < start + len - 1e-6;
  const rel = (t) => Math.max(0, r3(t - start));
  const downbeats = T.downbeats.filter(inWin).map(rel);
  const drops = T.drops.filter(inWin).map(rel);
  // phrases: every 4 bars, counted from the first drop in the window (or the first downbeat)
  const ref = drops[0] ?? downbeats[0] ?? 0, phrases = [];
  const refIdx = downbeats.findIndex((t) => Math.abs(t - ref) < 0.01);
  if (refIdx >= 0) downbeats.forEach((t, i) => { if ((((i - refIdx) % 4) + 4) % 4 === 0) phrases.push(t); });
  const sections = T.sections.filter((s) => s.end > start && s.at < start + len).map((s) => {
    // section edges sit on the nearest downbeat
    const snap = (t) => { const k = T.downbeats.reduce((b, x) => (Math.abs(x - t) < Math.abs(b - t) ? x : b), Infinity); return Math.abs(k - t) < bar / 2 ? k : t; };
    return { at: Math.max(0, rel(snap(s.at))), end: Math.min(r3(len), rel(snap(s.end))), level: s.level };
  });
  const hits = {}, env = {};
  for (const b in BANDS) {
    hits[b] = T.bands.hits[b].filter((x) => inWin(x.t)).map((x) => ({ t: rel(x.t), v: r2(x.v) }));
    // level per video frame: energy over the band's loud level (99th percentile), fast attack, slow release
    const en = T.bands.energy[b], peak = [...en].sort((x, y) => x - y)[Math.floor(en.length * 0.99)] || 1, out = [];
    let lv = 0;
    for (let f = 0; f < Math.round(len * fps); f++) {
      const v = Math.min(1, (at(en, Math.max(0, ft(start + f / fps))) || 0) / peak);
      lv = v > lv ? v : lv + (v - lv) * (8 / fps);
      out.push(r2(lv));
    }
    env[b] = out;
  }
  return {
    src: T.file, start: r3(start), duration: r3(len), fps, bpm: T.bpm, key: T.key, scale: T.scale,
    beats: T.beats.filter(inWin).map(rel), downbeats, phrases, drops, sections, hits, env,
  };
}

/** A short summary of a beat map, for choreographing a page on it. */
export function describeMap(m) {
  const f = (t) => t.toFixed(2);
  const lines = [
    `beat map: ${m.duration} s of ${m.src} from ${m.start} s, ${m.bpm} bpm (bar ${f(240 / m.bpm)} s), ${m.key} ${m.scale}`,
    `drops     ${m.drops.length ? m.drops.map(f).join(', ') : 'none'}`,
    `sections  ${m.sections.map((s) => `${s.level} ${f(s.at)}-${f(s.end)}`).join(' · ')}`,
    `phrases   ${m.phrases.map(f).join(', ')}   (4 bars each: change scenes here)`,
    `downbeats ${m.downbeats.map(f).join(', ')}`,
  ];
  for (const b of ['low', 'mid', 'high']) {
    const strong = m.hits[b].filter((x) => x.v >= 0.6);
    lines.push(`${b.padEnd(9)} ${m.hits[b].length} hits, ${strong.length} strong: ${strong.slice(0, 16).map((x) => f(x.t)).join(' ')}${strong.length > 16 ? ' …' : ''}`);
  }
  return lines.join('\n');
}

/** Writes a beat map: as a script that sets window.TRAILERKIT_BEATMAP (.js, loads from file://) or as JSON. */
export function writeBeatMap(path, m) {
  mkdirSync(dirname(resolve(path)), { recursive: true });
  const json = JSON.stringify(m);
  writeFileSync(path, /\.json$/i.test(path) ? json : `// trailerkit beat map: ${m.duration} s of ${m.src.split(/[\\/]/).pop()} from ${m.start} s (trailerkit music --map)\nwindow.TRAILERKIT_BEATMAP = ${json};\n`);
}
