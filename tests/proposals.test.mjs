// Proposals: the agent on the studio's timeline (lib/proposals.mjs, the proposal routes in
// lib/studio.mjs and the studio_* MCP tools; studio/AGENTIC.md §2-§4). The server runs in-process
// against a copy of examples/styles/keynote with a made-up native timeline; studio_look needs
// Chrome, Edge, Chromium or Brave and is skipped without one.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { startStudio } from '../lib/studio.mjs';
import { findBrowser } from '../lib/browser.mjs';
import { acceptedEdit, addProposals, ctxOf, editHash, propose, readCurrent, readProposals, removeProposal, setProposal } from '../lib/proposals.mjs';
import { emptyEdit } from '../lib/edit.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-proposals-'));
const env = { ...process.env, TRAILERKIT_PACKS: join(tmp, 'no-packs') };
const hasBrowser = (() => { try { const b = findBrowser(); return !!b && (!isAbsolute(b) || existsSync(b)); } catch { return false; } })();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const textOf = (res) => res.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');

const NATIVE = {
  duration: 20,
  scenes: [{ id: 'hook', at: 0, end: 4 }, { id: 'demo', at: 4, end: 12 }, { id: 'proof', at: 12, end: 16 }, { id: 'end', at: 16, end: 20 }],
  texts: [{ key: '#title', text: 'Ship it', scene: 'hook' }, { key: '#cta', text: 'Try it free', scene: 'end' }],
};
const ctx = ctxOf(NATIVE);
const state = (d) => join(d, '.trailerkit', 'studio');
function project(name, native = NATIVE) {
  const d = join(tmp, name);
  cpSync(join(ROOT, 'examples', 'styles', 'keynote'), d, { recursive: true });
  mkdirSync(state(d), { recursive: true });
  if (native) writeFileSync(join(state(d), 'native.json'), JSON.stringify(native));
  return d;
}

