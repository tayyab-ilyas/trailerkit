// The voiceover pipeline against a stand-in for ElevenLabs' API (no key or network needed): word
// timings from its character alignment, lines placed on their beats, the cache, subtitles, checks,
// and the mix that ducks the music under the voice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ffmpegStatic from 'ffmpeg-static';
import { generateVoice, writeVoice, readVoiceMap, wordsFromChars, estimateWords, srt, checkVoice, speechBounds, decode, wav, RATE } from '../lib/voice.mjs';
import { mixPlan, finalGain, measureLufs, voiceLevel, voiceTarget } from '../lib/audio.mjs';

const ffmpeg = process.env.FFMPEG_PATH ?? ffmpegStatic;
const hasFfmpeg = !!ffmpeg && existsSync(ffmpeg);

// "speech": 0.2 s of silence, a tone as long as the line needs (0.3 s a word), 0.25 s of silence
function fakeSpeech(text) {
  const words = text.split(/\s+/).length, speak = 0.3 * words, total = 0.2 + speak + 0.25;
  const res = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=f=220:d=${speak}`, '-af', `adelay=200,apad=pad_dur=0.25`, '-ar', '44100', '-ac', '1', '-f', 'mp3', 'pipe:1'], { maxBuffer: 1 << 26 });
  assert.equal(res.status, 0, String(res.stderr));
  // character alignment over the spoken part, as ElevenLabs sends it
  const chars = [...text], per = speak / chars.length;
  return {
    audio_base64: res.stdout.toString('base64'),
    alignment: { characters: chars, character_start_times_seconds: chars.map((_, i) => +(0.2 + i * per).toFixed(3)), character_end_times_seconds: chars.map((_, i) => +(0.2 + (i + 1) * per).toFixed(3)) },
    total,
  };
}

async function mockEleven() {
  const calls = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ url: req.url, key: req.headers['xi-api-key'], body: body ? JSON.parse(body) : null });
      if (req.headers['xi-api-key'] !== 'test-key') { res.writeHead(401); res.end(JSON.stringify({ detail: { message: 'invalid key' } })); return; }
      if (req.url.startsWith('/v1/voices')) { res.end(JSON.stringify({ voices: [{ voice_id: 'AAAAAAAAAAAAAAAAAAAA', name: 'Ada', labels: { accent: 'british' } }] })); return; }
      const m = req.url.match(/^\/v1\/text-to-speech\/([^/]+)\/with-timestamps/);
      if (!m) { res.writeHead(404); res.end('{}'); return; }
      const { audio_base64, alignment } = fakeSpeech(JSON.parse(body).text);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ audio_base64, alignment, normalized_alignment: alignment }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, calls, url: `http://127.0.0.1:${server.address().port}` };
}

function storyboard(dir, beats, extra = {}) {
  const p = join(dir, 'storyboard.json');
  writeFileSync(p, JSON.stringify({ style: 'classic', format: { duration: beats.at(-1).end }, beats, ...extra }));
  return p;
}

test('character alignment becomes words, punctuation stripped', () => {
  const t = 'Ship it, now.';
  const al = { characters: [...t], character_start_times_seconds: [...t].map((_, i) => i * 0.1), character_end_times_seconds: [...t].map((_, i) => (i + 1) * 0.1) };
  assert.deepEqual(wordsFromChars(al).map((w) => [w.w, +w.at.toFixed(2), +w.end.toFixed(2)]), [['Ship', 0, 0.4], ['it', 0.5, 0.7], ['now', 0.9, 1.2]]);
});

test('estimated words fill the speech span in order', () => {
  const ws = estimateWords('One command, a launch video.', { at: 0.5, end: 2.5 });
  assert.deepEqual(ws.map((w) => w.w), ['One', 'command', 'a', 'launch', 'video']);
  assert.ok(ws[0].at === 0.5 && ws.at(-1).end <= 2.5 + 1e-9);
  for (let i = 1; i < ws.length; i++) assert.ok(ws[i].at >= ws[i - 1].end - 1e-9);
});

