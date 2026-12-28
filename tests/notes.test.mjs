// Notes pinned on the studio's timeline (lib/notes.mjs, the /api/notes routes and the "notes"
// request in lib/studio.mjs, studio_state / studio_edit's answers, the agent's prompt).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStudio } from '../lib/studio.mjs';
import { studioState, studioEdit } from '../lib/mcp.mjs';
import { buildPrompt } from '../lib/agentrun.mjs';
import { readNotes, noteState } from '../lib/notes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-notes-'));
const NATIVE = { duration: 20, scenes: [{ id: 'hook', at: 0, end: 4 }, { id: 'demo', at: 4, end: 12 }, { id: 'proof', at: 12, end: 16 }, { id: 'end', at: 16, end: 20 }], texts: [{ key: '#title', text: 'Ship it', scene: 'hook' }] };
let studio, base, dir;
const api = async (path, method = 'GET', body) => {
  const r = await fetch(new URL(path, base), { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let json = null; try { json = JSON.parse(t); } catch { /* not JSON */ }
  return { status: r.status, json, text: t };
};

before(async () => {
  dir = join(tmp, 'proj');
  cpSync(join(ROOT, 'examples', 'styles', 'keynote'), dir, { recursive: true });
  mkdirSync(join(dir, '.trailerkit', 'studio'), { recursive: true });
  writeFileSync(join(dir, '.trailerkit', 'studio', 'native.json'), JSON.stringify(NATIVE));
  studio = await startStudio({ page: join(dir, 'index.html'), port: 0, probe: false, env: { ...process.env, TRAILERKIT_PACKS: join(tmp, 'no-packs') } });
  base = studio.url;
});
after(async () => { await studio?.close(); try { rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* tmp */ } });

test('notes: pinned with their scene, edited, ticked off, deleted; bad ones refused', async () => {
  const a = await api('/api/notes', 'POST', { at: 2.5, text: 'The logo comes in late' });
  assert.equal(a.status, 200, a.text);
  assert.deepEqual([a.json.note.id, a.json.note.scene, a.json.note.done], ['n1', 'hook', false]);
  const b = await api('/api/notes', 'POST', { at: 13, text: 'Too long here' });
  assert.equal(b.json.note.scene, 'proof');
  assert.equal((await api('/api/notes', 'POST', { at: 1, text: '  ' })).status, 400);
  assert.equal((await api('/api/notes', 'POST', { at: -1, text: 'x' })).status, 400);
  assert.equal((await api('/api/notes/n2', 'PATCH', { text: 'Way too long here' })).json.note.text, 'Way too long here');
  assert.equal((await api('/api/notes/n9', 'PATCH', { done: true })).status, 404);
  const c = await api('/api/notes', 'POST', { at: 18, text: 'temp' });
  assert.equal((await api(`/api/notes/${c.json.note.id}`, 'DELETE')).status, 200);
  assert.deepEqual((await api('/api/notes')).json.notes.map((n) => n.id), ['n1', 'n2']);
  // ids are not reused after a delete
  const d = await api('/api/notes', 'POST', { at: 19, text: 'end card' });
  assert.equal(d.json.note.id, 'n4');
  await api('/api/notes/n4', 'PATCH', { done: true });
});

test('"Address notes" sends the open ones; the prompt asks for one proposal per note, with its id', async () => {
  const r = await api('/api/ask', 'POST', { kind: 'notes' });
  assert.equal(r.status, 200, r.text);
  const req = (await api('/api/requests')).json.find((x) => x.id === r.json.id);
  assert.equal(req.kind, 'notes');
  assert.deepEqual(req.notes.map((n) => n.id), ['n1', 'n2'], 'n4 is done');
  assert.match(req.text, /2 notes/);
  const prompt = buildPrompt(req, { root: dir, pagePath: join(dir, 'index.html'), cli: 'trailerkit' });
  assert.match(prompt, /Answer EACH with its own proposal/);
  assert.match(prompt, /n1 at 2\.5 s in the video, scene hook: "The logo comes in late"/);
  assert.match(prompt, /"answers": "<the note id>"/);
  // nothing open → refused
  assert.equal((await api('/api/ask', 'POST', { kind: 'notes', notes: ['n4'] })).status, 400);
});

test('a proposal answers a note: answered while open, done once accepted, open again if rejected', async () => {
  assert.match(studioState(dir).text, /n1 \[open\] at 2\.5 s · scene hook: "The logo comes in late"/);
  const r = studioEdit(dir, { title: 'Logo sooner', ops: [{ op: 'trim', clip: 1, in: 1 }], answers: 'n1', author: 'agent (test)' });
  assert.match(r.text, /answers note n1/);
  const p1 = r.data[0].id;
  assert.throws(() => studioEdit(dir, { title: 'x', ops: [{ op: 'trim', clip: 1, in: 1 }], answers: 'n77' }), /no note n77/);
  assert.match(studioState(dir).text, new RegExp(`n1 \\[answered\\].*answered by ${p1}`));
  // the studio server sees the MCP server's proposal, then accepts it
  for (let i = 0; i < 40 && (await api(`/api/proposals/${p1}`)).status !== 200; i++) await new Promise((ok) => setTimeout(ok, 100));
  const v = studioEdit(dir, { title: 'Shorter proof', variants: [{ title: 'Cut it', ops: [{ op: 'delete', clip: 3 }] }, { title: 'Faster', ops: [{ op: 'speed', clip: 3, speed: 2 }] }], answers: 'n2' });
  assert.deepEqual(v.data.map((p) => p.answers), ['n2', 'n2'], 'variants answer the note together');
  assert.equal((await api(`/api/proposals/${p1}/accept`, 'POST', {})).status, 200);
  const props = (await api('/api/proposals')).json;
  const states = Object.fromEntries(readNotes(dir).map((n) => [n.id, noteState(n, props).state]));
  assert.deepEqual(states, { n1: 'done', n2: 'answered', n4: 'done' });
  for (const p of v.data) await api(`/api/proposals/${p.id}/reject`, 'POST', {});
  assert.equal(noteState(readNotes(dir).find((n) => n.id === 'n2'), (await api('/api/proposals')).json).state, 'open');
  assert.doesNotMatch(studioState(dir).text, /n1 \[/, 'done notes leave the agent\'s list');
});