let studio, base, dir, client;
function api(path, method = 'GET', body) {
  return new Promise((ok, no) => {
    const u = new URL(path, base);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: body != null || method === 'POST' || method === 'PUT' ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (t += c));
      res.on('end', () => { let json = null; try { json = JSON.parse(t); } catch { /* not JSON */ } ok({ status: res.statusCode, json, text: t }); });
    });
    req.on('error', no);
    if (body != null) req.write(JSON.stringify(body));
    req.end();
  });
}
/** Server-Sent Events; wait(pred) resolves with the first one (seen or to come) that matches. */
function listen() {
  const seen = [], waiters = [];
  const req = http.get(new URL('/api/events', base), (res) => {
    res.setEncoding('utf8');
    let buf = '';
    res.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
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
    seen, close: () => req.destroy(),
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
const setEdit = async (edit) => { const cur = (await api('/api/edit')).json; const r = await api('/api/edit', 'PUT', { edit, revision: cur.revision }); assert.equal(r.status, 200, r.text); return r.json; };
const reset = () => setEdit(emptyEdit());
const call = (name, args) => client.callTool({ name, arguments: args });

before(async () => {
  mkdirSync(join(tmp, 'no-packs'));
  dir = project('proj', null);
  studio = await startStudio({ page: join(dir, 'index.html'), port: 0, env, probe: false });
  base = studio.url;
  client = new Client({ name: 'trailerkit-tests', version: '0.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(ROOT, 'bin', 'trailerkit.mjs'), 'mcp'], cwd: tmp, stderr: 'ignore', env }));
});
after(async () => {
  await client?.close();
  await studio?.close();
  try { rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* the OS cleans tmp */ }
});

// ---------------------------------------------------------------- the helpers

test('helpers: a proposal from ops, variants in a group, and readable errors that store nothing', () => {
  const d = project('helpers');
  assert.deepEqual(readProposals(d), []);
  const [p] = propose(d, { title: 'Tighter hook', note: 'faster in', ops: [{ op: 'speed', clip: 'hook', speed: 2 }, { op: 'text', key: '#title', value: 'Ship faster' }] });
  assert.deepEqual([p.id, p.group, p.state, p.base, p.author, p.decided, p.accepted], ['p1', null, 'open', null, 'agent', null, null]);
  assert.deepEqual([p.before, p.after], [20, 18]);
  assert.deepEqual(p.changes.map((c) => c.kind), ['speed', 'text']);
  assert.match(p.steps[0], /Sped up hook to 2×/);
  assert.equal(p.baseHash, editHash(emptyEdit()));
  assert.equal(p.edit.clips[0].speed, 2);
  const vs = propose(d, { title: 'Punchier', variants: [{ title: 'Fast cut', ops: [{ op: 'delete', clip: 'proof' }] }, { title: 'Hold the demo', ops: [{ op: 'speed', clip: 'demo', speed: 0.8 }] }] });
  assert.deepEqual(vs.map((v) => [v.id, v.group, v.groupTitle]), [['p2', 'g1', 'Punchier'], ['p3', 'g1', 'Punchier']]);
  const bad = (body, re) => assert.throws(() => propose(d, body), (e) => { assert.match(e.message, re); assert.equal(e.status, 400); return true; });
  bad({ ops: [{ op: 'speed', clip: 1, speed: 2 }] }, /needs a title/);
  bad({ title: 'x', ops: [{ op: 'speed', clip: 'nope', speed: 2 }] }, /op 1 \(speed\): no clip of scene "nope" \(clips: 1 hook, 2 demo, 3 proof, 4 end\)/);
  bad({ title: 'x', ops: [{ op: 'style', name: null }] }, /changes nothing/);
  bad({ title: 'x', variants: [{ title: 'a', ops: [{ op: 'delete', clip: 1 }] }] }, /2 to 6 alternatives/);
  bad({ title: 'x', variants: [{ title: 'a', ops: [{ op: 'delete', clip: 1 }] }, { title: 'b', ops: [{ op: 'delete', clip: 9 }] }] }, /variant 2 "b": op 1 \(delete\): no clip 9/);
  assert.equal(readProposals(d).length, 3, 'nothing stored by the failures');
  assert.throws(() => propose(project('blind', null), { title: 'x', ops: [{ op: 'delete', clip: 1 }] }), /open it in trailerkit studio once/);
  assert.equal(setProposal(d, 'p2', { state: 'rejected' }).state, 'rejected');
  assert.equal(setProposal(d, 'p99', {}), null);
  assert.equal(removeProposal(d, 'p3').id, 'p3');
  assert.deepEqual(readProposals(d).map((x) => x.id), ['p1', 'p2']);
  assert.equal(addProposals(d, [{ title: 'next' }])[0].id, 'p4', 'ids keep counting');
  // the current edit and the studio's revision, when its history is at the same edit
  writeFileSync(join(state(d), 'history.json'), JSON.stringify({ version: 1, revision: 7, edit: emptyEdit(), past: [], future: [] }));
  assert.equal(readCurrent(d).revision, 7);
  writeFileSync(join(d, 'edit.json'), JSON.stringify({ version: 1, clips: [], style: 'keynote' }));
  assert.equal(readCurrent(d).revision, null, 'edit.json moved on from the history');
  assert.equal(propose(d, { title: 'x', ops: [{ op: 'mute', track: 'sfx' }] })[0].base, null);
});

test('helpers: writes from several processes at once lose nothing', async () => {
  const d = project('busy');
  const url = pathToFileURL(join(ROOT, 'lib', 'proposals.mjs')).href;
  const code = `const { addProposals } = await import(${JSON.stringify(url)}); for (let i = 0; i < 10; i++) addProposals(${JSON.stringify(d)}, [{ title: 'w' + process.pid + '-' + i }]);`;
  await Promise.all([0, 1, 2, 3].map(() => new Promise((ok, no) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    c.stderr.on('data', (x) => (err += x));
    c.on('close', (code) => (code === 0 ? ok() : no(new Error(err))));
  })));
  const list = readProposals(d);
  assert.equal(list.length, 40);
  assert.equal(new Set(list.map((p) => p.id)).size, 40, 'every id unique');
  assert.ok(!existsSync(join(state(d), 'proposals.json.lock')), 'the lock is gone');
});

test('acceptedEdit: as made, some ops only, rebased, and conflicts', () => {
  const d = project('accept');
  const [p] = propose(d, { title: 'Two steps', ops: [{ op: 'speed', clip: 'demo', speed: 2 }, { op: 'delete', clip: 'proof' }] });
  const e0 = emptyEdit();
  assert.deepEqual(acceptedEdit(p, { edit: e0, revision: null, ctx }), { edit: p.edit, rebased: false }, 'unmoved: its edit');
  const some = acceptedEdit(p, { edit: e0, revision: null, ctx, indexes: [1] }).edit;
  assert.deepEqual(some.clips.map((c) => [c.scene, c.speed]), [['hook', 1], ['demo', 1], ['end', 1]], 'only the delete');
  assert.throws(() => acceptedEdit(p, { edit: e0, ctx, indexes: [2] }), (e) => e.status === 400 && /0 to 1/.test(e.message));
  // the timeline moved on: the ops again, on top of it
  const moved = { ...emptyEdit(), text: { '#cta': 'Go' } };
  const r = acceptedEdit(p, { edit: moved, revision: 3, ctx });
  assert.equal(r.rebased, true);
  assert.deepEqual([r.edit.text['#cta'], r.edit.clips.length, r.edit.clips[1].speed], ['Go', 3, 2]);
  // moved on so the ops no longer apply: 409 with the proposal
  const noProof = { ...emptyEdit(), clips: [{ scene: 'hook', in: 0, out: 4 }, { scene: 'demo', in: 4, out: 12 }] };
  assert.throws(() => acceptedEdit(p, { edit: noProof, revision: 3, ctx }), (e) => e.status === 409 && /the timeline changed since this was proposed: op 2 \(delete\): no clip of scene "proof"/.test(e.message) && e.extra.proposal.id === p.id);
  const [whole] = propose(d, { title: 'Whole', edit: { clips: [{ scene: 'end', in: 16, out: 20 }] } });
  assert.equal(whole.ops, null);
  assert.throws(() => acceptedEdit(whole, { edit: moved, revision: 3, ctx }), (e) => e.status === 409 && /no ops to apply again/.test(e.message));
  assert.throws(() => acceptedEdit({ ...p, state: 'accepted' }, { edit: e0, ctx }), (e) => e.status === 409 && /already accepted/.test(e.message));
});

// ---------------------------------------------------------------- the server

test('native.json: texts, style and score from the UI, kept when an older UI sends only the timeline', async () => {
  const r = await api('/api/native', 'POST', { ...NATIVE, texts: [{ key: '#title', text: 'Edited words', original: 'Ship it', scene: 'hook' }, { key: '#cta', text: 'Try it free', scene: 'end' }, { nokey: 1 }], style: 'keynote', score: { genre: 'cinematic', bpm: 72, sections: [1, 2] } });
  assert.equal(r.status, 200, r.text);
  const disk = JSON.parse(readFileSync(join(state(dir), 'native.json'), 'utf8'));
  assert.deepEqual(disk.texts, NATIVE.texts, 'the page\'s own words, never the edited ones');
  assert.deepEqual([disk.style, disk.score, disk.page, disk.textsFrom], ['keynote', { genre: 'cinematic', bpm: 72 }, 'index.html', 'ui']);
  await api('/api/native', 'POST', { duration: 20, scenes: NATIVE.scenes });
  assert.deepEqual(JSON.parse(readFileSync(join(state(dir), 'native.json'), 'utf8')).texts, NATIVE.texts);
});

test('proposals: made, listed and announced; accept saves it with a labelled, undoable history step', async () => {
  await reset();
  const ev = listen();
  await ev.wait((e) => e.event === 'hello');
  const made = await api('/api/proposals', 'POST', { title: 'Tighter hook', note: 'faster', ops: [{ op: 'speed', clip: 'hook', speed: 2 }, { op: 'text', key: '#title', value: 'Ship faster' }] });
  assert.equal(made.status, 200, made.text);
  const p = made.json.proposals[0];
  assert.deepEqual([p.author, p.base, p.state], ['You', (await api('/api/edit')).json.revision, 'open']);
  await ev.wait((e) => e.event === 'proposal' && e.data.id === p.id && e.data.state === 'open' && e.data.proposal.title === 'Tighter hook', 3000, 'the proposal event');
  assert.ok((await api('/api/proposals')).json.some((x) => x.id === p.id));
  assert.equal((await api(`/api/proposals/${p.id}`)).json.title, 'Tighter hook');
  assert.equal((await api('/api/proposals', 'POST', { title: 'bad', ops: [{ op: 'speed', clip: 9, speed: 2 }] })).status, 400);

  const before = (await api('/api/edit')).json;
  const a = await api(`/api/proposals/${p.id}/accept`, 'POST', {});
  assert.equal(a.status, 200, a.text);
  assert.deepEqual([a.json.proposal.state, a.json.revision, a.json.undoLabel], ['accepted', before.revision + 1, 'Tighter hook']);
  assert.deepEqual(a.json.edit, p.edit);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'edit.json'), 'utf8')).text, { '#title': 'Ship faster' }, 'written to edit.json');
  const e = await ev.wait((x) => x.event === 'edit' && x.data.by === 'proposal', 3000, 'the edit event');
  assert.deepEqual([e.data.label, e.data.proposal], ['Tighter hook', p.id]);
  await ev.wait((x) => x.event === 'proposal' && x.data.id === p.id && x.data.state === 'accepted', 3000, 'accepted');
  assert.deepEqual(JSON.parse(readFileSync(join(state(dir), 'history.json'), 'utf8')).labels.past.at(-1), 'Tighter hook');
  assert.equal((await api(`/api/proposals/${p.id}/accept`, 'POST', {})).status, 409, 'once');
  // undo goes back, and redo comes back with its label
  const u = (await api('/api/undo', 'POST', {})).json;
  assert.deepEqual([u.edit.clips, u.redoLabel], [[], 'Tighter hook']);
  const rd = (await api('/api/redo', 'POST', {})).json;
  assert.deepEqual([rd.edit, rd.undoLabel], [p.edit, 'Tighter hook']);
  ev.close();
});

