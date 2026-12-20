// Reference tracks: analyse a song the user likes and shape the generated score after it.
//
// Only the song's structure is taken: tempo and beat grid, key and scale, how loud each bar is,
// where the sections change and where it drops. No audio from the song reaches the video and
// no melody is transcribed; the score is still trailerkit's own, played by its own genres.
//
// Everything is deterministic: the same file and options always give the same result.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import ffmpegStatic from 'ffmpeg-static';

const SR = 22050, N = 2048, HOP = 512, FPS = SR / HOP; // ~43 analysis frames a second
// a frame stands for the middle of its window
const tf = (f) => (f * HOP + N / 2) / SR, ft = (t) => (t * SR - N / 2) / HOP;
const MAX_SECONDS = 600;
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
// Krumhansl-Kessler key profiles
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const ffmpegPath = () => {
  const p = process.env.FFMPEG_PATH ?? ffmpegStatic;
  if (!p || !existsSync(p)) throw new Error('ffmpeg not found. Reinstall dependencies or set FFMPEG_PATH.');
  return p;
};

/** Decodes `file` to mono float samples at SR. */
function decode(file, start = 0, duration) {
  const args = ['-v', 'error'];
  if (start > 0) args.push('-ss', String(start));
  args.push('-i', file, '-t', String(Math.min(duration ?? MAX_SECONDS, MAX_SECONDS)), '-vn', '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-');
  const r = spawnSync(ffmpegPath(), args, { maxBuffer: SR * 4 * MAX_SECONDS + 1e6 });
  if (r.status !== 0) {
    // a video with no sound track leaves ffmpeg nothing to write, and it says only "Invalid argument"
    const probe = spawnSync(ffmpegPath(), ['-hide_banner', '-i', file], { encoding: 'utf8' });
    if (/Stream #/.test(probe.stderr) && !/Stream #[^\n]*Audio:/.test(probe.stderr)) throw new Error(`${file} has no audio track`);
    throw new Error(`Can't read ${file}: ${String(r.stderr).trim().split('\n').pop() || 'ffmpeg failed'}`);
  }
  const buf = r.stdout;
  const out = new Float32Array(buf.length >> 2);
  for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4);
  return out;
}

/** In-place radix-2 FFT of (re, im), length a power of two. */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/** Per-frame features: onset strength, low-band onset, RMS and a whole-track chroma. */
function features(x) {
  const frames = Math.max(0, Math.floor((x.length - N) / HOP) + 1);
  const win = new Float64Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const bins = N / 2 + 1, hz = SR / N;
  const pc = new Int8Array(bins).fill(-1);
  for (let k = 1; k < bins; k++) { const f = k * hz; if (f >= 180 && f <= 2000) pc[k] = ((Math.round(12 * Math.log2(f / 440) + 69) % 12) + 12) % 12; }
  const lowTop = Math.ceil(150 / hz);
  const onset = new Float64Array(frames), lowOnset = new Float64Array(frames), rms = new Float64Array(frames);
  const chroma = new Float64Array(12);
  let prev = new Float64Array(bins), prevLow = 0, centroid = 0, lowShare = 0, weight = 0;
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let f = 0; f < frames; f++) {
    const o = f * HOP; let e = 0;
    for (let i = 0; i < N; i++) { const s = x[o + i]; e += s * s; re[i] = s * win[i]; im[i] = 0; }
    rms[f] = Math.sqrt(e / N);
    fft(re, im);
    const mag = new Float64Array(bins);
    let flux = 0, low = 0, tot = 0, cen = 0;
    for (let k = 0; k < bins; k++) {
      const m = Math.hypot(re[k], im[k]); mag[k] = m;
      const lm = Math.log1p(10 * m), d = lm - Math.log1p(10 * prev[k]);
      if (d > 0) flux += d;
      if (k <= lowTop) low += lm;
      tot += m; cen += m * k * hz;
      if (pc[k] >= 0) chroma[pc[k]] += m * m;
    }
    onset[f] = flux; lowOnset[f] = Math.max(0, low - prevLow); prevLow = low; prev = mag;
    if (tot > 0) { centroid += (cen / tot) * rms[f]; weight += rms[f]; let lo = 0; for (let k = 0; k <= lowTop; k++) lo += mag[k]; lowShare += (lo / tot) * rms[f]; }
  }
  // remove the local mean so steady noise doesn't read as onsets
  const norm = (a) => {
    const out = new Float64Array(a.length), w = Math.round(FPS / 2);
    let sum = 0; const pre = new Float64Array(a.length + 1); for (let i = 0; i < a.length; i++) pre[i + 1] = (sum += a[i]);
    for (let i = 0; i < a.length; i++) { const lo = Math.max(0, i - w), hi = Math.min(a.length, i + w + 1); out[i] = Math.max(0, a[i] - (pre[hi] - pre[lo]) / (hi - lo)); }
    return out;
  };
  // bass chroma from a long window (1.35 Hz bins): roots and the tonic live down here, and the short
  // window's bins are too wide below 180 Hz to tell neighbouring notes apart
  const LN = 16384, bass = new Float64Array(12), lre = new Float64Array(LN), lim = new Float64Array(LN), lhz = SR / LN;
  for (let o = 0; o + LN <= x.length; o += LN / 4) {
    for (let i = 0; i < LN; i++) { lre[i] = x[o + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / LN)); lim[i] = 0; }
    fft(lre, lim);
    for (let k = Math.ceil(40 / lhz); k * lhz < 180; k++) bass[((Math.round(12 * Math.log2((k * lhz) / 440) + 69) % 12) + 12) % 12] += lre[k] * lre[k] + lim[k] * lim[k];
  }
  const sum = (a) => a.reduce((x, y) => x + y, 0) || 1, cs = sum(chroma), bs = sum(bass);
  const upper = chroma.map((v) => v / cs);
  for (let i = 0; i < 12; i++) chroma[i] = upper[i] + bass[i] / bs;
  return { frames, onset: norm(onset), lowOnset: norm(lowOnset), rms, chroma, upper, centroid: weight ? centroid / weight : 0, lowShare: weight ? lowShare / weight : 0 };
}

