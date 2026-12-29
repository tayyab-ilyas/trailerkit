// Drives a trailerkit page (see docs/page-contract.md) frame by frame in a headless browser.
// Seeking is deterministic, so slow machines never drop frames.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import ffmpegStatic from 'ffmpeg-static';
import { PROTOCOL_TIMEOUT, findBrowser, launchArgs, openUrl } from './browser.mjs';
import { mixPlan, MUSIC_MODES, MEASURE, TARGET_LUFS, finalGain, voiceLevel, measureLufs, mediaGain } from './audio.mjs';
import { checkMediaClips, writeMediaAudio } from './media.mjs';
import { isMediaClip } from './edit.mjs';
import { analyzeMusic, scoreFromRef } from './musicref.mjs';
import { planSync, pageDrop } from './sync.mjs';
import { analyzeTrack, steadyBeat } from './beatmap.mjs';
import { syncScore } from './syncscore.mjs';
import { srt } from './voice.mjs';
import { storyboardBeats, mergeBeats, loadedBeats, findBeat, beatShots } from './scenes.mjs';
import { sizeQuery, withSuffix } from './formats.mjs';
import { readEdit, editNeeds, injectEdit, checkApplied, voiceClipsFilter, remapVoiceMap, editedDrop } from './applyedit.mjs';
import { spawnSync } from 'node:child_process';

export const ffmpegPath = () => {
  const p = process.env.FFMPEG_PATH ?? ffmpegStatic;
  if (!p || !existsSync(p)) throw new Error('ffmpeg not found. Reinstall dependencies or set FFMPEG_PATH.');
  return p;
};

/**
 * Opens the page with ?render=1 and waits for it to be ready. `size` ({ width, height }, see
 * formats.mjs) asks the page for that frame size with ?size=WxH; a page that pins its own size
 * (create({ width, height })) is an error then, so a "vertical" cut is never silently 16:9.
 * `edit` (see readEdit) is the studio's edit: injected before the page's scripts run, with its
 * score and the pack files it needs (applyedit.mjs); the page then reports the edited length.
 * A score made here (a preset's, or --music-ref's) is made for the page's own length.
 */
export async function openPage(pagePath, errors, { scoreFor, onPage, captions, size, edit: which } = {}) {
  const file = resolve(pagePath);
  if (!existsSync(file)) throw new Error(`No such page: ${file}`);
  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: true,
    protocolTimeout: PROTOCOL_TIMEOUT,
    args: ['--hide-scrollbars', '--force-device-scale-factor=1', '--autoplay-policy=no-user-gesture-required', ...launchArgs()],
  });
  const page = await browser.newPage();
  page.on('pageerror', (e) => (errors ? errors.push(e.message) : console.error('page error:', e.message)));
  await page.setViewport({ width: size?.width ?? 1920, height: size?.height ?? 1080, deviceScaleFactor: 1 });
  onPage?.(page);
  const E = readEdit(pagePath, which);
  let inject = null;
  // footage: every media clip's file is there, and its clips inside it
  if (E?.edit.clips.some(isMediaClip)) {
    try { E.media = checkMediaClips(pagePath, E.edit); } catch (e) { await browser.close(); throw new Error(`${E.file}: ${e.message}`); }
  }
  if (E) {
    const needs = editNeeds(pagePath, E.edit);
    // a reference song (--music-ref) is asked for on the command line, so it wins over the edit's score
    const own = !scoreFor;
    inject = () => page.evaluateOnNewDocument(injectEdit, { edit: E.edit, score: own ? needs.score : null, assets: needs.assets });
    scoreFor ??= needs.scoreFor;
    E.notes = needs.notes;
    // a score to make is made for the page's own length (the runtime places it through the clips),
    // so the first load is then the page as it is
    if (!scoreFor) await inject();
  }
  const query = '?render=1' + (size ? `&size=${sizeQuery(size)}` : '');
  const load = async () => {
    // captions: true burns in the voice's captions (reel.captions) on a page without its own, false leaves them out
    await openUrl(page, pathToFileURL(file).href + query + (captions == null ? '' : `&captions=${captions ? 1 : 0}`));
    await page.waitForFunction('window.trailerkit && window.trailerkit.ready', { timeout: 120000 }).catch(() => {
      throw new Error('Page never set window.trailerkit.ready. See docs/page-contract.md.');
    });
    return page.evaluate(() => ({ W: window.trailerkit.W, H: window.trailerkit.H, DURATION: window.trailerkit.DURATION }));
  };
  let { W, H, DURATION } = await load();
  let score = null;
  if (scoreFor) {
    // the score depends on the video's length, so load once to read it, then again with the score in place
    score = scoreFor(DURATION);
    await page.evaluateOnNewDocument((s) => { window.__trailerkitScore = s; }, score.score);
    if (inject) await inject();
    ({ W, H, DURATION } = await load());
  }
  if (size && (W !== size.width || H !== size.height)) {
    await browser.close();
    throw new Error(`Asked for ${size.width}×${size.height}, but the page is ${W}×${H}: it pins its size (Trailerkit.create({ width, height })) or sets window.trailerkit.W/H itself. ` +
      'Remove width and height from create() so the renderer can choose the frame, and lay the page out for both shapes with reel.portrait (see docs/components.md, "Vertical and square").');
  }
  if (E) {
    try { checkApplied(E, DURATION); } catch (e) { await browser.close(); throw e; }
  }
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  const seek = (t) =>
    page.evaluate(async (t) => {
      await window.trailerkit.seek(t); // waits for <video> clips to finish seeking
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await window.trailerkit.seek(t);
    }, t);
  return { browser, page, seek, W, H, DURATION, score, edit: E };
}

