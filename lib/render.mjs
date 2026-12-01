// Drives a launchreel page (see docs/page-contract.md) frame by frame in a headless browser.
// Seeking is deterministic, so slow machines never drop frames.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import ffmpegStatic from 'ffmpeg-static';
import { findBrowser } from './browser.mjs';

const ffmpegPath = () => {
  const p = process.env.FFMPEG_PATH ?? ffmpegStatic;
  if (!p || !existsSync(p)) throw new Error('ffmpeg not found. Reinstall dependencies or set FFMPEG_PATH.');
  return p;
};

async function openPage(pagePath) {
  const file = resolve(pagePath);
  if (!existsSync(file)) throw new Error(`No such page: ${file}`);
  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: true,
    args: ['--hide-scrollbars', '--force-device-scale-factor=1', '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(file).href + '?render=1', { waitUntil: 'networkidle0' });
  await page.waitForFunction('window.launchreel && window.launchreel.ready', { timeout: 60000 }).catch(() => {
    throw new Error('Page never set window.launchreel.ready. See docs/page-contract.md.');
  });
  const { W, H, DURATION } = await page.evaluate(() => ({ W: window.launchreel.W, H: window.launchreel.H, DURATION: window.launchreel.DURATION }));
  await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
  const seek = (t) =>
    page.evaluate(async (t) => {
      window.launchreel.seek(t);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      window.launchreel.seek(t);
    }, t);
  return { browser, page, seek, W, H, DURATION };
}

const stamp = (t) => `t${Number(t).toFixed(2).replace('.', '_')}.png`;

/** Saves a still per time (seconds) plus a labelled contact sheet. Returns the sheet path. */
export async function snap(pagePath, times, { outDir = 'out' } = {}) {
  const { browser, page, seek, W, H } = await openPage(pagePath);
  try {
    const dir = join(outDir, 'snaps');
    mkdirSync(dir, { recursive: true });
    for (const t of times) {
      await seek(Number(t));
      await page.screenshot({ path: join(dir, stamp(t)) });
    }
    const cw = 640, ch = Math.round((cw * H) / W), cols = Math.min(3, times.length);
    const cells = times
      .map((t) => `<figure><img src="${pathToFileURL(resolve(dir, stamp(t))).href}"><figcaption>${t}s</figcaption></figure>`)
      .join('');
    const sheetPage = await browser.newPage();
    await sheetPage.setViewport({ width: cols * cw, height: Math.ceil(times.length / cols) * ch });
    await sheetPage.setContent(
      `<style>body{margin:0;display:grid;grid-template-columns:repeat(${cols},${cw}px);background:#222}figure{margin:0;position:relative}img{width:${cw}px;height:${ch}px;display:block;outline:1px solid #444;outline-offset:-1px}figcaption{position:absolute;left:6px;top:4px;color:#fff;background:#000a;font:16px sans-serif;padding:2px 6px}</style>${cells}`,
      { waitUntil: 'load' },
    );
    const sheet = join(outDir, 'sheet.png');
    await sheetPage.screenshot({ path: sheet, fullPage: true });
    return sheet;
  } finally {
    await browser.close();
  }
}

/** Renders the whole timeline (or `frames` frames) to an MP4, with the page's audio if it has any. */
export async function render(pagePath, { out = 'out/video.mp4', fps = 30, frames, onProgress } = {}) {
  const ffmpeg = ffmpegPath();
  const { browser, page, seek, DURATION } = await openPage(pagePath);
  try {
    mkdirSync(dirname(resolve(out)), { recursive: true });
    await page.waitForFunction('window.launchreel.audioReady !== false', { timeout: 60000 });
    const audio = await page.evaluate(() => (window.launchreel.audioWav ? window.launchreel.audioWav() : null));
    const wav = audio ? resolve(out).replace(/\.mp4$/i, '') + '.wav' : null;
    if (wav) writeFileSync(wav, Buffer.from(audio, 'base64'));

    const args = ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(fps), '-i', '-'];
    if (wav) args.push('-i', wav);
    args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p');
    if (wav) args.push('-c:a', 'aac', '-b:a', '192k', '-shortest');
    args.push('-movflags', '+faststart', out);

    const ff = spawn(ffmpeg, args, { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise((res, rej) => ff.on('close', (c) => (c ? rej(new Error('ffmpeg exited ' + c)) : res())));
    const n = frames ?? Math.round(DURATION * fps);
    for (let f = 0; f < n; f++) {
      await seek(f / fps);
      const img = await page.screenshot({ type: 'jpeg', quality: 94 });
      if (!ff.stdin.write(img)) await new Promise((r) => ff.stdin.once('drain', r));
      onProgress?.(f + 1, n);
    }
    ff.stdin.end();
    await done;
    if (wav) rmSync(wav);
    return out;
  } finally {
    await browser.close();
  }
}