const at = (a, i) => { const j = Math.floor(i), f = i - j; return j + 1 < a.length ? a[j] * (1 - f) + a[j + 1] * f : (a[j] ?? 0); };

/** Tempo from the onset envelope's autocorrelation, 60-180 bpm, with a mild prior near 110. */
function tempo(on) {
  const n = on.length; if (n < FPS * 4) return { bpm: 0, confidence: 0 };
  const acf = (lag) => { let s = 0; const L = Math.floor(lag), f = lag - L; for (let i = 0; i + L + 1 < n; i++) s += on[i] * (on[i + L] * (1 - f) + on[i + L + 1] * f); return s / (n - lag); };
  let zero = 0; for (let i = 0; i < n; i++) zero += on[i] * on[i]; zero /= n;
  let best = 0, bestBpm = 0;
  const cand = [];
  for (let bpm = 60; bpm <= 180; bpm += 0.5) {
    const lag = (60 * FPS) / bpm;
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 110) / 0.9, 2));
    const s = (acf(lag) + 0.5 * acf(2 * lag)) * (0.5 + 0.5 * prior);
    cand.push([bpm, s]);
    if (s > best) { best = s; bestBpm = bpm; }
  }
  // refine to 0.05 bpm around the winner with a comb over the whole track
  let fine = bestBpm, fineScore = -1;
  for (let bpm = bestBpm - 0.75; bpm <= bestBpm + 0.75; bpm += 0.05) {
    const s = acf((60 * FPS) / bpm) + 0.5 * acf((120 * FPS) / bpm);
    if (s > fineScore) { fineScore = s; fine = bpm; }
  }
  const mean = cand.reduce((a, c) => a + c[1], 0) / cand.length;
  return { bpm: Math.round(fine * 10) / 10, confidence: zero > 0 ? Math.min(1, Math.max(0, (best - mean) / (best + 1e-9))) : 0 };
}