/** What the page says about its sound: its music choice, which stems it has, its voice and voice map. */
export const soundInfo = (page) => page.evaluate(() => {
  const L = window.trailerkit;
  return { music: L.music ?? null, hasMusic: !!L.stems?.music, hasSfx: !!L.stems?.sfx, voice: L.voice ?? null, voiceMap: L.voiceMap ?? null };
});

/** The music to mix: the page's choice (its src relative to the page) with `override` on top (src relative to the cwd). */
export function resolveMusic(info, pagePath, override = {}) {
  const music = { mode: info.hasMusic ? 'generate' : 'none', start: 0, gain: 1, ...(info.music ?? {}) };
  if (music.src) music.src = resolve(dirname(resolve(pagePath)), music.src);
  for (const [k, v] of Object.entries(override)) if (v != null) music[k] = k === 'src' ? resolve(v) : v;
  if (!MUSIC_MODES.includes(music.mode)) throw new Error(`Unknown music mode "${music.mode}". Use ${MUSIC_MODES.join(', ')}.`);
  if (music.mode === 'track') {
    if (!music.src) throw new Error('Music mode "track" needs a file: --music path/to/song.mp3');
    if (!existsSync(music.src)) throw new Error(`Music file not found: ${music.src}`);
  }
  return music;
}

/** The voiceover to mix, `{ wav, gain }`, or null: the page's (reel.voice, src relative to the page) unless overridden. */
export function resolveVoice(info, pagePath, voiceOver) {
  if (voiceOver === false) return null;
  const v = voiceOver?.src ? { gain: 1, ...voiceOver, src: resolve(voiceOver.src) } : info.voice?.src ? { gain: 1, ...info.voice, src: resolve(dirname(resolve(pagePath)), info.voice.src) } : null;
  if (v && voiceOver?.gain != null) v.gain = voiceOver.gain;
  if (!v) return null;
  if (!existsSync(v.src)) throw new Error(`Voice file not found: ${v.src} (make it with trailerkit voice storyboard.json, in the page's folder)`);
  return { wav: v.src, gain: v.gain };
}

/** Writes one of the page's stems ('music' or 'sfx') as `<dir>/<name>.wav`; null if the page has none. */
export async function writeStem(page, name, dir) {
  const b64 = await page.evaluate((name) => window.trailerkit.stems[name](), name);
  if (!b64) return null;
  const file = join(dir, `${name}.wav`);
  writeFileSync(file, Buffer.from(b64, 'base64'));
  return file;
}

/**
 * The soundtrack's filter graph (audio.mjs) with its loudness gain in place. A mix with music or a
 * voice is measured over its whole length (pass 1, audio inputs only, so they start at index 0);
 * pass 2 applies one fixed gain to reach the target, which keeps builds and drops intact. `gainDb`
 * is that gain (null for effects alone). `firstInput` is where the audio inputs start in the final
 * ffmpeg command. `keepFinal` gives an effects-only mix the same final stage (see mixPlan).
 */
