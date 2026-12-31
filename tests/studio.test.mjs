// `trailerkit studio`'s server (lib/studio.mjs, studio/CONTRACT.md §4), started in-process on a free
// port against a copy of examples/styles/keynote. Renders run a stub command; the thumbnail test
// needs Chrome, Edge, Chromium or Brave and is skipped without one.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { startStudio, resolvePage, safeJoin, STUDIO_UI, addRequest, readRequests, isPageFile } from '../lib/studio.mjs';
import { findBrowser } from '../lib/browser.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-studio-'));
const proj = join(tmp, 'proj');
const noPacks = join(tmp, 'no-packs');
const env = { ...process.env, TRAILERKIT_PACKS: noPacks };
const hasBrowser = (() => { try { const b = findBrowser(); return !!b && (!isAbsolute(b) || existsSync(b)); } catch { return false; } })();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// a render stand-in: `stub.mjs <out> <mode>` (the beat field picks the mode)
const STUB = join(tmp, 'stub.mjs');
writeFileSync(STUB, `import { writeFileSync } from 'node:fs';
const [out, mode] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (mode === 'fail') { console.error('page error: boom'); process.exit(1); }
if (mode === 'slow') { writeFileSync(out, 'part of an mp4'); console.log('progress 1 100'); await sleep(30000); }
if (mode === 'quiet') { await sleep(400); writeFileSync(out, Buffer.alloc(64, 1)); console.log('wrote ' + out + ' with generated music'); process.exit(0); }
for (let f = 0; f <= 4; f++) { console.log('progress ' + f + ' 4'); await sleep(60); }
writeFileSync(out, Buffer.from('fake mp4 data, 0123456789'));
console.log('done ' + out);
`);
const renderCommand = ({ out, beat }) => [process.execPath, STUB, out, beat ?? 'fast'];

let studio, base, events;

/** A raw request, so the path reaches the server as written (fetch would normalise "..") */
function raw(path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((ok, no) => {
    const u = new URL(base);
    const req = http.request({ host: u.hostname, port: u.port, path, method, headers: { ...(body != null ? { 'Content-Type': 'application/json' } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks), text = buf.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON */ }
        ok({ status: res.statusCode, headers: res.headers, buf, text, json });
      });
    });
    req.on('error', no);
    if (body != null) req.write(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    req.end();
  });
}
const api = (path, method = 'GET', body) => raw(path, { method, body });

/** Collects Server-Sent Events; wait(pred) resolves with the first one (seen or to come) that matches. */
function listen(url) {
  const seen = [], waiters = [];
  const req = http.get(url, (res) => {
    res.setEncoding('utf8');
    let buf = '';
    res.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const event = /^event: (.*)$/m.exec(chunk)?.[1], data = /^data: (.*)$/m.exec(chunk)?.[1];
        if (!event) continue;
        const e = { event, data: JSON.parse(data) };
        seen.push(e);
        for (const w of [...waiters]) if (w.pred(e)) { waiters.splice(waiters.indexOf(w), 1); w.ok(e); }
      }
    });
  });
  req.on('error', () => {});
  return {
    seen,
    close: () => req.destroy(),
    wait(pred, ms = 8000, what = 'an event') {
      const hit = seen.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((ok, no) => {
        const w = { pred, ok: (e) => { clearTimeout(t); ok(e); } };
        const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); no(new Error(`timed out waiting for ${what}; saw ${JSON.stringify(seen.map((s) => s.event))}`)); }, ms);
        waiters.push(w);
      });
    },
  };
}

before(async () => {
  cpSync(join(ROOT, 'examples', 'styles', 'keynote'), proj, { recursive: true });
  mkdirSync(noPacks);
  // a style pack and a score pack with its own band, as init copies them into the project
  const sp = join(proj, 'packs', 'test-styles');
  mkdirSync(sp, { recursive: true });
  writeFileSync(join(sp, 'pack.json'), JSON.stringify({ name: 'test-styles', version: '1.0.0', kind: 'style', title: 'Test styles', license: 'MIT', files: ['lumen.css', 'lumen.js', 'lumen.md'],
    styles: [{ name: 'lumen', title: 'Lumen', summary: 'soft light', extends: 'keynote', css: 'lumen.css', js: 'lumen.js', skill: 'lumen.md' }] }));
  writeFileSync(join(sp, 'lumen.css'), '.tk-style-lumen{color:#fff}');
  writeFileSync(join(sp, 'lumen.js'), "Trailerkit.defineStyle('lumen', { extends: 'keynote' });");
  writeFileSync(join(sp, 'lumen.md'), '# lumen');
  const cp = join(proj, 'packs', 'test-scores');
  mkdirSync(cp, { recursive: true });
  writeFileSync(join(cp, 'pack.json'), JSON.stringify({ name: 'test-scores', version: '1.0.0', kind: 'score', title: 'Test scores', license: 'MIT', files: ['glow.json', 'glow-band.js'],
    presets: [{ name: 'glow', file: 'glow.json', band: 'glow-band.js' }] }));
  writeFileSync(join(cp, 'glow.json'), JSON.stringify({ name: 'glow', title: 'Glow', summary: 'warm', genre: 'glowband', bpm: 110, key: 'A', arc: [{ bar: 0, mood: 'lift' }, { from_end: 4, mood: 'resolve' }] }));
  writeFileSync(join(cp, 'glow-band.js'), "Trailerkit.defineBand('glowband', {});");
  studio = await startStudio({ page: join(proj, 'index.html'), port: 0, renderCommand, env });
  base = studio.url;
  events = listen(new URL('api/events', base).href);
  await events.wait((e) => e.event === 'hello');
});