/** Beat times for a constant tempo: the tempo (near `bpm`) and phase whose comb catches the most onset. */
function beatGrid(on, low, bpm0, frames) {
  if (!(bpm0 > 0)) return { bpm: 0, beats: [], downbeats: [] };
  let bestPh = 0, best = -1, bpm = bpm0;
  // search ±1.2% (an octave candidate doubles the tempo estimate's error), coarse then fine
  const span = Math.max(0.6, bpm0 * 0.012);
  const comb = (b) => { const p = (60 * FPS) / b; let bs = -1, bp = 0; for (let ph = 0; ph < p; ph += 0.5) { let s = 0; for (let t = ph; t < frames; t += p) s += at(on, t); if (s > bs) { bs = s; bp = ph; } } return bs; };
  let center = bpm0, cs = -1;
  for (let b = bpm0 - span; b <= bpm0 + span + 1e-9; b += 0.1) { const v = comb(b); if (v > cs) { cs = v; center = b; } }
  for (let b = center - 0.1; b <= center + 0.1001; b += 0.02) {
    const p = (60 * FPS) / b;
    for (let ph = 0; ph < p; ph += 0.25) { let s = 0; for (let t = ph; t < frames; t += p) s += at(on, t); if (s > best) { best = s; bestPh = ph; bpm = b; } }
  }
  const P = (60 * FPS) / bpm;
  const beats = []; for (let t = bestPh; t < frames; t += P) beats.push(t);
  // bars of four: the offset whose beats carry the most low-end attack is the downbeat
  let bestOff = 0, bo = -1;
  for (let off = 0; off < 4; off++) { let s = 0; for (let i = off; i < beats.length; i += 4) s += at(low, beats[i]) + 0.25 * at(on, beats[i]); if (s > bo) { bo = s; bestOff = off; } }
  const downbeats = beats.filter((_, i) => i % 4 === bestOff);
  const sec = (f) => Math.round(tf(f) * 1000) / 1000;
  return { bpm: Math.round(bpm * 10) / 10, beats: beats.map(sec), downbeats: downbeats.map(sec) };
}

/** The tonic from the full chroma (bass included); major or minor from the upper chroma, where the thirds are. */
function key(chroma, upper = chroma) {
  const corr = (prof, root, chroma) => {
    const a = [...Array(12)].map((_, i) => chroma[(i + root) % 12]);
    const ma = a.reduce((s, v) => s + v, 0) / 12, mp = prof.reduce((s, v) => s + v, 0) / 12;
    let num = 0, da = 0, dp = 0; for (let i = 0; i < 12; i++) { num += (a[i] - ma) * (prof[i] - mp); da += (a[i] - ma) ** 2; dp += (prof[i] - mp) ** 2; }
    return da && dp ? num / Math.sqrt(da * dp) : 0;
  };
  const all = [];
  for (let r = 0; r < 12; r++) { all.push({ r, key: NAMES[r], scale: 'major', c: corr(MAJOR, r, chroma) }, { r, key: NAMES[r], scale: 'minor', c: corr(MINOR, r, chroma) }); }
  all.sort((a, b) => b.c - a.c);
  const r = all[0].r, scale = corr(MINOR, r, upper) > corr(MAJOR, r, upper) ? 'minor' : 'major';
  return { key: all[0].key, scale, confidence: Math.max(0, Math.min(1, (all[0].c - all[1].c) * 5)) };
}

/**
 * Analyses an audio file (anything ffmpeg reads). `start` and `duration` pick a part of it.
 * Returns { file, start, duration, bpm, beats, downbeats, key, scale, confidence: { bpm, pulse, key },
 * energy: [{ t, level }] per bar (0-1), sections: [{ at, end, level }], drops: [s], tone: { bright, lows } }.
 * Times are seconds from `start`.
 */