export function loudMix(ffmpeg, { duration, sfxWav, music, voice, media, keepFinal }, firstInput, gainDb) {
  // the speech level, so the mix sets the voice with one exact gain
  if (voice?.wav && voice.level === undefined) voice = { ...voice, level: voiceLevel(ffmpeg, voice.wav) };
  // the footage's own sound at its level (MEDIA_LUFS)
  if (media?.wav && media.gainDb === undefined) media = { ...media, gainDb: mediaGain(measureLufs(ffmpeg, media.wav)) };
  const plan = (first, final) => mixPlan({ duration, firstInput: first, sfxWav, music, voice, media, final, keepFinal });
  if (gainDb != null) return { ...plan(firstInput, finalGain(gainDb)), gainDb };
  const mix = plan(firstInput, MEASURE);
  if (!(mix.filter && mix.measurable)) return { ...mix, gainDb: null };
  const measure = (final) => {
    const p = plan(0, final);
    const res = spawnSync(ffmpeg, ['-hide_banner', '-nostats', ...p.args, '-filter_complex', p.filter, '-map', '[aout]', '-f', 'null', '-'], { encoding: 'utf8' });
    const I = Number((String(res.stderr).match(/Integrated loudness:\s*I:\s*(-?[\d.]+) LUFS/) || [])[1]);
    if (!Number.isFinite(I)) throw new Error('Could not measure the soundtrack loudness:\n' + String(res.stderr).slice(-600));
    return I;
  };
  const I = measure(MEASURE);
  let gain = I > -70 ? TARGET_LUFS - I : 0;
  // the limiter shaves peaks after the gain; measure once more with it in place and make up the difference
  gain += Math.min(3, Math.max(0, TARGET_LUFS - measure(`${finalGain(gain)},${MEASURE}`)));
  return { ...plan(firstInput, finalGain(gain)), gainDb: gain };
}

/**
 * The drop of an edited page in video time, for --sync. The page's tracks (api.studio) say it
 * when the runtime has them; else the edit's own score.drop (video time), else the page's drop
 * (page time, as is a preset's score, made for the page's own length) at its first showing.
 */
async function syncDrop(page, pageScore, edit, native) {
  const tracked = await page.evaluate(() => { const s = window.trailerkit.studio; return s?.tracks ? { drop: s.tracks().score?.drop ?? null } : null; }).catch(() => null);
  if (tracked) return tracked.drop;
  return editedDrop(pageDrop(pageScore), edit, native ?? undefined);
}

const stamp = (t) => `t${Number(t).toFixed(2).replace('.', '_')}.png`;

/**
 * A video's beats, numbered from 1, with `notes` where the page and the storyboard disagree.
 * `path` is storyboard.json (read as it is) or a page (opened: its reel.scene blocks, merged with
 * `storyboard` or the storyboard.json next to it).
 */
export async function listBeats(path, { storyboard, edit } = {}) {
  if (/\.json$/i.test(path)) return { ...mergeBeats(storyboardBeats(path)), storyboard: resolve(path) };
  const errors = [];
  const { browser, page, edit: E } = await openPage(path, errors, { edit });
  try {
    return { ...(await loadedBeats(page, path, storyboard)), errors, edit: E };
  } finally {
    await browser.close();
  }
}

/** `<out>-<id>.mp4` for a beat's preview render. */
export const beatOut = (out, id) => out.replace(/(\.[^.\\/]+)?$/, (ext) => `-${id}${ext || '.mp4'}`);

/**
 * Saves a still per time plus a labelled contact sheet. `times` holds seconds or { t, label }.
 * `beat` (an id, a number or words from it; see scenes.mjs) adds stills across that one beat and
 * names the sheet `sheet-<id>.png`; its times come from the page's reel.scene blocks, else from
 * `storyboard` (default: storyboard.json next to the page).
 * Returns { sheet, errors } where errors are the page's uncaught errors.
 */
