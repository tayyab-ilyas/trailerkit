// `trailerkit doctor`: checks what making a video needs on this machine and in this project, and says
// how to fix what is missing. Required: Node 22.12+, a browser, ffmpeg and the skill in the project.
// Optional: kokoro-js (a free local voice) and ELEVENLABS_API_KEY. The key's value is never read
// out: only whether it is set.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';
import { findBrowser } from './browser.mjs';
import { cliCommand } from './init.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NODE_MIN = [22, 12];

/** True if node_modules/<id> is in `dir` or a folder above it, as Node resolves a package. */
function installedFrom(dir, id) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, 'node_modules', id, 'package.json'))) return true;
    if (dirname(d) === d) return false;
  }
}

function nodeCheck() {
  const v = process.versions.node;
  const [maj, min] = v.split('.').map(Number);
  const ok = maj > NODE_MIN[0] || (maj === NODE_MIN[0] && min >= NODE_MIN[1]);
  return {
    id: 'node', label: 'Node', required: true, ok,
    detail: `${v}${ok ? '' : ` (needs ${NODE_MIN.join('.')} or newer)`}`,
    fix: ok ? null : 'Install Node 22.12 or newer from https://nodejs.org (or nvm install 22, fnm install 22).',
  };
}

function browserCheck() {
  const set = process.env.BROWSER_PATH;
  let path = null;
  try { path = findBrowser(); } catch {}
  // BROWSER_PATH is used as given; a browser found on PATH comes back as a full path
  const ok = !!path && existsSync(path);
  return {
    id: 'browser', label: 'Browser', required: true, ok,
    detail: ok ? path : set ? `BROWSER_PATH is ${set}, which doesn't exist` : 'no Chrome, Edge, Chromium or Brave found',
    fix: ok ? null : set ? 'Point BROWSER_PATH at the browser\'s binary, or unset it to search the usual places.'
      : 'Install Chrome, Edge, Chromium or Brave, or set BROWSER_PATH to its binary.',
  };
}

function ffmpegCheck() {
  const set = process.env.FFMPEG_PATH;
  const path = set ?? ffmpegStatic;
  const ok = !!path && existsSync(path);
  return {
    id: 'ffmpeg', label: 'ffmpeg', required: true, ok,
    detail: ok ? path : set ? `FFMPEG_PATH is ${set}, which doesn't exist` : 'the bundled ffmpeg (ffmpeg-static) was not downloaded',
    fix: ok ? null : set ? 'Point FFMPEG_PATH at an ffmpeg binary, or unset it to use the bundled one.'
      : 'Reinstall without --ignore-scripts (npm rebuild ffmpeg-static), or set FFMPEG_PATH to an ffmpeg binary.',
  };
}

function skillCheck(dir) {
  const rel = '.claude/skills/trailerkit/SKILL.md';
  const ok = existsSync(join(dir, rel));
  return {
    id: 'skill', label: 'Skill', required: true, ok,
    detail: ok ? `${rel} in ${dir}` : `no ${rel} in ${dir}`,
    fix: ok ? null : `Run ${cliCommand()} init in your project's root.`,
  };
}

function kokoroCheck(dir) {
  // the voice loads it from the project first, then from trailerkit's own install
  const ok = installedFrom(dir, 'kokoro-js') || installedFrom(ROOT, 'kokoro-js');
  return {
    id: 'kokoro', label: 'kokoro-js', required: false, ok,
    detail: ok ? 'installed (the free local voice)' : 'not installed (optional, for a free local voice)',
    fix: ok ? null : 'npm install kokoro-js in your project (about 400 MB).',
  };
}

function elevenCheck() {
  const ok = !!process.env.ELEVENLABS_API_KEY; // only whether it is set; the value is never read out
  return {
    id: 'elevenlabs', label: 'ELEVENLABS_API_KEY', required: false, ok,
    detail: ok ? 'set' : 'not set (optional, for an ElevenLabs voice)',
    fix: ok ? null : 'export ELEVENLABS_API_KEY=... in your shell (PowerShell: $env:ELEVENLABS_API_KEY = "..."), never in a committed file.',
  };
}

/** Runs every check. `ok` is false if a required piece is missing. */
export function doctor({ dir = process.cwd() } = {}) {
  const project = resolve(dir);
  const checks = [nodeCheck(), browserCheck(), ffmpegCheck(), skillCheck(project), kokoroCheck(project), elevenCheck()];
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  return { ok: checks.every((c) => c.ok || !c.required), version, dir: project, checks };
}

/** One line per check: ok or missing, what was found, and the fix. */
export function describeDoctor(res) {
  const w = Math.max(...res.checks.map((c) => c.label.length));
  const lines = res.checks.map((c) =>
    `${(c.ok ? 'ok' : 'missing').padEnd(8)} ${c.label.padEnd(w)}  ${c.detail}${c.fix ? `. Fix: ${c.fix}` : ''}`);
  const missing = res.checks.filter((c) => !c.ok && c.required).map((c) => c.label);
  const tail = missing.length ? `\nMissing: ${missing.join(', ')}. Fix ${missing.length > 1 ? 'them' : 'it'}, then run doctor again.`
    : `\nReady to make a video.${res.checks.some((c) => !c.ok) ? ' The optional pieces are only for a voiceover.' : ''}`;
  return `trailerkit ${res.version} doctor\n${lines.join('\n')}\n${tail}`;
}
