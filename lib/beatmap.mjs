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
const r3 = (v) => Math.round(v * 1000) / 1000;
const r2 = (v) => Math.round(v * 100) / 100;

// ---- onset timing in the time domain ----
// Spectral flux finds hits reliably but times them only to its 23 ms hop, and where in the
// analysis window it peaks depends on how sharp the attack is (a click reads 25 ms early, a soft
// swell on time). Each hit is re-timed on the band's own waveform: a 1 ms envelope of the band,
// and the moment its attack crosses halfway from the floor before it to the peak after it.

/** A 2nd-order (RBJ) low- or high-pass filter, run in place. */
function biquad(x, type, f0, q = Math.SQRT1_2) {
  const w = (2 * Math.PI * f0) / SR, c = Math.cos(w), al = Math.sin(w) / (2 * q);
  const b0 = type === 'lp' ? (1 - c) / 2 : (1 + c) / 2, b1 = type === 'lp' ? 1 - c : -(1 + c), a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i], y = (b0 * v + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y;
  }
  return x;
}

/** The band's amplitude envelope at 1 kHz: rectified, with a 1 ms attack and a 10 ms release. */
function envelope(x, [lo, hi]) {
  const y = Float32Array.from(x);
  if (lo > 40) { biquad(y, 'hp', lo); biquad(y, 'hp', lo); }
  if (hi < SR / 2 - 100) { biquad(y, 'lp', hi); biquad(y, 'lp', hi); }
  const step = SR / 1000, out = new Float32Array(Math.floor(y.length / step));
  const att = 1 - Math.exp(-1 / (0.001 * SR)), rel = 1 - Math.exp(-1 / (0.01 * SR));
  let e = 0;
  for (let i = 0, j = 0; j < out.length; j++) {
    let m = 0;
    for (const end = Math.round((j + 1) * step); i < end; i++) { const v = Math.abs(y[i]); e += (v > e ? att : rel) * (v - e); if (e > m) m = e; }
    out[j] = m;
  }
  return out;
}

/** The attack time near `t` (s): halfway up the steepest rise within 60 ms of it, or t if there is none. */
function attack(env, t) {
  const c = Math.round(t * 1000), a = Math.max(1, c - 60), z = Math.min(env.length - 1, c + 60);
  let best = -1, k = -1;
  for (let j = a; j <= z; j++) { const d = env[j] - env[j - 1]; if (d > best) { best = d; k = j; } }
  if (k < 0 || best <= 0) return t;
  let lo = k; while (lo > a && env[lo - 1] < env[lo]) lo--;            // the floor before the rise
  let hi = k; while (hi < Math.min(env.length - 1, k + 40) && env[hi + 1] >= env[hi]) hi++; // its peak
  const half = env[lo] + 0.5 * (env[hi] - env[lo]);
  let j = lo; while (j < hi && env[j] < half) j++;
  const f = env[j] - env[j - 1] > 0 ? (half - env[j - 1]) / (env[j] - env[j - 1]) : 1;
  return (j - 1 + f) / 1000;
}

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
      const t = tf(i + Math.max(-0.5, Math.min(0.5, d))), v = Math.min(1, ex[i] / top);
      const last = list.at(-1);
      if (last && t - last.t < MIN_GAP[b]) { if (v > last.v) list[list.length - 1] = { t, v }; continue; }
      list.push({ t, v });
    }
    const env = envelope(x, BANDS[b]);
    hits[b] = list.map((h) => ({ t: attack(env, h.t), v: h.v }));
  }
  return { duration: x.length / SR, frames, hits, energy };
}

/**
 * Places the beat grid on the hits: fits tempo and phase together to the kick and snare hits
 * (so a long song doesn't drift), nudges each beat towards the hits around it (for played,
 * unquantised music), moves each drop onto its impact, and makes the drop's beat a downbeat.
 */
/**
 * How much better than chance the grid explains a track's drums: the share of the strong kick- and
 * snare-band hits (by strength) within 35 ms of a beat or half-beat, against the share that random
 * hits would get at this tempo (70 ms of every half-beat), scaled so 0 is chance and 1 is every hit.
 * Music with a groove, even swung or syncopated, scores 0.15 or more (generated tracks 0.18-1, real
 * songs 0.6-0.9); speech and voice-overs about 0.05, since their "hits" are syllables.
 */