test('accept: some ops only, rebased on a timeline that moved on, and 409 when it no longer applies', async () => {
  await reset();
  const two = (await api('/api/proposals', 'POST', { title: 'Two', ops: [{ op: 'speed', clip: 'demo', speed: 2 }, { op: 'mute', track: 'music' }] })).json.proposals[0];
  const part = await api(`/api/proposals/${two.id}/accept`, 'POST', { ops: [1] });
  assert.equal(part.status, 200, part.text);
  assert.deepEqual([part.json.edit.clips, part.json.edit.mute.music, part.json.proposal.accepted], [[], true, [1]]);
  assert.equal((await api(`/api/proposals/${two.id}`)).json.accepted[0], 1);

  await reset();
  const rb = (await api('/api/proposals', 'POST', { title: 'Cut proof', ops: [{ op: 'delete', clip: 'proof' }] })).json.proposals[0];
  await setEdit({ ...emptyEdit(), style: 'keynote' }); // the user went on editing
  const r = await api(`/api/proposals/${rb.id}/accept`, 'POST', {});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.edit.style, r.json.edit.clips.map((c) => c.scene), r.json.proposal.rebased], ['keynote', ['hook', 'demo', 'end'], true]);

  await reset();
  const cf = (await api('/api/proposals', 'POST', { title: 'Slow proof', ops: [{ op: 'speed', clip: 'proof', speed: 0.5 }] })).json.proposals[0];
  await setEdit({ ...emptyEdit(), clips: [{ scene: 'hook', in: 0, out: 4 }, { scene: 'demo', in: 4, out: 12 }] });
  const rev = (await api('/api/edit')).json.revision;
  const c = await api(`/api/proposals/${cf.id}/accept`, 'POST', {});
  assert.equal(c.status, 409);
  assert.match(c.json.error, /the timeline changed since this was proposed: op 1 \(speed\): no clip of scene "proof"/);
  assert.equal(c.json.proposal.id, cf.id);
  assert.equal((await api('/api/edit')).json.revision, rev, 'nothing saved');
  assert.equal((await api(`/api/proposals/${cf.id}`)).json.state, 'open');
  assert.equal((await api(`/api/proposals/${cf.id}/accept`, 'POST', { ops: [5] })).status, 400);
});

