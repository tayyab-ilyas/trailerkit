// Voiceover: generates the storyboard's `vo` lines with a text-to-speech provider, places them in
// video time and writes the voice map a page is timed to (see docs/components.md, Voiceover).
//
//   voice.wav      48 kHz mono, every line already at its place in the video, silence between
//   voicemap.js    window.TRAILERKIT_VOICEMAP: each line and each word with its start and end
//   voice.srt      subtitles from the same timings
//
// Each line is generated once and cached by a hash of its text, voice and settings (a cloud voice
// can come out differently on every request), so renders never call the provider again and stay
// identical. Providers: elevenlabs (word timings come with the audio), kokoro (local and free, an
// optional install; word timings are estimated from the audio).
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';

export const RATE = 48000;
const CACHE_VERSION = 1;

/**
 * Planning: words a beat can hold per second of its length, with room to breathe around the line
 * (storyboard checks, before anything is generated).
 */
export const WPS = { classic: 2.7, keynote: 2.3, pitch: 2.9, hype: 3.1, studio: 2.7 };
/** Delivery: the fastest a line may actually be spoken, words per second of speech (keep in sync with the runtime). */
export const RATE_MAX = { classic: 4.3, keynote: 3.6, pitch: 4.5, hype: 4.8, studio: 4.3 };

/**
 * How each style is read: ElevenLabs voice settings and the lead from a beat's start to its line.
 * Hype is fast and pushed, keynote calm and low, pitch plain and direct.
 */
export const DELIVERY = {
  classic: { stability: 0.5, similarity_boost: 0.75, style: 0.3, speed: 1.0, lead: 0.3 },
  keynote: { stability: 0.62, similarity_boost: 0.8, style: 0.15, speed: 0.94, lead: 0.45 },
  pitch: { stability: 0.5, similarity_boost: 0.75, style: 0.22, speed: 1.02, lead: 0.25 },
  hype: { stability: 0.35, similarity_boost: 0.75, style: 0.5, speed: 1.08, lead: 0.15 },
  studio: { stability: 0.45, similarity_boost: 0.75, style: 0.35, speed: 1.03, lead: 0.25 },
};

const ffmpegPath = () => {
  const p = process.env.FFMPEG_PATH ?? ffmpegStatic;
  if (!p || !existsSync(p)) throw new Error('ffmpeg not found. Reinstall dependencies or set FFMPEG_PATH.');
  return p;
};

// ---------------------------------------------------------------- the script

const clean = (s) => String(s).replace(/\s+/g, ' ').trim();

/**
 * The lines to speak, from storyboard.json: every beat's `vo` (a string, or a list of strings
 * spoken one after another inside the beat). Returns { style, duration, drop, lines }.
 */
export function readScript(path) {
  let sb;
  try { sb = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new Error(`Can't read storyboard ${path}: ${e.message}`); }
  const beats = Array.isArray(sb.beats) ? sb.beats : [];
  const lines = [];
  beats.forEach((b, beat) => {
    for (const text of [].concat(b.vo ?? []).map(clean).filter(Boolean))
      lines.push({ text, beat, role: b.role ?? null, from: typeof b.at === 'number' ? b.at : null, to: typeof b.end === 'number' ? b.end : null });
  });
  if (!lines.length) throw new Error(`${path} has no "vo" lines. Give the beats that should be spoken a "vo": "the line to say".`);
  const duration = sb.format?.duration ?? beats.at(-1)?.end;
  if (!(duration > 0)) throw new Error(`${path} needs format.duration (or beats with "end") so the voice knows the video's length`);
  const drop = typeof sb.music?.drop === 'number' ? sb.music.drop : null;
  return { style: sb.style ?? 'classic', duration, drop, lines, voice: sb.voice ?? null };
}

const wordList = (text) => text.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);

// ---------------------------------------------------------------- audio helpers