export function gridFit(beats, hits) {
  const pts = [...hits.low, ...hits.mid].filter((x) => x.v >= 0.3);
  if (!pts.length || beats.length < 2) return 0;
  const g = []; for (let i = 0; i + 1 < beats.length; i++) g.push(beats[i], (beats[i] + beats[i + 1]) / 2);
  g.push(beats.at(-1));
  let w = 0, on = 0;
  for (const p of pts) {
    let lo = 0, hi = g.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (g[m] < p.t) lo = m; else hi = m; }
    w += p.v; if (Math.min(Math.abs(g[lo] - p.t), Math.abs(g[hi] - p.t)) < 0.035) on += p.v;
  }
  const P = (beats.at(-1) - beats[0]) / (beats.length - 1), chance = Math.min(0.99, 0.14 / P);
  return r2(Math.max(0, (on / w - chance) / (1 - chance)));
}

/** Whether a track has a beat steady enough to cut to: its grid explains the drums well past chance, and the tempo is clear. */
export const steadyBeat = (t) => t.fit >= 0.12 && (t.confidence?.bpm ?? 1) >= 0.15;

/**
 * The tempo tracker can lock onto a related tempo: 2/3 of a 156 bpm trap beat whose hats run in
 * dotted eighths, or 2/3 of a 124 bpm one. Each related tempo (3/2, 2/3, 4/3 or 3/4 of the
 * reading) is scored on how far past chance its beats carry the kicks, and the
 * best one replaces the reading only when it explains them clearly better. Returns null to keep it.
 */
export function tempoCheck(a, h) {
  // the kicks on the beats themselves: hats, hat rolls (often triplets, and loud enough to reach
  // the mid band) and swung notes fill in between at any tempo
  const pts = h.hits.low.filter((x) => x.v >= 0.3);
  const W = pts.reduce((s, p) => s + p.v, 0);
  if (!(a.bpm > 0) || pts.length < 24 || !W) return null;
  const score = (P, ph) => {
    let on = 0;
    for (const p of pts) { const d = (((p.t - ph) % P) + P) % P; if (Math.min(d, P - d) < 0.035) on += p.v; }
    const ch = Math.min(0.99, 0.07 / P); return (on / W - ch) / (1 - ch);
  };
  const near = (bpm0) => {
    let top = { s: -Infinity };
    for (let bpm = bpm0 * 0.985; bpm <= bpm0 * 1.015; bpm += 0.05) {
      const P = 60 / bpm; for (let ph = 0; ph < P; ph += 0.004) { const v = score(P, ph); if (v > top.s) top = { s: v, bpm, ph }; }
    }
    return top;
  };
  const base = near(a.bpm);
  let best = { ...base, r: 1 };
  // not 2 or 1/2: double and half time are both fair readings of a beat; 3:2 and 4:3 are not
  for (const r of [3 / 2, 2 / 3, 4 / 3, 3 / 4]) {
    const bpm = a.bpm * r; if (bpm < 60 || bpm > 200) continue;
    const c = near(bpm); if (c.s > best.s) best = { ...c, r };
  }
  if (best.r === 1 || !(best.s > 1.3 * base.s + 0.05)) return null;
  const P = 60 / best.bpm, beats = []; for (let t = best.ph; t < h.duration; t += P) beats.push(t);
  // and the whole groove must agree: kicks and snares on the new beats and half-beats, well past
  // how the reading explains them (a 3:2 slip leaves the old grid explaining almost nothing)
  const before = gridFit(a.beats, h.hits), after = gridFit(beats, h.hits);
  if (!(after > 1.5 * before + 0.1)) return null;
  return { bpm: Math.round(best.bpm * 100) / 100, beats, ratio: best.r, fit: +best.s.toFixed(2), was: +base.s.toFixed(2) };
}

