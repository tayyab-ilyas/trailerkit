// `trailerkit studio`: a local editor for a video page. This is its server (studio/CONTRACT.md §4):
// node:http only. It serves the editor UI (studio/, the package's), the page's folder with the
// edit injected into the page's head, the project's packs and the finished renders, and a JSON
// API: the project, edit.json with revisions and an undo history kept on disk, Server-Sent Events
// (page files changed, the edit changed, render progress, thumbnails, agent requests), a render
// queue that runs the CLI, a filmstrip of the native timeline made in one headless browser, and
// requests for the coding agent (`trailerkit mcp`'s studio_requests / studio_resolve).
//
// State lives in <page dir>/.trailerkit/studio/ (history.json, native.json, renders.json,
// requests.json, proposals.json, settings.json, runs/, thumbs/, stems/), with a .gitignore of `*`.
// The agent runner (lib/agentrun.mjs) runs the user's own coding-agent CLI on a request when they
// turn it on, and the agent's proposals (lib/proposals.mjs, studio/AGENTIC.md §3) wait in
// proposals.json for the user to accept or reject them here.
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, watch, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ffmpegStatic from 'ffmpeg-static';
import { editPath, emptyEdit, isEmptyEdit, loadEdit, mediaPath, saveEdit, validateEdit, warp } from './edit.mjs';
import { BUILTIN_STYLES, listPacks, packsDir, scoreFromPreset } from './packs.mjs';
import { PROTOCOL_TIMEOUT, findBrowser, launchArgs, openUrl } from './browser.mjs';
import { stemKey } from '../studio/stems.js';
import { exportVideo, parsePresets, PRESETS } from './export.mjs';
import { parseSize } from './formats.mjs';
import { MEDIA_BYTES_MAX, MEDIA_DIR, listMedia, mediaFilesOf, mediaThumbs, probeMedia, safeMediaName } from './media.mjs';
import { createDetector, createRunner, defaultProviders, mergeSettings, publicProvider, readSettings, writeSettings } from './agentrun.mjs';
import { addNote, noteState, patchNote, readNotes, removeNote } from './notes.mjs';
import { acceptedEdit, ctxFor, editHash, propose, readJsonStrict, readProposals, removeProposal, setProposal, withLock } from './proposals.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const BIN = join(ROOT, 'bin', 'trailerkit.mjs');
// resolved from the package, never the working directory
export const STUDIO_UI = join(ROOT, 'studio');
const RUNTIME = join(ROOT, 'runtime');

export const API_VERSION = 1;
export const HISTORY_MAX = 200;
const RENDERS_MAX = 50;
const THUMB_SETS_MAX = 8;
export const STEMS_MAX = 8; // cached stems kept per stem (music, sfx): the newest
const STEM_NAMES = ['music', 'sfx'];
const STEM_BYTES_MAX = 256 << 20;
const BODY_MAX = 1 << 20;
const FORMATS = ['16:9', '9:16', '1:1'];
const PAGE_DEBOUNCE = 200; // ms after the last write before a `page` event
const PAGE_MAX_WAIT = 1000; // ms: a longer burst still sends one this often

// keep in sync with runtime/trailerkit.js STYLES (the genre and tempo each built-in style scores with)
const BUILTIN = {
  classic: { genre: 'pop', bpm: 96 },
  keynote: { genre: 'cinematic', bpm: 72 },
  pitch: { genre: 'lofi', bpm: 100 },
  hype: { genre: 'trap', bpm: 124 },
  studio: { genre: 'garage', bpm: 120 },
};

// The Pro packs' items, offered (locked, with a buy link) when they are not installed.
const BUY = {
  style: 'https://buy.polar.sh/polar_cl_EpwQ8dVeEMcyfO0rByxJWLkwhIh7ChJnMSpTX20ZUUQ',
  score: 'https://buy.polar.sh/polar_cl_qHqTvp4Od1iSrMKmoQXLVZ4IhXfDbuiUNOlxh2wFqEC',
};
const PRO = [
  ...['phosphor', 'clay', 'mercury', 'blueprint', 'riso', 'aurora', 'ledger', 'noir', 'swiss', 'sticker', 'papercut', 'arcade'].map((name) => ({ name, kind: 'style', pack: 'styles-pro' })),
  ...[['low-orbit', 'cinematic'], ['bright-side', 'pop'], ['tape-room', 'lo-fi jazz'], ['pressure', 'trap'], ['neon-drive', 'synthwave'], ['afterglow', 'future bass'], ['night-shift', 'deep house'], ['mirrorball', 'filter house'], ['fast-lane', 'liquid drum & bass'], ['glitter', 'hyperpop'], ['golden-hour', 'amapiano'], ['open-road', 'stomp-clap folk'], ['summit', 'epic trailer'], ['clean-room', 'tech keynote'], ['pocket-hero', 'chiptune'], ['after-hours', 'noir jazz']]
    .map(([name, genre]) => ({ name, kind: 'score', pack: 'scores-pro', genre })),
];

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.srt': 'application/x-subrip; charset=utf-8', '.vtt': 'text/vtt; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac',
};
export const mimeType = (file) => MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';

// ---------------------------------------------------------------- files and state

/**
 * The video page from a page path or a folder: the file itself, else <folder>/trailerkit/video.html,
 * <folder>/index.html, <folder>/video.html.
 */
export function resolvePage(p = '.') {
  const f = resolve(p);
  if (!existsSync(f)) throw new Error(`No such page or folder: ${f}`);
  if (statSync(f).isFile()) {
    if (!/\.html?$/i.test(f)) throw new Error(`The page must be an .html file: ${f}`);
    return f;
  }
  for (const c of [join(f, 'trailerkit', 'video.html'), join(f, 'index.html'), join(f, 'video.html')]) if (existsSync(c) && statSync(c).isFile()) return c;
  throw new Error(`No video page in ${f} (looked for trailerkit/video.html and index.html). Pass the page: trailerkit studio path/to/video.html`);
}

/** The studio's state folder for a page folder. */
export const studioDir = (pageDir) => join(pageDir, '.trailerkit', 'studio');

/** The page folder for a project folder, a page folder or a page (for the MCP tools). */
export function findPageDir(p = '.') {
  const f = resolve(p);
  if (existsSync(f) && statSync(f).isFile()) return dirname(f);
  for (const d of [f, join(f, 'trailerkit')]) if (existsSync(studioDir(d))) return d;
  return dirname(resolvePage(f));
}

function ensureStateDir(pageDir) {
  const d = studioDir(pageDir);
  mkdirSync(d, { recursive: true });
  const gi = join(d, '.gitignore');
  if (!existsSync(gi) || readFileSync(gi, 'utf8') !== '*\n') writeFileSync(gi, '*\n');
  return d;
}

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** Writes JSON through a temp file and a rename, so a reader never sees half a file. */
function writeJson(file, data) {
  mkdirSync(dirname(file), { recursive: true });
  const body = JSON.stringify(data, null, 2) + '\n';
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, body);
  try { renameSync(tmp, file); } catch { writeFileSync(file, body); try { unlinkSync(tmp); } catch { /* gone */ } }
}

// ---------------------------------------------------------------- agent requests (shared with the MCP server)

const requestsFile = (pageDir) => join(studioDir(pageDir), 'requests.json');

/** Every request the studio made for the coding agent, oldest first. */
export function readRequests(pageDir) {
  // strict: a file caught mid-rename is read again, never taken for an empty list a writer would save
  const r = readJsonStrict(requestsFile(pageDir), []);
  return Array.isArray(r) ? r : [];
}

/** Adds a request: { kind, text, scene, at, selection, ... } → the stored request. */
export function addRequest(pageDir, req) {
  ensureStateDir(pageDir);
  return withLock(requestsFile(pageDir), () => addRequestNow(pageDir, req));
}
function addRequestNow(pageDir, req) {
  const list = readRequests(pageDir);
  const n = list.reduce((m, r) => Math.max(m, +(/^r(\d+)$/.exec(r.id)?.[1] ?? 0)), 0) + 1;
  const now = new Date().toISOString();
  const item = { id: `r${n}`, kind: req.kind ?? 'change', text: req.text, scene: req.scene ?? null, at: req.at ?? null, selection: req.selection ?? null, ...(req.extra ?? {}), state: 'pending', note: null, created: now, updated: now };
  list.push(item);
  writeJson(requestsFile(pageDir), list);
  return item;
}

/** Takes a request out of requests.json (the user dismissed it) → the removed request, or null. */
export function removeRequest(pageDir, id) {
  return withLock(requestsFile(pageDir), () => removeRequestNow(pageDir, id));
}
function removeRequestNow(pageDir, id) {
  const list = readRequests(pageDir);
  const i = list.findIndex((r) => r.id === id);
  if (i < 0) return null;
  const [item] = list.splice(i, 1);
  writeJson(requestsFile(pageDir), list);
  return item;
}

export const REQUEST_STATES = ['pending', 'working', 'done', 'failed'];

/** Merges `patch` into a request (the agent runner's state, note and runner) → the updated request, or null. */
export function patchRequest(pageDir, id, patch) {
  if (!existsSync(requestsFile(pageDir))) return null;
  return withLock(requestsFile(pageDir), () => patchRequestNow(pageDir, id, patch));
}
function patchRequestNow(pageDir, id, patch) {
  const list = readRequests(pageDir);
  const item = list.find((r) => r.id === id);
  if (!item) return null;
  Object.assign(item, patch, { updated: new Date().toISOString() });
  writeJson(requestsFile(pageDir), list);
  return item;
}

/** Sets a request's state (working, done or failed) and note → the updated request. */
export function resolveRequest(pageDir, id, state, note) {
  if (!REQUEST_STATES.includes(state) || state === 'pending') throw new Error(`state must be working, done or failed (got ${state})`);
  if (!existsSync(requestsFile(pageDir))) throw new Error(`No studio request "${id}" in ${requestsFile(pageDir)}`);
  return withLock(requestsFile(pageDir), () => resolveRequestNow(pageDir, id, state, note));
}
function resolveRequestNow(pageDir, id, state, note) {
  const list = readRequests(pageDir);
  const item = list.find((r) => r.id === id);
  if (!item) throw new Error(`No studio request "${id}" in ${requestsFile(pageDir)}${list.length ? ` (there are ${list.map((r) => r.id).join(', ')})` : ''}`);
  Object.assign(item, { state, note: note == null ? item.note : String(note).slice(0, 2000), updated: new Date().toISOString() });
  writeJson(requestsFile(pageDir), list);
  return item;
}

// ---------------------------------------------------------------- paths

/**
 * `rel` (a decoded URL path, forward slashes) inside `root`, or null when it could leave it: no
 * "..", no absolute or drive paths, no backslashes, colons or NULs, and the real path (after
 * symlinks) must stay inside too.
 */
export function safeJoin(root, rel) {
  if (typeof rel !== 'string' || /[\0\\:]/.test(rel) || rel.startsWith('/')) return null;
  const parts = rel.split('/');
  if (parts.some((p) => p === '..')) return null;
  const base = resolve(root), full = resolve(base, ...parts.filter((p) => p && p !== '.'));
  const inside = (x, b) => x === b || x.startsWith(b.endsWith(sep) ? b : b + sep);
  if (!inside(full, base)) return null;
  try {
    const real = realpathSync(full), rb = realpathSync(base);
    if (!inside(real, rb)) return null;
  } catch { /* missing: a 404 later */ }
  return full;
}

const decode = (s) => { try { return decodeURIComponent(s); } catch { return null; } };

// ---------------------------------------------------------------- the files a page is made of

/** What a page can load: markup, styles, scripts, data, images, fonts, audio and video. */
export const PAGE_FILE_EXT = new Set([
  '.html', '.htm', '.css', '.js', '.mjs', '.cjs', '.json',
  '.svg', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.ico', '.bmp',
  '.woff', '.woff2', '.ttf', '.otf',
  '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.flac',
  '.mp4', '.m4v', '.webm', '.mov',
]);
const SKIP_TOP = new Set(['out', 'voice-cache']);

/** A folder holding a Chrome profile (a user-data dir with `Local State`, or one with `Default/`). */
function isProfileDir(full) {
  try { if (existsSync(join(full, 'Local State'))) return true; } catch { /* unreadable */ }
  try { return statSync(join(full, 'Default')).isDirectory(); } catch { return false; }
}

/**
 * Tells whether `rel` (forward slashes, relative to the page's folder) is a file the page could
 * load: one of PAGE_FILE_EXT, not in out/, voice-cache/, node_modules/, a dot folder or a folder
 * holding a browser profile, and not a dotfile. Logs, notes, Markdown and the studio's own state
 * are not. `profiles` caches the folders found to hold a profile.
 */