test('speech bounds skip leading and trailing silence', { skip: !hasFfmpeg && 'no ffmpeg' }, () => {
  const s = new Float32Array(RATE); for (let i = RATE * 0.3; i < RATE * 0.7; i++) s[i] = 0.3 * Math.sin(i / 10);
  const b = speechBounds(decode(wav(s)));
  assert.ok(Math.abs(b.at - 0.3) < 0.011 && Math.abs(b.end - 0.7) < 0.011, JSON.stringify(b));
});

test('generateVoice: lines on their beats, word timings, cache, files, checks', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 180000 }, async () => {
  const { server, calls, url } = await mockEleven();
  const env = { ...process.env };
  process.env.ELEVENLABS_BASE_URL = url;
  process.env.ELEVENLABS_API_KEY = 'test-key';
  try {
    const dir = mkdtempSync(join(tmpdir(), 'tk-voice-'));
    const sb = storyboard(dir, [
      { at: 0, end: 4, role: 'hook', mood: 'build', vo: 'Describe the form you need.' },
      { at: 4, end: 9, role: 'moment', mood: 'drive', vo: ['It builds itself.', 'Then you share it.'] },
      { at: 9, end: 12, role: 'proof', mood: 'drive' },
      { at: 12, end: 14, role: 'end', mood: 'resolve', vo: 'Forms from one sentence, typed by you, shared with everyone you know today.' },
    ], { music: { drop: 13 } });
    const res = await generateVoice(sb, { voice: 'Ada' });
    const { map } = res;
    assert.equal(map.lines.length, 4);
    assert.equal(map.provider, 'elevenlabs');
    // the hook's line starts the classic lead (0.3 s) after its beat; its first word starts there
    assert.equal(map.lines[0].at, 0.3);
    assert.equal(map.lines[0].words[0].w, 'Describe');
    assert.ok(Math.abs(map.lines[0].words[0].at - 0.3) < 0.002);
    // a line ends on its last word's last letter (the full stop after it isn't spoken)
    assert.equal(map.lines[0].end, map.lines[0].words.at(-1).end);
    assert.ok(Math.abs(map.lines[0].end - (0.3 + (1.5 * 26) / 27)) < 0.01, `end ${map.lines[0].end}`);
    // two lines in one beat follow each other; the second beat's first line starts on its beat
    assert.equal(map.lines[1].at, 4.3);
    assert.ok(map.lines[2].at >= map.lines[1].end + 0.2);
    assert.equal(map.lines[1].beat, 1); assert.equal(map.lines[2].beat, 1);
    assert.ok(map.pauses.length >= 2);
    assert.equal(map.lines[0].estimated, false);
    // the voice resolved by name; context sent for continuity
    const tts = calls.filter((c) => c.url.includes('text-to-speech'));
    assert.equal(tts.length, 4);
    assert.ok(tts.every((c) => c.url.includes('/AAAAAAAAAAAAAAAAAAAA/')));
    assert.equal(tts[1].body.previous_text, 'Describe the form you need.');
    assert.equal(tts[0].body.voice_settings.speed, 1);
    // checks: the last line is long for 2 s and runs past the video; the drop lands mid-line
    assert.ok(res.notes.some((n) => /past its beat/.test(n)), res.notes.join('\n'));
    assert.ok(res.notes.some((n) => /drop at 13 s/.test(n)), res.notes.join('\n'));
    // the track is the video's length, with the line where the map says
    assert.equal(res.track.length, Math.round(14 * RATE));
    const files = writeVoice(res);
    const back = readVoiceMap(files.map);
    assert.deepEqual(back.lines.map((l) => l.text), map.lines.map((l) => l.text));
    assert.match(readFileSync(files.srt, 'utf8'), /^1\n00:00:00,300 --> /);
    const b = speechBounds(decode(readFileSync(files.wav)).subarray(0, 4 * RATE));
    assert.ok(Math.abs(b.at - 0.3) < 0.03, `voice starts at ${b.at}`);
    // a second run reads every line from the cache
    const before = calls.length;
    const again = await generateVoice(sb, { voice: 'Ada' });
    assert.equal(calls.length, before);
    assert.deepEqual(again.map, map);
    // a changed line is generated again, with its neighbours (their context changed)
    const j = JSON.parse(readFileSync(sb, 'utf8')); j.beats[0].vo = 'Say the form you need.'; writeFileSync(sb, JSON.stringify(j));
    await generateVoice(sb, { voice: 'Ada' });
    assert.equal(calls.filter((c) => c.url.includes('text-to-speech')).length, 4 + 2);
  } finally {
    server.close();
    process.env = env;
  }
});