after(async () => {
  events?.close();
  await studio?.close();
  rmSync(tmp, { recursive: true, force: true });
});

test('resolvePage takes a page or a folder', () => {
  assert.equal(resolvePage(proj), join(proj, 'index.html'));
  const p2 = join(tmp, 'p2');
  mkdirSync(join(p2, 'trailerkit'), { recursive: true });
  writeFileSync(join(p2, 'trailerkit', 'video.html'), '<html></html>');
  writeFileSync(join(p2, 'index.html'), '<html></html>');
  assert.equal(resolvePage(p2), join(p2, 'trailerkit', 'video.html'));
  assert.throws(() => resolvePage(join(tmp, 'nope')), /No such page/);
  assert.equal(safeJoin(proj, 'a/b.css'), join(proj, 'a', 'b.css'));
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:/Windows/win.ini', 'a\\..\\..\\x', 'x\0y', 'file.txt:stream']) assert.equal(safeJoin(proj, bad), null, bad);
});

test('project: the page, its storyboard, styles, scores and the locked Pro items', async () => {
  const { status, json: p } = await api('/api/project');
  assert.equal(status, 200);
  assert.equal(p.page, 'index.html');
  assert.equal(p.url, '/page/index.html');
  assert.equal(p.dir, proj);
  assert.match(p.title, /Palettro/);
  assert.ok(p.storyboard && Array.isArray(p.storyboard.beats));
  assert.equal(p.revision, 0);
  assert.deepEqual(p.edit.clips, []);
  assert.equal(p.canUndo, false);
  assert.deepEqual(p.formats, ['16:9', '9:16', '1:1']);
  assert.deepEqual(p.styles.find((s) => s.name === 'keynote'), { name: 'keynote', source: 'builtin', genre: 'cinematic' });
  assert.equal(p.styles.find((s) => s.name === 'lumen')?.source, 'test-styles');
  assert.ok(p.scores.some((s) => s.name === 'cinematic' && s.source === 'builtin' && s.bpm === 72));
  // a built-in genre is offered at its bpm (the UI sends it with the genre); its key is the page's, not a made-up one
  assert.ok(p.scores.filter((s) => s.source === 'builtin').every((s) => s.bpm >= 60 && s.key === null));
  assert.ok(p.scores.some((s) => s.name === 'glow' && s.source === 'test-scores' && s.bpm === 110));
  const phosphor = p.locked.find((x) => x.name === 'phosphor');
  assert.deepEqual([phosphor.kind, phosphor.pack], ['style', 'styles-pro']);
  assert.match(phosphor.buy, /^https:\/\/buy\.polar\.sh\//);
  assert.equal(p.locked.filter((x) => x.kind === 'score').length, 16);
  assert.equal(readFileSync(join(proj, '.trailerkit', 'studio', '.gitignore'), 'utf8'), '*\n');
});

test('the UI (or its placeholder) at /, and only on localhost', async () => {
  const r = await raw('/');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-type'], /^text\/html/);
  if (existsSync(join(STUDIO_UI, 'index.html'))) assert.equal(r.text, readFileSync(join(STUDIO_UI, 'index.html'), 'utf8'));
  else assert.match(r.text, /\/api\/project/);
  assert.equal((await raw('/api/project', { headers: { Host: 'evil.example:4600' } })).status, 403);
  assert.equal((await raw('/api/ask', { method: 'POST', body: { text: 'x' }, headers: { Origin: 'http://evil.example' } })).status, 403);
  assert.equal((await raw('/api/ask', { method: 'POST', body: '{"text":"x"}', headers: { 'Content-Type': 'text/plain' } })).status, 415);
});

test('paths outside the folders are refused', async () => {
  const secret = readFileSync(join(ROOT, 'package.json'), 'utf8');
  for (const p of ['/page/../package.json', '/page/%2e%2e/package.json', '/page/%2E%2E%2Fpackage.json', '/page/..%2f..%2fpackage.json', '/page/..%5cpackage.json',
    '/page/%2e%2e%5c%2e%2e%5cpackage.json', '/page//etc/passwd', '/page/%2Fetc%2Fpasswd', '/page/C:/Windows/win.ini', '/page/C%3A%5CWindows%5Cwin.ini',
    '/page/' + encodeURIComponent(join(ROOT, 'package.json')), '/studio/../package.json', '/studio/%2e%2e/package.json', '/packs/../../package.json',
    '/renders/..%2f..%2fpackage.json', '/runtime/../package.json', '/thumbs/..%2f..%2f..%2findex.html', '/page/%E0%A4%A']) {
    const r = await raw(p);
    assert.ok([400, 403, 404].includes(r.status), `${p} → ${r.status}`);
    assert.ok(!r.text.includes('"mcpName"') && r.text !== secret, `${p} leaked a file`);
  }
  assert.equal((await raw('/page/storyboard.json')).status, 200);
});

test('?edit= previews another edit in the page without saving it (the review\'s After frame)', async () => {
  const before = (await api('/api/edit')).json;
  const other = { version: 1, clips: [], text: { '#title': 'Proposed words' }, style: 'keynote', score: null, mute: { sfx: true, music: false, voice: false } };
  const r = await raw('/page/index.html?studio=1&edit=' + encodeURIComponent(JSON.stringify(other)));
  assert.equal(r.status, 200);
  const m = /window\.TRAILERKIT_EDIT=(\{.*?\});/.exec(r.text);
  assert.ok(m, 'the page carries the proposed edit');
  const got = JSON.parse(m[1]);
  assert.deepEqual([got.style, got.text['#title'], got.mute.sfx], ['keynote', 'Proposed words', true]);
  assert.deepEqual((await api('/api/edit')).json.edit, before.edit, 'nothing was saved');
  assert.equal((await raw('/page/index.html?studio=1&edit=%7Bnope')).status, 400);
  assert.equal((await raw('/page/index.html?studio=1&edit=' + encodeURIComponent('{"clips":[{"in":5,"out":1}]}'))).status, 400);
  // without studio=1 the parameter is ignored: a plain page load never takes an edit from the URL
  assert.ok(!(await raw('/page/index.html?edit=' + encodeURIComponent(JSON.stringify(other)))).text.includes('Proposed words'));
});

test('static files: MIME types and byte ranges', async () => {
  const kinds = { 'a.mjs': 'text/javascript', 'a.wasm': 'application/wasm', 'a.woff2': 'font/woff2', 'a.mp4': 'video/mp4', 'a.wav': 'audio/wav', 'a.m4a': 'audio/mp4', 'a.webm': 'video/webm', 'a.css': 'text/css', 'a.svg': 'image/svg+xml' };
  mkdirSync(join(proj, 'media'), { recursive: true });
  for (const f of Object.keys(kinds)) writeFileSync(join(proj, 'media', f), '0123456789');
  for (const [f, type] of Object.entries(kinds)) {
    const r = await raw(`/page/media/${f}`);
    assert.equal(r.status, 200, f);
    assert.equal(r.headers['content-type'].split(';')[0], type, f);
  }
  assert.match((await raw('/runtime/trailerkit.js')).headers['content-type'], /^text\/javascript/);
  const part = await raw('/page/media/a.mp4', { headers: { Range: 'bytes=2-5' } });
  assert.equal(part.status, 206);
  assert.equal(part.headers['content-range'], 'bytes 2-5/10');
  assert.equal(part.text, '2345');
  const tail = await raw('/page/media/a.wav', { headers: { Range: 'bytes=-3' } });
  assert.deepEqual([tail.status, tail.text], [206, '789']);
  const open = await raw('/page/media/a.m4a', { headers: { Range: 'bytes=7-' } });
  assert.deepEqual([open.status, open.text], [206, '789']);
  assert.equal((await raw('/page/media/a.webm', { headers: { Range: 'bytes=20-30' } })).status, 416);
  const full = await raw('/page/media/a.mp4');
  assert.equal(full.headers['accept-ranges'], 'bytes');
  assert.equal((await raw('/page/media/a.mp4', { headers: { 'If-None-Match': full.headers.etag } })).status, 304);
});

test('edit: PUT with revisions, 409 when stale, validation, undo and redo kept on disk', async () => {
  const e1 = { clips: [{ scene: 'light', in: 0, out: 4, speed: 1 }, { scene: null, in: 6, out: 10, speed: 2 }], text: { '#title': 'Hello </script><b>' } };
  const r1 = await api('/api/edit', 'PUT', { edit: e1, revision: 0 });
  assert.equal(r1.status, 200, r1.text);
  assert.equal(r1.json.revision, 1);
  assert.deepEqual(r1.json.edit.clips[1], { scene: null, in: 6, out: 10, speed: 2 });
  assert.deepEqual(JSON.parse(readFileSync(join(proj, 'edit.json'), 'utf8')).clips, r1.json.edit.clips);
  await events.wait((e) => e.event === 'edit' && e.data.revision === 1, 3000, 'the edit event');

  const stale = await api('/api/edit', 'PUT', { edit: { clips: [] }, revision: 0 });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.revision, 1);
  assert.deepEqual(stale.json.edit.clips, r1.json.edit.clips);
  assert.match(stale.json.error, /revision/);

  const bad = await api('/api/edit', 'PUT', { edit: { clips: [{ in: 0, out: 2, speed: 9 }] }, revision: 1 });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /speed/);
  const locked = await api('/api/edit', 'PUT', { edit: { style: 'phosphor' }, revision: 1 });
  assert.equal(locked.status, 400);
  assert.match(locked.json.buy, /polar/);
  assert.equal((await api('/api/edit', 'PUT', { edit: {} })).status, 400, 'revision is required');

  // the page's own length bounds the clips once the UI reports it
  assert.equal((await api('/api/native', 'POST', { duration: 32, scenes: [{ id: 'light', at: 0, end: 4 }] })).status, 200);
  const past = await api('/api/edit', 'PUT', { edit: { clips: [{ in: 30, out: 40 }] }, revision: 1 });
  assert.equal(past.status, 400);
  assert.match(past.json.error, /past the page's end/);

  const u = await api('/api/undo', 'POST', {});
  assert.deepEqual([u.json.revision, u.json.edit.clips.length, u.json.canUndo, u.json.canRedo], [2, 0, false, true]);
  const rd = await api('/api/redo', 'POST', {});
  assert.deepEqual([rd.json.revision, rd.json.edit.clips.length, rd.json.canRedo], [3, 2, false]);
  assert.equal(JSON.parse(readFileSync(join(proj, 'edit.json'), 'utf8')).clips.length, 2);

  // a second studio on the same folder carries on from the history on disk
  const s2 = await startStudio({ page: proj, port: 0, renderCommand, env });
  try {
    const get = (p, m = 'GET') => fetch(new URL(p, s2.url), { method: m, headers: { 'Content-Type': 'application/json' }, body: m === 'POST' ? '{}' : undefined }).then((r) => r.json());
    const p = await get('/api/project');
    assert.deepEqual([p.revision, p.canUndo, p.edit.clips.length], [3, true, 2]);
    assert.deepEqual(p.native.duration, 32);
    const back = await get('/api/undo', 'POST');
    assert.deepEqual([back.revision, back.edit.clips.length], [4, 0]);
    await get('/api/redo', 'POST');
  } finally { await s2.close(); }
  const hist = JSON.parse(readFileSync(join(proj, '.trailerkit', 'studio', 'history.json'), 'utf8'));
  assert.equal(hist.revision, 5);
});

