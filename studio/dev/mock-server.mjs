#!/usr/bin/env node
// Dev only: a stand-in for `trailerkit studio`'s server (lib/studio.mjs, CONTRACT.md §4), so the
// editor UI can be developed, screenshotted and tested with canned states. node:http, no deps.
//
//   node studio/dev/mock-server.mjs [--port 4610] [--example keynote|hero] [--empty] [--shim]
//                                   [--no-thumbs] [--fail-render] [--broken] [--latency ms]
//
// It serves studio/, an example page at /page/ (its ../../runtime/ resolves to /runtime/), and fakes
// the API in the shapes the real server uses: project, edit with revisions and undo/redo, SSE (hello,
// edit, page, render, thumbs, request), renders with progress, thumbnails (made with puppeteer-core
// in the background, cached in the OS temp dir), cached stems (in memory) and agent requests
// (pending → working → done), and the agent's proposals (studio/AGENTIC.md §3): GET/POST
// /api/proposals, accept (with op indexes; 409 when the ops no longer apply), reject, DELETE, SSE
// `proposal`, built with studio/ops.js as the real server builds them. POST /dev/propose makes one as an
// agent would (`base` in the body pretends it was made on an older revision).
// --shim injects studio/dev/studio-shim.js, for a runtime without api.studio. --broken puts a typo in
// the page (Trailerkit.creat), to show the page error state.
import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync, watch, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateEdit, emptyEdit, isEmptyEdit } from '../../lib/edit.mjs';
import { applyOps, diffEdits } from '../ops.js';