test('variants: accepting one rejects the rest of its group; reject and delete', async () => {
  await reset();
  const ev = listen();
  const g = (await api('/api/proposals', 'POST', { title: 'Punchier', variants: [{ title: 'A', ops: [{ op: 'delete', clip: 'demo' }] }, { title: 'B', ops: [{ op: 'speed', clip: 'demo', speed: 1.5 }] }, { title: 'C', ops: [{ op: 'speed', clip: 'demo', speed: 3 }] }] })).json.proposals;
  assert.equal(new Set(g.map((p) => p.group)).size, 1);
  const r = await api(`/api/proposals/${g[1].id}/accept`, 'POST', {});
  assert.deepEqual(r.json.rejected, [g[0].id, g[2].id]);
  const list = (await api('/api/proposals')).json;
  assert.deepEqual(g.map((p) => list.find((x) => x.id === p.id).state), ['rejected', 'accepted', 'rejected']);
  assert.match(list.find((x) => x.id === g[0].id).reason, /"B" was accepted instead/);
  await ev.wait((e) => e.event === 'proposal' && e.data.id === g[2].id && e.data.state === 'rejected', 3000, 'the sibling rejected');
  const one = (await api('/api/proposals', 'POST', { title: 'Mute fx', ops: [{ op: 'mute', track: 'sfx' }] })).json.proposals[0];
  assert.equal((await api(`/api/proposals/${one.id}/reject`, 'POST', {})).json.proposal.state, 'rejected');
  assert.equal((await api(`/api/proposals/${one.id}/reject`, 'POST', {})).status, 409);
  assert.equal((await api(`/api/proposals/${one.id}`, 'DELETE')).json.state, 'deleted');
  await ev.wait((e) => e.event === 'proposal' && e.data.id === one.id && e.data.state === 'deleted', 3000, 'deleted');
  assert.equal((await api(`/api/proposals/${one.id}`)).status, 404);
  assert.equal((await api('/api/proposals/p999/accept', 'POST', {})).status, 404);
  ev.close();
});