test('the page gets the edit, its score and its pack tags in its head', async () => {
  // the second studio above wrote edit.json; wait until this one has read its last write
  const onDisk = JSON.parse(readFileSync(join(proj, '.trailerkit', 'studio', 'history.json'), 'utf8')).revision;
  for (let i = 0; i < 100 && (await api('/api/edit')).json.revision < onDisk; i++) await sleep(50);
  const cur = (await api('/api/edit')).json;
  const put = await api('/api/edit', 'PUT', { edit: { ...cur.edit, style: 'lumen', score: { preset: 'glow' } }, revision: cur.revision });
  assert.equal(put.status, 200, put.text);
  const page = await raw('/page/index.html?studio=1');
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /^text\/html/);
  assert.match(page.text, /<head>\s*<script>window\.TRAILERKIT_EDIT=\{/, 'the edit comes first in the head');
  const edit = JSON.parse(/window\.TRAILERKIT_EDIT=(\{.*?\});window\.__trailerkitScore/.exec(page.text)[1]);
  assert.equal(edit.style, 'lumen');
  assert.equal(edit.text['#title'], 'Hello </script><b>');
  assert.ok(!/Hello <\/script>/.test(page.text), 'a text can\'t close the script');
  const score = JSON.parse(/window\.__trailerkitScore=(\{.*?\});<\/script>/.exec(page.text)[1]);
  assert.deepEqual([score.genre, score.bpm, score.key], ['glowband', 110, 'A']);
  // the pack's tags go after trailerkit.js, which they register with
  const rt = page.text.indexOf('runtime/trailerkit.js"></script>');
  const css = page.text.indexOf('<link rel="stylesheet" href="/packs/test-styles/lumen.css">');
  const js = page.text.indexOf('<script src="/packs/test-styles/lumen.js"></script>');
  const band = page.text.indexOf('<script src="/packs/test-scores/glow-band.js"></script>');
  assert.ok(rt > 0 && css > rt && js > rt && band > rt, 'pack tags after the runtime');
  const served = await raw('/packs/test-styles/lumen.css');
  assert.deepEqual([served.status, served.headers['content-type'].split(';')[0]], [200, 'text/css']);
  assert.equal((await raw('/packs/test-scores/glow-band.js')).status, 200);
  // ?tkedit=0: the page as it is; ?tkedit=native: the look without the clips (the filmstrip)
  const plain = await raw('/page/index.html?tkedit=0');
  assert.equal(plain.text, readFileSync(join(proj, 'index.html'), 'utf8'));
  const nat = await raw('/page/index.html?tkedit=native');
  assert.deepEqual(JSON.parse(/window\.TRAILERKIT_EDIT=(\{.*?\});/.exec(nat.text)[1]).clips, []);
  // back to the page's own look for the tests that follow
  const now = (await api('/api/edit')).json;
  assert.equal((await api('/api/edit', 'PUT', { edit: { ...now.edit, style: null, score: null }, revision: now.revision })).status, 200);
});