export function isPageFile(dir, rel, profiles = new Map()) {
  const parts = String(rel).replace(/\\/g, '/').split('/').filter((p) => p && p !== '.');
  if (!parts.length) return false;
  if (parts.some((p) => p.startsWith('.') || p === 'node_modules')) return false;
  if (SKIP_TOP.has(parts[0])) return false;
  if (!PAGE_FILE_EXT.has(extname(parts.at(-1)).toLowerCase())) return false;
  for (let i = 1; i < parts.length; i++) {
    const d = parts.slice(0, i).join('/');
    if (profiles.get(d) === true) return false;
    if (isProfileDir(join(dir, ...parts.slice(0, i)))) { profiles.set(d, true); return false; }
  }
  return true;
}

// ---------------------------------------------------------------- HTTP helpers

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}
const json = (res, status, obj) => send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8' });
const fail = (res, status, error, extra) => json(res, status, { error, ...extra });

/** Streams a file, with ETag/304 and single byte-range requests (video and audio seeking). */
function sendFile(req, res, file, { cache = 'no-cache', type } = {}) {
  let st;
  try { st = statSync(file); } catch { return fail(res, 404, 'not found'); }
  if (!st.isFile()) return fail(res, 404, 'not found');
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers = { 'Content-Type': type ?? mimeType(file), 'Accept-Ranges': 'bytes', ETag: etag, 'Last-Modified': st.mtime.toUTCString(), 'Cache-Control': cache, 'X-Content-Type-Options': 'nosniff' };
  if (req.headers['if-none-match'] === etag && !req.headers.range) { res.writeHead(304, headers); return res.end(); }
  let start = 0, end = st.size - 1, status = 200;
  const range = req.headers.range;
  if (range && (!req.headers['if-range'] || req.headers['if-range'] === etag)) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (m && (m[1] || m[2])) {
      if (m[1]) { start = +m[1]; end = m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1; }
      else { start = Math.max(0, st.size - +m[2]); }
      if (start > end || start >= st.size) { res.writeHead(416, { ...headers, 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
    }
  }
  headers['Content-Length'] = st.size ? end - start + 1 : 0;
  res.writeHead(status, headers);
  if (req.method === 'HEAD' || !st.size) return res.end();
  createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
}

function readBody(req) {
  return new Promise((ok, no) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > BODY_MAX) { no(Object.assign(new Error('request body is larger than 1 MB'), { status: 413 })); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return ok({});
      try { ok(JSON.parse(raw)); } catch (e) { no(Object.assign(new Error(`body is not JSON: ${e.message}`), { status: 400 })); }
    });
    req.on('error', no);
  });
}

const isLoopback = (h) => ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(String(h).toLowerCase()) || /^127\./.test(h);
const hostOf = (h) => String(h ?? '').replace(/:\d+$/, '').toLowerCase();
const scriptJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Opens a URL in the default browser (best effort). */
export function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref(); } catch { /* no opener: the URL is printed */ }
}

function killTree(child) {
  if (!child || child.exitCode != null) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    try { child.kill('SIGTERM'); } catch { /* gone */ }
  }
}

/** A finished video's length in seconds (ffmpeg -i), or null. */
function videoSeconds(file) {
  const ff = process.env.FFMPEG_PATH ?? ffmpegStatic;
  if (!ff || !existsSync(ff)) return null;
  const r = spawnSync(ff, ['-hide_banner', '-i', file], { encoding: 'utf8', windowsHide: true });
  const d = String(r.stderr).match(/Duration: (\d+):(\d+):([\d.]+)/);
  return d ? +(+d[1] * 3600 + +d[2] * 60 + +d[3]).toFixed(3) : null;
}

// ---------------------------------------------------------------- the server

/**
 * Starts the studio for a page. Returns { url, port, host, page, dir, close() }.
 * `port` is tried first, then the next `tries` ports (0 picks a free one). `host` defaults to
 * 127.0.0.1; any other host serves the whole network, so it must be asked for.
 * `renderCommand({ page, out, format, size, beat, motionBlur })` returns [command, ...args] for a
 * render (tests stub it); the default runs this package's CLI.
 * `agents: { providers, ttl, timeoutMs }` replaces the coding-agent CLIs the studio can run (tests pass a fake);
 * `agent: "<id>"|"manual"` sets the agent to run requests with (the CLI's --agent, which is consent).
 * `probe: false` never loads the page in a headless browser to learn its texts (native.json) when
 * the UI didn't send them.
 */