export function refineGrid(a, h) {
  { const tc = tempoCheck(a, h); if (tc) a = { ...a, bpm: tc.bpm, beats: tc.beats, tempoFrom: a.bpm }; }
  const out = { bpm: a.bpm, beats: [...a.beats], downbeats: [...a.downbeats], drops: [...a.drops], shift: 0, fit: 0 };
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
  // the tracker's beats come from spectral flux and read ~20 ms early (hits are re-timed; its beats are not)
  const tracked = a.beats.map((t) => t + 0.02);
  let best = search((P) => phaseOf(P, tracked));
  // Which side of the beat, and which beat is "one": slide a bar template over the hits folded on
  // the bar (kick on 1, less on 3, snare or clap on 2 and 4; hats say nothing about the side).
  // Backbeat, four-on-the-floor, 2-step and boom-bap all fit it (2-step's off-beat kicks and bass
  // score nothing); on its best bar phase the beats fall on the actual beats. A tracker that locked onto the off-beats (hats, an eighth-note bass) or a swung
  // kick is overruled only when the template clearly prefers another phase.
  const template = (P) => {
    const G = 0.025, g = (d) => Math.exp(-(d * d) / (2 * G * G));
    const pts = [];
    for (const [band, w] of [['low', [1, 0, 0.6, 0]], ['mid', [0, 1, 0, 1]]])
      for (const x of h.hits[band]) if (x.v >= 0.25) pts.push({ t: x.t, v: x.v, w });
    const score = (psi) => {
      let s = 0;
      for (const p of pts) {
        const d = (((p.t - psi) % (4 * P)) + 4 * P) % (4 * P), k = Math.round(d / P) % 4, e = d - Math.round(d / P) * P;
        if (Math.abs(e) < 3 * G) s += p.v * p.w[k] * g(e);
      }
      return s;
    };
    let top = { s: -Infinity, psi: 0 };
    for (let psi = 0; psi < 4 * P; psi += 0.004) { const v = score(psi); if (v > top.s) top = { s: v, psi }; }
    for (let psi = top.psi - 0.004; psi <= top.psi + 0.004; psi += 0.0005) { const v = score(psi); if (v > top.s) top = { s: v, psi }; }
    return { ...top, score };
  };
  const T = template(best.period), Pb = best.period;
  const near = (x, y) => { const d = (((x - y) % Pb) + Pb) % Pb; return Math.min(d, Pb - d); };
  // the template's best bar phase among the tracker's own beat phase (any of the 4 beats being "one")
  let trackS = -Infinity;
  for (let k = 0; k < 4; k++) for (let dd = -WIN; dd <= WIN; dd += 0.002) trackS = Math.max(trackS, T.score(best.phase + k * Pb + dd));
  let flipped = false;
  if (near(T.psi, best.phase) > WIN && T.s > 0 && T.s > 1.3 * trackS) {
    const target = ((T.psi % Pb) + Pb) % Pb;
    best = search(() => target);
    flipped = true;
  }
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
    // no drops: the template's rotation on the final grid, if one is clearly the bar's "one"
    const rot = [0, 1, 2, 3].map((k) => T.score(phase + k * P)), order = [...rot].sort((x, y) => y - x);
    if (order[0] > 0 && order[0] > 1.15 * order[1]) one = rot.indexOf(order[0]);
  }
  if (one == null) {
    // no drops and no clear bar (a kick on every beat ties 1 with 3): the beat phase whose hits
    // carry the most crashes and kicks
    const score = [0, 0, 0, 0];
    for (const x of [...h.hits.high, ...h.hits.low]) score[nearestBeat(x.t) % 4] += x.v * x.v;
    one = score.indexOf(Math.max(...score));
  }
  const drops = [...new Set(dropK)].map((k) => beats[k]);
  const downbeats = beats.filter((_, i) => i % 4 === one);
  return {
    bpm: Math.round((60 / P) * 100) / 100, beats, downbeats, drops,
    shift: r3(beats[nearestBeat(a.beats[0])] - a.beats[0]), flipped, fit: gridFit(beats, h.hits),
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
    steady: steadyBeat(T), fit: T.fit, confidence: T.confidence?.bpm ?? null,
    beats: T.beats.filter(inWin).map(rel), downbeats, phrases, drops, sections, hits, env,
  };
}

/** A short summary of a beat map, for choreographing a page on it. */
export function describeMap(m) {
  const f = (t) => t.toFixed(2);
  const lines = [
    `beat map: ${m.duration} s of ${m.src} from ${m.start} s, ${m.bpm} bpm (bar ${f(240 / m.bpm)} s), ${m.key} ${m.scale}`,
    ...(m.steady === false ? [`WARNING   no steady beat: its hits barely line up with any beat grid (fit ${m.fit}, where music scores 0.15 and up; tempo confidence ${m.confidence}). This sounds like speech, a voice-over or free-time music: the beats below are guesses, so cut on the hits and sections instead, or pick a track with a groove.`] : []),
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