/** Any audio (a Buffer in any format ffmpeg reads) to 48 kHz mono float samples. */
export function decode(buf) {
  const res = spawnSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', 'pipe:1'], { input: buf, maxBuffer: 1 << 30 });
  if (res.status) throw new Error('Could not decode the generated audio:\n' + String(res.stderr).slice(-400));
  const out = res.stdout;
  return new Float32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
}

/** 16-bit PCM WAV from float samples. */
export function wav(samples, rate = RATE) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return b;
}

/** Where speech starts and ends in a clip: the first and last 10 ms window above -40 dBFS. */
export function speechBounds(samples, rate = RATE) {
  const win = Math.round(rate * 0.01), thr = 0.01;
  let first = -1, last = -1;
  for (let i = 0; i + win <= samples.length; i += win) {
    let s = 0;
    for (let j = i; j < i + win; j++) s += samples[j] * samples[j];
    if (Math.sqrt(s / win) > thr) { if (first < 0) first = i; last = i + win; }
  }
  return first < 0 ? { at: 0, end: samples.length / rate } : { at: first / rate, end: last / rate };
}

/**
 * Word timings for a clip that came without them: the speech span shared out by each word's
 * length, with a little extra after commas and full stops. Marked `estimated`.
 */
export function estimateWords(text, span) {
  const words = text.split(/\s+/).filter(Boolean);
  const weight = (w) => Math.max(2, w.replace(/[^\p{L}\p{N}]/gu, '').length) + (/[,;:]$/.test(w) ? 3 : /[.!?]$/.test(w) ? 4 : 0);
  const total = words.reduce((s, w) => s + weight(w), 0) || 1;
  let t = span.at;
  const out = [];
  for (const w of words) {
    const d = ((span.end - span.at) * weight(w)) / total, bare = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (bare) out.push({ w: bare, at: t, end: t + d * (/[,.;:!?]$/.test(w) ? 0.75 : 1) });
    t += d;
  }
  return out;
}

/** Character timings (ElevenLabs' alignment) to word timings. */
export function wordsFromChars(al) {
  const ch = al?.characters ?? [], s = al?.character_start_times_seconds ?? [], e = al?.character_end_times_seconds ?? [];
  const out = [];
  let cur = null;
  // a word runs from its first letter to its last: quotes and punctuation around it don't count
  for (let i = 0; i < ch.length; i++) {
    if (/\s/.test(ch[i])) { if (cur) out.push(cur); cur = null; continue; }
    cur ??= { raw: '', at: null, end: null };
    cur.raw += ch[i];
    if (/[\p{L}\p{N}]/u.test(ch[i])) { cur.at ??= s[i]; cur.end = e[i]; }
  }
  if (cur) out.push(cur);
  return out
    .map(({ raw, at, end }) => ({ w: raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''), at, end }))
    .filter((x) => x.w && x.at != null);
}

// ---------------------------------------------------------------- providers

const ELEVEN_DEFAULT_VOICE = 'JBFqnCBsd6RMkjVDRZzb'; // a stock ElevenLabs voice every account has
const ELEVEN_MODEL = 'eleven_multilingual_v2';
const elevenBase = () => (process.env.ELEVENLABS_BASE_URL ?? 'https://api.elevenlabs.io').replace(/\/$/, '');
function elevenKey() {
  const k = process.env.ELEVENLABS_API_KEY;
  if (!k) throw new Error('ElevenLabs needs an API key: set ELEVENLABS_API_KEY in your environment (elevenlabs.io → Developers → API keys). trailerkit only reads it from there.');
  return k;
}
async function elevenFetch(path, init = {}, tries = 3) {
  for (let i = 0; ; i++) {
    let res;
    try {
      res = await fetch(elevenBase() + path, { ...init, signal: AbortSignal.timeout(90000), headers: { 'xi-api-key': elevenKey(), ...(init.headers ?? {}) } });
    } catch (e) {
      // a dropped connection or a timeout: try again, then say what happened
      if (i < tries - 1) { await new Promise((r) => setTimeout(r, 1500 * (i + 1))); continue; }
      throw new Error(`Couldn't reach ElevenLabs (${e.name === 'TimeoutError' ? 'no answer in 90 s' : e.message})`);
    }
    if (res.ok) return res;
    const body = await res.text().catch(() => '');
    let msg = body;
    try { const j = JSON.parse(body); msg = j.detail?.message ?? j.detail?.status ?? (typeof j.detail === 'string' ? j.detail : body); } catch {}
    if ((res.status === 429 || res.status >= 500) && i < tries - 1) { await new Promise((r) => setTimeout(r, 1500 * (i + 1))); continue; }
    if (res.status === 401) throw new Error(`ElevenLabs refused the request (401; check the key and the account's credits): ${msg}`);
    throw new Error(`ElevenLabs answered ${res.status}: ${String(msg).slice(0, 300)}`);
  }
}