test('a missing or refused key says what to do', { timeout: 30000 }, async () => {
  const env = { ...process.env };
  const { server, url } = await mockEleven();
  try {
    const dir = mkdtempSync(join(tmpdir(), 'tk-voice-'));
    const sb = storyboard(dir, [{ at: 0, end: 4, role: 'hook', mood: 'build', vo: 'Hello there.' }]);
    delete process.env.ELEVENLABS_API_KEY;
    process.env.ELEVENLABS_BASE_URL = url;
    await assert.rejects(generateVoice(sb), /ELEVENLABS_API_KEY/);
    process.env.ELEVENLABS_API_KEY = 'wrong';
    await assert.rejects(generateVoice(sb), /refused the request/);
  } finally { server.close(); process.env = env; }
});

test('a storyboard without vo lines is an error that says how to add them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tk-voice-'));
  const sb = storyboard(dir, [{ at: 0, end: 4, role: 'hook', mood: 'build' }]);
  return assert.rejects(generateVoice(sb), /"vo"/);
});

test('checks: fast lines and lines past the video', () => {
  const words = (n, at, end) => Array.from({ length: n }, (_, i) => ({ w: 'w' + i, at: at + ((end - at) * i) / n, end: at + ((end - at) * (i + 1)) / n }));
  const map = { style: 'keynote', duration: 10, lines: [{ text: 'a b c d e f g h', at: 1, end: 2, words: words(8, 1, 2) }, { text: 'end', at: 9.5, end: 9.95, words: words(1, 9.5, 9.95) }] };
  const notes = checkVoice(map);
  assert.ok(notes.some((n) => /8\.0 words\/s \(keynote: at most 3\.6\)/.test(n)), notes.join('\n'));
  assert.ok(notes.some((n) => /past the end of the video/.test(n)), notes.join('\n'));
});

test('subtitles: times, and long lines split in two', () => {
  const s = srt({ lines: [{ text: 'Short one.', at: 1.25, end: 2 }, { text: 'A much longer line that has to wrap onto a second row here.', at: 62.5, end: 66 }] });
  assert.match(s, /^1\n00:00:01,250 --> 00:00:02,400\nShort one\.\n/);
  assert.match(s, /2\n00:01:02,500 --> 00:01:06,400\nA much longer line that has\nto wrap onto a second row here\.\n/);
});