test('events: a page file changed, edit.json changed by someone else', async () => {
  const before = (await api('/api/edit')).json.revision;
  writeFileSync(join(proj, 'extra.css'), 'body{}');
  const pe = await events.wait((e) => e.event === 'page' && e.data.files.includes('extra.css'), 5000, 'the page event');
  assert.ok(!pe.data.files.some((f) => f.startsWith('.trailerkit') || f === 'edit.json'));
  // the agent rewrites edit.json (a bake resets it)
  writeFileSync(join(proj, 'edit.json'), JSON.stringify({ version: 1, clips: [] }));
  const ee = await events.wait((e) => e.event === 'edit' && e.data.by === 'file' && e.data.revision > before, 5000, 'the edit event from the file');
  assert.deepEqual(ee.data.edit.clips, []);
  const now = (await api('/api/edit')).json;
  assert.equal(now.revision, ee.data.revision);
  assert.equal(now.canUndo, true, 'the file\'s change can be undone');
});

test('the page\'s fingerprint: in the project, the page events and the studio\'s page', async () => {
  const p1 = (await api('/api/project')).json.pageHash;
  assert.match(p1, /^[0-9a-f]{16}$/);
  assert.equal((await api('/api/project')).json.pageHash, p1, 'stable while nothing changes');
  const page = await raw('/page/index.html?studio=1');
  assert.equal(/window\.__trailerkitPageHash="([0-9a-f]+)"/.exec(page.text)?.[1], p1, 'the studio\'s page knows what it was served as');
  assert.ok(!/__trailerkitPageHash/.test((await raw('/page/index.html')).text), 'only in the studio');
  // a file the page loads changes: a new fingerprint, announced with the page event
  writeFileSync(join(proj, 'extra.css'), 'body{color:red}');
  const pe = await events.wait((e) => e.event === 'page' && e.data.files.includes('extra.css') && e.data.pageHash !== p1, 5000, 'the page event with a new hash');
  assert.equal((await api('/api/project')).json.pageHash, pe.data.pageHash);
});

