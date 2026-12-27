// Playback sound and the clock (CONTRACT.md §5: the UI owns the clock). The page's stems (music, sfx:
// WAV, already in video time) and the voice (its file in page time, mapped through the clips here) are
// decoded with Web Audio and started together. The clock is the AudioContext's, so picture and sound
// never drift; without sound it is performance.now().
// Each stem remembers what it was made for (its cache key, and a signature of the page and the edit);
// while the timeline shows something else (an edit not reloaded yet), that stem stays silent.
import { layout } from './edit.js';
import { state } from './state.js';
import { b64ToBytes } from './stems.js';

const PEAKS_PER_SEC = 200;

/** Min/max peaks of a buffer, PEAKS_PER_SEC per second, both channels folded. */
export function peaksOf(buf) {
  const n = Math.ceil(buf.duration * PEAKS_PER_SEC), out = new Float32Array(n * 2), step = buf.sampleRate / PEAKS_PER_SEC;
  const chans = [...Array(buf.numberOfChannels)].map((_, c) => buf.getChannelData(c));
  for (let i = 0; i < n; i++) {
    let lo = 0, hi = 0; const a = Math.floor(i * step), b = Math.min(buf.length, Math.floor((i + 1) * step));
    for (const d of chans) for (let j = a; j < b; j += 2) { const v = d[j]; if (v > hi) hi = v; else if (v < lo) lo = v; }
    out[2 * i] = lo; out[2 * i + 1] = hi;
  }
  let max = 0; for (let i = 0; i < out.length; i++) max = Math.max(max, Math.abs(out[i]));
  return { data: out, rate: PEAKS_PER_SEC, n, norm: max > 0 ? 1 / max : 1 };
}
/** The peak (0–1) of `pk` over [t0, t1) seconds. */
export function peakAt(pk, t0, t1) {
  if (!pk) return 0;
  const a = Math.max(0, Math.floor(t0 * pk.rate)), b = Math.min(pk.n, Math.max(a + 1, Math.ceil(t1 * pk.rate)));
  let m = 0; for (let i = a; i < b; i++) { const v = Math.max(-pk.data[2 * i], pk.data[2 * i + 1]); if (v > m) m = v; }
  return Math.min(1, m * pk.norm);
}

/**
 * Time-stretch `chans` (Float32Arrays at `rate` Hz) between samples a and b by `speed`, keeping the
 * pitch, as the renderer's ffmpeg atempo does: WSOLA, ~40 ms Hann windows at 50 % overlap, each next
 * window taken where it best continues the last one (±6 ms). Returns the new channels.
 */
export function stretch(chans, rate, a, b, speed) {
  const N = Math.max(256, Math.round(rate * 0.04) & ~1), Hs = N >> 1, tol = Math.round(rate * 0.006);
  const len = Math.max(0, b - a), outLen = Math.max(1, Math.round(len / speed));
  const out = chans.map(() => new Float32Array(outLen + N)), norm = new Float32Array(outLen + N);
  const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const m = new Float32Array(len + N); for (const c of chans) for (let i = 0; i < len; i++) m[i] += c[a + i] || 0;
  // how much the window at q (relative to a) looks like the one at n: a coarse dot product
  const corr = (n, q) => { let c = 0; for (let i = 0; i < Hs; i += 4) c += m[n + i] * m[q + i]; return c; };
  let prev = 0; // where the last window was read (relative to a): the next one best continues prev + Hs
  for (let o = 0, k = 0; o < outLen; o += Hs, k++) {
    const want = Math.round(k * Hs * speed);
    let src = want;
    if (k > 0) {
      // the offset whose start best continues the last window: coarse steps, then the best one refined
      const nat = Math.min(prev + Hs, len), lo = Math.max(0, want - tol), hi = Math.min(len - Hs, want + tol);
      let best = -Infinity;
      for (let q = lo; q <= hi; q += 8) { const c = corr(nat, q); if (c > best) { best = c; src = q; } }
      for (let q = Math.max(lo, src - 7), e = Math.min(hi, src + 7); q <= e; q++) { const c = corr(nat, q); if (c > best) { best = c; src = q; } }
    }
    src = a + Math.max(0, Math.min(src, Math.max(0, len - 1)));
    for (let ch = 0; ch < chans.length; ch++) { const x = chans[ch], y = out[ch]; for (let i = 0; i < N; i++) { const j = src + i; if (j < b) y[o + i] += (x[j] || 0) * win[i]; } }
    for (let i = 0; i < N; i++) norm[o + i] += win[i];
    prev = src - a;
  }
  return out.map((y) => { const z = y.subarray(0, outLen); for (let i = 0; i < outLen; i++) if (norm[i] > 1e-3) z[i] /= norm[i]; return z.slice(); });
}