export function analyzeMusic(file, { start = 0, duration } = {}) {
  const path = resolve(file);
  if (!existsSync(path)) throw new Error(`No such file: ${path}`);
  const x = decode(path, start, duration);
  const len = x.length / SR;
  if (len < 4) throw new Error(`${file} is too short to analyse (${len.toFixed(1)} s; needs 4 s or more)`);
  const F = features(x);
  const T = tempo(F.onset);
  // the beat's octave is ambiguous (a bar accent favours half, offbeat hats favour double): try half, the
  // tempo and double, and keep the grid whose beats hit hardest on average, weighted towards ~105 bpm
  const hits = (g) => g.beats.map((b) => { const f = Math.round(ft(b)); let m = 0; for (let k = f - 1; k <= f + 1; k++) m = Math.max(m, F.onset[k] ?? 0); return m; });
  let grid = { bpm: 0, beats: [], downbeats: [] }, bestOct = -1;
  if (T.bpm) for (const c of [T.bpm / 2, T.bpm, T.bpm * 2]) {
    if (c < 59.4 || c > 181) continue;
    const g = beatGrid(F.onset, F.lowOnset, c, F.frames), h = hits(g);
    const sc = (h.reduce((x, y) => x + y, 0) / (h.length || 1)) * Math.exp(-0.5 * Math.pow(Math.log2(c / 105) / 0.5, 2));
    if (sc > bestOct) { bestOct = sc; grid = g; }
  }
  if (grid.bpm) T.bpm = grid.bpm;
  // pulse: the share of beats that carry an attack. Chord changes every few beats give a tempo but not a pulse.
  let pulse = 0;
  if (grid.beats.length >= 4) {
    const vals = hits(grid), top = [...vals].sort((x, y) => x - y)[Math.floor(vals.length * 0.9)] || 0;
    pulse = top > 0 ? vals.filter((v) => v >= 0.3 * top).length / vals.length : 0;
    T.confidence *= pulse;
  }
  const K = key(F.chroma, F.upper);

  // loudness per bar (or per 2 s without a beat), on a 0-1 scale between the track's quiet and loud ends
  let edges = grid.downbeats.length >= 2 ? [0, ...grid.downbeats.filter((t) => t > 0.05), len] : [...Array(Math.ceil(len / 2) + 1)].map((_, i) => Math.min(len, i * 2));
  // an edge bar shorter than half a bar (a lead-in or a sliver at the end) joins its neighbour
  const halfBar = (grid.bpm ? 240 / grid.bpm : 2) / 2;
  if (edges.length > 3 && edges[1] - edges[0] < halfBar) edges.splice(1, 1);
  if (edges.length > 3 && edges.at(-1) - edges.at(-2) < halfBar) edges.splice(-2, 1);
  const db = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const a = Math.max(0, Math.round(ft(edges[i]))), b = Math.max(a + 1, Math.round(ft(edges[i + 1])));
    let s = 0, n = 0; for (let f = a; f < b && f < F.frames; f++) { s += F.rms[f] ** 2; n++; }
    db.push({ t: edges[i], end: edges[i + 1], v: 10 * Math.log10((n ? s / n : 0) + 1e-10) });
  }
  // near-silent bars (a fade-out, a gap) would stretch the scale, so the quiet end ignores them
  // and sits no more than 30 dB under the loud end
  const peak = Math.max(...db.map((d) => d.v));
  const sorted = db.map((d) => d.v).filter((v) => v > peak - 60).sort((a, b) => a - b);
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
  // a loud master can sit within a few dB end to end: the scale is then at least 6 dB wide, measured down from the loud end
  const hi = q(0.95), lo = Math.min(Math.max(q(0.1), hi - 30), hi - 6), span = hi - lo;
  const energy = db.map((d) => ({ t: round(d.t), end: round(d.end), level: round(Math.max(0, Math.min(1, (d.v - lo) / span)), 2) }));

  // sections: runs of bars at the same level (smoothed), at least two bars long
  const band = (v) => (v < 0.4 ? 'low' : v < 0.72 ? 'mid' : 'high');
  const smooth = energy.map((e, i) => { const w = energy.slice(Math.max(0, i - 1), i + 2).map((x) => x.level).sort((a, b) => a - b); return w[Math.floor(w.length / 2)]; });
  let sections = [];
  energy.forEach((e, i) => { const l = band(smooth[i]); const last = sections.at(-1); if (last && last.level === l) last.end = e.end; else sections.push({ at: e.t, end: e.end, level: l }); });
  for (let pass = 0; pass < 3; pass++) {
    const minLen = grid.downbeats.length >= 2 ? 1.9 * (240 / T.bpm) : 3.9;
    const out = [];
    for (const s of sections) { const last = out.at(-1); if (last && (s.end - s.at < minLen || last.level === s.level)) last.end = s.end; else out.push({ ...s }); }
    sections = out;
  }

  // drops: a bar much louder than the two before it, placed on the frame where the level jumps
  const drops = [];
  for (let i = 1; i < energy.length; i++) {
    const before = energy.slice(Math.max(0, i - 2), i).map((e) => e.level), pre = before.reduce((a, b) => a + b, 0) / before.length;
    if (energy[i].level >= 0.6 && energy[i].level - pre >= 0.35) {
      const a = Math.max(0, Math.round(ft(energy[i - 1].t))), b = Math.min(F.frames - 1, Math.round(ft(energy[i].end)));
      const sm = (f) => { let s = 0, n = 0; for (let k = f - 2; k <= f + 2; k++) if (k >= 0 && k < F.frames) { s += F.rms[k]; n++; } return s / n; };
      let preV = 0, postV = 0; for (let f = a; f < b; f++) { preV = Math.min(preV || Infinity, sm(f)); postV = Math.max(postV, sm(f)); }
      const mid = (preV + postV) / 2; let jump = a; for (let f = a; f < b; f++) if (sm(f) >= mid) { jump = f; break; }
      let t = tf(jump);
      const near = grid.beats.reduce((best, bt) => (Math.abs(bt - t) < Math.abs(best - t) ? bt : best), Infinity);
      if (Math.abs(near - t) <= 0.25) t = near;
      if (!drops.length || t - drops.at(-1) > 4) drops.push(round(t));
    }
  }

  // a section that starts within a bar of a drop starts on the drop
  const barLen = T.bpm ? 240 / T.bpm : 2;
  for (const d of drops) {
    const k = sections.findIndex((x, j) => j > 0 && Math.abs(x.at - d) <= barLen);
    if (k > 0) { sections[k].at = d; sections[k - 1].end = d; }
  }

  return {
    file: path, start, duration: round(len),
    bpm: T.bpm, beats: grid.beats, downbeats: grid.downbeats,
    key: K.key, scale: K.scale,
    confidence: { bpm: round(T.confidence, 2), pulse: round(pulse, 2), key: round(K.confidence, 2) },
    energy: energy.map(({ t, level }) => ({ t, level })), sections: sections.map((s) => ({ at: round(s.at), end: round(s.end), level: s.level })), drops,
    tone: { bright: round(F.centroid / 4000, 2), lows: round(F.lowShare, 2) },
  };
}