test('only the files a page can load are the page: logs, notes and browser profiles change nothing', async () => {
  const yes = ['index.html', 'extra.css', 'assets/a.png', 'fonts/x.woff2', 'voice.mp3', 'clip.mp4', 'data.json', 'icon.svg', 'm.mjs'];
  const no = ['render.log', 'notes.md', 'todo.txt', 'out/studio-1.mp4', '.trailerkit/studio/x.json', 'node_modules/a/b.js', '.git/HEAD', '.env', 'voice-cache/a.wav', 'sub/.hidden.js'];
  for (const f of yes) assert.equal(isPageFile(proj, f), true, f);
  for (const f of no) assert.equal(isPageFile(proj, f), false, f);
  const prof = join(proj, 'chrome-profile');
  mkdirSync(join(prof, 'Default', 'Cache'), { recursive: true });
  writeFileSync(join(prof, 'Local State'), '{}');
  assert.equal(isPageFile(proj, 'chrome-profile/Default/Cache/data_1.js'), false, 'a folder holding a Chrome profile');
  const p1 = (await api('/api/project')).json.pageHash;
  const n = events.seen.filter((e) => e.event === 'page').length;
  for (let i = 0; i < 12; i++) {
    writeFileSync(join(proj, `render-${i % 3}.log`), `line ${i}\n`);
    writeFileSync(join(proj, 'notes.md'), `# ${i}`);
    writeFileSync(join(prof, 'Default', 'Cache', `data_${i}.js`), `x${i}`);
    writeFileSync(join(prof, 'Default', 'Preferences'), `{"n":${i}}`);
    await sleep(20);
  }
  await sleep(900);
  assert.equal(events.seen.filter((e) => e.event === 'page').length, n, 'no page event for files the page never loads');
  assert.equal((await api('/api/project')).json.pageHash, p1, 'and the fingerprint (thumbnails, stems) is the same');
  // a burst of writes to a real file is one event
  for (let i = 0; i < 8; i++) { writeFileSync(join(proj, 'extra.css'), `body{margin:${i}px}`); await sleep(25); }
  await events.wait((e) => e.event === 'page' && events.seen.indexOf(e) >= n, 5000, 'the burst');
  await sleep(800);
  assert.equal(events.seen.filter((e) => e.event === 'page').length, n + 1, 'one event for the burst');
  rmSync(prof, { recursive: true, force: true });
  for (const f of ['render-0.log', 'render-1.log', 'render-2.log', 'notes.md']) rmSync(join(proj, f), { force: true });
});

test('a broken edit.json is reported, the last good edit kept, and the report cleared when it is fixed', async () => {
  const good = (await api('/api/edit')).json;
  const n = events.seen.length;
  writeFileSync(join(proj, 'edit.json'), '{ "version": 1, "clips": [ oops');
  const bad = await events.wait((e) => e.event === 'edit' && e.data.error && events.seen.indexOf(e) >= n, 5000, 'the error');
  assert.match(bad.data.error, /not valid JSON/);
  assert.equal(bad.data.revision, good.revision, 'no new revision');
  assert.deepEqual((await api('/api/edit')).json.edit, good.edit, 'the last good edit is kept');
  assert.match((await api('/api/project')).json.editError, /not valid JSON/);
  // the same edit as before, valid again: the error goes
  writeFileSync(join(proj, 'edit.json'), JSON.stringify(good.edit));
  const fixed = await events.wait((e) => e.event === 'edit' && e.data.fixed && events.seen.indexOf(e) > events.seen.indexOf(bad), 5000, 'the fix');
  assert.equal(fixed.data.error, null);
  assert.equal((await api('/api/project')).json.editError, null);
  // broken again, then a save of the same edit overwrites the file
  writeFileSync(join(proj, 'edit.json'), 'garbage');
  await events.wait((e) => e.event === 'edit' && e.data.error && events.seen.indexOf(e) > events.seen.indexOf(fixed), 5000, 'the second error');
  const put = await api('/api/edit', 'PUT', { edit: good.edit, revision: good.revision });
  assert.equal(put.status, 200, put.text);
  assert.deepEqual(JSON.parse(readFileSync(join(proj, 'edit.json'), 'utf8')).clips, good.edit.clips, 'edit.json is the studio\'s edit again');
  assert.equal((await api('/api/project')).json.editError, null);
});