export class Mixer {
  constructor() {
    this.ctx = null; this.buf = { music: null, sfx: null, voice: null }; this.peaks = { music: null, sfx: null, voice: null };
    this.voiceUrl = null; this.nodes = []; this.gains = {}; this.playing = false;
    this.t0 = 0; this.c0 = 0; this.p0 = 0; this.rate = 1; this.audible = false;
    this.lines = []; this.clips = []; this.native = 0; this.duck = 0.35;
    this.key = { music: null, sfx: null }; this.sig = { music: null, sfx: null }; this.want = { music: null, sfx: null };
  }
  ensure() {
    if (this.ctx) return this.ctx;
    try { this.ctx = new AudioContext({ latencyHint: 'interactive' }); } catch { this.ctx = null; return null; }
    this.master = this.ctx.createGain(); this.master.connect(this.ctx.destination);
    for (const k of ['music', 'sfx', 'voice']) { const g = this.ctx.createGain(); g.connect(this.master); this.gains[k] = g; }
    this.applyMix();
    return this.ctx;
  }
  /** A context to decode in before the first gesture (decoding needs no running context). */
  decoder() { return this.ctx || (this._off ??= new OfflineAudioContext(2, 44100, 44100)); }

  /** WAV (an ArrayBuffer, or base64 as the page's stems give it) → an AudioBuffer, or null. */
  async decode(data) {
    if (!data) return null;
    return this.decoder().decodeAudioData(typeof data === 'string' ? b64ToBytes(data) : data);
  }
  /** Use a decoded stem, made for `key` (its cache key) and `sig` (stemSig of the page and edit it was made for). */
  useStem(kind, buf, { key = null, sig = null } = {}) {
    const was = this.audible_();
    this.buf[kind] = buf || null; this.peaks[kind] = buf ? peaksOf(buf) : null; this.key[kind] = key; this.sig[kind] = sig;
    if (this.playing && (buf || was !== this.audible_())) this.restart();
    return this.peaks[kind];
  }
  async setStem(kind, data, o) { return this.useStem(kind, await this.decode(data), o); }
  /** Forget a stem (it was made for something else): silence until the right one is in. */
  clearStem(kind) { if (this.buf[kind] || this.key[kind] != null) this.useStem(kind, null); }
  /** The same sound, now known to be made for `sig` too (a reload that changed nothing it depends on). */
  resign(kind, sig) { const was = this.audible_(); this.sig[kind] = sig; if (this.playing && was !== this.audible_()) this.restart(); }
  /** The music and effects as they are (the review swaps the proposal's in and back). */
  snapshot() { const k = ['music', 'sfx'], o = (src) => Object.fromEntries(k.map((x) => [x, src[x]])); return { buf: o(this.buf), peaks: o(this.peaks), key: o(this.key), sig: o(this.sig) }; }
  restore(s) {
    for (const k of ['music', 'sfx']) { this.buf[k] = s.buf[k] ?? null; this.peaks[k] = s.peaks[k] ?? null; this.key[k] = s.key[k] ?? null; this.sig[k] = s.sig[k] ?? null; }
    if (this.playing) this.restart();
  }
  /** What the timeline shows now, per stem (stemSig): a stem made for anything else stays silent. */
  expect(want) { const was = this.audible_(); Object.assign(this.want, want); if (this.playing && was !== this.audible_()) this.restart(); }
  /** The stem's buffer if it is made for what the timeline shows, else null. */
  live(kind) { const b = this.buf[kind]; return b && (this.want[kind] == null || this.want[kind] === this.sig[kind]) ? b : null; }
  audible_() { return `${!!this.live('music')}|${!!this.live('sfx')}`; }
  async setVoice(url) {
    if (url === this.voiceUrl) return this.peaks.voice;
    this.voiceUrl = url;
    if (!url) { this.buf.voice = null; this.peaks.voice = null; return null; }
    const res = await fetch(url); if (!res.ok) throw new Error(`voice: ${url} ${res.status}`);
    const buf = await this.decoder().decodeAudioData(await res.arrayBuffer());
    if (this.voiceUrl !== url) return null;
    this.buf.voice = buf; this.peaks.voice = peaksOf(buf);
    if (this.playing) this.restart(); else this.warm();
    return this.peaks.voice;
  }
  /** What the clips of the page in the preview are (voice mapping and the duck follow them). */
  setTimeline({ clips, native, lines }) { this.clips = clips || []; this.native = native || 0; this.lines = lines || []; this.warm(); }
  /** Stretch the voice of the clips at another speed ahead of time, one per task, so play starts at once. */
  warm() {
    clearTimeout(this.warmT);
    const todo = layout(this.clips, this.native).filter((c) => Math.abs(c.speed - 1) > 1e-6);
    const next = () => { const c = todo.shift(); if (!c || !this.buf.voice) return; this.voiceAt(c); this.warmT = setTimeout(next, 0); };
    this.warmT = setTimeout(next, 0);
  }
  /**
   * The voice of a clip at a speed other than 1, stretched with its pitch kept (an AudioBuffer of the
   * clip's range at video length), cached per range and speed; null when there is no voice there.
   */
  voiceAt(c) {
    const v = this.buf.voice; if (!v) return null;
    const key = `${c.in.toFixed(4)}|${c.out.toFixed(4)}|${c.speed.toFixed(4)}`;
    this.stretched ??= new Map();
    if (this.stretchedFor !== v) { this.stretched.clear(); this.stretchedFor = v; }
    if (this.stretched.has(key)) return this.stretched.get(key);
    const a = Math.round(c.in * v.sampleRate), b = Math.min(v.length, Math.round(c.out * v.sampleRate));
    let buf = null;
    if (b - a > 32) {
      const chans = stretch([...Array(v.numberOfChannels)].map((_, i) => v.getChannelData(i)), v.sampleRate, a, b, c.speed);
      buf = (this.ctx || this.decoder()).createBuffer(chans.length, chans[0].length, v.sampleRate);
      chans.forEach((d, i) => buf.copyToChannel(d, i));
    }
    if (this.stretched.size > 48) this.stretched.delete(this.stretched.keys().next().value);
    this.stretched.set(key, buf);
    return buf;
  }