export async function startStudio({ page, port = 4600, host = '127.0.0.1', open = false, tries = 10, renderCommand, env = process.env, log = () => {}, agents = {}, agent, probe = true, bake: bakeOpt } = {}) {
  const bakeEnabled = bakeOpt ?? probe;
  const pagePath = resolvePage(page ?? '.');
  const dir = dirname(pagePath), pageName = basename(pagePath);
  const state = ensureStateDir(dir);
  const outDir = join(dir, 'out');
  const anyHost = !isLoopback(host);
  const clients = new Set();
  const profiles = new Map(); // folders found to hold a browser profile (never the page's files)
  let closed = false;

  // ---------------- SSE
  function emit(event, data) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  }

  // ---------------- packs: the project's copy (trailerkit/packs) first, then the user's
  const packRoots = () => [...new Set([join(dir, 'packs'), join(dir, 'trailerkit', 'packs')].filter((d) => existsSync(d)).map((d) => resolve(d)).concat(packsDir(env)))];
  function packs() {
    const seen = new Set(), out = [];
    for (const root of packRoots()) {
      for (const p of listPacks({ env: { ...env, TRAILERKIT_PACKS: root } })) {
        if (p.error || seen.has(p.name)) continue;
        seen.add(p.name);
        out.push({ ...p, root });
      }
    }
    return out;
  }

  // ---------------- native timeline (reported by the UI once the page loaded)
  const nativeFile = join(state, 'native.json');
  let native = readJson(nativeFile, null);
  if (!(native?.duration > 0)) native = null;

  // ---------------- the edit and its history
  const historyFile = join(state, 'history.json');
  const hist = readJson(historyFile, null);
  let past = Array.isArray(hist?.past) ? hist.past.slice(-HISTORY_MAX) : [];
  let future = Array.isArray(hist?.future) ? hist.future.slice(-HISTORY_MAX) : [];
  // what each step of the history was ("Tighter hook" for an accepted proposal), null when unnamed
  const labelsFor = (list, saved) => { const l = Array.isArray(saved) ? saved.slice(-list.length) : []; return [...Array(list.length - l.length).fill(null), ...l]; };
  let pastL = labelsFor(past, hist?.labels?.past), futureL = labelsFor(future, hist?.labels?.future);
  let revision = Number.isInteger(hist?.revision) ? hist.revision : 0;
  let editError = null;
  const readEditFile = () => {
    try { editError = null; return loadEdit(pagePath) ?? emptyEdit(); }
    catch (e) { editError = e.message; return null; }
  };
  // a broken edit.json keeps the last good edit (the project reports editError) until the next save
  let edit = readEditFile() ?? hist?.edit ?? emptyEdit();
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const pushPast = (e, label) => { past.push(e); pastL.push(label ?? null); past = past.slice(-HISTORY_MAX); pastL = pastL.slice(-HISTORY_MAX); future = []; futureL = []; };
  if (hist?.edit && !same(hist.edit, edit)) { pushPast(hist.edit, null); revision++; } // changed while the studio was closed
  const saveHistory = () => writeJson(historyFile, { version: 1, revision, edit, past, future, labels: { past: pastL, future: futureL } });
  saveHistory();
  const editState = () => ({ edit, revision, canUndo: past.length > 0, canRedo: future.length > 0, undoLabel: pastL.at(-1) ?? null, redoLabel: futureL.at(-1) ?? null });

  function writeEdit(e) {
    // an empty edit is written only over an existing edit.json (the page as it is needs no file)
    if (isEmptyEdit(e) && !existsSync(editPath(pagePath))) return;
    saveEdit(pagePath, e);
  }
  /** `by`: studio (the UI), file (edit.json changed on disk) or proposal (one was accepted: `label` is its title). */
  function setEdit(next, how, by = 'studio', label = null, extra = {}) {
    if (how === 'push') pushPast(edit, label);
    edit = next;
    revision++;
    editError = null;
    if (by !== 'file') writeEdit(edit);
    saveHistory();
    emit('edit', { revision, by, ...(label ? { label } : {}), ...extra, ...editState() });
    bakeSoon();
  }

  /** Style and preset names must exist (installed, or built in) before an edit uses them. */
  function checkNames(e) {
    const ps = packs();
    if (e.style && !BUILTIN_STYLES.includes(e.style) && !ps.some((p) => p.styles.some((s) => s.name === e.style))) {
      const pro = PRO.find((x) => x.kind === 'style' && x.name === e.style);
      throw Object.assign(new Error(`style "${e.style}" is not installed${pro ? ` (it is in ${pro.pack})` : ''}`), { status: 400, extra: pro ? { buy: BUY.style } : undefined });
    }
    const pre = e.score?.preset;
    if (pre && !ps.some((p) => p.presets.some((x) => x.name === pre))) {
      const pro = PRO.find((x) => x.kind === 'score' && x.name === pre);
      throw Object.assign(new Error(`score preset "${pre}" is not installed${pro ? ` (it is in ${pro.pack})` : ''}`), { status: 400, extra: pro ? { buy: BUY.score } : undefined });
    }
  }

  // ---------------- what the page gets injected
  function fallbackDuration(html) {
    if (native?.duration) return native.duration;
    const sb = storyboard();
    if (sb?.format?.duration > 0) return sb.format.duration;
    const m = /\bduration\s*:\s*(\d+(?:\.\d+)?)/.exec(html);
    return m ? +m[1] : 30;
  }
  /** The score the edit asks for, as window.__trailerkitScore (the page's own timeline), and a preset's band script. */
  function resolveScore(e, html, ps) {
    const s = e?.score;
    if (!s) return { score: null, band: null };
    let score = {}, band = null;
    if (s.preset) {
      const p = ps.flatMap((x) => x.presets).find((x) => x.name === s.preset);
      if (!p) return { score: null, band: null, error: `score preset "${s.preset}" is not installed` };
      // the runtime re-places the page's score through the clips, so it is made for the page's own length
      score = scoreFromPreset(p, { duration: fallbackDuration(html), bpm: s.bpm, key: s.key }).score;
      if (p.band) band = { pack: p.pack, file: p.band };
    } else if (s.bpm != null) score.bpm = s.bpm;
    for (const k of ['genre', 'key', 'scale']) if (s[k] != null) score[k] = s[k];
    return { score: Object.keys(score).length ? score : null, band };
  }

  function injectPage(html, mode, studio, other = null) {
    if (mode === '0') return html;
    // `other`: an edit to show instead of the saved one (the review's After frame), never saved
    const e = mode === 'native' ? { ...edit, clips: [] } : other ?? edit;
    const ps = packs();
    const { score, band } = resolveScore(e, html, ps);
    const vars = [];
    if (!isEmptyEdit(e)) vars.push(`window.TRAILERKIT_EDIT=${scriptJson(e)};`);
    if (score) vars.push(`window.__trailerkitScore=${scriptJson(score)};`);
    const first = vars.length ? `<script>${vars.join('')}</script>` : '';
    // a pack's style or band registers itself with Trailerkit, so its tags go after trailerkit.js
    const tags = [];
    const loads = (rel) => html.includes(rel);
    if (e.style && !BUILTIN_STYLES.includes(e.style)) {
      const st = ps.flatMap((p) => p.styles).find((s) => s.name === e.style);
      if (st) {
        if (!loads(`${st.pack}/${st.css}`)) tags.push(`<link rel="stylesheet" href="/packs/${st.pack}/${st.css}">`);
        if (st.js && !loads(`${st.pack}/${st.js}`)) tags.push(`<script src="/packs/${st.pack}/${st.js}"></script>`);
      }
    }
    if (band && !loads(`${band.pack}/${band.file}`)) tags.push(`<script src="/packs/${band.pack}/${band.file}"></script>`);
    let out = html;
    if (tags.length) {
      const rt = /<script\b[^>]*\bsrc\s*=\s*["']?[^"'>\s]*trailerkit(?:\.min)?\.js[^>]*>\s*<\/script>/i.exec(out);
      if (rt) out = out.slice(0, rt.index + rt[0].length) + tags.join('') + out.slice(rt.index + rt[0].length);
      else if (/<\/head>/i.test(out)) out = out.replace(/<\/head>/i, tags.join('') + '</head>');
      else out = tags.join('') + out;
    }
    // the studio's preview learns what it loaded (its stems are cached by it)
    const hashTag = studio ? `<script>window.__trailerkitPageHash=${scriptJson(pageHash())};</script>` : '';
    if (first || hashTag) {
      const head = first + hashTag;
      const h = /<head\b[^>]*>/i.exec(out);
      if (h) out = out.slice(0, h.index + h[0].length) + head + out.slice(h.index + h[0].length);
      else {
        const ht = /<html\b[^>]*>/i.exec(out);
        out = ht ? out.slice(0, ht.index + ht[0].length) + `<head>${head}</head>` + out.slice(ht.index + ht[0].length) : head + out;
      }
    }
    return out;
  }

  // ---------------- project
  function storyboard() {
    const f = join(dir, 'storyboard.json');
    return existsSync(f) ? readJson(f, null) : null;
  }
  function project() {
    const html = existsSync(pagePath) ? readFileSync(pagePath, 'utf8') : '';
    const sb = storyboard();
    const title = (/<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1] ?? '').trim() || sb?.title || sb?.name || pageName;
    const ps = packs();
    const styles = [
      ...BUILTIN_STYLES.map((name) => ({ name, source: 'builtin', genre: BUILTIN[name]?.genre ?? null })),
      ...ps.flatMap((p) => p.styles.map((s) => ({ name: s.name, source: p.name, genre: s.genre ?? BUILTIN[s.extends ?? 'classic']?.genre ?? null, title: s.title ?? null, summary: s.summary ?? null, extends: s.extends ?? 'classic' }))),
    ];
    const builtinScores = [...new Map(Object.values(BUILTIN).map((b) => [b.genre, b])).values()];
    const scores = [
      // a genre plays at its bpm (the UI sends it with the genre); its key stays the page's own
      ...builtinScores.map((b) => ({ name: b.genre, source: 'builtin', genre: b.genre, bpm: b.bpm, key: null })),
      ...ps.flatMap((p) => p.presets.map((r) => ({ name: r.name, source: p.name, genre: r.genre ?? null, bpm: r.bpm ?? null, key: r.key ?? null, scale: r.scale ?? null, title: r.title ?? null, summary: r.summary ?? null, preset: true }))),
    ];
    const have = new Set([...styles.map((s) => `style:${s.name}`), ...scores.filter((s) => s.preset).map((s) => `score:${s.name}`)]);
    const locked = PRO.filter((x) => !have.has(`${x.kind}:${x.name}`)).map((x) => ({ ...x, buy: BUY[x.kind] }));
    return {
      version: PKG.version, api: API_VERSION,
      page: pageName, url: `/page/${encodeURIComponent(pageName)}`, file: pagePath, dir, title,
      storyboard: sb, ...editState(), editError,
      native, pageHash: pageHash(),
      styles, scores, locked, formats: FORMATS,
      renders: renderList(),
    };
  }

  // ---------------- renders
  const rendersFile = join(state, 'renders.json');
  // an export the last studio was running when it closed is gone with it
  const renders = (readJson(rendersFile, []) || []).filter((r) => r && (r.state === 'done' || r.state === 'failed')).map((r) => ({ ...r, exporting: null }));
  const queue = [];
  let running = null, renderSeq = 0;
  const pub = (j) => ({ id: j.id, state: j.state, format: j.format, beat: j.beat ?? null, motionBlur: j.motionBlur ?? 0, at: j.at, started: j.started ?? null, finished: j.finished ?? null,
    frame: j.frame ?? 0, frames: j.frames ?? 0, progress: j.progress ?? null, file: j.file ?? null, url: j.url ?? null, duration: j.duration ?? null, error: j.error ?? null, ...(j.cancelled ? { cancelled: true } : {}),
    exports: (j.exports ?? []).filter((x) => existsSync(x.file)), exporting: j.exporting ?? null });
  function renderList() {
    return renders.filter((r) => r.state !== 'done' || (r.file && existsSync(r.file))).map(pub);
  }
  const saveRenders = () => writeJson(rendersFile, renders.filter((r) => r.state === 'done' || r.state === 'failed').slice(-RENDERS_MAX).map(pub));
  const emitRender = (j) => emit('render', pub(j));

  // ---------------- export presets of a finished render (lib/export.mjs), one at a time
  let exportChain = Promise.resolve();
  function exportRender(job, presets) {
    if (job.state !== 'done' || !job.file || !existsSync(job.file)) throw Object.assign(new Error('only a finished render can be exported'), { status: 409 });
    if (job.exporting) throw Object.assign(new Error('this render is exporting already'), { status: 409 });
    job.exporting = { presets, preset: presets[0], progress: 0, error: null };
    emitRender(job);
    let last = 0;
    exportChain = exportChain.then(async () => {
      try {
        const files = await exportVideo(job.file, presets, { outDir, onProgress: (p, k) => { job.exporting = { ...job.exporting, preset: p, progress: k }; const t = Date.now(); if (t - last > 300 || k === 1) { last = t; emitRender(job); } } });
        const made = files.map((f) => ({ preset: f.preset, title: f.title, file: f.path, url: `/renders/${encodeURIComponent(basename(f.path))}`, width: f.width, height: f.height, bytes: f.bytes, seconds: f.seconds ?? null, trimmed: !!f.trimmed, note: f.note }));
        job.exports = [...(job.exports ?? []).filter((x) => !made.some((m) => m.file === x.file)), ...made];
        job.exporting = null;
        saveRenders();
      } catch (e) { job.exporting = { ...job.exporting, error: e.message, failed: true }; log(`export failed: ${e.message}`); }
      emitRender(job);
      if (job.exporting?.failed) setTimeout(() => { if (job.exporting?.failed) { job.exporting = null; emitRender(job); } }, 15000).unref?.();
    });
    return job;
  }

  const defaultCommand = ({ page: p, out, format, beat, motionBlur }) => [process.execPath, BIN, 'render', p, '--out', out,
    ...(format && format !== '16:9' ? ['--size', format] : []), ...(beat ? ['--beat', String(beat)] : []), ...(motionBlur ? ['--motion-blur', String(motionBlur)] : [])];

  function enqueueRender(body) {
    const format = body.format ?? '16:9';
    try { parseSize(format); } catch (e) { throw Object.assign(e, { status: 400 }); }
    const motionBlur = body.motionBlur == null ? 0 : +body.motionBlur;
    if (!(Number.isInteger(motionBlur) && motionBlur >= 0 && motionBlur <= 16)) throw Object.assign(new Error('motionBlur must be a whole number 0-16'), { status: 400 });
    if (body.beat != null && (typeof body.beat !== 'string' && typeof body.beat !== 'number')) throw Object.assign(new Error('beat must be a beat id, number or words from it'), { status: 400 });
    const d = new Date(), two = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`; // local time, for the file name
    const job = { id: `render-${stamp}-${++renderSeq}`, state: 'queued', format, beat: body.beat == null ? null : String(body.beat), motionBlur, at: Date.now(), stamp: `${stamp}-${renderSeq}`, progress: null };
    renders.push(job);
    queue.push(job);
    emitRender(job);
    pump();
    return job;
  }
  function pump() {
    if (running || closed || !queue.length) return;
    runRender(queue.shift());
  }
  function runRender(job) {
    running = job;
    mkdirSync(outDir, { recursive: true });
    const out = join(outDir, `studio-${job.stamp}.mp4`);
    Object.assign(job, { state: 'running', started: Date.now(), out });
    let argv;
    try { argv = (renderCommand ?? defaultCommand)({ page: pagePath, out, format: job.format, size: job.format, beat: job.beat, motionBlur: job.motionBlur }); }
    catch (e) { return finishRender(job, { error: e.message }); }
    const child = spawn(argv[0], argv.slice(1), { cwd: dir, env: { ...process.env, TRAILERKIT_PROGRESS: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    job.child = child;
    emitRender(job);
    let buf = '', errTail = '', outTail = '', lastEmit = 0, doneFile = null;
    const line = (l) => {
      l = l.trim();
      if (!l || job.state !== 'running') return; // a cancelled render's last lines change nothing
      let m;
      if ((m = /^progress\s+(\d+)\s+(\d+)\s*$/.exec(l)) || (m = /^frame\s+(\d+)\/(\d+)/.exec(l))) {
        job.frame = +m[1]; job.frames = +m[2]; job.progress = job.frames ? Math.min(1, job.frame / job.frames) : null;
        const now = Date.now();
        if (now - lastEmit > 200 || job.frame === job.frames) { lastEmit = now; emitRender(job); }
      } else if ((m = /^done\s+(.+)$/.exec(l))) doneFile = resolve(dir, m[1].trim());
      else if (!doneFile && (m = /^wrote\s+(.+?\.mp4)\b/.exec(l))) job.wrote = resolve(dir, m[1]);
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => { outTail = (outTail + d).slice(-2000); buf += d; const parts = buf.split(/[\r\n]/); buf = parts.pop(); parts.forEach(line); });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { errTail = (errTail + d).slice(-4000); });
    child.on('error', (e) => finishRender(job, { error: `could not start the render: ${e.message}` }));
    child.on('close', (code, signal) => {
      if (job.cancelled) removePartial(job); // what it wrote between the kill and its end
      if (buf) line(buf);
      if (job.state !== 'running') return;
      if (job.cancelled) return finishRender(job, { error: 'cancelled' });
      if (code !== 0) return finishRender(job, { error: (errTail.trim() || outTail.trim()).split('\n').slice(-8).join('\n') || `the render exited with ${signal ?? `code ${code}`}` });
      // where the video went: the `done` line, else the human `wrote` line, else the expected names
      let file = [doneFile, job.wrote, out].find((f) => f && existsSync(f));
      if (!file) {
        const pre = `studio-${job.stamp}`;
        file = readdirSync(outDir).filter((f) => f.startsWith(pre) && f.endsWith('.mp4')).map((f) => join(outDir, f))[0];
      }
      if (!file) return finishRender(job, { error: 'the render finished but its MP4 is not in out/' });
      finishRender(job, { file });
    });
  }
  function finishRender(job, { file, error }) {
    if (job.state === 'done' || job.state === 'failed') return;
    delete job.child;
    Object.assign(job, { finished: Date.now() });
    if (file) {
      const inOut = safeJoin(outDir, basename(file)) === resolve(file);
      Object.assign(job, { state: 'done', file, url: inOut ? `/renders/${encodeURIComponent(basename(file))}` : null, progress: 1, duration: videoSeconds(file) });
    } else Object.assign(job, { state: 'failed', error });
    if (running === job) running = null;
    saveRenders();
    emitRender(job);
    pump();
  }
  function cancelRender(id) {
    const job = renders.find((r) => r.id === id);
    if (!job) return null;
    if (job.state === 'queued') {
      queue.splice(queue.indexOf(job), 1);
      job.cancelled = true;
      finishRender(job, { error: 'cancelled' });
    } else if (job.state === 'running') {
      // cancelled is final at once: the answer (and every client) sees it, never "running" again
      job.cancelled = true;
      killTree(job.child);
      finishRender(job, { error: 'cancelled' });
      removePartial(job);
    }
    return job;
  }
  /** Deletes the part of a cancelled render's MP4 that it left in out/ (retried while Windows holds it). */
  function removePartial(job, tries = 6) {
    if (!job.stamp) return;
    const pre = `studio-${job.stamp}`;
    let left = false;
    let names = [];
    try { names = readdirSync(outDir); } catch { return; }
    for (const f of names) {
      if (!(f === pre || f.startsWith(pre + '.'))) continue;
      try { rmSync(join(outDir, f), { force: true }); } catch { left = true; }
    }
    if (left && tries > 0 && !closed) setTimeout(() => removePartial(job, tries - 1), 400).unref?.();
  }

  // ---------------- the page's fingerprint
  /**
   * A hash of everything the page is made of: its HTML, the files in its folder (size and time), the
   * files it loads from outside the folder (such as ../../runtime/trailerkit.js) and the package's
   * runtime. The filmstrip and the cached stems are keyed by it, so a change to any of them is new.
   */
  function pageHash() {
    const h = createHash('sha1');
    let html = '';
    try { const buf = readFileSync(pagePath); html = buf.toString('utf8'); h.update(buf); } catch { h.update('no page'); }
    // only the files the page could load (isPageFile): a log, a note or a browser profile is not the page
    const walk = (d, rel, depth) => {
      let names;
      try { names = readdirSync(d).sort(); } catch { return; }
      for (const n of names) {
        const r = rel ? `${rel}/${n}` : n;
        if (!rel && (SKIP_TOP.has(n) || n === 'edit.json' || n === pageName)) continue;
        if (n.startsWith('.') || n === 'node_modules') continue;
        let st;
        try { st = statSync(join(d, n)); } catch { continue; }
        if (st.isDirectory()) {
          if (depth >= 4) continue;
          if (profiles.get(r) === true || isProfileDir(join(d, n))) { profiles.set(r, true); continue; }
          walk(join(d, n), r, depth + 1);
        } else if (PAGE_FILE_EXT.has(extname(n).toLowerCase())) h.update(`${r}:${st.size}:${Math.floor(st.mtimeMs)}|`);
      }
    };
    walk(dir, '', 0);
    // what the page loads from outside its folder: relative script and stylesheet URLs, and /runtime/
    const inside = (f) => f === dir || f.startsWith(dir + sep);
    const seen = new Set();
    for (const m of html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)\s*=\s*["']?([^"'\s>]+)/gi)) {
      const url = m[1].split(/[?#]/)[0];
      if (!url || /^[a-z][a-z0-9+.-]*:|^\/\//i.test(url)) continue;
      const rel = decode(url);
      if (rel == null) continue;
      const f = rel.startsWith('/runtime/') ? join(RUNTIME, rel.slice(9)) : rel.startsWith('/') ? null : resolve(dir, rel);
      if (!f || inside(f) || seen.has(f)) continue;
      seen.add(f);
      try { const st = statSync(f); if (st.isFile()) h.update(`ext/${f}:${st.size}:${Math.floor(st.mtimeMs)}|`); } catch { /* missing */ }
    }
    for (const f of ['trailerkit.js', 'trailerkit.css']) { try { const st = statSync(join(RUNTIME, f)); h.update(`rt/${f}:${st.size}:${Math.floor(st.mtimeMs)}|`); } catch { /* none */ } }
    return h.digest('hex').slice(0, 16);
  }

  // ---------------- thumbnails of the native timeline
  const thumbsRoot = join(state, 'thumbs');
  let browser = null, browserLaunch = null, thumbJob = null;
  /** A fingerprint of everything the picture depends on: the page, the frame size and the edit's look. */
  function thumbKey(every, w, size) {
    const h = createHash('sha1');
    h.update(`${every}|${w}|${size ?? 'page'}|${pageHash()}|`);
    h.update(JSON.stringify({ style: edit.style, text: edit.text, score: edit.score }));
    return h.digest('hex').slice(0, 16);
  }
  const thumbName = (t) => `${t.toFixed(3)}.jpg`;
  const thumbUrl = (key, t) => `/thumbs/${key}/${thumbName(t)}`;
  function thumbsFor(every, w, size) {
    const key = thumbKey(every, w, size), tdir = join(thumbsRoot, key);
    const man = readJson(join(tdir, 'manifest.json'), null);
    if (man) { try { const now = new Date(); utimesSync(tdir, now, now); } catch { /* gone */ } } // in use: the newest set, kept by the pruning
    const urls = man?.times ? man.times.filter((t) => existsSync(join(tdir, thumbName(t)))).map((t) => ({ t, url: thumbUrl(key, t) })) : [];
    const complete = !!man?.complete;
    let error = null;
    if (!complete) {
      if (thumbJob && thumbJob.key !== key) thumbJob.cancelled = true;
      if (!thumbJob || thumbJob.key !== key) {
        try { findBrowser(); } catch (e) { error = e.message; }
        if (!error) {
          const job = { key, tdir, every, w, size, cancelled: false };
          thumbJob = job;
          makeThumbs(job).catch((e) => { job.error = e.message; emit('thumbs', { hash: key, error: e.message }); }).finally(() => { if (thumbJob === job) thumbJob = null; });
        }
      }
    }
    return { hash: key, every, w, size: size ?? null, W: man?.W ?? null, H: man?.H ?? null, duration: man?.duration ?? native?.duration ?? null, total: man?.times?.length ?? null, complete, urls, ...(error ? { error } : {}) };
  }
  async function getBrowser() {
    if (closed) throw new Error('the studio closed'); // never a browser that nothing will close
    if (browser?.connected) return browser;
    if (!browserLaunch) {
      browserLaunch = (async () => {
        const puppeteer = (await import('puppeteer-core')).default;
        const b = await puppeteer.launch({ executablePath: findBrowser(), headless: true, protocolTimeout: PROTOCOL_TIMEOUT, args: ['--hide-scrollbars', '--mute-audio', '--autoplay-policy=no-user-gesture-required', ...launchArgs()] });
        if (closed) { await b.close().catch(() => {}); throw new Error('the studio closed'); }
        browser = b;
        return browser;
      })().finally(() => { browserLaunch = null; });
    }
    return browserLaunch;
  }
  async function makeThumbs(job) {
    mkdirSync(job.tdir, { recursive: true });
    pruneThumbs(job.key);
    const b = await getBrowser();
    if (job.cancelled || closed) return;
    const tab = await b.newPage();
    try {
      // the frame size the studio previews (?size=, as the preview loads it), else the page's own
      const sz = job.size ? parseSize(job.size) : null;
      await tab.setViewport({ width: sz?.width ?? 1920, height: sz?.height ?? 1080, deviceScaleFactor: 1 });
      await openUrl(tab, `${internalOrigin}/page/${encodeURIComponent(pageName)}?render=1&tkedit=native${sz ? `&size=${sz.width}x${sz.height}` : ''}`);
      await tab.waitForFunction('window.trailerkit && window.trailerkit.ready', { timeout: 60000 });
      const info = await tab.evaluate(() => ({ W: window.trailerkit.W, H: window.trailerkit.H, D: window.trailerkit.DURATION, scenes: window.trailerkit.scenes?.() ?? [] }));
      if (!(info.D > 0)) throw new Error('the page has no duration');
      if (!native) { native = { duration: info.D, scenes: info.scenes.map((s) => ({ id: s.id, at: s.at, end: s.end })) }; writeJson(nativeFile, native); }
      // a fractional device scale renders the frame at the thumbnail's width
      await tab.setViewport({ width: info.W, height: info.H, deviceScaleFactor: job.w / info.W });
      const times = [];
      for (let k = 0; k * job.every < info.D - 1e-6 && times.length < 600; k++) times.push(+(k * job.every).toFixed(3));
      const man = { duration: info.D, W: info.W, H: info.H, every: job.every, w: job.w, size: job.size ?? null, times, complete: false };
      writeJson(join(job.tdir, 'manifest.json'), man);
      for (const t of times) {
        if (job.cancelled || closed) return;
        const f = join(job.tdir, thumbName(t));
        if (!existsSync(f)) {
          await tab.evaluate(async (t) => {
            await window.trailerkit.seek(t);
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            await window.trailerkit.seek(t);
          }, t);
          await tab.screenshot({ path: f, type: 'jpeg', quality: 72 });
        }
        emit('thumbs', { hash: job.key, t, url: thumbUrl(job.key, t) });
      }
      man.complete = true;
      writeJson(join(job.tdir, 'manifest.json'), man);
      emit('thumbs', { hash: job.key, done: true, duration: info.D, total: times.length, W: info.W, H: info.H });
    } finally {
      await tab.close().catch(() => {});
    }
  }
  function pruneThumbs(keep) {
    let sets;
    try { sets = readdirSync(thumbsRoot).map((n) => ({ n, m: statSync(join(thumbsRoot, n)).mtimeMs })).sort((a, b) => b.m - a.m); } catch { return; }
    for (const s of sets.slice(THUMB_SETS_MAX)) if (s.n !== keep) rmSync(join(thumbsRoot, s.n), { recursive: true, force: true });
  }

  // ---------------- the stems the UI made, cached (the music takes seconds to synthesise in the page)
  // stems/<name>-<key>.wav; the key is the UI's hash of the page, the runtime and the edit's sound
  const stemsRoot = join(state, 'stems');
  const stemFile = (name, key) => join(stemsRoot, `${name}-${key}.wav`);
  function stemArgs(name, query) {
    if (!STEM_NAMES.includes(name)) throw Object.assign(new Error(`no stem "${name}" (music or sfx)`), { status: 404 });
    const key = query.get('key') ?? '';
    if (!/^[0-9a-f]{16,64}$/.test(key)) throw Object.assign(new Error('key must be the stem\'s hash: 16-64 hex digits'), { status: 400 });
    return { name, key, file: stemFile(name, key) };
  }
  /** Writes a request's body (a WAV file) to the cache, through a temp file and a rename. */
  function putStem(req, { name, key, file }) {
    return new Promise((ok, no) => {
      const len = +(req.headers['content-length'] ?? NaN);
      if (len > STEM_BYTES_MAX) return no(Object.assign(new Error(`the stem is larger than ${STEM_BYTES_MAX >> 20} MB`), { status: 413 }));
      mkdirSync(stemsRoot, { recursive: true });
      const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
      const out = createWriteStream(tmp);
      let size = 0, head = Buffer.alloc(0), failed = null;
      const bad = (e) => { if (failed) return; failed = e; out.destroy(); try { unlinkSync(tmp); } catch { /* none */ } no(e); };
      req.on('data', (c) => {
        if (failed) return;
        size += c.length;
        if (head.length < 12) head = Buffer.concat([head, c]).subarray(0, 12);
        if (size > STEM_BYTES_MAX) { bad(Object.assign(new Error(`the stem is larger than ${STEM_BYTES_MAX >> 20} MB`), { status: 413 })); req.destroy(); return; }
        if (!out.write(c)) { req.pause(); out.once('drain', () => req.resume()); }
      });
      req.on('error', bad);
      req.on('end', () => {
        if (failed) return;
        out.end(() => {
          if (failed) return;
          if (size < 44 || head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WAVE') return bad(Object.assign(new Error('the body must be a WAV file (RIFF/WAVE)'), { status: 400 }));
          try { renameSync(tmp, file); } catch (e) { return bad(e); }
          pruneStems(name);
          ok({ name, key, bytes: size });
        });
      });
    });
  }
  function pruneStems(name) {
    let files;
    try { files = readdirSync(stemsRoot).filter((f) => f.startsWith(`${name}-`) && f.endsWith('.wav')).map((f) => ({ f, m: statSync(join(stemsRoot, f)).mtimeMs })).sort((a, b) => b.m - a.m); } catch { return; }
    for (const x of files.slice(STEMS_MAX)) { try { unlinkSync(join(stemsRoot, x.f)); } catch { /* gone */ } }
  }

  // ---------------- the stems, baked ahead of time in a headless tab
  // The music takes seconds to synthesise (tens of seconds for a long video), and in the UI's preview
  // that work runs on the editor's own thread. The server makes it here instead: for the saved edit
  // when the studio starts and after each change, for every open proposal (so a review plays at once),
  // and for any edit the UI asks for (POST /api/stems/bake). A bake loads the page as the preview does,
  // computes each stem's key with the UI's own stemKey, and writes the WAV to the cache; a stem the page
  // has none of (no score, no effects, muted) is written as a <name>-<key>.none marker, so the UI
  // doesn't try to make it either. GET /api/stems/<name>?key&wait=<s> waits for a bake of that key.
  const bakeJobs = new Map(); // id (the edit and the frame size) → job
  const bakeByKey = new Map(); // a stem's key → the job making it
  // a wait that ends with the first of these promises, after `ms`, or when the studio closes, and leaves no timer behind
  let onClosed; const closedP = new Promise((r) => { onClosed = r; });
  function waitAny(ps, ms) { let t; return Promise.race([...ps, closedP, new Promise((r) => { t = setTimeout(r, Math.max(0, ms)); })]).finally(() => clearTimeout(t)); }
  let bakeQueue = [], baking = null, bakeRate = null; // seconds of work per second of video, measured
  const noneFile = (name, key) => join(stemsRoot, `${name}-${key}.none`);
  const bakeView = (j) => ({ id: j.id, state: j.state, keys: j.keys, started: j.started, finished: j.finished ?? null, est: j.est ?? null, error: j.error ?? null, proposal: j.proposal ?? null });
  /** Bake the stems of an edit (null: the saved one) at a frame size ('1080x1920', or null: the page's own). */
  function bake(e = null, size = null, { proposal = null, front = false } = {}) {
    if (!bakeEnabled || closed) return null;
    try { findBrowser(); } catch { return null; }
    const ed = e && !same(e, edit) ? e : null;
    const id = createHash('sha1').update(JSON.stringify([ed ?? 'saved', ed ? null : revision, size ?? null])).digest('hex').slice(0, 16);
    let job = bakeJobs.get(id);
    if (job && job.state !== 'failed') { if (front && job.state === 'queued') { bakeQueue = [job, ...bakeQueue.filter((x) => x !== job)]; } return job; }
    job = { id, edit: ed, size: size ?? null, state: 'queued', keys: {}, proposal, started: null };
    job.keysKnown = new Promise((r) => { job.knowKeys = r; });
    job.done = new Promise((r) => { job.finish = r; });
    bakeJobs.set(id, job);
    // a newer saved edit replaces the bakes of older ones still waiting
    if (!ed) bakeQueue = bakeQueue.filter((x) => { if (x.edit || x.size !== job.size) return true; x.state = 'cancelled'; x.knowKeys(); x.finish(); bakeJobs.delete(x.id); return false; });
    if (front) bakeQueue.unshift(job); else bakeQueue.push(job);
    while (bakeJobs.size > 40) { const [k, v] = bakeJobs.entries().next().value; if (v.state === 'queued' || v.state === 'building') break; bakeJobs.delete(k); }
    pumpBakes();
    return job;
  }
  function bakeSoon(ms = 900) { if (bakeEnabled) debounce('bake', ms, () => bake()); }
  function pumpBakes() {
    if (baking || closed) return;
    const job = bakeQueue.shift(); if (!job) return;
    baking = runBake(job).catch((err) => { job.state = 'failed'; job.error = err.message; if (!closed) log(`studio: could not bake the sound: ${err.message}`); emit('stems', bakeView(job)); })
      .finally(() => { job.knowKeys(); job.finish(); baking = null; setTimeout(pumpBakes, 0); });
  }
  async function runBake(job) {
    job.state = 'building'; job.started = Date.now();
    const b = await getBrowser();
    if (closed) return;
    const tab = await b.newPage();
    try {
      const sz = job.size ? parseSize(job.size) : null;
      await tab.setViewport({ width: sz?.width ?? 1280, height: sz?.height ?? 720, deviceScaleFactor: 1 });
      const q = new URLSearchParams({ studio: '1' });
      if (sz) q.set('size', job.size);
      if (job.edit) q.set('edit', JSON.stringify(job.edit));
      await tab.goto(`${internalOrigin}/page/${encodeURIComponent(pageName)}?${q}`, { waitUntil: 'load', timeout: 60000 });
      await tab.waitForFunction('window.trailerkit && window.trailerkit.ready', { timeout: 60000 });
      const info = await tab.evaluate(() => {
        const w = window, tk = w.trailerkit, st = tk.studio;
        return { ph: w.__trailerkitPageHash ?? null, runtime: w.Trailerkit?.version ?? null, score: w.__trailerkitScore ?? null, le: w.TRAILERKIT_EDIT ?? null,
          native: st?.native?.duration ?? tk.DURATION, tracks: st?.tracks ? JSON.parse(JSON.stringify(st.tracks())) : { duration: tk.DURATION },
          has: { music: !!tk.stems?.music, sfx: !!tk.stems?.sfx } };
      });
      const le = validateEdit(info.le ?? emptyEdit());
      for (const kind of STEM_NAMES) {
        job.keys[kind] = info.ph ? await stemKey({ kind, pageHash: info.ph, runtime: info.runtime, native: info.native, edit: le, score: info.score, tracks: info.tracks }) : null;
        if (job.keys[kind]) bakeByKey.set(job.keys[kind], job);
      }
      // the estimate: the last bake's pace, else a guess (music is about half a second per second)
      const D = info.tracks?.duration || info.native || 0;
      job.est = Math.max(2, Math.round((bakeRate ?? 0.5) * D));
      job.knowKeys();
      emit('stems', bakeView(job));
      mkdirSync(stemsRoot, { recursive: true });
      const t0 = Date.now();
      for (const kind of STEM_NAMES) {
        const key = job.keys[kind];
        if (!key || existsSync(stemFile(kind, key)) || existsSync(noneFile(kind, key))) continue;
        const b64 = info.has[kind] && !le.mute[kind] ? await tab.evaluate((k) => window.trailerkit.stems[k](), kind) : null;
        if (closed) return;
        if (!b64) { writeFileSync(noneFile(kind, key), ''); continue; }
        const tmp = `${stemFile(kind, key)}.${process.pid}.bake.tmp`;
        writeFileSync(tmp, Buffer.from(b64, 'base64'));
        renameSync(tmp, stemFile(kind, key));
        pruneStems(kind);
      }
      if (D > 1) bakeRate = Math.max(0.05, (Date.now() - t0) / 1000 / D);
      job.state = 'ready'; job.finished = Date.now();
      emit('stems', bakeView(job));
    } finally {
      await tab.close().catch(() => {});
    }
  }
  /** The bake that makes `key`, waiting up to `ms` for bakes whose keys aren't known yet. */
  async function bakeFor(key, ms) {
    const until = Date.now() + ms;
    for (;;) {
      const j = bakeByKey.get(key);
      if (j) return j;
      const pending = [...bakeJobs.values()].filter((x) => x.state === 'queued' || (x.state === 'building' && !Object.keys(x.keys).length));
      if (closed || !pending.length || Date.now() >= until) return null;
      await waitAny(pending.map((x) => x.keysKnown), until - Date.now());
    }
  }

  // ---------------- footage: video files for an edit's media clips (studio/AGENTIC.md §6)
  // PUT /api/media?name=<file> (the bytes) imports a video into <page dir>/media/; GET /api/media
  // lists them; GET /api/media/thumbs?path&every&w makes its filmstrip frames with ffmpeg; the files
  // themselves are served by /page/media/<file> (with ranges, so the video element can seek).
  const mediaThumbsRoot = join(state, 'media-thumbs');
  /** The lengths of the files an edit's media clips play (for validateEdit), checking each is there. */
  function mediaLens(e) {
    const out = {};
    for (const c of e?.clips ?? []) {
      if (c?.media == null || out[c.media] != null) continue;
      let files;
      try { files = mediaFilesOf(pagePath, { clips: [c] }); } catch (err) { throw Object.assign(new Error(err.message), { status: 400 }); }
      for (const { path, file } of files) {
        if (!existsSync(file)) throw Object.assign(new Error(`${path} is not in the page's folder: import it first (PUT /api/media)`), { status: 400 });
        try { out[path] = probeMedia(file).duration; } catch (err) { throw Object.assign(new Error(err.message), { status: 400 }); }
      }
    }
    return out;
  }
  /** Writes an upload into media/ (through a dot-file, renamed when complete, so the page's watcher sees one file). */
  function putMedia(req, name) {
    return new Promise((ok, no) => {
      let safe;
      try { safe = safeMediaName(name); } catch (e) { return no(Object.assign(e, { status: 400 })); }
      const len = +(req.headers['content-length'] ?? NaN);
      if (len > MEDIA_BYTES_MAX) return no(Object.assign(new Error('the file is larger than 2 GB'), { status: 413 }));
      const root = join(dir, MEDIA_DIR);
      mkdirSync(root, { recursive: true });
      // a name already taken by another file gets a number
      let final = safe, n = 1;
      const stem = safe.replace(/\.[^.]+$/, ''), ext = safe.slice(stem.length);
      while (existsSync(join(root, final))) final = `${stem}-${++n}${ext}`;
      const tmp = join(root, `.upload-${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp`);
      const out = createWriteStream(tmp);
      let size = 0, failed = null;
      const bad = (e) => { if (failed) return; failed = e; out.destroy(); try { unlinkSync(tmp); } catch { /* none */ } no(e); };
      req.on('data', (c) => {
        if (failed) return;
        size += c.length;
        if (size > MEDIA_BYTES_MAX) { bad(Object.assign(new Error('the file is larger than 2 GB'), { status: 413 })); req.destroy(); return; }
        if (!out.write(c)) { req.pause(); out.once('drain', () => req.resume()); }
      });
      req.on('error', bad);
      req.on('aborted', () => bad(Object.assign(new Error('the upload was cut off'), { status: 400 })));
      req.on('end', () => {
        if (failed) return;
        out.end(() => {
          if (failed) return;
          if (!size) return bad(Object.assign(new Error('the body is empty: send the video file\'s bytes'), { status: 400 }));
          let info;
          try { info = probeMedia(tmp); } catch (e) { return bad(Object.assign(new Error(`${name} is not a video ffmpeg can read`), { status: 400 })); }
          try { renameSync(tmp, join(root, final)); } catch (e) { return bad(e); }
          const path = `${MEDIA_DIR}/${final}`;
          log(`imported ${path} (${info.duration} s, ${info.width}×${info.height}${info.hasAudio ? ', with sound' : ''})`);
          ok({ path, name: final, bytes: size, duration: info.duration, width: info.width, height: info.height, hasAudio: info.hasAudio, video: info.video, url: `/page/${MEDIA_DIR}/${encodeURIComponent(final)}` });
        });
      });
    });
  }
  const thumbJobs = new Map();
  async function mediaThumbsFor(path, every, w) {
    const [{ file }] = mediaFilesOf(pagePath, { clips: [{ media: path }] });
    if (!existsSync(file)) throw Object.assign(new Error(`${path} is not in the page's folder`), { status: 404 });
    const st = statSync(file), info = probeMedia(file);
    const key = createHash('sha1').update(`${path}|${st.size}|${st.mtimeMs}|${every}|${w}`).digest('hex').slice(0, 16);
    const tdir = join(mediaThumbsRoot, key);
    if (!thumbJobs.has(key)) thumbJobs.set(key, mediaThumbs(file, tdir, { every, w }).finally(() => thumbJobs.delete(key)));
    const list = await thumbJobs.get(key);
    return { path, duration: info.duration, width: info.width, height: info.height, every, w, urls: list.map((x) => ({ t: x.t, url: `/api/media/thumbs/${key}/${x.name}` })) };
  }
  async function mediaApi(req, res, path, query) {
    const m = req.method;
    if (path === '/api/media' && m === 'GET') return json(res, 200, { dir: MEDIA_DIR, files: listMedia(dir) });
    if (path === '/api/media' && m === 'PUT') {
      const name = query.get('name');
      if (!name) return fail(res, 400, 'name is required: PUT /api/media?name=<file name> with the video\'s bytes');
      return json(res, 200, await putMedia(req, name));
    }
    if (path === '/api/media/thumbs' && m === 'GET') {
      const p = query.get('path'), every = query.has('every') ? +query.get('every') : 1, w = query.has('w') ? Math.round(+query.get('w')) : 160;
      let rel;
      try { rel = mediaPath(p); } catch (e) { return fail(res, 400, e.message); }
      if (!(every >= 0.1 && every <= 30)) return fail(res, 400, 'every must be 0.1-30 seconds');
      if (!(w >= 32 && w <= 640)) return fail(res, 400, 'w must be 32-640 px');
      return json(res, 200, await mediaThumbsFor(rel, +every.toFixed(3), w));
    }
    const tm = /^\/api\/media\/thumbs\/([0-9a-f]{16})\/(frame-\d{4}\.jpg)$/.exec(path);
    if (tm && (m === 'GET' || m === 'HEAD')) return sendFile(req, res, join(mediaThumbsRoot, tm[1], tm[2]), { cache: 'public, max-age=31536000, immutable', type: 'image/jpeg' });
    return fail(res, path === '/api/media' || path === '/api/media/thumbs' ? 405 : 404, `no route ${m} ${path}`);
  }

  // ---------------- requests
  const reqSig = (r) => `${r.state}|${r.note}|${(r.proposals ?? []).join(',')}`;
  let requestSnap = new Map(readRequests(dir).map((r) => [r.id, reqSig(r)]));
  function checkRequests() {
    const list = readRequests(dir);
    const next = new Map(list.map((r) => [r.id, reqSig(r)]));
    for (const r of list) if (requestSnap.get(r.id) !== next.get(r.id)) emit('request', { id: r.id, state: r.state, note: r.note ?? null, kind: r.kind ?? 'change', proposals: r.proposals ?? [] });
    for (const id of requestSnap.keys()) if (!next.has(id)) emit('request', { id, state: 'dismissed', note: null }); // taken out of requests.json
    requestSnap = next;
  }
  function ask(body) {
    const kind = body.kind ?? 'change';
    if (kind !== 'change' && kind !== 'bake' && kind !== 'notes') throw Object.assign(new Error('kind must be "change", "bake" or "notes"'), { status: 400 });
    let text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text && kind === 'bake') text = 'Bake the studio edit into the page, then reset edit.json.';
    let notes = null;
    if (kind === 'notes') {
      // the open notes (or the ones named), as they are now: one suggestion for each
      const props = readProposals(dir);
      const all = readNotes(dir).map((n) => noteState(n, props));
      if (body.notes != null && !(Array.isArray(body.notes) && body.notes.every((x) => typeof x === 'string'))) throw Object.assign(new Error('notes is a list of note ids'), { status: 400 });
      notes = body.notes ? all.filter((n) => body.notes.includes(n.id) && n.state !== 'done') : all.filter((n) => n.state === 'open');
      if (!notes.length) throw Object.assign(new Error(body.notes ? 'none of those notes is open' : 'no open notes to address: pin one on the timeline first (M)'), { status: 400 });
      notes = notes.map((n) => ({ id: n.id, at: n.at, pageAt: n.pageAt, scene: n.scene, text: n.text }));
      if (!text) text = `Address ${notes.length === 1 ? 'the note' : `the ${notes.length} notes`} on the timeline: one suggestion for each.`;
    }
    if (!text) throw Object.assign(new Error('text is required: what should the agent change?'), { status: 400 });
    if (text.length > 4000) throw Object.assign(new Error('text is longer than 4000 characters'), { status: 400 });
    if (body.scene != null && typeof body.scene !== 'string') throw Object.assign(new Error('scene must be a scene id'), { status: 400 });
    if (body.at != null && !(Number.isFinite(+body.at) && +body.at >= 0)) throw Object.assign(new Error('at must be a time in seconds'), { status: 400 });
    if (body.selection != null && JSON.stringify(body.selection).length > 16384) throw Object.assign(new Error('selection is larger than 16 KB'), { status: 400 });
    const extra = { page: pageName, revision };
    // a bake carries the edit it bakes, and the timeline it was made on
    if (kind === 'bake') Object.assign(extra, { edit, native });
    if (notes) extra.notes = notes;
    // `at` is video time; with clips, the page time it shows is what the agent edits
    if (body.at != null && edit.clips.length && native?.duration) extra.pageAt = +warp(+body.at, edit.clips, native.duration).toFixed(3);
    const item = addRequest(dir, { kind, text, scene: body.scene ?? null, at: body.at == null ? null : +body.at, selection: body.selection ?? null, extra });
    requestSnap.set(item.id, reqSig(item));
    emit('request', { id: item.id, state: item.state, note: null, kind });
    return item;
  }

  // ---------------- the agent runner (lib/agentrun.mjs): the user's own coding-agent CLI
  const providers = agents.providers ?? defaultProviders(env);
  const providerIds = providers.map((p) => p.id);
  const detector = createDetector(providers, { env, ttl: agents.ttl });
  let settings = readSettings(state);
  if (agent != null) {
    // --agent on the command line is the user's choice and consent
    settings = mergeSettings(settings, { agent, autoRun: agent !== 'manual' }, providerIds);
    writeSettings(state, settings);
  }
  const requestStore = {
    get: (id) => readRequests(dir).find((r) => r.id === id) ?? null,
    patch: (id, patch) => { const item = patchRequest(dir, id, patch); if (item) requestSnap.set(item.id, reqSig(item)); return item; },
  };
  const agentRunner = createRunner({
    pageDir: dir, pagePath, stateDir: state, providers, detector, store: requestStore, env, log, settings: () => settings, timeoutMs: agents.timeoutMs,
    emit: (item, event) => emit('request', { id: item.id, state: item.state, note: item.note ?? null, kind: item.kind ?? 'change', proposals: item.proposals ?? [], runner: item.runner ? { ...item.runner, log: undefined } : null, ...(event ? { event } : {}) }),
  });
  agentRunner.recover(readRequests(dir));
  /** After POST /api/ask: start the chosen agent when the user turned it on → the runner, or null. */
  function autoRun(item) {
    if (!settings.autoRun || settings.agent === 'manual' || !providerIds.includes(settings.agent)) return null;
    agentRunner.enqueue(item.id, settings.agent);
    return requestStore.get(item.id)?.runner ?? null;
  }
  async function agentApi(req, res, path, m) {
    if (path === '/api/agents' && m === 'GET') {
      const list = await detector.list(new URLSearchParams(req.url.split('?')[1] ?? '').has('refresh'));
      return json(res, 200, { providers: list.map(publicProvider), settings, root: agentRunner.root, running: agentRunner.busy(), queued: agentRunner.queued() });
    }
    if (path === '/api/settings' && m === 'GET') return json(res, 200, settings);
    if (path === '/api/settings' && m === 'PUT') {
      const next = mergeSettings(settings, await readBody(req), providerIds);
      if (next.agent !== 'manual' && next.autoRun) {
        const p = await detector.get(next.agent);
        if (!p?.installed) return fail(res, 400, `${p?.name ?? next.agent} is not installed on this computer`);
      }
      settings = next;
      writeSettings(state, settings);
      emit('settings', settings);
      return json(res, 200, settings);
    }
    const rr = /^\/api\/requests\/([^/]+)\/(run|cancel)$/.exec(path);
    if (rr && m === 'POST') {
      const id = decode(rr[1]);
      if (!requestStore.get(id)) return fail(res, 404, `no request "${rr[1]}"`);
      if (rr[2] === 'cancel') {
        if (!agentRunner.cancel(id)) return fail(res, 409, `${id} is not running or queued`);
        return json(res, 200, requestStore.get(id));
      }
      const body = await readBody(req);
      const use = body.agent ?? settings.agent;
      if (!use || use === 'manual') return fail(res, 400, 'pick an agent to run it with (settings.agent is "manual")');
      if (!providerIds.includes(use)) return fail(res, 400, `no agent "${use}"`);
      if (!settings.consented.includes(use)) return fail(res, 403, `turn on ${use} in the studio first (PUT /api/settings { agent, autoRun: true })`);
      agentRunner.enqueue(id, use);
      return json(res, 200, requestStore.get(id));
    }
    return fail(res, 405, `no route ${m} ${path}`);
  }


  // ================================================================ the agent on the timeline
  // (studio/AGENTIC.md §2-§3): what the page says about itself for the agent's ops (native.json's
  // texts, style and score), and proposals: edits the agent suggests, which the user accepts here.

  // ---------------- native.json's texts, style and score
  /** texts / style / score from a POST /api/native body, checked; only the fields it sends. */
  function nativeExtras(body) {
    const out = {};
    if (Array.isArray(body.texts)) {
      out.texts = body.texts.filter((t) => t && typeof t.key === 'string' && t.key && t.key.length <= 300).slice(0, 500).map((t) => {
        const own = typeof t.original === 'string' ? t.original : typeof t.text === 'string' ? t.text : ''; // the page's own words, never the edited ones
        return { key: t.key, text: own.slice(0, 2000), scene: typeof t.scene === 'string' ? t.scene : null };
      });
    }
    if (body.style !== undefined) out.style = typeof body.style === 'string' && body.style.length <= 60 ? body.style : null;
    if (body.score !== undefined) out.score = scoreInfo(body.score);
    return out;
  }
  const scoreInfo = (s) => {
    if (!s || typeof s !== 'object') return null;
    const o = {};
    for (const k of ['genre', 'key', 'scale']) if (typeof s[k] === 'string' && s[k].length <= 40) o[k] = s[k];
    if (Number.isFinite(+s.bpm) && s.bpm != null) o.bpm = +s.bpm;
    if (Number.isFinite(+s.drop) && s.drop != null) o.drop = +s.drop;
    return Object.keys(o).length ? o : null;
  };
  const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

  // When the UI doesn't send the page's texts (an older studio UI), the server reads them itself:
  // the page in a headless tab with ?studio=1, the look of the edit without its clips. Once per
  // version of the page.
  let probing = null;
  function probeSoon(ms = 1500) {
    if (!probe || closed) return;
    if (native?.textsFrom === 'ui' || (native?.texts && native.textsHash === pageHash())) return;
    debounce('probe', ms, () => { probing ??= probeTexts().catch((e) => closed || log(`studio: could not read the page's texts: ${e.message}`)).finally(() => { probing = null; }); });
  }
  async function probeTexts() {
    try { findBrowser(); } catch { return; }
    const hash = pageHash();
    const b = await getBrowser();
    if (closed) return;
    const tab = await b.newPage();
    try {
      await tab.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
      await openUrl(tab, `${internalOrigin}/page/${encodeURIComponent(pageName)}?studio=1&tkedit=native`);
      await tab.waitForFunction('window.trailerkit && window.trailerkit.ready', { timeout: 60000 });
      const info = await tab.evaluate(() => {
        const tk = window.trailerkit, tr = tk.studio?.tracks?.();
        return { D: tk.DURATION, scenes: (tk.scenes?.() ?? []).map((s) => ({ id: s.id, at: s.at, end: s.end })), texts: tr?.texts ?? null, style: tr?.style ?? null, score: tr?.score ?? null };
      });
      if (closed || native?.textsFrom === 'ui') return;
      const base = native ?? (info.D > 0 ? { duration: info.D, scenes: info.scenes } : null);
      if (!base) return;
      native = clean({ ...base, page: pageName, ...nativeExtras({ texts: info.texts ?? [], style: info.style, score: info.score }), textsFrom: 'probe', textsHash: hash });
      writeJson(nativeFile, native);
      emit('native', { native });
    } finally {
      await tab.close().catch(() => {});
    }
  }

  // ---------------- proposals (lib/proposals.mjs; the MCP server writes the same file)
  const sig = (p) => createHash('sha1').update(JSON.stringify(p)).digest('hex');
  let proposalSnap = new Map(readProposals(dir).map((p) => [p.id, sig(p)]));
  /** Tells the UI about a proposal that was added or changed (or deleted: proposal null). */
  function emitProposal(p, id = p?.id, state = p?.state ?? 'deleted') {
    if (p) proposalSnap.set(p.id, sig(p)); else proposalSnap.delete(id);
    if (p?.state === 'open' && p.edit) bake(p.edit, null, { proposal: p.id }); // its review plays at once
    emit('proposal', { id, state, proposal: p ?? null });
  }
  /** proposals.json changed on disk (the MCP server wrote it): an event for each one that differs. */
  function checkProposals() {
    const list = readProposals(dir);
    const seen = new Set();
    for (const p of list) { seen.add(p.id); if (proposalSnap.get(p.id) !== sig(p)) emitProposal(p); }
    for (const id of [...proposalSnap.keys()]) if (!seen.has(id)) emitProposal(null, id, 'deleted');
  }
  const ctx = () => ctxFor(dir, native); // with the lengths of the page's footage
  const findProposal = (id) => readProposals(dir).find((p) => p.id === id) ?? null;

  function acceptProposal(p, indexes) {
    const { edit: next, rebased } = acceptedEdit(p, { edit, revision, ctx: ctx(), indexes });
    checkNames(next);
    if (!same(next, edit)) setEdit(next, 'push', 'proposal', p.title, { proposal: p.id });
    const now = new Date().toISOString();
    const done = setProposal(dir, p.id, { state: 'accepted', decided: now, accepted: indexes == null ? null : [...indexes].sort((a, b) => a - b), revision, rebased });
    emitProposal(done);
    // the other variants of its group are answered by this one
    const others = p.group ? readProposals(dir).filter((x) => x.group === p.group && x.id !== p.id && x.state === 'open') : [];
    for (const o of others) emitProposal(setProposal(dir, o.id, { state: 'rejected', decided: now, reason: `"${p.title}" was accepted instead` }));
    return { proposal: done, rejected: others.map((o) => o.id), ...editState() };
  }

  // ---------------- notes pinned on the timeline (lib/notes.mjs): the agent answers them with proposals
  /** A note's place on the page's own timeline, and its scene, from where it sits on the video. */
  function notePlace(at) {
    const pageAt = edit.clips.length && native?.duration ? +warp(+at, edit.clips, native.duration).toFixed(3) : null;
    const t = pageAt ?? +at, sc = native?.scenes?.find((s) => t >= s.at && t < s.end);
    return { pageAt, scene: sc?.id ?? null };
  }
  const emitNotes = () => emit('notes', { notes: readNotes(dir) });
  async function notesApi(req, res, path, m) {
    if (path === '/api/notes' && m === 'GET') return json(res, 200, { notes: readNotes(dir) });
    if (path === '/api/notes' && m === 'POST') {
      const body = await readBody(req);
      const n = addNote(dir, { at: body.at, text: body.text, ...(Number.isFinite(+body.at) ? notePlace(+body.at) : {}) });
      emitNotes();
      return json(res, 200, { note: n });
    }
    const nm = /^\/api\/notes\/(n\d+)$/.exec(path);
    if (!nm) return fail(res, path === '/api/notes' ? 405 : 404, `no route ${m} ${path}`);
    if (m === 'PATCH') {
      const body = await readBody(req);
      const n = patchNote(dir, nm[1], { text: body.text, done: body.done, ...(body.at !== undefined ? { at: body.at, ...(Number.isFinite(+body.at) ? notePlace(+body.at) : {}) } : {}) });
      if (!n) return fail(res, 404, `no note "${nm[1]}"`);
      emitNotes();
      return json(res, 200, { note: n });
    }
    if (m === 'DELETE') {
      const n = removeNote(dir, nm[1]);
      if (!n) return fail(res, 404, `no note "${nm[1]}"`);
      emitNotes();
      return json(res, 200, { id: n.id, state: 'deleted' });
    }
    return fail(res, 405, `no route ${m} ${path}`);
  }

  async function proposalApi(req, res, path, m) {
    if (path === '/api/proposals' && m === 'GET') return json(res, 200, readProposals(dir));
    if (path === '/api/proposals' && m === 'POST') {
      const body = await readBody(req);
      const stored = propose(dir, { ...body, author: body.author ?? 'You' }, { base: { edit, revision, hash: editHash(edit) }, ctx: ctx() });
      for (const p of stored) emitProposal(p);
      return json(res, 200, { proposals: stored });
    }
    if (path === '/api/proposals') return fail(res, 405, `no route ${m} ${path}`);
    const pm = /^\/api\/proposals\/([^/]+)(?:\/(accept|reject))?$/.exec(path);
    if (!pm) return fail(res, 404, `no route ${m} ${path}`);
    const id = decode(pm[1]);
    const p = findProposal(id);
    if (!p) return fail(res, 404, `no proposal "${pm[1]}"`);
    if (pm[2] === 'accept' && m === 'POST') {
      const body = await readBody(req);
      return json(res, 200, acceptProposal(p, body.ops ?? null));
    }
    if (pm[2] === 'reject' && m === 'POST') {
      if (p.state !== 'open') return fail(res, 409, `${p.id} is already ${p.state}`, { proposal: p });
      const body = await readBody(req);
      const done = setProposal(dir, p.id, { state: 'rejected', decided: new Date().toISOString(), ...(typeof body.reason === 'string' ? { reason: body.reason.slice(0, 500) } : {}) });
      emitProposal(done);
      return json(res, 200, { proposal: done });
    }
    if (!pm[2] && m === 'GET') return json(res, 200, p);
    if (!pm[2] && m === 'DELETE') {
      removeProposal(dir, p.id);
      emitProposal(null, p.id, 'deleted');
      return json(res, 200, { id: p.id, state: 'deleted' });
    }
    return fail(res, 405, `no route ${m} ${path}`);
  }
  // ================================================================ end of the agent on the timeline

  // ---------------- watching the page folder
  const watchers = [];
  const timers = {};
  const debounce = (k, ms, fn) => { clearTimeout(timers[k]); timers[k] = setTimeout(fn, ms); };
  let changed = new Set(), burstAt = 0, lastPageHash = pageHash();
  // a burst of writes (an agent saving files, a build) is one page event: 200 ms after the last
  // write, or every PAGE_MAX_WAIT while it goes on; nothing when the files the page loads are unchanged
  function flushPage() {
    const files = [...changed].sort();
    changed = new Set(); burstAt = 0;
    if (!files.length) return;
    const ph = pageHash();
    if (ph === lastPageHash) return;
    lastPageHash = ph;
    emit('page', { files, pageHash: ph });
    bakeSoon();
    if (native?.textsFrom !== 'ui') probeSoon(); // the page's words may have changed
  }
  function onFsEvent(name) {
    if (!name) return;
    const f = String(name).replace(/\\/g, '/');
    if (f === 'edit.json') return debounce('edit', 120, checkEditFile);
    if (f === '.trailerkit/studio/requests.json') return debounce('requests', 80, checkRequests);
    if (f === '.trailerkit/studio/proposals.json') return debounce('proposals', 80, checkProposals);
    if (!isPageFile(dir, f, profiles)) return;
    changed.add(f);
    const now = Date.now();
    burstAt ||= now;
    debounce('page', now - burstAt > PAGE_MAX_WAIT ? 0 : PAGE_DEBOUNCE, flushPage);
  }
  function checkEditFile() {
    if (!existsSync(editPath(pagePath))) {
      if (!isEmptyEdit(edit)) setEdit(emptyEdit(), 'push', 'file');
      else if (editError) { editError = null; emit('edit', { revision, by: 'file', error: null, fixed: true, ...editState() }); }
      return;
    }
    const broken = editError;
    const e = readEditFile();
    if (!e) { emit('edit', { revision, by: 'file', error: editError, ...editState() }); return; } // half-written or broken: keep ours
    if (!same(e, edit)) setEdit(e, 'push', 'file');
    else if (broken) emit('edit', { revision, by: 'file', error: null, fixed: true, ...editState() }); // valid again, as it was: the UI's warning goes
  }
  try {
    const w = watch(dir, { recursive: true }, (_ev, name) => onFsEvent(name));
    w.on('error', () => {});
    watchers.push(w);
  } catch {
    // no recursive watching here: watch the folder itself
    try { const w = watch(dir, (_ev, name) => onFsEvent(name)); w.on('error', () => {}); watchers.push(w); } catch { /* no events */ }
  }
  // requests.json sits under .trailerkit (skipped by some recursive watchers): watch it directly too
  try {
    const w = watch(state, (_ev, name) => {
      if (name === 'requests.json') debounce('requests', 80, checkRequests);
      else if (name === 'proposals.json') debounce('proposals', 80, checkProposals);
    });
    w.on('error', () => {});
    watchers.push(w);
  } catch { /* none */ }
  // a watcher can miss a rename on some systems: look at proposals.json now and then too
  const proposalPoll = setInterval(() => { try { const st = statSync(join(state, 'proposals.json')); if (st.mtimeMs !== proposalPoll.m) { proposalPoll.m = st.mtimeMs; checkProposals(); } } catch { /* none yet */ } }, 1000);
  proposalPoll.unref?.();

  // ---------------- routes
  const placeholder = () => `<!doctype html><html><head><meta charset="utf-8"><title>trailerkit studio</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:860px;margin:40px auto;padding:0 20px;color:#ddd;background:#111}code{color:#ffb86b}a{color:#8ab4ff}td{padding:2px 12px 2px 0;vertical-align:top}iframe{width:100%;aspect-ratio:16/9;border:1px solid #333;background:#000}</style></head><body>
<h1>trailerkit studio</h1><p>The editor UI (<code>studio/index.html</code>) is not in this build of trailerkit ${esc(PKG.version)}; the server is running. Page: <a href="/page/${esc(encodeURIComponent(pageName))}">${esc(pagePath)}</a></p>
<iframe src="/page/${esc(encodeURIComponent(pageName))}?studio=1"></iframe>
<h2>API</h2><table>${[
    ['GET /api/project', 'the project, edit, revision, styles, scores, locked Pro items, renders'],
    ['GET /api/edit', '{ edit, revision, canUndo, canRedo }'],
    ['PUT /api/edit', '{ edit, revision } → { edit, revision }, 409 when revision is stale'],
    ['POST /api/undo, /api/redo', '{ edit, revision, canUndo, canRedo }'],
    ['POST /api/native', '{ duration, scenes, texts?, style?, score? } the page\'s own timeline and words, reported by the UI'],
    ['GET /api/events', 'Server-Sent Events: page, edit, render, thumbs, request, proposal, native'],
    ['POST /api/render', '{ format, beat?, motionBlur? } → { id }'],
    ['GET /api/renders', 'the renders; DELETE /api/render/&lt;id&gt; cancels one'],
    ['GET /api/thumbs?every=0.5&amp;w=320&amp;size=1080x1920', 'frames of the native timeline'],
    ['GET, PUT /api/stems/&lt;music|sfx&gt;?key=&lt;hash&gt;', 'the stems the UI made, cached as WAV'],
    ['POST /api/ask', '{ text, scene?, at?, selection?, kind? } → { id }'],
    ['GET /api/requests', 'requests for the coding agent; DELETE /api/requests/&lt;id&gt; dismisses one'],
    ['GET /api/agents', 'the coding-agent CLIs the studio can run, and the settings'],
    ['GET, PUT /api/settings', '{ agent: "manual"|&lt;id&gt;, autoRun, timeoutMin }'],
    ['POST /api/requests/&lt;id&gt;/run, /cancel', 'run a request with the agent, or stop it'],
    ['GET, POST /api/proposals', 'the agent\'s proposals; POST { title, note?, ops? | edit?, variants? } makes one'],
    ['POST /api/proposals/&lt;id&gt;/accept, /reject', 'accept { ops?: [indexes] } (409 when it no longer applies) or reject; DELETE /api/proposals/&lt;id&gt;'],
  ].map(([a, b]) => `<tr><td><code>${a}</code></td><td>${b}</td></tr>`).join('')}</table></body></html>`;

  async function api(req, res, path, query) {
    const m = req.method;
    if (path === '/api/project' && m === 'GET') return json(res, 200, project());
    if (path === '/api/edit' && m === 'GET') return json(res, 200, editState());
    if (path === '/api/edit' && m === 'PUT') {
      const body = await readBody(req);
      if (body.revision == null || !Number.isInteger(+body.revision)) return fail(res, 400, 'revision is required (the revision this edit was made on)');
      if (+body.revision !== revision) return fail(res, 409, `the edit changed (revision ${revision}, yours is ${body.revision}); reload it and try again`, { edit, revision });
      let next;
      try { next = validateEdit(body.edit, { native: native?.duration, media: mediaLens(body.edit) }); } catch (e) { return fail(res, e.status ?? 400, e.message); }
      checkNames(next);
      if (!same(next, edit)) setEdit(next, 'push');
      else if (editError) { writeEdit(edit); editError = null; emit('edit', { revision, by: 'studio', error: null, fixed: true, ...editState() }); } // a save overwrites a broken edit.json
      return json(res, 200, editState());
    }
    if ((path === '/api/undo' || path === '/api/redo') && m === 'POST') {
      const [from, to] = path === '/api/undo' ? [past, future] : [future, past];
      const [fromL, toL] = path === '/api/undo' ? [pastL, futureL] : [futureL, pastL];
      if (from.length) { to.push(edit); toL.push(fromL.pop() ?? null); const prev = from.pop(); setEdit(prev, 'move'); }
      return json(res, 200, editState());
    }
    if (path === '/api/native' && m === 'GET') return json(res, 200, { native });
    if (path === '/api/native' && m === 'POST') {
      const body = await readBody(req);
      const d = +body.duration;
      if (!(Number.isFinite(d) && d > 0 && d <= 3600)) return fail(res, 400, 'duration must be the page\'s length in seconds');
      const scenes = Array.isArray(body.scenes) ? body.scenes.filter((s) => s && typeof s.id === 'string' && Number.isFinite(+s.at) && Number.isFinite(+s.end)).map((s) => ({ id: s.id, at: +s.at, end: +s.end })) : [];
      const told = nativeExtras(body);
      // texts, style and score are optional (an older UI sends only the timeline): keep what we knew, and learn them
      const keep = native ? { texts: native.texts, style: native.style, score: native.score, textsFrom: native.textsFrom, textsHash: native.textsHash } : {};
      native = clean({ duration: d, scenes, page: pageName, ...keep, ...told, ...(told.texts ? { textsFrom: 'ui', textsHash: pageHash() } : {}) });
      writeJson(nativeFile, native);
      if (!told.texts) probeSoon(0);
      return json(res, 200, { native });
    }
    if (path === '/api/events' && m === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`retry: 1000\nevent: hello\ndata: ${JSON.stringify({ revision, version: PKG.version })}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 15000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    if (path === '/api/render' && m === 'POST') {
      const job = enqueueRender(await readBody(req));
      return json(res, 200, { id: job.id, state: job.state });
    }
    if (path === '/api/renders' && m === 'GET') return json(res, 200, renderList());
    const xm = /^\/api\/render\/([^/]+)\/export$/.exec(path);
    if (xm && m === 'POST') {
      const job = renders.find((r) => r.id === decode(xm[1]));
      if (!job) return fail(res, 404, `no render "${xm[1]}"`);
      const body = await readBody(req);
      let presets;
      try { presets = parsePresets(Array.isArray(body.presets) ? body.presets.join(',') : body.presets ?? 'all'); } catch (e) { return fail(res, 400, e.message); }
      return json(res, 202, pub(exportRender(job, presets)));
    }
    if (path === '/api/export/presets' && m === 'GET') return json(res, 200, Object.entries(PRESETS).map(([id, p]) => ({ id, title: p.title, note: p.note })));
    const rm = /^\/api\/render\/([^/]+)$/.exec(path);
    if (rm && m === 'DELETE') {
      const job = cancelRender(decode(rm[1]));
      return job ? json(res, 200, pub(job)) : fail(res, 404, `no render "${rm[1]}"`);
    }
    if (rm && m === 'GET') {
      const job = renders.find((r) => r.id === decode(rm[1]));
      return job ? json(res, 200, pub(job)) : fail(res, 404, `no render "${rm[1]}"`);
    }
    if (path === '/api/thumbs' && m === 'GET') {
      const every = query.has('every') ? +query.get('every') : 0.5, w = query.has('w') ? Math.round(+query.get('w')) : 320;
      if (!(every >= 0.1 && every <= 10)) return fail(res, 400, 'every must be 0.1-10 seconds');
      if (!(w >= 32 && w <= 960)) return fail(res, 400, 'w must be 32-960 px');
      let size = null;
      if (query.get('size')) {
        let sz;
        try { sz = parseSize(query.get('size')); } catch (e) { return fail(res, 400, `size: ${e.message}`); }
        size = `${sz.width}x${sz.height}`;
      }
      const r = thumbsFor(+every.toFixed(3), w, size);
      return r.error && !r.urls.length ? fail(res, 503, r.error, r) : json(res, 200, r);
    }
    if (path === '/api/stems/bake' && m === 'POST') {
      const body = await readBody(req);
      let e = null;
      if (body?.edit != null) { try { e = validateEdit(body.edit, { native: native?.duration || undefined }); } catch (err) { return fail(res, 400, err.message); } }
      if (body?.size != null) { try { parseSize(String(body.size)); } catch (err) { return fail(res, 400, err.message); } }
      const j = bake(e, body?.size ?? null, { front: true });
      // not an error: the UI then makes the sound in its own preview, as it always could
      if (!j) return json(res, 200, { id: null, state: 'off', reason: bakeEnabled ? 'no browser to bake the sound in' : 'baking is off' });
      return json(res, 202, bakeView(j));
    }
    const bm = /^\/api\/stems\/bake\/([0-9a-f]{16})$/.exec(path);
    if (bm && m === 'GET') { const j = bakeJobs.get(bm[1]); return j ? json(res, 200, bakeView(j)) : fail(res, 404, 'no such bake'); }
    if (path === '/api/stems/bakes' && m === 'GET') return json(res, 200, { bakes: [...bakeJobs.values()].map(bakeView), rate: bakeRate });
    const sm = /^\/api\/stems\/([^/]+)$/.exec(path);
    if (sm && (m === 'GET' || m === 'HEAD')) {
      const st = stemArgs(decode(sm[1]), query);
      const wait = Math.min(180, Math.max(0, +(query.get('wait') ?? 0) || 0)) * 1000;
      if (wait && !existsSync(st.file) && !existsSync(noneFile(st.name, st.key))) {
        // a bake of this key (or one whose keys aren't known yet) is under way: its result is the answer
        const j = await bakeFor(st.key, wait);
        if (j && j.state !== 'ready') await waitAny([j.done], wait);
      }
      if (existsSync(noneFile(st.name, st.key))) return send(res, 204, undefined, { 'X-Trailerkit-Stem': 'none' });
      // nothing cached is an answer, not an error (the browser would log a 404 on every first load)
      if (!existsSync(st.file)) return send(res, 204, undefined, { 'X-Trailerkit-Stem': 'miss' });
      try { const now = new Date(); utimesSync(st.file, now, now); } catch { /* gone */ } // used: kept by the pruning
      return sendFile(req, res, st.file, { cache: 'no-store', type: 'audio/wav' });
    }
    if (sm && m === 'PUT') return json(res, 200, await putStem(req, stemArgs(decode(sm[1]), query)));
    if (sm) return fail(res, 405, `no route ${m} ${path}`);
    if (path === '/api/notes' || path.startsWith('/api/notes/')) return notesApi(req, res, path, m);
    if (path === '/api/ask' && m === 'POST') {
      const item = ask(await readBody(req));
      const runner = autoRun(item);
      return json(res, 200, { id: item.id, state: item.state, kind: item.kind, text: item.text, ...(runner ? { runner } : {}) });
    }
    const dm = /^\/api\/requests\/([^/]+)$/.exec(path);
    if (dm && m === 'DELETE') {
      // dismissed by the user: a pending, manual, failed or done request leaves the list (a running one is stopped first)
      const id = decode(dm[1]);
      const item = requestStore.get(id);
      if (!item) return fail(res, 404, `no request "${dm[1]}"`);
      if (agentRunner.busy() === id) return fail(res, 409, `${id} is running: stop it first`);
      if (agentRunner.queued().includes(id)) agentRunner.cancel(id);
      removeRequest(dir, id);
      requestSnap.delete(id);
      emit('request', { id, state: 'dismissed', note: null, kind: item.kind ?? 'change' });
      return json(res, 200, { id, state: 'dismissed' });
    }
    if (path === '/api/media' || path.startsWith('/api/media/')) return mediaApi(req, res, path, query);
    if (path.startsWith('/api/agents') || path.startsWith('/api/settings') || /^\/api\/requests\/[^/]+\/(run|cancel)$/.test(path)) return agentApi(req, res, path, m);
    if (path === '/api/requests' && m === 'GET') return json(res, 200, readRequests(dir));
    if (path === '/api/proposals' || path.startsWith('/api/proposals/')) return proposalApi(req, res, path, m);
    return fail(res, path.startsWith('/api/') && ['/api/project', '/api/edit', '/api/undo', '/api/redo', '/api/native', '/api/events', '/api/render', '/api/renders', '/api/thumbs', '/api/ask', '/api/requests', '/api/agents', '/api/settings'].includes(path) ? 405 : 404, `no route ${m} ${path}`);
  }

  async function handle(req, res) {
    const url = req.url ?? '/';
    const qi = url.indexOf('?');
    const path = qi < 0 ? url : url.slice(0, qi);
    const query = new URLSearchParams(qi < 0 ? '' : url.slice(qi + 1));
    // only this machine's names for the server, so a web page can't reach it by DNS rebinding
    if (!anyHost && !isLoopback(hostOf(req.headers.host))) return fail(res, 403, 'the studio only answers on localhost');
    if (!['GET', 'HEAD'].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin && origin !== 'null') {
        let oh;
        try { oh = new URL(origin).host; } catch { oh = null; }
        if (oh !== req.headers.host) return fail(res, 403, 'cross-origin requests are refused');
      }
      const ct = req.headers['content-type'] ?? '';
      if (path.startsWith('/api/stems/')) { if (req.method === 'PUT' && !/^(audio\/(wav|x-wav|wave)|application\/octet-stream)\b/i.test(ct)) return fail(res, 415, 'send the stem as WAV bytes (Content-Type: audio/wav)'); }
      else if (path === '/api/media') { if (req.method === 'PUT' && !/^(video\/[\w.+-]+|application\/octet-stream)\b/i.test(ct)) return fail(res, 415, 'send the video\'s bytes (Content-Type: video/mp4, video/webm, video/quicktime or application/octet-stream)'); }
      else if (['POST', 'PUT'].includes(req.method) && !/^application\/json\b/i.test(ct)) return fail(res, 415, 'send JSON (Content-Type: application/json)');
    }
    if (path.startsWith('/api/')) return api(req, res, path, query);
    if (!['GET', 'HEAD'].includes(req.method)) return fail(res, 405, `${req.method} is not allowed here`);

    if (path === '/' || path === '/index.html') {
      const f = join(STUDIO_UI, 'index.html');
      if (existsSync(f)) return sendFile(req, res, f);
      return send(res, 200, req.method === 'HEAD' ? undefined : placeholder(), { 'Content-Type': 'text/html; charset=utf-8' });
    }
    const routes = [['/studio/', () => [STUDIO_UI]], ['/page/', () => [dir]], ['/packs/', packRoots], ['/renders/', () => [outDir]], ['/runtime/', () => [RUNTIME]], ['/thumbs/', () => [thumbsRoot]]];
    for (const [prefix, roots] of routes) {
      if (!path.startsWith(prefix)) continue;
      const rel = decode(path.slice(prefix.length));
      if (rel == null) return fail(res, 400, 'bad URL encoding');
      const files = roots().map((r) => safeJoin(r, rel));
      if (files.some((f) => f === null)) return fail(res, 403, 'that path is outside the folder');
      const file = files.find((f) => existsSync(f) && statSync(f).isFile());
      if (!file) return fail(res, 404, `not found: ${rel}`);
      if (prefix === '/page/' && file === pagePath) {
        // ?edit=<json>: the studio previews a proposal with the page as that edit, without saving it
        let other = null;
        if (query.get('studio') === '1' && query.get('edit')) {
          try { const raw = JSON.parse(query.get('edit')); other = validateEdit(raw, { native: native?.duration, media: mediaLens(raw) }); }
          catch (e) { return fail(res, 400, `edit: ${e.message}`); }
        }
        const html = injectPage(readFileSync(file, 'utf8'), query.get('tkedit'), query.get('studio') === '1', other);
        return send(res, 200, req.method === 'HEAD' ? undefined : html, { 'Content-Type': 'text/html; charset=utf-8' });
      }
      return sendFile(req, res, file, { cache: prefix === '/thumbs/' ? 'public, max-age=31536000, immutable' : 'no-cache' });
    }
    if (path === '/favicon.ico') return send(res, 204, undefined);
    return fail(res, 404, `not found: ${path}`);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (res.headersSent) return res.destroy();
      fail(res, e.status ?? 500, e.message ?? String(e), e.extra);
    });
  });

  // ---------------- listen: the port, else the next `tries`
  let bound = null;
  for (let i = 0; i <= tries; i++) {
    const p = port === 0 ? 0 : port + i;
    try {
      await new Promise((ok, no) => {
        const onErr = (e) => { server.off('listening', onOk); no(e); };
        const onOk = () => { server.off('error', onErr); ok(); };
        server.once('error', onErr);
        server.once('listening', onOk);
        server.listen(p, host);
      });
      bound = server.address().port;
      break;
    } catch (e) {
      if (e.code !== 'EADDRINUSE' || port === 0 || i === tries) {
        for (const w of watchers) w.close();
        throw e.code === 'EADDRINUSE' ? new Error(`Ports ${port}-${port + tries} are all in use; pass --port <another>`) : e;
      }
    }
  }
  const shown = host === '0.0.0.0' || host === '::' ? 'localhost' : host.includes(':') ? `[${host}]` : host;
  const url = `http://${shown}:${bound}/`;
  const internalOrigin = `http://${isLoopback(host) || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : shown}:${bound}`;
  log(`trailerkit studio: ${url} (${pagePath})`);
  bakeSoon(100); // the sound of the saved edit, before the UI asks for it
  if (!native?.texts) probeSoon(400); // its scenes and words, for an agent that asks before the UI is open
  if (open) openBrowser(url);

  async function close() {
    if (closed) return;
    closed = true;
    onClosed(); // a stem request waiting on a bake answers now
    for (const w of watchers) { try { w.close(); } catch { /* closed */ } }
    for (const t of Object.values(timers)) clearTimeout(t);
    clearInterval(proposalPoll);
    if (thumbJob) thumbJob.cancelled = true;
    for (const j of queue.splice(0)) Object.assign(j, { state: 'failed', error: 'the studio closed', cancelled: true });
    if (running) { running.cancelled = true; killTree(running.child); }
    await agentRunner.close();
    for (const c of clients) { try { c.end(); } catch { /* gone */ } }
    clients.clear();
    // the headless browser first: a probe, bake or thumbnail waiting on a page (up to a minute) fails at once
    try { await (browserLaunch ?? Promise.resolve()); } catch { /* never launched */ }
    if (browser) await browser.close().catch(() => {});
    try { await probing; } catch { /* the browser went */ }
    await new Promise((ok) => { server.close(() => ok()); server.closeAllConnections?.(); });
  }

  return { url, port: bound, host, page: pagePath, dir, server, close, emit };
}