test('stems: the UI\'s music and effects, cached by key as WAV', async () => {
  const key = (n) => n.toString(16).padStart(40, '0');
  const wav = (n) => { const b = Buffer.alloc(64 + n); b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(56 + n, 4); b.write('WAVE', 8, 'latin1'); b.fill(n & 255, 44); return b; };
  const put = (name, k, body, type = 'audio/wav') => raw(`/api/stems/${name}?key=${k}`, { method: 'PUT', headers: { 'Content-Type': type }, body });
  // nothing cached yet: an empty answer, not an error
  const miss = await raw(`/api/stems/music?key=${key(1)}`);
  assert.equal(miss.status, 204);
  assert.equal(miss.buf.length, 0);
  assert.equal((await put('music', key(1), wav(1))).status, 200);
  const hit = await raw(`/api/stems/music?key=${key(1)}`);
  assert.equal(hit.status, 200);
  assert.equal(hit.headers['content-type'], 'audio/wav');
  assert.ok(hit.buf.equals(wav(1)), 'the same bytes back');
  assert.equal((await raw(`/api/stems/sfx?key=${key(1)}`)).status, 204, 'each stem has its own entries');
  // refused: not a WAV, not WAV bytes, a bad key, an unknown stem, from another origin
  assert.equal((await put('music', key(2), Buffer.from('not a wav at all, just some bytes here for the test'))).status, 400);
  assert.equal((await put('music', key(2), JSON.stringify({ wav: 'x' }), 'application/json')).status, 415);
  assert.equal((await put('music', 'xyz', wav(2))).status, 400);
  assert.equal((await raw(`/api/stems/music?key=${key(1)}/../../x`)).status, 400);
  assert.equal((await put('voice', key(2), wav(2))).status, 404);
  assert.equal((await raw(`/api/stems/music?key=${key(2)}`, { method: 'PUT', headers: { 'Content-Type': 'audio/wav', Origin: 'http://evil.example' }, body: wav(2) })).status, 403);
  assert.equal((await raw(`/api/stems/music?key=${key(2)}`)).status, 204, 'nothing refused was kept');
  // the newest 8 of each stem are kept; one read is used again, so it stays
  for (let n = 10; n < 20; n++) {
    assert.equal((await put('music', key(n), wav(n))).status, 200);
    if (n === 12) assert.equal((await raw(`/api/stems/music?key=${key(1)}`)).status, 200);
    await sleep(15);
  }
  const files = readdirSync(join(proj, '.trailerkit', 'studio', 'stems')).filter((f) => f.startsWith('music-'));
  assert.equal(files.length, 8);
  assert.equal((await raw(`/api/stems/music?key=${key(19)}`)).status, 200, 'the newest is kept');
  assert.equal((await raw(`/api/stems/music?key=${key(10)}`)).status, 204, 'the oldest went');
  assert.ok(!files.some((f) => f.endsWith('.tmp')), 'no temp files left');
});