export async function snap(pagePath, times, { outDir = 'out', captions, onProgress, beat, storyboard, size, edit } = {}) {
  let shots = times.map((x) => (typeof x === 'object' ? x : { t: Number(x), label: `${x}s` }));
  const errors = [];
  const { browser, page, seek, W, H, DURATION, edit: E } = await openPage(pagePath, errors, { captions, size, edit });
  try {
    let found = null, beatNotes = [];
    if (beat != null) {
      const r = await loadedBeats(page, pagePath, storyboard);
      found = findBeat(r.beats, beat);
      beatNotes = r.notes;
      shots = [...beatShots(found, DURATION), ...shots];
    }
    // another shape's stills sit next to the page's own: snaps-vertical/ and sheet-vertical.png
    const dir = join(outDir, withSuffix('snaps', size?.suffix));
    mkdirSync(dir, { recursive: true });
    for (const [i, { t }] of shots.entries()) {
      if (!(t >= 0)) throw new Error(`Not a time in seconds: ${t}`);
      await seek(t);
      await page.screenshot({ path: join(dir, stamp(t)) });
      onProgress?.(i + 1, shots.length);
    }
    // a page with a voice: its checks (cuts inside words, the drop mid-line), measured at rest and
    // before the sheet's tab opens (a page in a background tab gets no animation frames)
    await seek(0);
    const voiceNotes = await page.evaluate(() => window.trailerkit.voiceReport?.()?.notes ?? []).catch(() => []);
    const cw = W >= H ? 640 : 360, ch = Math.round((cw * H) / W), cols = Math.min(W >= H ? 3 : 5, shots.length);
    const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
    const cells = shots
      .map(({ t, label }) => `<figure><img src="data:image/png;base64,${readFileSync(join(dir, stamp(t))).toString('base64')}"><figcaption>${esc(label)}</figcaption></figure>`)
      .join('');
    const sheetPage = await browser.newPage();
    await sheetPage.setViewport({ width: cols * cw, height: Math.ceil(shots.length / cols) * ch });
    await sheetPage.setContent(
      `<style>body{margin:0;display:grid;grid-template-columns:repeat(${cols},${cw}px);background:#222}figure{margin:0;position:relative}img{width:${cw}px;height:${ch}px;display:block;outline:1px solid #444;outline-offset:-1px}figcaption{position:absolute;left:6px;top:4px;color:#fff;background:#000a;font:16px sans-serif;padding:2px 6px}</style>${cells}`,
      { waitUntil: 'load' },
    );
    const sheet = join(outDir, withSuffix(found ? `sheet-${found.id}` : 'sheet', size?.suffix) + '.png');
    await sheetPage.screenshot({ path: sheet, fullPage: true });
    return { sheet, errors, voiceNotes, beat: found, beatNotes, width: W, height: H, edit: E, stills: shots.map(({ t, label }) => ({ t, label, path: join(dir, stamp(t)) })) };
  } finally {
    await browser.close();
  }
}

/**
 * A quick look at an edited video (the studio's agent tools): frames at `shots` ([{ t, label }],
 * video seconds), each `width` px wide, laid out on one labelled contact sheet (JPEG) in the same
 * browser. `edit` as for openPage. Times past the end show the last frame.
 * → { sheet (Buffer), width, height, W, H, DURATION, errors, times }
 */
export async function look(pagePath, shots, { edit, width = 640, quality = 80 } = {}) {
  const errors = [];
  const { browser, page, seek, W, H, DURATION } = await openPage(pagePath, errors, { edit });
  try {
    const w = Math.max(160, Math.min(1920, Math.round(width))), h = Math.round((w * H) / W);
    await page.setViewport({ width: W, height: H, deviceScaleFactor: w / W });
    const last = Math.max(0, DURATION - 1 / 60);
    const frames = [];
    for (const s of shots) {
      const t = Math.min(Math.max(0, s.t), last);
      await seek(t);
      frames.push({ t, label: s.label, data: (await page.screenshot({ type: 'jpeg', quality })).toString('base64') });
    }
    const cols = Math.min(frames.length, w >= 900 ? 2 : 3), rows = Math.ceil(frames.length / cols);
    const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
    const sheetPage = await browser.newPage();
    await sheetPage.setViewport({ width: cols * w, height: rows * h, deviceScaleFactor: 1 });
    await sheetPage.setContent(`<style>body{margin:0;display:grid;grid-template-columns:repeat(${cols},${w}px);background:#222}figure{margin:0;position:relative}img{width:${w}px;height:${h}px;display:block;outline:1px solid #444;outline-offset:-1px}figcaption{position:absolute;left:6px;top:4px;color:#fff;background:#000b;font:${w < 400 ? 12 : 15}px sans-serif;padding:2px 6px}</style>` +
      frames.map((f) => `<figure><img src="data:image/jpeg;base64,${f.data}"><figcaption>${esc(f.label)}</figcaption></figure>`).join(''), { waitUntil: 'load' });
    const sheet = await sheetPage.screenshot({ type: 'jpeg', quality, fullPage: true });
    return { sheet: Buffer.from(sheet), width: w, height: h, W, H, DURATION, errors, times: frames.map((f) => f.t) };
  } finally {
    await browser.close();
  }
}