// ---------------------------------------------------------------- the MCP tools, with the studio running

test('studio_state: the timeline as text and JSON, with requests and open proposals', async () => {
  await reset();
  const res = await call('studio_state', { dir: join(dir, 'index.html') });
  assert.ok(!res.isError, textOf(res));
  const [t, j] = res.content.map((c) => c.text);
  assert.match(t, /Video: 20\.00 s \(the page as it is\), 4 clips/);
  assert.match(t, / 2\. demo +4\.00–12\.00 +video · page 4–12/);
  assert.match(t, /#title \[hook\]: “Ship it”/);
  assert.match(t, /Page scenes: hook 0\.00–4\.00, demo 4\.00–12\.00/);
  assert.match(t, /revision \d+/);
  const data = JSON.parse(j);
  assert.deepEqual([data.clips.length, data.length, data.native.duration, data.texts[0].key], [4, 20, 20, '#title']);
  const blind = await call('studio_state', { dir: join(project('blind2', null), 'index.html') });
  assert.match(textOf(blind), /open it in trailerkit studio once/);
});

test('studio_edit: proposals and variants appear live in the studio, tied to a request; errors say what to fix', async () => {
  await reset();
  const ev = listen();
  await ev.wait((e) => e.event === 'hello');
  const ask = (await api('/api/ask', 'POST', { text: 'make it punchier' })).json.id;
  const res = await call('studio_edit', { dir, title: 'Faster demo', note: 'the demo drags', request: ask, ops: [{ op: 'speed', clip: 'demo', speed: 2 }, { op: 'move', clip: 'end', to: 1 }, { op: 'text', key: '#cta', value: 'Start now' }] });
  assert.ok(!res.isError, textOf(res));
  assert.match(textOf(res), /Proposed it; the user accepts or rejects it in the studio:\n {2}p\d+ "Faster demo": 20\.00 s → 16\.00 s/);
  assert.match(textOf(res), /Sped up demo: 1× → 2×/);
  const id = /(p\d+) "Faster demo"/.exec(textOf(res))[1];
  const live = await ev.wait((e) => e.event === 'proposal' && e.data.id === id, 5000, 'the MCP proposal, live');
  assert.deepEqual([live.data.proposal.author, live.data.proposal.request, live.data.proposal.base], ['trailerkit-tests', ask, (await api('/api/edit')).json.revision]);
  const linked = await ev.wait((e) => e.event === 'request' && e.data.id === ask && e.data.proposals?.includes(id), 5000, 'the request lists it');
  assert.ok(linked);
  assert.deepEqual((await api('/api/requests')).json.find((r) => r.id === ask).proposals, [id]);

  const vs = await call('studio_edit', { dir, title: 'Punchier', request: ask, variants: [{ title: 'Fast cut', ops: [{ op: 'delete', clip: 'proof' }] }, { title: 'Quick hook', note: 'only the start', ops: [{ op: 'speed', clip: 'hook', speed: 2 }] }] });
  assert.match(textOf(vs), /Proposed 2 variants of "Punchier" \(group g\d+\)/);
  const vids = [...textOf(vs).matchAll(/(p\d+) "(Fast cut|Quick hook)"/g)].map((m) => m[1]);
  for (const v of vids) await ev.wait((e) => e.event === 'proposal' && e.data.id === v, 5000, `variant ${v}`);

  const bad = await call('studio_edit', { dir, title: 'Oops', ops: [{ op: 'speed', clip: 'nope', speed: 2 }] });
  assert.ok(bad.isError);
  assert.match(textOf(bad), /op 1 \(speed\): no clip of scene "nope"[\s\S]*Nothing was stored\. The timeline it ran on:\n[\s\S]*Video: 20\.00 s[\s\S]*\{"op":"trim"/);
  assert.match(textOf(await call('studio_edit', { dir, title: 'x', request: 'r999', ops: [{ op: 'mute', track: 'sfx' }] })), /No studio request "r999"/);
  assert.match(textOf(await call('studio_edit', { dir, title: 'x' })), /has no ops/);

  // studio_proposals and studio_resolve with proposals
  const list = await call('studio_proposals', { dir, state: 'open' });
  assert.match(textOf(list), new RegExp(`${id} \\[open\\] "Faster demo" by trailerkit-tests for ${ask}: 20\\.00 s → 16\\.00 s, 3 changes`));
  await api(`/api/proposals/${vids[0]}/accept`, 'POST', {});
  assert.match(textOf(await call('studio_proposals', { dir })), new RegExp(`${vids[1]} \\(g\\d+\\) \\[rejected\\] "Quick hook"[^\\n]*"Fast cut" was accepted instead`));
  const st = await call('studio_state', { dir });
  assert.match(textOf(st), new RegExp(`Open proposals \\(the user hasn't decided\\):\\n[\\s\\S]*\\n {2}${id} \\[open\\] "Faster demo"[\\s\\S]*Recently decided`));
  assert.match(textOf(st), /Recently decided:/);
  const done = await call('studio_resolve', { dir, id: ask, state: 'done', note: 'proposed a faster cut', proposals: [id] });
  assert.match(textOf(done), new RegExp(`is done: proposed a faster cut\\. Proposals: ${id}, ${vids[0]}, ${vids[1]}\\.`));
  assert.ok((await call('studio_resolve', { dir, id: ask, state: 'done', proposals: ['p999'] })).isError);
  ev.close();
});

test('replaces and studio_withdraw: the agent takes back its drafts, and the studio stops showing them', async () => {
  await reset();
  const ev = listen();
  await ev.wait((e) => e.event === 'hello');
  const draft = await call('studio_edit', { dir, title: 'Punchier', variants: [{ title: 'Fast cut', ops: [{ op: 'speed', clip: 'hook', speed: 1.5 }] }, { title: 'Drop the proof', ops: [{ op: 'delete', clip: 'proof' }] }] });
  const ids = [...textOf(draft).matchAll(/(p\d+) "/g)].map((m) => m[1]);
  assert.equal(ids.length, 2, textOf(draft));
  // refined: the new set replaces the drafts in one call
  const fin = await call('studio_edit', { dir, title: 'Punchier', replaces: ids, variants: [{ title: 'Fast cut', ops: [{ op: 'speed', clip: 'hook', speed: 1.4 }] }, { title: 'Drop the proof', ops: [{ op: 'delete', clip: 'proof' }, { op: 'length', clip: 'end', seconds: 5 }] }] });
  assert.ok(!fin.isError, textOf(fin));
  assert.match(textOf(fin), new RegExp(`Withdrew ${ids.join(', ')}: the studio no longer shows them`));
  for (const id of ids) {
    const e = await ev.wait((x) => x.event === 'proposal' && x.data.id === id && x.data.state === 'superseded', 5000, `${id} superseded, live`);
    assert.match(e.data.proposal.reason, /^replaced by p\d+, p\d+$/);
  }
  const all = (await api('/api/proposals')).json;
  const list = (Array.isArray(all) ? all : all.proposals).filter((p) => p.groupTitle === 'Punchier' && +p.id.slice(1) >= +ids[0].slice(1));
  assert.deepEqual(list.map((p) => `${p.title}:${p.state}`), ['Fast cut:superseded', 'Drop the proof:superseded', 'Fast cut:open', 'Drop the proof:open']);
  assert.ok(list.filter((p) => p.state === 'open').every((p) => JSON.stringify(p.replaces) === JSON.stringify(ids)));
  // a superseded proposal can't be accepted
  assert.equal((await api(`/api/proposals/${ids[0]}/accept`, 'POST', {})).status, 409);
  // withdraw: an open one goes, an accepted one stays, unknown ids are refused, another author's are refused
  const open = list.filter((p) => p.state === 'open').map((p) => p.id);
  await api(`/api/proposals/${open[0]}/accept`, 'POST', {});
  const one = await call('studio_edit', { dir, title: 'Quiet', ops: [{ op: 'mute', track: 'sfx' }] });
  const qid = /(p\d+) "Quiet"/.exec(textOf(one))[1];
  const w = await call('studio_withdraw', { dir, ids: [qid, open[0]], reason: 'not needed' });
  assert.ok(!w.isError, textOf(w));
  assert.match(textOf(w), new RegExp(`Withdrew ${qid} "Quiet"\\. ${open[0]} was already decided by the user and stays as it is\\.`));
  assert.match(textOf(await call('studio_withdraw', { dir, ids: ['p999'] })), /no proposal p999/);
  const mine = await api('/api/proposals', 'POST', { title: 'My cut 1', ops: [{ op: 'style', name: 'keynote' }] });
  const theirs = mine.json?.proposals?.[0]?.id ?? mine.json?.[0]?.id ?? mine.json?.id;
  assert.ok(theirs, JSON.stringify(mine.json));
  assert.match(textOf(await call('studio_withdraw', { dir, ids: [theirs] })), /not yours/);
  assert.match(textOf(await call('studio_edit', { dir, title: 'x', replaces: [theirs], ops: [{ op: 'mute', track: 'music' }] })), /replaces: .* not yours/);
  ev.close();
});

test('studio_edit apply: true writes edit.json, which the studio takes as an undoable outside change', async () => {
  await reset();
  const ev = listen();
  await ev.wait((e) => e.event === 'hello');
  const res = await call('studio_edit', { dir, apply: true, ops: [{ op: 'style', name: 'keynote' }] });
  assert.ok(!res.isError, textOf(res));
  assert.match(textOf(res), /Applied to .*edit\.json \(no proposal\)/);
  const e = await ev.wait((x) => x.event === 'edit' && x.data.by === 'file' && x.data.edit.style === 'keynote', 5000, 'the outside change');
  assert.ok(e.data.canUndo);
  assert.equal((await api('/api/undo', 'POST', {})).json.edit.style, null);
  ev.close();
});

test('studio_look: frames of a proposal\'s edit as an image', { skip: !hasBrowser && 'no Chrome/Edge/Chromium/Brave', timeout: 120000 }, async () => {
  // the real page's own timeline, as the studio would have learned it
  const d = project('look', null);
  // the copy loads the runtime from this checkout, as a file: URL (headless, not through the studio)
  const html = join(d, 'index.html');
  writeFileSync(html, readFileSync(html, 'utf8').replaceAll('../../../runtime/', pathToFileURL(join(ROOT, 'runtime')).href + '/'));
  const { openPage } = await import('../lib/render.mjs');
  const { browser, DURATION } = await openPage(join(d, 'index.html'), [], { edit: false });
  await browser.close();
  writeFileSync(join(state(d), 'native.json'), JSON.stringify({ duration: DURATION, scenes: [], page: 'index.html' }));
  const made = await call('studio_edit', { dir: d, title: 'Skip the middle', ops: [{ op: 'split', at: 8 }, { op: 'split', at: 16 }, { op: 'delete', clip: 2 }] });
  assert.ok(!made.isError, textOf(made));
  const id = /(p\d+) "Skip the middle"/.exec(textOf(made))[1];
  const res = await call('studio_look', { dir: d, proposal: id, width: 320 });
  assert.ok(!res.isError, textOf(res));
  assert.match(textOf(res), new RegExp(`proposal ${id} "Skip the middle" \\(open\\): 2 frames of the ${(DURATION - 8).toFixed(2)} s video at 4\\.00, \\d+\\.\\d+ s \\(320×180 each\\)`));
  const img = res.content.find((c) => c.type === 'image');
  assert.equal(img.mimeType, 'image/jpeg');
  const buf = Buffer.from(img.data, 'base64');
  assert.deepEqual([buf[0], buf[1]], [0xff, 0xd8]);
  assert.ok(existsSync(join(state(d), 'look', `${id}.jpg`)));
  const cur = await call('studio_look', { dir: d, at: [1] });
  assert.match(textOf(cur), /the current edit: 1 frame/);
  assert.ok((await call('studio_look', { dir: d, proposal: 'p999' })).isError);
});