test('ask: requests for the agent, answered through the MCP tools', async () => {
  const a = await api('/api/ask', 'POST', { text: 'make the palette scene punchier', scene: 'palette', at: 9.5, selection: { key: '#title' } });
  assert.equal(a.status, 200, a.text);
  const id = a.json.id;
  assert.match(id, /^r\d+$/);
  await events.wait((e) => e.event === 'request' && e.data.id === id && e.data.state === 'pending', 3000, 'the request event');
  assert.equal((await api('/api/ask', 'POST', { text: '  ' })).status, 400);
  const bake = await api('/api/ask', 'POST', { kind: 'bake' });
  assert.equal(bake.status, 200);
  const list = (await api('/api/requests')).json;
  const mine = list.find((r) => r.id === id);
  assert.deepEqual([mine.text, mine.scene, mine.at, mine.selection.key, mine.state, mine.kind], ['make the palette scene punchier', 'palette', 9.5, '#title', 'pending', 'change']);
  const b = list.find((r) => r.id === bake.json.id);
  assert.equal(b.kind, 'bake');
  assert.ok(b.edit && b.native, 'a bake carries the edit and the timeline');

  // a request can be dismissed: it leaves the list, and the UI hears it
  const gone = await api('/api/ask', 'POST', { text: 'an old request nobody will work' });
  const del = await api(`/api/requests/${gone.json.id}`, 'DELETE');
  assert.deepEqual([del.status, del.json.state], [200, 'dismissed']);
  await events.wait((e) => e.event === 'request' && e.data.id === gone.json.id && e.data.state === 'dismissed', 3000, 'the dismissed event');
  assert.ok(!(await api('/api/requests')).json.some((r) => r.id === gone.json.id));
  assert.equal((await api(`/api/requests/${gone.json.id}`, 'DELETE')).status, 404);

  const client = new Client({ name: 'trailerkit-tests', version: '0.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(ROOT, 'bin', 'trailerkit.mjs'), 'mcp'], cwd: tmp, stderr: 'ignore', env }));
  try {
    const textOf = (res) => res.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    const open = await client.callTool({ name: 'studio_requests', arguments: { dir: 'proj' } });
    assert.ok(!open.isError, textOf(open));
    assert.match(textOf(open), new RegExp(`${id} \\[pending\\] "make the palette scene punchier" · scene palette · at 9.5 s`));
    assert.ok(textOf(open).indexOf(id) < textOf(open).indexOf(`${bake.json.id} [pending, bake]`), 'oldest first');
    const res = await client.callTool({ name: 'studio_resolve', arguments: { dir: join(proj, 'index.html'), id, state: 'done', note: 'closer camera on the swatches' } });
    assert.ok(!res.isError, textOf(res));
    const ev = await events.wait((e) => e.event === 'request' && e.data.id === id && e.data.state === 'done', 5000, 'the done event');
    assert.equal(ev.data.note, 'closer camera on the swatches');
    assert.equal((await api('/api/requests')).json.find((r) => r.id === id).state, 'done');
    const missing = await client.callTool({ name: 'studio_resolve', arguments: { dir: proj, id: 'r999', state: 'done' } });
    assert.ok(missing.isError);
    await client.callTool({ name: 'studio_resolve', arguments: { dir: proj, id: bake.json.id, state: 'failed', note: 'not now' } });
    assert.match(textOf(await client.callTool({ name: 'studio_requests', arguments: { dir: proj } })), /No open studio requests/);
    const guide = await client.callTool({ name: 'guide', arguments: { topic: 'studio' } });
    assert.match(textOf(guide), /studio_resolve/);
  } finally { await client.close(); }
  // the shared helpers write the same file
  addRequest(proj, { text: 'from a helper' });
  assert.equal(readRequests(proj).at(-1).text, 'from a helper');
});

test('proposals: none at first, the routes, and native.json keeps the page\'s texts', async () => {
  assert.deepEqual((await api('/api/proposals')).json, []);
  assert.equal((await api('/api/proposals/p1')).status, 404);
  assert.equal((await api('/api/proposals', 'PUT', {})).status, 405);
  const nat = await api('/api/native', 'POST', { duration: 32, scenes: [], texts: [{ key: '#t', text: 'Edited', original: 'Own', scene: null }] });
  assert.deepEqual(nat.json.native.texts, [{ key: '#t', text: 'Own', scene: null }]);
  const e = (await api('/api/edit')).json;
  assert.ok('undoLabel' in e && 'redoLabel' in e, 'the history names its steps');
});

test('renders: a queue that runs one at a time, with progress, files and cancel', async () => {
  const a = await api('/api/render', 'POST', { format: '16:9' });
  const b = await api('/api/render', 'POST', { format: '9:16', beat: 'quiet' });
  assert.equal(a.status, 200, a.text);
  assert.equal(b.json.state, 'queued');
  assert.equal((await api('/api/render', 'POST', { format: 'nope' })).status, 400);
  const progressed = await events.wait((e) => e.event === 'render' && e.data.id === a.json.id && e.data.frames === 4 && e.data.frame > 0, 30000, 'progress');
  assert.ok(progressed.data.progress > 0 && progressed.data.progress <= 1);
  const done = await events.wait((e) => e.event === 'render' && e.data.id === a.json.id && e.data.state === 'done', 30000, 'the first render');
  assert.match(done.data.url, /^\/renders\/studio-.*\.mp4$/);
  // the second waited for the first; it prints no progress lines, so its progress stays unknown until it ends
  const running = await events.wait((e) => e.event === 'render' && e.data.id === b.json.id && e.data.state === 'running', 30000, 'the second starting');
  assert.equal(running.data.progress, null);
  const first = events.seen.find((e) => e.event === 'render' && e.data.id === a.json.id && e.data.state === 'done');
  assert.ok(events.seen.indexOf(running) > events.seen.indexOf(first), 'one at a time');
  const quiet = await events.wait((e) => e.event === 'render' && e.data.id === b.json.id && e.data.state === 'done', 30000, 'the quiet render');
  assert.ok(quiet.data.file.endsWith('.mp4'));
  const video = await raw(done.data.url, { headers: { Range: 'bytes=0-3' } });
  assert.deepEqual([video.status, video.headers['content-type'], video.text], [206, 'video/mp4', 'fake']);

  const f = await api('/api/render', 'POST', { beat: 'fail' });
  const failed = await events.wait((e) => e.event === 'render' && e.data.id === f.json.id && e.data.state === 'failed', 30000, 'the failure');
  assert.match(failed.data.error, /boom/);

  const slow = await api('/api/render', 'POST', { beat: 'slow' });
  const queued = await api('/api/render', 'POST', { beat: 'slow' });
  await events.wait((e) => e.event === 'render' && e.data.id === slow.json.id && e.data.state === 'running', 30000, 'the slow render');
  const q = await api(`/api/render/${queued.json.id}`, 'DELETE');
  assert.deepEqual([q.json.state, q.json.error], ['failed', 'cancelled']);
  await events.wait((e) => e.event === 'render' && e.data.id === slow.json.id && e.data.frame === 1, 30000, 'its first line');
  const partial = readdirSync(join(proj, 'out')).filter((x) => x.startsWith('studio-') && x.includes(slow.json.id.replace(/^render-/, '')));
  assert.equal(partial.length, 1, 'the slow render has started its MP4');
  const c = await api(`/api/render/${slow.json.id}`, 'DELETE');
  assert.equal(c.status, 200);
  // the answer is final: the UI never shows it rendering again
  assert.deepEqual([c.json.state, c.json.cancelled, c.json.error], ['failed', true, 'cancelled']);
  const stopped = await events.wait((e) => e.event === 'render' && e.data.id === slow.json.id && e.data.state === 'failed', 30000, 'the cancel');
  assert.equal(stopped.data.cancelled, true);
  await sleep(800);
  assert.ok(!events.seen.some((e) => e.event === 'render' && e.data.id === slow.json.id && e.data.state === 'running' && events.seen.indexOf(e) > events.seen.indexOf(stopped)), 'no running after the cancel');
  assert.deepEqual(readdirSync(join(proj, 'out')).filter((x) => partial.includes(x)), [], 'the part it wrote is gone');
  assert.equal((await api('/api/render/nope', 'DELETE')).status, 404);

  const list = (await api('/api/renders')).json;
  assert.deepEqual(list.filter((r) => r.state === 'done').map((r) => r.id), [a.json.id, b.json.id]);
  assert.equal(list.find((r) => r.id === b.json.id).format, '9:16');
  assert.ok((await api('/api/project')).json.renders.some((r) => r.id === a.json.id));
  // renders write to out/, which never reloads the page
  assert.ok(!events.seen.some((e) => e.event === 'page' && e.data.files.some((x) => x.startsWith('out/'))));
});

test('a busy port moves on to the next one', async () => {
  const s = await startStudio({ page: proj, port: studio.port, renderCommand, env });
  try {
    assert.ok(s.port > studio.port && s.port <= studio.port + 10, `${s.port}`);
  } finally { await s.close(); }
});

// a page that implements the page contract with no runtime and no network
const TINY = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0}#s{width:640px;height:360px;background:#141414;position:relative;overflow:hidden}
#b{position:absolute;top:150px;left:0;width:60px;height:60px;background:#ff5a1f}</style></head>
<body><div id="s"><div id="b"></div></div><script>
const sz = (new URLSearchParams(location.search).get('size') || '640x360').split('x').map(Number);
Object.assign(document.getElementById('s').style, { width: sz[0] + 'px', height: sz[1] + 'px' });
window.trailerkit = { W: sz[0], H: sz[1], DURATION: 2, ready: false,
  seek(t) { document.getElementById('b').style.left = Math.round(t * 290) + 'px'; } };
window.trailerkit.seek(0); window.trailerkit.ready = true;
</script></body></html>`;

test('thumbs: a filmstrip of the native timeline, made in the background and cached', { skip: !hasBrowser && 'no browser' }, async () => {
  const dir = join(tmp, 'tiny');
  mkdirSync(dir);
  writeFileSync(join(dir, 'video.html'), TINY);
  const s = await startStudio({ page: dir, port: 0, renderCommand, env });
  const ev = listen(new URL('api/events', s.url).href);
  try {
    await ev.wait((e) => e.event === 'hello');
    const get = () => fetch(new URL('api/thumbs?every=0.5&w=160', s.url)).then((r) => r.json());
    const first = await get();
    assert.equal(first.complete, false);
    const done = await ev.wait((e) => e.event === 'thumbs' && e.data.done, 60000, 'the filmstrip');
    assert.equal(done.data.total, 4);
    assert.ok(ev.seen.some((e) => e.event === 'thumbs' && e.data.t === 1.5 && /\.jpg$/.test(e.data.url)));
    const again = await get();
    assert.equal(again.complete, true);
    assert.deepEqual(again.urls.map((u) => u.t), [0, 0.5, 1, 1.5]);
    assert.equal(again.hash, first.hash, 'cached by content');
    const img = await fetch(new URL(again.urls[0].url, s.url));
    assert.equal(img.headers.get('content-type'), 'image/jpeg');
    const buf = Buffer.from(await img.arrayBuffer());
    assert.equal(buf.readUInt16BE(0), 0xffd8);
    // the frame is w wide: find the SOF0 marker's width
    let i = 2;
    while (i < buf.length && !(buf[i] === 0xff && (buf[i + 1] === 0xc0 || buf[i + 1] === 0xc2))) i += 2 + buf.readUInt16BE(i + 2);
    assert.equal(buf.readUInt16BE(i + 7), 160);
    assert.equal((await fetch(new URL('api/project', s.url)).then((r) => r.json())).native.duration, 2, 'the filmstrip learns the page\'s length');
    // another frame size is another filmstrip, of that shape, kept beside the first
    const tall = () => fetch(new URL('api/thumbs?every=0.5&w=90&size=360x640', s.url)).then((r) => r.json());
    const t1 = await tall();
    assert.notEqual(t1.hash, first.hash);
    assert.equal(t1.size, '360x640');
    await ev.wait((e) => e.event === 'thumbs' && e.data.done && e.data.hash === t1.hash, 60000, 'the tall filmstrip');
    const t2 = await tall();
    assert.equal(t2.complete, true);
    assert.deepEqual([t2.W, t2.H], [360, 640], 'the page was loaded at that size');
    const tb = Buffer.from(await (await fetch(new URL(t2.urls[0].url, s.url))).arrayBuffer());
    let j = 2;
    while (j < tb.length && !(tb[j] === 0xff && (tb[j + 1] === 0xc0 || tb[j + 1] === 0xc2))) j += 2 + tb.readUInt16BE(j + 2);
    assert.deepEqual([tb.readUInt16BE(j + 7), tb.readUInt16BE(j + 5)], [90, 160], 'a portrait frame');
    assert.equal((await get()).complete, true, 'the landscape set is still cached');
    assert.equal((await fetch(new URL('api/thumbs?size=12x5', s.url))).status, 400);
    // a change to the page is a new filmstrip
    writeFileSync(join(dir, 'video.html'), TINY.replace('#141414', '#202020'));
    assert.notEqual((await get()).hash, first.hash);
  } finally {
    ev.close();
    await s.close();
  }
});