/**
 * Renders the whole timeline (or `frames` frames) to an MP4 and mixes its soundtrack.
 * `music` overrides the page's `window.trailerkit.music`: { mode: 'generate'|'track'|'none', src, start, gain }.
 * A `src` given here is relative to the working directory; one set by the page is relative to the page.
 * `sfx: false` drops the page's effects stem.
 * `musicRef: { src, start, genre }` re-shapes the page's generated score after a reference song's
 * tempo, key, scale, energy and drop (see musicref.mjs); none of the song's audio is used.
 * `motionBlur: n` (2-16) captures n sub-frames spread over the shutter and blends them into each
 * frame, like a camera's motion blur; `shutter` is the fraction of a frame the shutter is open
 * (default 0.5, a 180° shutter). Rendering takes about n times as long.
 * `sync: true` (with a music track) fits the page to the track: the page plays slightly faster or
 * slower so its beats land on the song's, and the song starts where the page's drop lands on one of
 * its drops (see sync.mjs). The video's length changes by the same small factor.
 * `voice: { src, gain }` overrides the page's voiceover (`reel.voice(map)`); `voice: false` leaves it out.
 * A page with a voice map also gets subtitles: `<out>.srt` next to the MP4.
 * `captions: true` burns the voice's captions into the picture (reel.captions with its defaults)
 * when the page has a voice map but no captions of its own; `captions: false` leaves out the
 * page's own. The .srt is written either way.
 * `beat` renders just that beat (an id, a number or words from it; see scenes.mjs), with its slice
 * of the soundtrack at the full video's level, to `<out>-<id>.mp4`; `storyboard` as for snap().
 * `size: { width, height }` renders the page at that frame size (see openPage and formats.mjs);
 * `out` is used as given.
 * `edit` is the studio's edit (edit.json next to the page by default; false for none, or another
 * file's path; see applyedit.mjs). The page plays the edited timeline; the voice is cut and
 * retimed to the clips here, the subtitles follow it, and its mutes drop effects, music or voice.
 */