test('the mix ducks the music under the voice and plays in ffmpeg', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 60000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'tk-mix-'));
  const tone = (f, name, d, vol) => { const p = join(dir, name); const r = spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=f=${f}:d=${d}`, '-af', `volume=${vol}`, p]); assert.equal(r.status, 0); return p; };
  const music = tone(110, 'music.wav', 6, 0.3);
  // speech only from 2 to 4 s
  const s = new Float32Array(6 * RATE); for (let i = 2 * RATE; i < 4 * RATE; i++) s[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / RATE);
  const voicePath = join(dir, 'voice.wav'); writeFileSync(voicePath, wav(s));
  const p = mixPlan({ duration: 6, firstInput: 0, sfxWav: null, music: { mode: 'generate', wav: music }, voice: { wav: voicePath, gain: 1 }, final: finalGain(0) });
  assert.ok(p.measurable);
  assert.match(p.filter, /\[vokey\]sidechaincompress/);
  const out = join(dir, 'mix.wav');
  const r = spawnSync(ffmpeg, ['-y', '-loglevel', 'error', ...p.args, '-filter_complex', p.filter, '-map', '[aout]', out]);
  assert.equal(r.status, 0, String(r.stderr));
  // the 110 Hz music (isolated with a steep low-pass) is quieter while the voice speaks than before it
  const low = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', out, '-af', 'lowpass=f=160,lowpass=f=160,lowpass=f=160', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', 'pipe:1'], { maxBuffer: 1 << 28 }).stdout;
  const mixed = new Float32Array(low.buffer.slice(low.byteOffset, low.byteOffset + low.byteLength));
  const lowLevel = (from, to) => { let acc = 0, n = 0; for (let i = Math.round(from * RATE); i < Math.round(to * RATE); i++, n++) acc += mixed[i] ** 2; return Math.sqrt(acc / n); };
  assert.ok(lowLevel(2.6, 3.8) < 0.7 * lowLevel(0.5, 1.8), `ducked ${lowLevel(2.6, 3.8)} vs open ${lowLevel(0.5, 1.8)}`);
});

test('a voiceover that is mostly silence still lands at the speech level', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 60000 }, () => {
  // 3 short "lines" in 20 s, quiet: one-pass loudnorm left speech like this ~9 dB short of -13 LUFS
  const dir = mkdtempSync(join(tmpdir(), 'tk-vlevel-'));
  const src = join(dir, 'voice.wav');
  const r = spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=330:d=1.5',
    '-f', 'lavfi', '-i', 'sine=f=330:d=1.5', '-f', 'lavfi', '-i', 'sine=f=330:d=1.5', '-filter_complex',
    '[0:a]volume=0.04,apad=pad_dur=5[a];[1:a]volume=0.04,apad=pad_dur=5[b];[2:a]volume=0.04,apad=pad_dur=5[c];[a][b][c]concat=n=3:v=0:a=1[o]', '-map', '[o]', '-ar', '48000', '-ac', '1', src]);
  assert.equal(r.status, 0);
  const lufs = measureLufs(ffmpeg, src);
  assert.ok(lufs < -25, `quiet source (${lufs})`);
  const p = mixPlan({ duration: 19.5, firstInput: 0, sfxWav: null, music: { mode: 'none' }, voice: { wav: src, gain: 1, level: voiceLevel(ffmpeg, src) }, final: 'anull' });
  assert.doesNotMatch(p.filter, /loudnorm/);
  const out = join(dir, 'out.wav');
  assert.equal(spawnSync(ffmpeg, ['-y', '-loglevel', 'error', ...p.args, '-filter_complex', p.filter, '-map', '[aout]', out]).status, 0);
  const level = measureLufs(ffmpeg, out);
  assert.ok(Math.abs(level - -13) < 1.5, `speech at ${level} LUFS, want about -13`);
});

test('the voice is set over the music it sits on', { skip: !hasFfmpeg && 'no ffmpeg', timeout: 60000 }, () => {
  assert.equal(voiceTarget(ffmpeg, { mode: 'track' }), -13);
  assert.equal(voiceTarget(ffmpeg, { mode: 'none' }), -13);
  assert.equal(voiceTarget(ffmpeg, null), -13);
  // a hot generated score: the voice goes up with it, 4 dB over the bed
  const dir = mkdtempSync(join(tmpdir(), 'tk-vtarget-'));
  const music = join(dir, 'music.wav');
  assert.equal(spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=f=110:d=4', '-af', 'volume=0.6', music]).status, 0);
  const I = measureLufs(ffmpeg, music);
  assert.ok(Math.abs(voiceTarget(ffmpeg, { mode: 'generate', wav: music }) - (I + 4)) < 0.01);
  assert.ok(Math.abs(voiceTarget(ffmpeg, { mode: 'generate', wav: music, gain: 0.5 }) - (I + 4 - 6.02)) < 0.05);
});