  applyMix() {
    if (!this.ctx) return;
    const m = state.edit?.mute || {}, solo = state.solo;
    for (const k of ['music', 'sfx', 'voice']) {
      const on = !m[k] && (!solo.size || solo.has(k));
      this.gains[k].gain.setTargetAtTime(on ? 1 : 0, this.ctx.currentTime, 0.015);
    }
  }

  now() {
    if (!this.playing) return this.p0;
    if (this.audible && this.ctx) return this.t0 + (this.ctx.currentTime - this.c0) * this.rate;
    return this.t0 + ((performance.now() - this.c0) / 1000) * this.rate;
  }

  /** Start at video time T. A rate other than 1 (J/L shuttle) plays without sound. */
  async play(T, rate = 1) {
    this.stop(true);
    const tok = ++this.tok;
    // the wall clock runs until the audio clock can take over, so the picture moves at once
    this.rate = rate; this.t0 = T; this.playing = true; this.audible = false; this.c0 = performance.now();
    const ctx = rate === 1 ? this.ensure() : null;
    if (ctx && ctx.state !== 'running') { try { await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 400))]); } catch {} }
    if (tok !== this.tok || !this.playing || !ctx || ctx.state !== 'running') return;
    const lead = 0.02, Tn = this.now() + lead;
    this.t0 = Tn; this.c0 = ctx.currentTime + lead; this.audible = true;
    this.schedule(Tn, this.c0);
  }
  restart() { if (this.playing) { const T = this.now(); this.play(T, this.rate); } }
  schedule(T, when) {
    const ctx = this.ctx;
    const src = (buf, dest, at, off, dur, rate = 1) => {
      const s = ctx.createBufferSource(); s.buffer = buf; s.playbackRate.value = rate; s.connect(dest);
      s.start(at, Math.max(0, off), dur != null ? Math.max(0, dur) : undefined); this.nodes.push(s); return s;
    };
    // music and effects: one source each, from T
    const sfx = this.live('sfx'), music = this.live('music');
    if (sfx && T < sfx.duration) src(sfx, this.gains.sfx, when, T);
    if (music && T < music.duration) {
      // the music ducks under the voice, as the renderer mixes it
      const g = ctx.createGain(); g.connect(this.gains.music); this.nodes.push({ stop() { g.disconnect(); } });
      g.gain.setValueAtTime(this.speaking(T) ? this.duck : 1, when);
      if (this.buf.voice) for (const l of this.lines) {
        if (l.end <= T) continue;
        const a = when + Math.max(0, l.at - T), b = when + Math.max(0, l.end - T);
        g.gain.setTargetAtTime(this.duck, a, 0.06); g.gain.setTargetAtTime(1, b + 0.05, 0.12);
      }
      src(music, g, when, T);
    }
    // the voice: each clip plays its range of the voice file, at its speed; a clip at another speed
    // plays it stretched with its pitch kept (as the render's atempo does), not sped up like a tape
    if (this.buf.voice) for (const c of layout(this.clips, this.native)) {
      const end = c.start + c.len; if (end <= T) continue;
      const lead = Math.max(0, c.start - T), off = c.in + Math.max(0, T - c.start) * c.speed;
      if (off >= this.buf.voice.duration) continue;
      if (Math.abs(c.speed - 1) < 1e-6) { src(this.buf.voice, this.gains.voice, when + lead, off, c.out - off); continue; }
      const st = this.voiceAt(c); if (!st) continue;
      const o = Math.max(0, T - c.start); if (o >= st.duration) continue;
      src(st, this.gains.voice, when + lead, o, st.duration - o);
    }
  }
  speaking(T) { return this.lines.some((l) => T >= l.at && T < l.end); }
  stop(keep) {
    const T = this.now(); this.tok = (this.tok || 0) + 1;
    for (const n of this.nodes) { try { n.stop(); } catch {} }
    this.nodes = []; this.playing = false; if (!keep) this.p0 = T;
    return T;
  }
  seek(T) { this.p0 = T; if (this.playing) this.play(T, this.rate); }
  /** A short blip of sound at T while scrubbing (60 ms of the mix). */
  blip(T) {
    const ctx = this.ctx; if (!ctx || ctx.state !== 'running' || this.playing) return;
    const now = ctx.currentTime, g = ctx.createGain(); g.connect(this.master);
    g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(0.7, now + 0.008); g.gain.setValueAtTime(0.7, now + 0.05); g.gain.linearRampToValueAtTime(0, now + 0.07);
    for (const k of ['music', 'sfx']) { const b = this.live(k); if (b && T < b.duration) {
      const m = state.edit?.mute || {}; if (m[k] || (state.solo.size && !state.solo.has(k))) continue;
      const s = ctx.createBufferSource(); s.buffer = b; s.connect(g); s.start(now, T, 0.08); }
    }
  }
}