export async function render(pagePath, { out = 'out/video.mp4', fps = 30, frames, music: override = {}, musicRef, sfx: withSfx = true, voice: voiceOver, motionBlur = 0, shutter = 0.5, sync = false, captions, beat, storyboard, size, edit, onProgress } = {}) {
  const S = Math.round(Number(motionBlur) || 0);
  if (S === 1 || S < 0 || S > 16) throw new Error('motion blur takes 2 to 16 sub-frames (or 0 for none)');
  if (!(shutter > 0 && shutter <= 1)) throw new Error('shutter must be more than 0 and at most 1 (a fraction of a frame)');
  const ffmpeg = ffmpegPath();
  let scoreFor;
  if (musicRef?.src) {
    const ref = analyzeMusic(musicRef.src);
    scoreFor = (duration) => scoreFromRef(ref, { duration, start: musicRef.start, genre: musicRef.genre, bpm: musicRef.bpm });
  }
  const { browser, page, seek, W, H, DURATION, score: refScore, edit: E } = await openPage(pagePath, undefined, { scoreFor, captions, size, edit });
  const clips = E?.edit.clips ?? [], mute = E?.edit.mute ?? {};
  const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-'));
  try {
    // one beat: its span of the page, written next to the full video's file
    let span = null;
    if (beat != null) {
      span = findBeat((await loadedBeats(page, pagePath, storyboard)).beats, beat);
      out = beatOut(out, span.id);
    }
    mkdirSync(dirname(resolve(out)), { recursive: true });

    // ---- soundtrack
    const info = await soundInfo(page);
    // the edit's mutes: music unless the command line names some, the page's own voice
    const music = resolveMusic(info, pagePath, mute.music && override.mode == null ? { ...override, mode: 'none' } : override);
    // ---- the voiceover: the page's (reel.voice) unless overridden; its src is relative to the page
    const pageVoice = !voiceOver?.src;
    let voice = mute.voice && pageVoice ? null : resolveVoice(info, pagePath, voiceOver);
    const stem = (name) => writeStem(page, name, tmp);
    // the page's voice is in page time: each clip plays its range of it, at its speed (another
    // voice file, --voice, is already in video time)
    const native = clips.length ? await page.evaluate(() => window.trailerkit.studio?.native?.duration ?? null).catch(() => null) : null;
    if (voice && pageVoice && clips.length) {
      const cut = join(tmp, 'voice-edit.wav');
      const res = spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', voice.wav, '-filter_complex', voiceClipsFilter(clips, { native: native ?? undefined }), '-map', '[vo]', cut], { encoding: 'utf8' });
      if (res.status) throw new Error('Could not cut the voice to the edit\'s clips:\n' + res.stderr);
      voice = { ...voice, wav: cut };
    }
    // ---- fit the page to the user's track: page seconds per video second, and where the song starts
    let rate = 1, synced = null;
    if (sync) {
      if (music.mode !== 'track') throw new Error('--sync fits the video to your own track: use it with --music song.mp3');
      // the refined grid: beats on the actual hits, drops on their impact (beatmap.mjs)
      const song = analyzeTrack(music.src);
      if (!steadyBeat(song)) console.warn(`${music.src} has no steady beat (grid fit ${song.fit}; music scores 0.15 and up): --sync will place the drop, but the cuts won't land on a groove.`);
      const pageScore = await page.evaluate(() => window.trailerkit.score ?? null);
      if (!pageScore) throw new Error('--sync needs a page with a score (its bpm is the beat grid the page was built on)');
      synced = planSync({ bpm: pageScore.bpm, drop: clips.length ? await syncDrop(page, pageScore, E.edit, native) : pageDrop(pageScore), duration: DURATION }, song, { start: override.start != null ? music.start : undefined });
      rate = synced.rate;
      music.start = synced.start;
    }
    const total = Math.round((DURATION / rate) * fps);
    const f0 = span ? Math.min(total - 1, Math.round((span.at / rate) * fps)) : 0;
    const n = frames ?? (span ? Math.max(1, Math.min(total, Math.round((span.end / rate) * fps)) - f0) : total);
    let sfxWav = withSfx && !mute.sfx && info.hasSfx ? await stem('sfx') : null;
    if (sfxWav && rate !== 1) {
      // effects follow the page's clock; atempo keeps their pitch
      const fast = join(tmp, 'sfx-sync.wav');
      const res = spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', sfxWav, '-filter:a', `atempo=${rate.toFixed(5)}`, fast], { encoding: 'utf8' });
      if (res.status) throw new Error('Could not retime the effects:\n' + res.stderr);
      sfxWav = fast;
    }
    if (voice && rate !== 1) {
      const fast = join(tmp, 'voice-sync.wav');
      const res = spawnSync(ffmpeg, ['-y', '-loglevel', 'error', '-i', voice.wav, '-filter:a', `atempo=${rate.toFixed(5)}`, fast], { encoding: 'utf8' });
      if (res.status) throw new Error('Could not retime the voice:\n' + res.stderr);
      voice = { ...voice, wav: fast };
    }
    if (music.mode === 'generate') {
      music.wav = info.hasMusic ? await stem('music') : null;
      if (!music.wav) {
        console.warn('This page has no generated music; rendering without music.');
        music.mode = 'none';
      }
    }
    // the footage's own sound, in video time, unless the edit mutes it (mute.media)
    let media = null;
    if (clips.some(isMediaClip) && !mute.media && rate === 1) {
      const wav = writeMediaAudio(pagePath, clips, { duration: DURATION, out: join(tmp, 'media.wav'), ffmpeg });
      if (wav) media = { wav };
    } else if (clips.some(isMediaClip) && !mute.media) console.warn('--sync retimes the page to your track; the footage plays without its own sound.');
    let mix = loudMix(ffmpeg, { duration: span ? total / fps : n / fps, sfxWav, music, voice, media }, 1);
    if (span && mix.filter) {
      // the beat's slice of the whole mix, so it sounds as it will in the video; a short fade at each end so the cut doesn't click
      const a = f0 / fps, len = n / fps, fd = Math.min(0.02, len / 4);
      mix = { ...mix, filter: mix.filter.replace(/\[aout\]$/, '[afull]') +
        `;[afull]atrim=${a.toFixed(4)}:${(a + len).toFixed(4)},asetpts=PTS-STARTPTS,afade=t=in:d=${fd},afade=t=out:st=${(len - fd).toFixed(4)}:d=${fd}[aout]` };
    }

    // ---- encode
    // with motion blur, S sub-frames come in per frame: tmix averages each run of S, select keeps the
    // last of every run (the full average), and setpts puts the result back on the frame grid
    const subs = S || 1;
    const args = ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(fps * subs), '-i', '-', ...mix.args];
    const vf = S ? `[0:v]tmix=frames=${S},select=eq(mod(n\\,${S})\\,${S - 1}),setpts=N/(${fps}*TB)[vout]` : null;
    const filter = [vf, mix.filter].filter(Boolean).join(';');
    if (filter) args.push('-filter_complex', filter, '-map', vf ? '[vout]' : '0:v');
    if (mix.filter) args.push('-map', '[aout]', '-c:a', 'aac', '-b:a', '192k');
    args.push('-r', String(fps));
    args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out);

    // stdout stays clean: the MCP server speaks its protocol on it
    const ff = spawn(ffmpeg, args, { stdio: ['pipe', 'ignore', 'inherit'] });
    const done = new Promise((res, rej) => ff.on('close', (c) => (c ? rej(new Error('ffmpeg exited ' + c)) : res())));
    // hard cuts (page time): a frame's shutter never spans one, so a cut stays crisp under motion blur
    const cuts = S ? await page.evaluate(() => window.trailerkit.cuts?.() ?? []) : [];
    for (let i = 0; i < n; i++) {
      const f = f0 + i;
      let lo = (f - 0.5 * shutter) / fps * rate, hi = (f + 0.5 * shutter) / fps * rate;
      const tf = (f / fps) * rate;
      for (const c of cuts) {
        if (c <= lo || c > hi) continue;
        if (c <= tf) lo = c; else hi = c - 1e-4;
      }
      for (let k = 0; k < subs; k++) {
        // sub-frames are centred on the frame's time, so a blurred frame lines up with an unblurred one
        const t = S ? lo + (k / (S - 1)) * (hi - lo) : tf;
        await seek(Math.min(DURATION, Math.max(0, t)));
        const img = await page.screenshot({ type: 'jpeg', quality: 94 });
        if (!ff.stdin.write(img)) await new Promise((r) => ff.stdin.once('drain', r));
      }
      onProgress?.(i + 1, n);
    }
    ff.stdin.end();
    await done;
    // a page built on a beat map (reel.react): measure how the finished picture moves with the song
    let beatSync = null;
    const map = rate === 1 && !span && !clips.length ? await page.evaluate(() => window.trailerkit.syncMap ?? null) : null;
    if (map) try { beatSync = syncScore(out, map, { fps }); } catch { /* the video is fine; only the measure failed */ }
    // the voiceover: subtitles next to the video, and the page's own checks on it (cuts inside words, the drop mid-line)
    let subtitles = null, voiceNotes = [];
    if (voice && info.voiceMap?.lines?.length && !span) {
      subtitles = out.replace(/\.[^.\\/]+$/, '') + '.srt';
      // the page's voice map is in page time; with clips, its lines follow them as the voice does
      writeFileSync(subtitles, srt(pageVoice && clips.length ? remapVoiceMap(info.voiceMap, clips, native ?? undefined) : info.voiceMap, { rate }));
      await seek(0); // cuts are measured with the frame at rest, as for motion blur
      voiceNotes = await page.evaluate(() => window.trailerkit.voiceReport?.()?.notes ?? []).catch(() => []);
    }
    // burned-in captions: what the page drew (reel.captions), or why --captions had nothing to draw
    const burned = await page.evaluate(() => window.trailerkit.captions ?? null).catch(() => null);
    const captionNote = captions && !(burned?.chunks > 0) && !info.voiceMap?.lines?.length ? 'the page has no voice map (reel.voice), so there were no captions to burn in' : null;
    return { out, width: W, height: H, music: music.mode, track: music.mode === 'track' ? music.src : null, sfx: !!sfxWav, voice: voice ? (voiceOver?.src ? resolve(voiceOver.src) : resolve(dirname(resolve(pagePath)), info.voice.src)) : null, subtitles, voiceNotes, captions: burned?.chunks > 0 ? burned : null, captionNote, ref: refScore, sync: synced, beatSync,
      beat: span ? { n: span.n, id: span.id, at: span.at, end: span.end, seconds: n / fps } : null,
      edit: E ? { file: E.file, clips: clips.length, duration: DURATION, notes: E.notes ?? [], ...(clips.some(isMediaClip) ? { footage: clips.filter(isMediaClip).length, footageSound: !!media } : {}) } : null };
  } finally {
    await browser.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}