const HERE = dirname(fileURLToPath(import.meta.url)), STUDIO = resolve(HERE, '..'), ROOT = resolve(STUDIO, '..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
const flag = (k) => process.argv.includes('--' + k);
const PORT = +arg('port', process.env.PORT || 4610), EXAMPLE = arg('example', 'keynote');
const EMPTY = flag('empty'), SHIM = flag('shim'), THUMBS = !flag('no-thumbs'), FAIL_RENDER = flag('fail-render'), BROKEN = flag('broken'), LATENCY = +arg('latency', 0);
const PAGE_DIR = EXAMPLE === 'hero' ? join(ROOT, 'examples/hero') : join(ROOT, 'examples/styles', EXAMPLE);
const PAGE = 'index.html';
const FAKE_MP4 = join(ROOT, 'examples/hero/assets/landing-live.mp4');
if (!existsSync(join(PAGE_DIR, PAGE))) { console.error(`no page at ${join(PAGE_DIR, PAGE)}`); process.exit(1); }

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.woff2': 'font/woff2', '.srt': 'text/plain' };

// ---------------------------------------------------------------- state (shapes as lib/studio.mjs)
const BUY = { style: 'https://buy.polar.sh/polar_cl_EpwQ8dVeEMcyfO0rByxJWLkwhIh7ChJnMSpTX20ZUUQ', score: 'https://buy.polar.sh/polar_cl_qHqTvp4Od1iSrMKmoQXLVZ4IhXfDbuiUNOlxh2wFqEC' };
const PRO = [
  ...['phosphor', 'clay', 'mercury', 'blueprint', 'riso', 'aurora', 'ledger', 'noir', 'swiss', 'sticker', 'papercut', 'arcade'].map((name) => ({ name, kind: 'style', pack: 'styles-pro' })),
  ...[['low-orbit', 'cinematic'], ['bright-side', 'pop'], ['tape-room', 'lo-fi jazz'], ['pressure', 'trap'], ['neon-drive', 'synthwave'], ['afterglow', 'future bass'], ['night-shift', 'deep house'], ['mirrorball', 'filter house'], ['fast-lane', 'liquid drum & bass'], ['glitter', 'hyperpop'], ['golden-hour', 'amapiano'], ['open-road', 'stomp-clap folk'], ['summit', 'epic trailer'], ['clean-room', 'tech keynote'], ['pocket-hero', 'chiptune'], ['after-hours', 'noir jazz']].map(([name, genre]) => ({ name, kind: 'score', pack: 'scores-pro', genre })),
];
const BUILTIN_STYLES = ['classic', 'keynote', 'pitch', 'hype', 'studio'], PRESETS = ['demo-pulse'];
const storyboard = existsSync(join(PAGE_DIR, 'storyboard.json')) ? JSON.parse(readFileSync(join(PAGE_DIR, 'storyboard.json'), 'utf8')) : null;
const notes = []; let noteN = 1;
let native = null;
let edit = emptyEdit(), revision = 1;
const past = [], future = [], pastL = [], futureL = []; // the edits, and the label of each step (a proposal's title)
const renders = [], requests = [];
let thumbs = [], thumbsDone = false;
const stems = new Map();

const editState = () => ({ edit, revision, canUndo: past.length > 0, canRedo: future.length > 0, undoLabel: pastL.at(-1) ?? null, redoLabel: futureL.at(-1) ?? null });
/** A new edit on the history, with its label (null for a plain edit), as lib/studio.mjs keeps it. */
function pushEdit(e, label = null) { past.push(edit); pastL.push(label); if (past.length > 200) { past.shift(); pastL.shift(); } future.length = 0; futureL.length = 0; edit = e; revision++; }

// ---------------------------------------------------------------- proposals (as lib/proposals.mjs)
const proposals = [], acceptCalls = [], nativePosts = [];
let pn = 0, gn = 0;
const ctx = () => ({ native: native?.duration, scenes: native?.scenes || [], texts: native?.texts || [] });
/** One proposal, or a group of variants, against the current edit (or `base`, a revision, for tests). */
function propose(b, { author, request = null, base } = {}) {
  if (!(native?.duration > 0)) throw new Error('the page\'s length is not known yet: open it in the studio once');
  const items = Array.isArray(b.variants) && b.variants.length ? b.variants : [b];
  const group = items.length > 1 ? `g${++gn}` : null, made = [];
  const groupTitle = group ? (typeof b.title === 'string' && b.title) || null : null;
  for (const v of items) {
    if (!v.title) throw new Error('a proposal needs a title');
    let next, ops = null, steps = null;
    if (Array.isArray(v.ops) && v.ops.length) { ops = v.ops; ({ edit: next, summaries: steps } = applyOps(edit, ops, ctx())); }
    else if (v.edit) next = validateEdit(v.edit, { native: native.duration });
    else throw new Error('a proposal needs ops or an edit');
    const d = diffEdits(edit, next, ctx());
    const pr = { id: `p${++pn}`, group, groupTitle, title: v.title, note: v.note ?? b.note ?? null, author, request: v.request ?? request ?? b.request ?? null, answers: v.answers ?? b.answers ?? null, base: base ?? revision, baseHash: null,
      ops, steps, edit: next, changes: d.changes, before: +d.before.toFixed(3), after: +d.after.toFixed(3), state: 'open', created: new Date(Date.now() - (v.ago || 0) * 1000).toISOString(), decided: null, accepted: null };
    made.push(pr);
  }
  for (const pr of made) {
    proposals.push(pr); send('proposal', { id: pr.id, state: pr.state, proposal: pr });
    const rq = pr.request && requests.find((r) => r.id === pr.request);
    if (rq) { (rq.proposals ||= []).push(pr.id); send('request', { id: rq.id, state: rq.state, note: rq.note ?? null, kind: rq.kind ?? 'change', proposals: rq.proposals, ...(rq.runner ? { runner: rq.runner } : {}) }); }
  }
  return made;
}
function decide(pr, st, { picks = null, rebased = false, reason } = {}) {
  Object.assign(pr, { state: st, decided: new Date().toISOString(), accepted: st === 'accepted' && picks ? picks : null }, st === 'accepted' ? { revision, rebased } : {}, reason ? { reason } : {});
  send('proposal', { id: pr.id, state: pr.state, proposal: pr });
  if (st === 'accepted' && pr.group) for (const o of proposals) if (o !== pr && o.group === pr.group && o.state === 'open') { Object.assign(o, { state: 'rejected', decided: pr.decided, reason: `“${pr.title}” was accepted instead` }); send('proposal', { id: o.id, state: o.state, proposal: o }); }
}
const pub = (j) => ({ id: j.id, state: j.state, format: j.format, beat: j.beat ?? null, motionBlur: j.motionBlur ?? 0, at: j.at, started: j.started ?? null, finished: j.finished ?? null,
  frame: j.frame ?? 0, frames: j.frames ?? 0, progress: j.progress ?? null, file: j.file ?? null, url: j.url ?? null, duration: j.duration ?? null, error: j.error ?? null, ...(j.cancelled ? { cancelled: true } : {}) });
const title = () => (/<title[^>]*>([^<]*)<\/title>/i.exec(readFileSync(join(PAGE_DIR, PAGE), 'utf8'))?.[1] ?? '').trim() || PAGE;
function project() {
  if (EMPTY) return { version: 'mock', api: 1, page: null, url: null, file: null, dir: PAGE_DIR, title: null, storyboard: null, edit: null, revision: 0, canUndo: false, canRedo: false, editError: null, native: null, styles: [], scores: [], locked: [], formats: ['16:9', '9:16', '1:1'], renders: [] };
  return {
    version: 'mock', api: 1, page: PAGE, url: '/page/' + PAGE, file: join(PAGE_DIR, PAGE), dir: PAGE_DIR, title: title(), storyboard, ...editState(), editError: null, native, pageHash: pageHash(),
    styles: [{ name: 'classic', source: 'builtin', genre: 'pop' }, { name: 'keynote', source: 'builtin', genre: 'cinematic' }, { name: 'pitch', source: 'builtin', genre: 'lofi' }, { name: 'hype', source: 'builtin', genre: 'trap' }, { name: 'studio', source: 'builtin', genre: 'garage' }],
    scores: [
      { name: 'pop', source: 'builtin', genre: 'pop', bpm: 96, key: null }, { name: 'cinematic', source: 'builtin', genre: 'cinematic', bpm: 72, key: null },
      { name: 'lofi', source: 'builtin', genre: 'lofi', bpm: 100, key: null }, { name: 'trap', source: 'builtin', genre: 'trap', bpm: 124, key: null }, { name: 'garage', source: 'builtin', genre: 'garage', bpm: 120, key: null },
      { name: 'demo-pulse', source: 'demo-pack', genre: 'pop', bpm: 118, key: 'A', scale: 'minor', title: 'Demo pulse', summary: 'An installed preset, to show the picker', preset: true }],
    locked: PRO.map((x) => ({ ...x, buy: BUY[x.kind] })),
    formats: ['16:9', '9:16', '1:1'], renders: renders.map(pub),
  };
}

// ---------------------------------------------------------------- SSE
const clients = new Set();
const send = (event, data) => { const s = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`; for (const c of clients) c.write(s); };
setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 15000).unref();
let debounce = null;
try { watch(PAGE_DIR, (_e, f) => { if (!f || /edit\.json|\.trailerkit|^out/.test(f)) return; clearTimeout(debounce); debounce = setTimeout(() => { send('page', { files: [String(f)], pageHash: pageHash() }); startThumbs(); }, 150); }); } catch {}

// ---------------------------------------------------------------- helpers
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
const fail = (res, code, error, extra) => json(res, code, { error, ...(extra || {}) });
const body = (req) => new Promise((ok, no) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch (e) { no(Object.assign(e, { status: 400 })); } }); });
function file(res, p, extra = {}) {
  if (!existsSync(p) || !statSync(p).isFile()) return fail(res, 404, 'not found');
  res.writeHead(200, { 'content-type': MIME[extname(p).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-cache', ...extra });
  createReadStream(p).pipe(res);
}
const inside = (base, rel) => { const p = normalize(join(base, rel)); return p === base || p.startsWith(base + sep) ? p : null; };
const scriptJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c');

function pageHtml(query) {
  let html = readFileSync(join(PAGE_DIR, PAGE), 'utf8');
  if (BROKEN && /studio=1/.test(query || '')) html = html.replace('Trailerkit.create(', 'Trailerkit.creat('); // a typo, to show the page error state
  const mode = query.get('tkedit');
  if (mode === '0') return html;
  // ?edit=<JSON>: the review's preview of a proposal (an edit that is not edit.json)
  let shown = edit;
  if (query.get('edit')) { try { shown = validateEdit(JSON.parse(query.get('edit')), { native: native?.duration }); } catch { shown = edit; } }
  const e = mode === 'native' ? { ...shown, clips: [] } : shown;
  let inject = isEmptyEdit(e) ? '' : `<script>window.TRAILERKIT_EDIT=${scriptJson(e)};${e.score && !e.score.preset ? `window.__trailerkitScore=${scriptJson(Object.fromEntries(['genre', 'bpm', 'key', 'scale'].filter((k) => e.score[k] != null).map((k) => [k, e.score[k]])))};` : ''}</script>`;
  if (query.get('studio') === '1') inject += `<script>window.__trailerkitPageHash=${scriptJson(pageHash())};</script>`;
  if (SHIM && query.has('studio')) inject += '<script src="/studio/dev/studio-shim.js"></script>';
  return inject ? html.replace(/<head[^>]*>/i, (m) => m + inject) : html;
}
// with --shim: today's runtime, its effects list exposed for the shim
function runtimeJs() {
  return readFileSync(join(ROOT, 'runtime/trailerkit.js'), 'utf8')
    .replace('const SFX = [];', 'const SFX = []; (global.__tkDev = global.__tkDev || {}).SFX = SFX;')
    .replace('const buildAudio = (stem)', '(global.__tkDev = global.__tkDev || {}).score = score; const buildAudio = (stem)');
}

// ---------------------------------------------------------------- thumbs (puppeteer-core, background)
const pageHash = () => createHash('sha1').update(readFileSync(join(PAGE_DIR, PAGE))).update(EXAMPLE).digest('hex').slice(0, 12);
const THUMB_DIR = join(tmpdir(), 'trailerkit-studio-mock-thumbs');
let thumbJob = 0;
async function startThumbs() {
  if (!THUMBS || EMPTY) return;
  const job = ++thumbJob, hash = pageHash(), dir = join(THUMB_DIR, hash); mkdirSync(dir, { recursive: true });
  const cached = existsSync(join(dir, 'done.json')) ? JSON.parse(readFileSync(join(dir, 'done.json'), 'utf8')) : null;
  if (cached) { thumbs = cached; thumbsDone = true; send('thumbs', { hash, done: true, total: cached.length }); return; }
  thumbs = []; thumbsDone = false;
  let browser;
  try {
    const { default: puppeteer } = await import('puppeteer-core');
    const { findBrowser } = await import('../../lib/browser.mjs');
    browser = await puppeteer.launch({ executablePath: process.env.BROWSER_PATH || findBrowser(), headless: true, args: ['--mute-audio'] });
    const pg = await browser.newPage();
    await pg.setViewport({ width: 1920, height: 1080 });
    await pg.goto(`http://127.0.0.1:${server.address().port}/page/${PAGE}?render=1&tkedit=0`, { waitUntil: 'load', timeout: 60000 });
    await pg.waitForFunction('window.trailerkit && window.trailerkit.ready', { timeout: 60000 });
    const { W, H, D } = await pg.evaluate(() => ({ W: trailerkit.W, H: trailerkit.H, D: trailerkit.DURATION }));
    await pg.setViewport({ width: W, height: H, deviceScaleFactor: 320 / W });
    // coarse first, then fill in: the filmstrip appears everywhere quickly
    const all = []; for (let t = 0; t <= D - 0.05; t += 0.5) all.push(+t.toFixed(2));
    const order = [...all.filter((_, i) => i % 4 === 0), ...all.filter((_, i) => i % 4 === 2), ...all.filter((_, i) => i % 2 === 1)];
    for (const t of order) {
      if (job !== thumbJob) return;
      await pg.evaluate(async (t) => { await trailerkit.seek(t); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); await trailerkit.seek(t); }, t);
      const name = `t${t.toFixed(2)}.jpg`;
      await pg.screenshot({ path: join(dir, name), type: 'jpeg', quality: 72 });
      const th = { t, url: `/thumbs/${hash}/${name}` }; thumbs.push(th); send('thumbs', { hash, ...th });
    }
    thumbs.sort((a, b) => a.t - b.t); thumbsDone = true;
    writeFileSync(join(dir, 'done.json'), JSON.stringify(thumbs));
    send('thumbs', { hash, done: true, duration: D, total: thumbs.length });
  } catch (e) { console.error('thumbs:', e.message); send('thumbs', { hash, error: e.message }); }
  finally { if (browser) await browser.close().catch(() => {}); }
}