export const providers = {
  elevenlabs: {
    name: 'elevenlabs',
    defaults: { voice: ELEVEN_DEFAULT_VOICE, model: ELEVEN_MODEL },
    /** The account's voices: [{ id, name, labels }]. */
    async voices() {
      const j = await (await elevenFetch('/v1/voices')).json();
      return (j.voices ?? []).map((v) => ({ id: v.voice_id, name: v.name, labels: v.labels ?? {} }));
    },
    /** A voice name ("George") or id to an id. */
    async resolveVoice(v) {
      if (!v) return ELEVEN_DEFAULT_VOICE;
      if (/^[A-Za-z0-9]{20}$/.test(v)) return v;
      const all = await this.voices(), hit = all.find((x) => x.name.toLowerCase() === v.toLowerCase()) ?? all.find((x) => x.name.toLowerCase().startsWith(v.toLowerCase()));
      if (!hit) throw new Error(`No ElevenLabs voice called "${v}". Yours: ${all.map((x) => x.name).join(', ')}`);
      return hit.id;
    },
    async synth(text, { voice, model, settings, prev, next, seed }) {
      const body = { text, model_id: model, voice_settings: settings, seed };
      if (prev) body.previous_text = prev;
      if (next) body.next_text = next;
      const res = await elevenFetch(`/v1/text-to-speech/${encodeURIComponent(voice)}/with-timestamps?output_format=mp3_44100_128`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const j = await res.json();
      if (!j.audio_base64) throw new Error('ElevenLabs sent no audio');
      const samples = decode(Buffer.from(j.audio_base64, 'base64'));
      const words = wordsFromChars(j.alignment ?? j.normalized_alignment);
      return { samples, words: words.length ? words : null };
    },
  },
  kokoro: {
    // Kokoro-82M (Apache-2.0) through kokoro-js, on the CPU. An opt-in install the user makes
    // (about 400 MB with onnxruntime), never a dependency of trailerkit. fp32 with a fixed thread
    // count: faster than q8 on CPUs, and the same bytes on every run. No word timings come out of
    // the model, so they are estimated from the audio.
    name: 'kokoro',
    defaults: { voice: 'af_heart', model: 'onnx-community/Kokoro-82M-v1.0-ONNX' },
    async load(model) {
      if (this._tts) return this._tts;
      // installed in the user's project (trailerkit itself may run from the npx cache), else next to trailerkit
      const fromProject = (id) => { try { return import(pathToFileURL(createRequire(join(process.cwd(), 'package.json')).resolve(id)).href); } catch { return import(id); } };
      let mod;
      try { mod = await fromProject('kokoro-js'); } catch {
        throw new Error('The local voice needs kokoro-js, an install of about 400 MB, in your project: npm install kokoro-js (it runs on the CPU, slower than real time).');
      }
      const { homedir } = await import('node:os');
      try {
        const hf = await fromProject('@huggingface/transformers');
        hf.env.cacheDir = join(homedir(), '.cache', 'trailerkit', 'kokoro');
        const [m, tok] = await Promise.all([
          hf.StyleTextToSpeech2Model.from_pretrained(model, { dtype: 'fp32', device: 'cpu', session_options: { intraOpNumThreads: 6 } }),
          hf.AutoTokenizer.from_pretrained(model),
        ]);
        this._tts = new mod.KokoroTTS(m, tok);
      } catch {
        this._tts = await mod.KokoroTTS.from_pretrained(model, { dtype: 'fp32', device: 'cpu' });
      }
      return this._tts;
    },
    async voices() {
      const tts = await this.load(this.defaults.model);
      return Object.entries(tts.voices ?? {}).map(([id, v]) => ({ id, name: v.name ?? id, labels: { language: v.language, gender: v.gender } }));
    },
    async resolveVoice(v) { return v || this.defaults.voice; },
    async synth(text, { voice, model, settings }) {
      const tts = await this.load(model);
      const audio = await tts.generate(text, { voice, speed: settings?.speed ?? 1 });
      // RawAudio: float samples at 24 kHz; through ffmpeg to 48 kHz like every other clip
      const samples = decode(wav(audio.audio, audio.sampling_rate));
      return { samples, words: null };
    },
  },
};

// ---------------------------------------------------------------- generation

/** The settings a line is generated with: the style's delivery, then the storyboard's, then the caller's. */
function deliveryFor(style, over = {}) {
  const { lead, ...settings } = { ...DELIVERY[style] ?? DELIVERY.classic, ...over };
  return { lead, settings };
}

/**
 * Generates (or reads from the cache) every line, places it in video time and returns the voice
 * map plus the whole voice track as samples.
 * @param {string} storyboardPath
 * @param {object} o
 * @param {string} [o.provider] elevenlabs (default) or kokoro
 * @param {string} [o.voice]    a voice id or name
 * @param {string} [o.model]
 * @param {object} [o.settings] voice settings over the style's (stability, similarity_boost, style, speed)
 * @param {number} [o.speed]    scales the style's speaking speed (0.95 = 5% slower)
 * @param {string} [o.outDir]   where voice.wav, voicemap.js, voice.srt and the cache go (default: next to the storyboard)
 * @param {(i:number, n:number, cached:boolean) => void} [o.onLine]
 */
export async function generateVoice(storyboardPath, { provider: pName, voice, model, settings: over, speed, outDir, onLine, seed = 7 } = {}) {
  const script = readScript(storyboardPath);
  const sbVoice = script.voice ?? {};
  const name = pName ?? sbVoice.provider ?? 'elevenlabs';
  const P = providers[name];
  if (!P) throw new Error(`Unknown voice provider "${name}". Use ${Object.keys(providers).join(' or ')}.`);
  const dir = resolve(outDir ?? dirname(resolve(storyboardPath)));
  const cacheDir = join(dir, 'voice-cache');
  mkdirSync(cacheDir, { recursive: true });
  const mdl = model ?? sbVoice.model ?? P.defaults.model;
  const { lead, settings } = deliveryFor(script.style, { ...(sbVoice.settings ?? {}), ...(over ?? {}) });
  // `speed` scales the style's delivery (0.95 is 5% slower than the style reads), within what ElevenLabs takes
  if (speed != null) {
    if (!(speed > 0)) throw new Error('speed must be more than 0 (1 is the style\'s own pace)');
    settings.speed = Math.round(Math.min(1.2, Math.max(0.7, (settings.speed ?? 1) * speed)) * 1000) / 1000;
  }
  const wanted = voice ?? sbVoice.voice;
  let voiceId = null; // resolved only if a line is not cached (resolving a name may call the provider)

  const clips = [];
  for (const [i, line] of script.lines.entries()) {
    const prev = script.lines[i - 1]?.text, next = script.lines[i + 1]?.text;
    const keyOf = (v) => createHash('sha256').update(JSON.stringify({ CACHE_VERSION, provider: name, voice: v, model: mdl, settings, seed, text: line.text, prev, next })).digest('hex').slice(0, 24);
    // a cached line is found under the voice as it was asked for (name or id), so no lookup is needed
    let key = keyOf(wanted ?? P.defaults.voice), file = join(cacheDir, key);
    let cached = existsSync(file + '.wav') && existsSync(file + '.json');
    if (!cached) {
      voiceId ??= await P.resolveVoice(wanted);
      const { samples, words } = await P.synth(line.text, { voice: voiceId, model: mdl, settings, prev, next, seed });
      // the provider's own word timings mark where speech starts and ends; otherwise the audio does
      const span = words?.length ? { at: words[0].at, end: words.at(-1).end } : speechBounds(samples);
      const meta = { text: line.text, words: words ?? estimateWords(line.text, span), estimated: !words, span, length: samples.length / RATE };
      writeFileSync(file + '.wav', wav(samples));
      writeFileSync(file + '.json', JSON.stringify(meta));
    }
    const meta = JSON.parse(readFileSync(file + '.json', 'utf8'));
    const samples = decode(readFileSync(file + '.wav'));
    clips.push({ line, samples, meta });
    onLine?.(i + 1, script.lines.length, cached);
  }

  // ---- place the lines: each starts `lead` after its beat (in the order written), never on top of
  // the previous one; lines without a beat time follow the previous line after a short breath
  const notes = [];
  const lines = [];
  let prevEnd = 0;
  for (const [i, { line, meta }] of clips.entries()) {
    const speech = meta.span.end - meta.span.at;
    const sameBeat = i > 0 && clips[i - 1].line.beat === line.beat;
    let at = line.from != null && !sameBeat ? line.from + lead : prevEnd + (i ? 0.35 : 0.4);
    if (i && at < prevEnd + 0.2) at = prevEnd + 0.2;
    const shift = at - meta.span.at;
    const end = at + speech;
    const words = meta.words.map((w) => ({ w: w.w, at: r3(w.at + shift), end: r3(w.end + shift) }));
    lines.push({ i, beat: line.beat, role: line.role, text: line.text, at: r3(at), end: r3(end), words, estimated: meta.estimated, clipAt: shift });
    prevEnd = end;
  }
  const map = {
    version: 1, provider: name, voice: wanted ?? P.defaults.voice, model: mdl, style: script.style, src: 'voice.wav', duration: script.duration,
    lines: lines.map(({ clipAt, ...l }) => l),
    pauses: [],
  };
  for (let i = 0; i + 1 < lines.length; i++) if (lines[i + 1].at - lines[i].end >= 0.15) map.pauses.push({ at: lines[i].end, end: lines[i + 1].at });

  // ---- the track: every clip at its place, the whole video long
  const total = Math.round(script.duration * RATE);
  const track = new Float32Array(total);
  for (const [i, { samples }] of clips.entries()) {
    const off = Math.round(lines[i].clipAt * RATE);
    for (let j = 0; j < samples.length; j++) { const k = off + j; if (k >= 0 && k < total) track[k] += samples[j]; }
  }

  notes.push(...checkVoice(map, { beats: script.lines, drop: script.drop }));
  return { map, track, notes, dir, provider: name };
}

const r3 = (x) => Math.round(x * 1000) / 1000;

/**
 * Plain-sentence notes on the generated voice (lines counted from 0, as vo.line(k) takes them): a line that runs past its beat or the video, one
 * spoken faster than the style carries, the drop landing mid-sentence.
 */
export function checkVoice(map, { beats = [], drop = null } = {}) {
  const notes = [], budget = RATE_MAX[map.style] ?? RATE_MAX.classic;
  map.lines.forEach((l, i) => {
    const n = `line ${i} (“${l.text.length > 40 ? l.text.slice(0, 38) + '…' : l.text}”)`;
    const to = beats[i]?.to, nextSameBeat = beats[i + 1]?.beat === l.beat;
    if (to != null && !nextSameBeat && l.end > to - 0.1) notes.push(`${n} ends at ${l.end.toFixed(2)} s, past its beat (which ends at ${to} s): shorten the line or lengthen the beat`);
    if (l.end > map.duration - 0.2) notes.push(`${n} ends at ${l.end.toFixed(2)} s, at or past the end of the video (${map.duration} s)`);
    const wps = l.words.length / Math.max(0.1, l.end - l.at);
    if (l.words.length >= 6 && wps > budget + 0.05) notes.push(`${n} is spoken at ${wps.toFixed(1)} words/s (${map.style}: at most ${budget}): cut words or slow the voice (--speed 0.95)`);
    if (drop != null && drop > l.at + 0.05 && drop < l.end - 0.05) notes.push(`the drop at ${drop} s lands while ${n} is spoken: move the line or the drop so the drop hits in a pause`);
  });
  return notes;
}

// ---------------------------------------------------------------- outputs

/** SubRip subtitles from the map; long lines are split in two at the word nearest the middle. */
export function srt(map, { rate = 1 } = {}) {
  const ts = (t) => {
    const ms = Math.max(0, Math.round((t / rate) * 1000)), h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
  };
  const wrap = (text) => {
    if (text.length <= 42) return text;
    const ws = text.split(' '), half = text.length / 2;
    let best = 1, acc = 0, bestD = Infinity;
    for (let i = 0; i < ws.length - 1; i++) { acc += ws[i].length + 1; const d = Math.abs(acc - half); if (d < bestD) { bestD = d; best = i + 1; } }
    return ws.slice(0, best).join(' ') + '\n' + ws.slice(best).join(' ');
  };
  return map.lines.map((l, i) => {
    const next = map.lines[i + 1]?.at ?? Infinity;
    return `${i + 1}\n${ts(l.at)} --> ${ts(Math.min(l.end + 0.4, next - 0.05))}\n${wrap(l.text)}\n`;
  }).join('\n');
}

/** Writes voice.wav, voicemap.js and voice.srt into `dir`. Returns their paths. */
export function writeVoice({ map, track, dir }) {
  mkdirSync(dir, { recursive: true });
  const files = { wav: join(dir, 'voice.wav'), map: join(dir, 'voicemap.js'), srt: join(dir, 'voice.srt') };
  writeFileSync(files.wav, wav(track));
  writeFileSync(files.map, `// Made by trailerkit voice. Every time is in video seconds. Load it in the page, then reel.voice(window.TRAILERKIT_VOICEMAP).\nwindow.TRAILERKIT_VOICEMAP = ${JSON.stringify(map, null, 1)};\n`);
  writeFileSync(files.srt, srt(map));
  return files;
}

/** Reads a voicemap.js back (for the renderer's subtitles and the MCP server). */
export function readVoiceMap(path) {
  const src = readFileSync(path, 'utf8'), j = src.slice(src.indexOf('=') + 1).trim().replace(/;\s*$/, '');
  return JSON.parse(j);
}

/** A short human summary of a voice map, for the CLI and the MCP server. */
export function describeVoice(map, files, { generated = 0, cached = 0 } = {}) {
  const spoken = map.lines.reduce((s, l) => s + (l.end - l.at), 0);
  const out = [`voice: ${map.lines.length} lines, ${spoken.toFixed(1)} s of speech in a ${map.duration} s video (${map.provider}, ${map.voice}${map.model ? ', ' + map.model : ''})` +
    (generated || cached ? `; ${generated} generated, ${cached} from the cache` : '')];
  for (const l of map.lines) out.push(`  ${l.at.toFixed(2).padStart(6)}–${l.end.toFixed(2).padEnd(6)} ${l.role ? `[${l.role}] ` : ''}${l.text}${l.estimated ? '  (word times estimated)' : ''}`);
  if (map.pauses.length) out.push(`pauses to cut in: ${map.pauses.map((p) => `${p.at.toFixed(2)}–${p.end.toFixed(2)}`).join(', ')}`);
  if (files) out.push(`wrote ${[files.wav, files.map, files.srt].map((f) => relative(process.cwd(), f) || basename(f)).join(', ')}`);
  return out.join('\n');
}

export { wordList };
