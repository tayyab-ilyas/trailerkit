// A stand-in for a coding-agent CLI (lib/agentrun.mjs fakeProvider): reads the prompt on stdin and
// prints Claude Code-style stream-json. The request's words pick what it does:
//   "fail"  → a step fails and it exits 1 with an error on stderr
//   "slow"  → works for a minute, a step every 400 ms (to cancel, or to screenshot)
//   "edit"  → also appends a comment to the page (TRAILERKIT_FAKE_EDIT=<file>)
//   "propose" → works on the studio's timeline instead: prints studio_state / studio_edit / studio_look
//             calls (it calls no MCP server; it stores the proposal with lib/proposals.mjs, as
//             studio_edit would) and a summary naming the proposal
// TRAILERKIT_FAKE_FAIL_ON / TRAILERKIT_FAKE_SLOW_ON replace the words "fail" and "slow".
// TRAILERKIT_FAKE_RECORD=<file> gets { argv, cwd, stdin, system, mcp, pid } as JSON.
import { appendFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
let stdin = '';
process.stdin.setEncoding('utf8');
for await (const c of process.stdin) stdin += c;
if (process.env.TRAILERKIT_FAKE_RECORD) writeFileSync(process.env.TRAILERKIT_FAKE_RECORD, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), stdin, system: process.env.TRAILERKIT_AGENT_SYSTEM ?? null, mcp: process.env.TRAILERKIT_AGENT_MCP ?? null, pid: process.pid }));
const ask = (/Request r\d+ \((?:change|bake)\): (".*")/.exec(stdin)?.[1] ?? '""').toLowerCase();
const tool = (name, input) => out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't' + Math.random(), name, input }] } });
const say = (text) => out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

out({ type: 'system', subtype: 'init', session_id: 'fake-session-1', model: 'fake-model', tools: ['Read', 'Edit'] });
const FAIL = (process.env.TRAILERKIT_FAKE_FAIL_ON || 'fail').toLowerCase(), SLOW = (process.env.TRAILERKIT_FAKE_SLOW_ON || 'slow').toLowerCase();
const slow = ask.includes(SLOW), gap = slow ? 400 : 30;
await sleep(gap);
if (ask.includes('propose')) {
  const id = /Request (r\d+) \(/.exec(stdin)[1], page = /^Page: ([^\s·]+)/m.exec(stdin)[1];
  const dir = dirname(resolve(process.env.TRAILERKIT_AGENT_ROOT ?? '.', page));
  tool('mcp__trailerkit__studio_state', { dir: page });
  await sleep(gap);
  tool('mcp__trailerkit__studio_edit', { dir: page, title: 'Faster open', ops: [{ op: 'speed', clip: 1, speed: 2 }], request: id });
  const { propose } = await import(new URL('../../lib/proposals.mjs', import.meta.url));
  const [p] = propose(dir, { title: 'Faster open', note: 'the first clip at double speed', ops: [{ op: 'speed', clip: 1, speed: 2 }], request: id, author: 'Test agent' });
  tool('mcp__trailerkit__studio_look', { dir: page, proposal: p.id });
  await sleep(gap);
  const summary = `Proposed ${p.id} "Faster open": the first clip at double speed (${p.before.toFixed(1)} s → ${p.after.toFixed(1)} s). No page files changed.`;
  say(summary);
  out({ type: 'result', subtype: 'success', is_error: false, result: summary, session_id: 'fake-session-1', num_turns: 4 });
  process.exit(0);
}
say('I\'ll find the pricing scene and tighten it.');
tool('Read', { file_path: 'trailerkit/storyboard.json' });
await sleep(gap);
tool('Grep', { pattern: "reel.scene('pricing'" });
await sleep(gap);
tool('Read', { file_path: 'trailerkit/video.html' });
await sleep(gap);
if (ask.includes(FAIL)) {
  out({ type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'Error: page error: boom' }] } });
  process.stderr.write('fatal: the page would not load\n');
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '' });
  process.exit(1);
}
tool('Edit', { file_path: 'trailerkit/video.html', old_string: 'a', new_string: 'b' });
if (ask.includes('edit') && process.env.TRAILERKIT_FAKE_EDIT) appendFileSync(process.env.TRAILERKIT_FAKE_EDIT, '\n<!-- fake agent was here -->\n');
await sleep(gap);
tool('Bash', { command: 'npx @txyyxb/trailerkit snap trailerkit/video.html --beat pricing --out-dir trailerkit/out' });
if (slow) for (let i = 0; i < 150; i++) { await sleep(gap); if (i % 3 === 0) tool('Read', { file_path: `trailerkit/out/pricing-${i}.jpg` }); }
await sleep(gap);
const summary = process.env.TRAILERKIT_FAKE_SUMMARY || 'Beat 4 `pricing`: the price card now lands on the downbeat and the camera pushes in 12%, so the scene reads in 2.6 s instead of 3.4 s (trailerkit/video.html, storyboard.json).';
say(summary);
out({ type: 'result', subtype: 'success', is_error: false, result: summary, session_id: 'fake-session-1', num_turns: 6 });