// ---------------------------------------------------------------- renders (fake progress)
let renderBusy = false;
async function runRenders() {
  if (renderBusy) return; renderBusy = true;
  try {
    for (let r; (r = renders.find((x) => x.state === 'queued'));) {
      Object.assign(r, { state: 'running', started: Date.now(), progress: null }); send('render', pub(r));
      await sleep(900); // starting: the browser, the page, the stems (progress null: a spinner)
      const frames = Math.round((native?.duration ?? 30) * 30); r.frames = frames;
      for (let f = 0; f <= frames && r.state === 'running'; f += Math.ceil(frames / 80)) {
        r.frame = f; r.progress = f / frames; send('render', pub(r));
        if (FAIL_RENDER && r.progress > 0.4) { Object.assign(r, { state: 'failed', error: 'Error: ffmpeg exited with code 1\n[libx264 @ 0x7f8a] Error while encoding frame 412\nConversion failed!' }); break; }
        await sleep(80);
      }
      if (r.state === 'running') Object.assign(r, { state: 'done', progress: 1, frame: frames, duration: native?.duration ?? 30 });
      r.finished = Date.now(); send('render', pub(r));
    }
  } finally { renderBusy = false; }
}

// ---------------------------------------------------------------- the server
const agentSettings = { agent: 'manual', autoRun: false, timeoutMin: 20, consented: [] };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = decodeURIComponent(url.pathname), m = req.method;
  try {
    if (LATENCY && p.startsWith('/api/')) await sleep(LATENCY);
    const sm = /^\/api\/stems\/(music|sfx)$/.exec(p), key = url.searchParams.get('key') || '';
    if (sm) {
      // cached stems, in memory: 200 with the WAV, 204 when there is none for the key
      if (!/^[0-9a-f]{16,64}$/.test(key)) return fail(res, 400, 'key must be the stem\'s hash: 16-64 hex digits');
      const k = `${sm[1]}-${key}`;
      if (m === 'GET') { const b = stems.get(k); if (!b) { res.writeHead(204, { 'cache-control': 'no-store' }); return res.end(); } res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'no-store' }); return res.end(b); }
      if (m === 'PUT') { const chunks = []; for await (const c of req) chunks.push(c); stems.set(k, Buffer.concat(chunks)); while (stems.size > 16) stems.delete(stems.keys().next().value); return json(res, 200, { name: sm[1], key, bytes: stems.get(k).length }); }
      return fail(res, 405, `no route ${m} ${p}`);
    }
    if (['POST', 'PUT'].includes(m) && !/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return fail(res, 415, 'send JSON (Content-Type: application/json)');
    if (p === '/' || p === '/index.html') return file(res, join(STUDIO, 'index.html'));
    if (p.startsWith('/studio/')) { const f = inside(STUDIO, p.slice(8)); return f ? file(res, f) : fail(res, 403, 'bad path'); }
    if (p.startsWith('/runtime/')) {
      if (p === '/runtime/trailerkit.js' && SHIM) { res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-cache' }); return res.end(runtimeJs()); }
      const f = inside(join(ROOT, 'runtime'), p.slice(9)); return f ? file(res, f) : fail(res, 403, 'bad path');
    }
    if (p.startsWith('/page/')) {
      const rel = p.slice(6);
      if (rel === PAGE) { res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' }); return res.end(pageHtml(url.searchParams)); }
      const f = inside(PAGE_DIR, rel); return f ? file(res, f) : fail(res, 403, 'bad path');
    }
    if (p.startsWith('/thumbs/')) { const f = inside(THUMB_DIR, p.slice(8)); return f ? file(res, f, { 'cache-control': 'public, max-age=31536000, immutable' }) : fail(res, 403, 'bad path'); }
    if (p.startsWith('/renders/')) return file(res, FAKE_MP4);
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }

    if (p === '/api/project' && m === 'GET') return json(res, 200, project());
    if (p === '/api/edit' && m === 'GET') return json(res, 200, editState());
    if (p === '/api/edit' && m === 'PUT') {
      const b = await body(req);
      if (b.revision == null || !Number.isInteger(+b.revision)) return fail(res, 400, 'revision is required (the revision this edit was made on)');
      if (+b.revision !== revision) return fail(res, 409, `the edit changed (revision ${revision}, yours is ${b.revision}); reload it and try again`, { edit, revision });
      let e; try { e = validateEdit(b.edit, { native: native?.duration }); } catch (err) { return fail(res, 400, err.message); }
      if (e.style && !BUILTIN_STYLES.includes(e.style)) { const pro = PRO.find((x) => x.kind === 'style' && x.name === e.style); return fail(res, 400, `style "${e.style}" is not installed${pro ? ` (it is in ${pro.pack})` : ''}`, pro ? { buy: BUY.style } : undefined); }
      if (e.score?.preset && !PRESETS.includes(e.score.preset)) { const pro = PRO.find((x) => x.kind === 'score' && x.name === e.score.preset); return fail(res, 400, `score preset "${e.score.preset}" is not installed${pro ? ` (it is in ${pro.pack})` : ''}`, pro ? { buy: BUY.score } : undefined); }
      if (JSON.stringify(e) !== JSON.stringify(edit)) { pushEdit(e); send('edit', { revision, by: 'studio', ...editState() }); }
      return json(res, 200, editState());
    }
    if ((p === '/api/undo' || p === '/api/redo') && m === 'POST') {
      const [from, to, fromL, toL] = p === '/api/undo' ? [past, future, pastL, futureL] : [future, past, futureL, pastL];
      if (from.length) { to.push(edit); toL.push(fromL.pop() ?? null); edit = from.pop(); revision++; send('edit', { revision, by: 'studio', ...editState() }); }
      return json(res, 200, editState());
    }
    if (p === '/api/native' && m === 'GET') return json(res, 200, { native });
    if (p === '/api/native' && m === 'POST') {
      const b = await body(req); if (!(+b.duration > 0)) return fail(res, 400, "duration must be the page's length in seconds");
      native = { duration: +b.duration, scenes: (b.scenes || []).map(({ id, at, end }) => ({ id, at: +at, end: +end })),
        texts: Array.isArray(b.texts) ? b.texts.map(({ key, text, scene }) => ({ key, text, scene: scene ?? null })) : (native?.texts || []),
        ...(b.style !== undefined ? { style: b.style } : native?.style !== undefined ? { style: native.style } : {}),
        ...(b.score !== undefined ? { score: b.score } : native?.score !== undefined ? { score: native.score } : {}) };
      nativePosts.push(b);
      return json(res, 200, { native });
    }
    // ---------------- proposals (studio/AGENTIC.md §3)
    if (p === '/api/proposals' && m === 'GET') return json(res, 200, proposals);
    if (p === '/api/proposals' && m === 'POST') {
      const b = await body(req);
      if (!b.title) return fail(res, 400, 'title is required');
      try { return json(res, 200, { proposals: propose(b, { author: 'You' }) }); } catch (err) { return fail(res, 400, err.message); }
    }
    if (p === '/dev/propose' && m === 'POST') {
      const b = await body(req);
      try { return json(res, 200, { proposals: propose(b, { author: b.author || 'Claude Code', request: b.request ?? null, base: b.base }) }); } catch (err) { return fail(res, 400, err.message); }
    }
    const pm = /^\/api\/proposals\/([^/]+)(?:\/(accept|reject))?$/.exec(p);
    if (pm) {
      const pr = proposals.find((x) => x.id === pm[1]);
      if (!pr) return fail(res, 404, `no proposal "${pm[1]}"`);
      if (!pm[2] && m === 'DELETE') { proposals.splice(proposals.indexOf(pr), 1); send('proposal', { id: pr.id, state: 'deleted', proposal: null }); return json(res, 200, { id: pr.id, state: 'deleted' }); }
      if (pm[2] === 'reject' && m === 'POST') {
        if (pr.state !== 'open') return fail(res, 409, `${pr.id} is already ${pr.state}`, { proposal: pr });
        const b = await body(req); decide(pr, 'rejected', { reason: typeof b.reason === 'string' ? b.reason : undefined }); return json(res, 200, { proposal: pr });
      }
      if (pm[2] === 'accept' && m === 'POST') {
        const b = await body(req);
        acceptCalls.push({ id: pr.id, body: b });
        // as acceptedEdit in lib/proposals.mjs: the proposal's edit when the timeline has not moved, else its ops again
        if (pr.state !== 'open') return fail(res, 409, `${pr.id} is already ${pr.state}`, { proposal: pr });
        let picks = null;
        if (b.ops != null) {
          if (!pr.ops?.length) return fail(res, 400, `${pr.id} has no ops to choose from: accept it whole`);
          if (!Array.isArray(b.ops) || !b.ops.length || b.ops.some((i) => !Number.isInteger(i) || i < 0 || i >= pr.ops.length) || new Set(b.ops).size !== b.ops.length) return fail(res, 400, `ops must be a list of op indexes from 0 to ${pr.ops.length - 1}`);
          picks = [...b.ops].sort((x, y) => x - y);
        }
        const unmoved = pr.base === revision, ops = picks ? picks.map((i) => pr.ops[i]) : pr.ops;
        let next;
        if (unmoved && !picks) next = pr.edit;
        else if (!ops?.length) return fail(res, 409, 'the timeline changed since this was proposed, and the proposal is a whole edit with no ops to apply again: ask for it again on the timeline as it is now', { proposal: pr });
        else {
          try { next = applyOps(edit, ops, ctx()).edit; } catch (err) {
            if (unmoved) return fail(res, 400, `those ops don't apply on their own: ${err.message}`);
            return fail(res, 409, `the timeline changed since this was proposed: ${err.message}`, { proposal: pr });
          }
        }
        if (JSON.stringify(next) !== JSON.stringify(edit)) pushEdit(next, pr.title);
        decide(pr, 'accepted', { picks, rebased: !unmoved });
        send('edit', { revision, by: 'proposal', label: pr.title, proposal: pr.id, ...editState() });
        return json(res, 200, { ...editState(), proposal: pr });
      }
      return fail(res, 405, `no route ${m} ${p}`);
    }
    if (p === '/dev/calls' && m === 'GET') return json(res, 200, { accept: acceptCalls, native: nativePosts });
    if (p === '/api/events' && m === 'GET') {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`retry: 1000\nevent: hello\ndata: ${JSON.stringify({ revision, version: 'mock' })}\n\n`);
      clients.add(res); req.on('close', () => clients.delete(res)); return;
    }
    if (p === '/api/thumbs' && m === 'GET') return json(res, 200, { hash: pageHash(), every: 0.5, w: 320, duration: native?.duration ?? null, total: null, complete: thumbsDone, urls: [...thumbs].sort((a, b) => a.t - b.t) });
    // no headless tab here: the UI makes the sound itself, as with a server that has no browser
    // notes on the timeline, in memory
    if (p === '/api/notes' && m === 'GET') return json(res, 200, { notes });
    if (p === '/api/notes' && m === 'POST') { const b = await body(req); if (!String(b.text || '').trim()) return fail(res, 400, 'a note needs its text'); const n = { id: `n${noteN++}`, at: +b.at || 0, pageAt: null, scene: null, text: String(b.text).trim(), done: false, created: new Date().toISOString(), updated: new Date().toISOString() }; notes.push(n); notes.sort((x, y) => x.at - y.at); return json(res, 200, { note: n }); }
    { const nm = /^\/api\/notes\/(n\d+)$/.exec(p); if (nm) { const i = notes.findIndex((n) => n.id === nm[1]); if (i < 0) return fail(res, 404, 'no note'); if (m === 'DELETE') { notes.splice(i, 1); return json(res, 200, { id: nm[1], state: 'deleted' }); } const b = await body(req); Object.assign(notes[i], b.text != null ? { text: b.text } : {}, b.done != null ? { done: !!b.done } : {}); return json(res, 200, { note: notes[i] }); } }
    if (p === '/api/stems/bake' && m === 'POST') return json(res, 200, { id: null, state: 'off' });
    if (p === '/api/renders' && m === 'GET') return json(res, 200, renders.map(pub));
    if (p === '/api/render' && m === 'POST') {
      const b = await body(req), d = new Date(), two = (n) => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
      const id = `render-${stamp}-${renders.length + 1}`, name = `studio-${stamp}-${renders.length + 1}.mp4`;
      const r = { id, state: 'queued', format: b.format || '16:9', beat: b.beat ?? null, motionBlur: b.motionBlur ?? 0, at: Date.now(), file: join(PAGE_DIR, 'out', name), url: `/renders/${name}`, progress: null };
      renders.push(r); send('render', pub(r)); runRenders();
      return json(res, 200, { id, state: 'queued' });
    }
    const rm = /^\/api\/render\/([^/]+)$/.exec(p);
    if (rm && m === 'GET') { const r = renders.find((x) => x.id === rm[1]); return r ? json(res, 200, pub(r)) : fail(res, 404, `no render "${rm[1]}"`); }
    if (rm && m === 'DELETE') {
      const r = renders.find((x) => x.id === rm[1]); if (!r) return fail(res, 404, `no render "${rm[1]}"`);
      if (r.state === 'queued' || r.state === 'running') { Object.assign(r, { state: 'failed', error: 'cancelled', cancelled: true, finished: Date.now() }); send('render', pub(r)); }
      return json(res, 200, pub(r));
    }
    if (p === '/api/requests' && m === 'GET') return json(res, 200, requests);
    const dq = /^\/api\/requests\/([^/]+)$/.exec(p);
    if (dq && m === 'DELETE') { const i = requests.findIndex((r) => r.id === dq[1]); if (i < 0) return fail(res, 404, `no request "${dq[1]}"`); requests.splice(i, 1); send('request', { id: dq[1], state: 'dismissed', note: null }); return json(res, 200, { id: dq[1], state: 'dismissed' }); }
    // dev only: send any event to the open editors (tests use it for states the mock can't make)
    if (p === '/dev/emit' && m === 'POST') {
      const b = await body(req);
      // a request's news is the mock's too, so its later events (a proposal for it) carry the same state
      const rq = b.event === 'request' && requests.find((r) => r.id === b.data?.id);
      if (rq) { Object.assign(rq, { state: b.data.state ?? rq.state, note: b.data.note ?? rq.note }); if (b.data.runner) rq.runner = { ...b.data.runner }; }
      send(b.event, b.data); return json(res, 200, { ok: true });
    }
    // the agent runner (lib/agentrun.mjs): the mock runs nothing, its requests are answered above
    if (p === '/api/agents' && m === 'GET') return json(res, 200, { providers: [{ id: 'claude', name: 'Claude Code', installed: false, signedIn: null, version: null, experimental: false, signInHint: 'run `claude` once in a terminal to sign in', installHint: '', warning: null }], settings: agentSettings, root: PAGE_DIR, running: null, queued: [] });
    if (p === '/api/settings' && m === 'GET') return json(res, 200, agentSettings);
    if (p === '/api/settings' && m === 'PUT') { const b = await body(req); if (b.agent && b.agent !== 'manual') return fail(res, 400, `${b.agent} is not installed on this computer`); return json(res, 200, agentSettings); }
    if (p === '/api/ask' && m === 'POST') {
      const b = await body(req), kind = b.kind ?? 'change';
      let text = typeof b.text === 'string' ? b.text.trim() : '';
      if (!text && kind === 'bake') text = 'Bake the studio edit into the page, then reset edit.json.';
      if (!text) return fail(res, 400, 'text is required: what should the agent change?');
      const r = { id: 'req-' + Date.now().toString(36), kind, text, scene: b.scene ?? null, at: b.at ?? null, selection: b.selection ?? null, state: 'pending', note: null, created: new Date().toISOString() };
      requests.push(r); send('request', { id: r.id, state: 'pending', note: null, kind });
      if (b.manual) return json(res, 200, { id: r.id, state: 'pending' }); // stays pending (nobody works it)
      setTimeout(() => { Object.assign(r, { state: 'working', note: 'Reading the page and the storyboard' }); send('request', { id: r.id, state: r.state, note: r.note, kind }); }, 2500);
      setTimeout(() => { Object.assign(r, { state: 'done', note: kind === 'bake' ? 'Baked the edit into the page and reset edit.json.' : `Changed ${r.scene ? `scene "${r.scene}"` : 'the video'} and checked it with snap --beat.` }); send('request', { id: r.id, state: r.state, note: r.note, kind }); }, 7000);
      return json(res, 200, { id: r.id, state: 'pending' });
    }
    fail(res, 404, `no route ${m} ${p}`);
  } catch (e) { fail(res, e.status ?? 500, e.message); }
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`mock studio: http://127.0.0.1:${server.address().port}/  (page: ${join(PAGE_DIR, PAGE)}${EMPTY ? ', empty project' : ''}${SHIM ? ', with the shim' : ''})`);
  startThumbs();
});