const round = (v, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
const GENRE_OF_STYLE = { classic: 'pop', keynote: 'cinematic', pitch: 'lofi', hype: 'trap', studio: 'garage' };

/** The genre that best fits the reference's tempo, scale, loudness and tone. */
export function genreFor(a) {
  const loud = a.energy.length ? a.energy.reduce((s, e) => s + e.level, 0) / a.energy.length : 0.5;
  const bpm = a.bpm || 100;
  if (bpm <= 80 && loud < 0.55 && a.tone.lows < 0.35) return 'cinematic';
  if (a.scale === 'minor' && a.tone.lows >= 0.3 && (bpm < 100 || bpm >= 135)) return 'trap';
  if (bpm >= 118 && bpm < 140) return a.tone.lows >= 0.3 ? 'garage' : 'pop';
  if (bpm >= 78 && bpm < 100 && a.tone.bright < 0.6) return 'lofi';
  return 'pop';
}

/**
 * Turns an analysis into a runtime score for a video `duration` seconds long:
 * { bpm, key, scale, genre, drop?, sections: [{ at, mood }] }, plus `start` (where in the song the
 * video's first second sits) and `cuts` (strong beats to cut on, in video time).
 * `start` picks the part of the song; without it, the part that puts the biggest moment (a drop into the
 * loudest section, else any drop, else the first rise to it) about a third in.
 * `genre` forces a genre; `style` is used only when the song gives no clear tempo. `bpm` overrides the
 * detected tempo (a fast half-time song can read at half speed); the beat grid is rescaled to it.
 */
export function scoreFromRef(a, { duration, start, style, genre, bpm: forced } = {}) {
  if (!(duration > 0)) throw new Error('scoreFromRef needs the video duration');
  if (forced != null && !(forced >= 60 && forced <= 180)) throw new Error('bpm must be between 60 and 180');
  let bpm = forced ?? (a.bpm || 0);
  while (bpm && bpm < 60) bpm *= 2;
  while (bpm > 180) bpm /= 2;
  // below 0.15 the comb barely beats the average lag (no drums, or rubato): keep the style's tempo
  const clear = forced != null || (bpm && a.confidence.bpm >= 0.15);
  if (!clear) bpm = { classic: 96, keynote: 72, pitch: 100, hype: 124, studio: 120 }[style] ?? 96;
  bpm = round(bpm, 1);
  if (start == null) {
    // the first drop that fits lands a third of the way in, preferring one into the loudest level; without one, the first rise to the song's
    // loudest level (or else to a louder section), so the video doesn't spend itself on a quiet intro
    const fits = (t) => t - duration * 0.33 >= 0 && t - duration * 0.33 + duration <= a.duration;
    const rank = { low: 0, mid: 1, high: 2 };
    const rises = a.sections.filter((s, i) => i > 0 && rank[s.level] > rank[a.sections[i - 1].level]);
    const levelAt = (t) => a.sections.find((s) => s.at <= t + 0.05 && t < s.end)?.level;
    const d = a.drops.find((t) => fits(t) && levelAt(t) === 'high') ?? a.drops.find(fits) ?? rises.find((s) => s.level === 'high' && fits(s.at))?.at ?? rises.find((s) => fits(s.at))?.at;
    start = d != null ? d - duration * 0.33 : 0;
    const db = a.downbeats.filter((t) => t <= start + 0.01);
    start = db.length ? db.at(-1) : 0;
  }
  start = Math.max(0, Math.min(start, Math.max(0, a.duration - duration)));
  const end = start + duration;
  const rel = (t) => round(t - start);
  const bar = 240 / bpm;

  const secs = a.sections.filter((s) => s.end > start + 0.5 && s.at < end - 0.5);
  const sections = [];
  secs.forEach((s, i) => {
    const next = secs[i + 1];
    const mood = s.level === 'high' ? 'drive' : s.level === 'mid' ? (next?.level === 'high' ? 'build' : 'lift') : next && next.level !== 'low' ? (a.scale === 'minor' ? 'tense' : 'build') : a.scale === 'minor' ? 'tense' : 'air';
    const t = Math.max(0, rel(s.at));
    if (!sections.length || sections.at(-1).mood !== mood) sections.push({ at: sections.length ? t : 0, mood });
  });
  if (!sections.length) sections.push({ at: 0, mood: a.scale === 'minor' ? 'tense' : 'lift' });
  const resolveAt = round(Math.max(bar, duration - Math.max(4, 2 * bar)));
  while (sections.length > 1 && sections.at(-1).at >= resolveAt - bar) sections.pop();
  sections.push({ at: resolveAt, mood: 'resolve' });

  const drop = a.drops.map(rel).find((t) => t >= 2 && t <= duration - 4);
  const cuts = [...a.downbeats.map(rel), ...(drop != null ? [drop] : [])].filter((t) => t > 0.2 && t < duration - 0.2).sort((x, y) => x - y)
    .filter((t, i, arr) => i === 0 || t - arr[i - 1] > 0.05);
  const score = { bpm, key: a.key, scale: a.scale, genre: genre ?? (clear ? genreFor({ ...a, bpm }) : GENRE_OF_STYLE[style] ?? 'pop'), sections };
  if (drop != null) score.drop = drop;
  return { score, start: round(start), cuts };
}

/** A short human summary of an analysis and the score made from it. */
export function describe(a, s) {
  const lines = [
    `tempo  ${a.bpm ? `${a.bpm} bpm` : 'no clear beat'} (confidence ${a.confidence.bpm}, pulse ${a.confidence.pulse})`,
    `key    ${a.key} ${a.scale} (confidence ${a.confidence.key})`,
    `length ${a.duration} s analysed${a.start ? ` from ${a.start} s` : ''}`,
    `shape  ${a.sections.map((x) => `${x.level} ${x.at}-${x.end}s`).join(' · ')}`,
    `drops  ${a.drops.length ? a.drops.map((t) => `${t}s`).join(', ') : 'none'}`,
  ];
  if (s) {
    lines.push('', `score for the video (song from ${s.start} s):`, JSON.stringify(s.score));
    lines.push('', `cut on: ${s.cuts.slice(0, 24).map((t) => t.toFixed(2)).join(', ')}${s.cuts.length > 24 ? ', …' : ''}`);
  }
  return lines.join('\n');
}

// shared with beatmap.mjs
export { decode, fft, SR, N, HOP, FPS, tf, ft, at };
