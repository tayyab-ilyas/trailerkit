// The studio's agent runner (lib/agentrun.mjs and its routes in lib/studio.mjs). Every run here is
// tests/fixtures/fake-agent.mjs behind fakeProvider: no real agent CLI is ever started with a
// prompt (that would spend the user's plan).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStudio } from '../lib/studio.mjs';
import {
  PROVIDERS, geminiSettings, geminiSystemSettingsPath, claudeParser, codexParser, geminiParser, createDetector, fakeProvider, buildPrompt, spawnSpec, mergeSettings,
  readSettings, DEFAULT_SETTINGS, projectRoot, trailerkitCommands, systemPrompt, which, mcpConfig,
} from '../lib/agentrun.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = join(ROOT, 'tests', 'fixtures', 'fake-agent.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-agents-'));
const proj = join(tmp, 'proj');
const pageDir = join(proj, 'trailerkit');
const page = join(pageDir, 'index.html');
const record = join(tmp, 'record.json');
const env = { ...process.env, TRAILERKIT_PACKS: join(tmp, 'no-packs'), TRAILERKIT_FAKE_RECORD: record, TRAILERKIT_FAKE_EDIT: page };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(fn, ms = 10000, what = 'a condition') {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`timed out waiting for ${what}`); await sleep(60); }
}

let studio, base;
function api(path, method = 'GET', body) {
  return new Promise((ok, no) => {
    const u = new URL(path, base);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: body != null || method === 'POST' || method === 'PUT' ? { 'Content-Type': 'application/json' } : {} }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (text += c));
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } ok({ status: res.statusCode, json, text }); });
    });
    req.on('error', no);
    if (body != null) req.write(JSON.stringify(body));
    req.end();
  });
}
const request = async (id) => (await api('/api/requests')).json.find((r) => r.id === id);
const settled = (id, ms = 15000) => until(async () => { const r = await request(id); return r && (r.state === 'done' || r.state === 'failed') && r.runner?.finished ? r : null; }, ms, `${id} to finish`);

/** Server-Sent Events from the studio, collected. */
function listen() {
  const seen = [];
  const req = http.get(new URL('/api/events', base), (res) => {
    res.setEncoding('utf8');
    let buf = '';
    res.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const event = /^event: (.*)$/m.exec(chunk)?.[1], data = /^data: (.*)$/m.exec(chunk)?.[1];
        if (event) seen.push({ event, data: JSON.parse(data) });
      }
    });
  });
  req.on('error', () => {});
  return { seen, close: () => req.destroy() };
}

before(async () => {
  cpSync(join(ROOT, 'examples', 'styles', 'keynote'), pageDir, { recursive: true });
  mkdirSync(join(tmp, 'no-packs'));
  studio = await startStudio({ page, port: 0, env, agents: { providers: [fakeProvider(FAKE), { ...fakeProvider(FAKE, { id: 'gone', name: 'Missing agent' }), path: undefined, bin: 'trailerkit-no-such-agent-cli' }] } });
  base = studio.url;
});
after(async () => {
  await studio?.close();
  // a killed agent's folder can stay locked for a moment on Windows
  try { rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { /* the OS cleans tmp */ }
});

// ---------------------------------------------------------------- the providers, without running them

test('providers: claude, codex, gemini, opencode and cursor-agent, the untested ones marked experimental', () => {
  assert.deepEqual(PROVIDERS.map((p) => p.id), ['claude', 'codex', 'gemini', 'opencode', 'cursor-agent']);
  assert.equal(PROVIDERS.find((p) => p.id === 'claude').experimental, false);
  for (const id of ['codex', 'gemini', 'opencode', 'cursor-agent']) assert.equal(PROVIDERS.find((p) => p.id === id).experimental, true, id);
});

test('claude: print mode with stream-json, acceptEdits, scoped tools, never --bare or skip-permissions', () => {
  const claude = PROVIDERS.find((p) => p.id === 'claude');
  const cli = 'npx @txyyxb/trailerkit';
  const c = claude.command({ prompt: 'Request r1', systemFile: '/x/system.md', root: '/proj', cli, features: { permissionPrompts: true } });
  const a = c.args;
  assert.equal(a[0], '-p');
  assert.equal(c.stdin, 'Request r1', 'the prompt goes on stdin');
  assert.ok(!a.includes('Request r1'));
  const after = (flag) => a[a.indexOf(flag) + 1];
  assert.equal(after('--output-format'), 'stream-json');
  assert.ok(a.includes('--verbose'), 'stream-json needs --verbose');
  assert.equal(after('--permission-mode'), 'acceptEdits');
  assert.equal(after('--permission-prompts'), 'none');
  assert.equal(after('--append-system-prompt-file'), '/x/system.md');
  for (const bad of ['--bare', '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', 'bypassPermissions']) assert.ok(!a.includes(bad), bad);
  const allowed = a.slice(a.indexOf('--allowedTools') + 1, a.indexOf('--disallowedTools'));
  assert.ok(allowed.includes('Read(./**)') && allowed.includes('Edit(./**)') && allowed.includes('Glob') && allowed.includes('Grep'));
  assert.ok(allowed.includes(`Bash(${cli} *)`));
  assert.ok(allowed.filter((t) => t.startsWith('Bash')).every((t) => /trailerkit/.test(t)), 'the shell only for trailerkit');
  assert.ok(!allowed.includes('Bash') && !allowed.includes('Edit') && !allowed.includes('Write'), 'no unscoped tools');
  const settings = JSON.parse(after('--settings'));
  assert.deepEqual(settings.permissions.allow, allowed);
  assert.ok(settings.permissions.deny.includes('Read(./**/.env)'));
  assert.deepEqual(c.unsetEnv.includes('CLAUDECODE'), true);
  // an older Claude Code without --permission-prompts
  assert.ok(!claude.command({ prompt: 'x', systemFile: 's', root: '/p', cli, features: {} }).args.includes('--permission-prompts'));
  assert.ok(trailerkitCommands(cli).includes('npx @txyyxb/trailerkit'));
});

test('claude: the run gets this install\'s trailerkit MCP server, and no other', () => {
  const claude = PROVIDERS.find((p) => p.id === 'claude');
  const a = claude.command({ prompt: 'x', systemFile: '/x/system.md', mcpFile: '/x/mcp.json', root: '/proj', cli: 'trailerkit', features: { permissionPrompts: true } }).args;
  assert.equal(a[a.indexOf('--mcp-config') + 1], '/x/mcp.json');
  assert.ok(a.includes('--strict-mcp-config'));
  // a variadic flag must not swallow the next one: the MCP config sits between two flags
  assert.ok(a[a.indexOf('--mcp-config') + 2].startsWith('--'));
  const allowed = a.slice(a.indexOf('--allowedTools') + 1, a.indexOf('--disallowedTools'));
  assert.ok(allowed.includes('mcp__trailerkit'), 'its tools are allowed');
  const m = mcpConfig().mcpServers.trailerkit;
  assert.equal(m.command, process.execPath);
  assert.deepEqual([resolve(m.args[0]), m.args[1]], [join(ROOT, 'bin', 'trailerkit.mjs'), 'mcp']);
  assert.deepEqual(Object.keys(mcpConfig().mcpServers), ['trailerkit']);
});

test('the prompt: timeline first (studio_state, studio_edit with the request, variants, studio_look), files only for the rest', () => {
  const p = buildPrompt({ id: 'r4', kind: 'change', text: 'make it punchier' }, { root: proj, pagePath: page, cli: 'npx @txyyxb/trailerkit' });
  assert.match(p, /1\. Read the timeline: studio_state \{ "dir": "trailerkit\/index\.html" \}/);
  assert.match(p, /PROPOSE with studio_edit \{[^}]*"request": "r4" \}/);
  assert.match(p, /2-3 "variants"/);
  assert.match(p, /studio_look \{ "dir": "trailerkit\/index\.html", "proposal"/);
  assert.match(p, /Only for what the edit can't do \(new visuals, animation, layout/);
  assert.match(p, /MCP tools aren't available[\s\S]*studio propose '<ops JSON>' --title "…" --request r4 --dir trailerkit\/index\.html/);
  assert.match(p, /name each proposal you made \(its id and title/);
});

test('the other CLIs: project-scoped, edits on, no blanket skip (cursor-agent says why it needs --force)', () => {
  const by = Object.fromEntries(PROVIDERS.map((p) => [p.id, p]));
  const ctx = { prompt: 'P', systemFile: 's', root: '/proj', cli: 'npx @txyyxb/trailerkit' };
  const codex = by.codex.command(ctx).args;
  assert.deepEqual(codex.slice(0, 2), ['exec', '--json']);
  assert.equal(codex[codex.indexOf('--sandbox') + 1], 'workspace-write');
  assert.equal(codex[codex.indexOf('-C') + 1], '/proj');
  assert.ok(!codex.includes('--dangerously-bypass-approvals-and-sandbox') && !codex.includes('danger-full-access'));
  const gem = by.gemini.command(ctx).args;
  assert.equal(gem[gem.indexOf('--approval-mode') + 1], 'auto_edit');
  assert.ok(!gem.includes('--yolo') && !gem.includes('yolo'));
  const oc = by.opencode.command(ctx);
  const perm = JSON.parse(oc.env.OPENCODE_CONFIG_CONTENT).permission;
  assert.equal(perm.bash['*'], 'deny');
  assert.equal(perm.bash['npx @txyyxb/trailerkit *'], 'allow');
  assert.ok(by['cursor-agent'].warning && by['cursor-agent'].command(ctx).args.includes('--force'));
});

test('codex, gemini and opencode get the trailerkit MCP server for the run; cursor-agent its headless flags when it has them', () => {
  const by = Object.fromEntries(PROVIDERS.map((p) => [p.id, p]));
  const want = mcpConfig().mcpServers.trailerkit;
  const runsDir = join(tmp, 'runs-mcp');
  const env = { GEMINI_CLI_SYSTEM_SETTINGS_PATH: join(tmp, 'no-such-system-settings.json') };
  const ctx = { prompt: 'P', systemFile: 's', root: '/proj', cli: 'npx @txyyxb/trailerkit', runsDir, env };
  // codex: -c overrides, TOML values (JSON strings and arrays are TOML), pre-approved tools
  const codex = by.codex.command(ctx).args, cv = (k) => { const i = codex.findIndex((x) => x.startsWith(`mcp_servers.trailerkit.${k}=`)); assert.equal(codex[i - 1], '-c', k); return JSON.parse(codex[i].split('=').slice(1).join('=')); };
  assert.equal(cv('command'), want.command);
  assert.deepEqual(cv('args'), want.args);
  assert.equal(cv('default_tools_approval_mode'), 'approve');
  assert.ok(codex.indexOf('-C') > codex.lastIndexOf('-c'), 'the overrides come before the prompt');
  // gemini: a settings file of its own, the server trusted, the folder trusted for the run
  const gem = by.gemini.command(ctx);
  assert.deepEqual(gem.args.slice(gem.args.indexOf('--allowed-mcp-server-names'), gem.args.indexOf('--allowed-mcp-server-names') + 2), ['--allowed-mcp-server-names', 'trailerkit']);
  assert.equal(gem.env.GEMINI_CLI_TRUST_WORKSPACE, 'true');
  const gs = JSON.parse(readFileSync(gem.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, 'utf8'));
  assert.deepEqual(gs.mcpServers.trailerkit, { command: want.command, args: want.args, trust: true, timeout: 120000 });
  // …on top of the machine's own system settings, which stay as they are
  const sys = join(tmp, 'gemini-system.json');
  writeFileSync(sys, JSON.stringify({ tools: { core: ['ReadFileTool'] }, mcpServers: { corp: { command: 'corp-mcp' } } }));
  const merged = JSON.parse(readFileSync(geminiSettings(runsDir, { GEMINI_CLI_SYSTEM_SETTINGS_PATH: sys }), 'utf8'));
  assert.deepEqual(merged.tools, { core: ['ReadFileTool'] });
  assert.deepEqual(Object.keys(merged.mcpServers), ['corp', 'trailerkit']);
  writeFileSync(sys, '{ not json');
  assert.equal(geminiSettings(runsDir, { GEMINI_CLI_SYSTEM_SETTINGS_PATH: sys }), null, 'unreadable: no MCP rather than losing them');
  assert.equal(by.gemini.command({ ...ctx, env: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: sys } }).env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, undefined);
  assert.equal(geminiSystemSettingsPath({}, 'linux'), '/etc/gemini-cli/settings.json');
  // opencode: in its inline config, next to the permissions
  const oc = JSON.parse(by.opencode.command(ctx).env.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(oc.mcp.trailerkit, { type: 'local', command: [want.command, ...want.args], enabled: true });
  // cursor-agent: --trust and --approve-mcps only when its --help lists them
  const cur = (features) => by['cursor-agent'].command({ ...ctx, features }).args;
  assert.ok(!cur({}).includes('--trust') && !cur({}).includes('--approve-mcps'));
  assert.ok(cur({ trust: true, approveMcps: true }).includes('--trust') && cur({ trust: true, approveMcps: true }).includes('--approve-mcps'));
  assert.equal(cur({ trust: true }).at(-1), 'P', 'the prompt stays last');
});

test('detection: { installed, version, signedIn } for each, cached', async () => {
  const d = createDetector([fakeProvider(FAKE), { ...fakeProvider(FAKE, { id: 'none' }), path: undefined, bin: 'trailerkit-no-such-agent-cli' }], { ttl: 60000 });
  const list = await d.list();
  assert.deepEqual(Object.keys(list[0]).filter((k) => ['installed', 'version', 'signedIn'].includes(k)).sort(), ['installed', 'signedIn', 'version']);
  assert.equal(list[0].installed, true);
  assert.equal(list[0].signedIn, true);
  assert.deepEqual([list[1].installed, list[1].version, list[1].signedIn], [false, null, null]);
  assert.equal(await d.list(), list, 'cached');
  assert.equal(which('trailerkit-no-such-agent-cli'), null);
});

test('stream parsing: tool calls in plain words, then the result as the summary', () => {
  const p = claudeParser();
  const ev = [
    { type: 'system', subtype: 'init', session_id: 's1', model: 'm' },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', name: 'Read', input: { file_path: 'C:\\p\\trailerkit\\video.html' } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: '/p/trailerkit/video.html' } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npx @txyyxb/trailerkit snap x --beat a' } }] } },
    { type: 'result', subtype: 'success', is_error: false, result: 'Tightened pricing.', permission_denials: [{}] },
  ].flatMap((o) => p.line(JSON.stringify(o)));
  assert.deepEqual(ev.map((e) => e.kind), ['status', 'text', 'tool', 'tool', 'tool', 'status']);
  assert.equal(ev[2].text, 'Reading trailerkit/video.html');
  assert.equal(ev[3].text, 'Editing trailerkit/video.html');
  assert.match(ev[4].text, /^Running `npx @txyyxb\/trailerkit snap/);
  assert.match(ev[5].text, /not allowed/);
  assert.deepEqual(p.end(0), { ok: true, summary: 'Tightened pricing.', error: null, reason: null, session: 's1' });
  const bad = claudeParser();
  bad.line(JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, result: '' }));
  assert.deepEqual([bad.end(1).ok, bad.end(1).reason], [false, 'error_max_turns']);
  assert.equal(claudeParser().end(0).ok, false, 'no result line: not done');

  const c = codexParser();
  const cev = [
    { type: 'thread.started', thread_id: 't1' },
    { type: 'item.started', item: { type: 'command_execution', command: 'npx @txyyxb/trailerkit beats x' } },
    { type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'trailerkit/video.html', kind: 'update' }] } },
    { type: 'item.completed', item: { type: 'agent_message', text: 'Done: pricing is shorter.' } },
    { type: 'turn.completed', usage: {} },
  ].flatMap((o) => c.line(JSON.stringify(o)));
  assert.deepEqual(cev.map((e) => e.text), ['Started', 'Running `npx @txyyxb/trailerkit beats x`', 'Editing trailerkit/video.html', 'Done: pricing is shorter.']);
  assert.deepEqual(c.end(0), { ok: true, summary: 'Done: pricing is shorter.', error: null, session: 't1' });

  const g = geminiParser();
  for (const o of [{ type: 'init', session_id: 'g' }, { type: 'message', role: 'assistant', content: 'Changed the ', delta: true }, { type: 'message', role: 'assistant', content: 'pricing scene.', delta: true }, { type: 'result', status: 'success' }]) g.line(JSON.stringify(o));
  assert.equal(g.end(0).summary, 'Changed the pricing scene.');
});

test('the prompt: the request, where it is, the one-scene workflow, and no studio_resolve', () => {
  const p = buildPrompt({ id: 'r7', kind: 'change', text: 'make "pricing" punchier', scene: 'pricing', at: 12.5, pageAt: 10.25, selection: { clip: 3 } }, { root: proj, pagePath: page, cli: 'npx @txyyxb/trailerkit' });
  assert.match(p, /Request r7 \(change\): "make \\"pricing\\" punchier"/);
  assert.match(p, /Scene: pricing/);
  assert.match(p, /12\.5 s in the edited video, 10\.25 s in the page/);
  assert.match(p, /Page: trailerkit\/index\.html/);
  assert.match(p, /snap trailerkit\/index\.html --beat <id> --out-dir trailerkit\/out/);
  assert.match(p, /Do not call studio_resolve/);
  assert.match(p, /one short paragraph/);
  const b = buildPrompt({ id: 'r8', kind: 'bake', text: 'Bake', edit: { version: 1, clips: [{ in: 0, out: 2 }] }, native: { duration: 9 } }, { root: proj, pagePath: page, cli: 'x' });
  assert.match(b, /"Bake" procedure/);
  assert.match(b, /"clips":\[\{"in":0,"out":2\}\]/);
  assert.match(systemPrompt('npx @txyyxb/trailerkit'), /# Working with trailerkit studio[\s\S]*npx @txyyxb\/trailerkit studio requests/);
  assert.equal(projectRoot(pageDir), proj);
  assert.equal(projectRoot(proj), proj);
});

test('spawnSpec: an npm .cmd shim runs as node + its script, without a shell', { skip: process.platform !== 'win32' && 'Windows only' }, () => {
  const d = join(tmp, 'bin');
  mkdirSync(join(d, 'node_modules', 'x', 'bin'), { recursive: true });
  writeFileSync(join(d, 'node_modules', 'x', 'bin', 'x.js'), '');
  writeFileSync(join(d, 'x.cmd'), '@ECHO off\r\nSET dp0=%~dp0\r\n"%_prog%"  "%dp0%\\node_modules\\x\\bin\\x.js" %*\r\n');
  const s = spawnSpec(join(d, 'x.cmd'), ['-p', 'a "b" & c']);
  assert.equal(s.file, process.execPath);
  assert.deepEqual(s.args, [join(d, 'node_modules', 'x', 'bin', 'x.js'), '-p', 'a "b" & c']);
  writeFileSync(join(d, 'y.cmd'), '@echo off\r\nsomething.exe %*\r\n');
  const y = spawnSpec(join(d, 'y.cmd'), ['a & b']);
  assert.equal(y.verbatim, true);
  assert.match(y.args.at(-1), /\^&/);
  assert.throws(() => spawnSpec(join(d, 'y.cmd'), ['two\nlines']), /line break/);
  assert.equal(spawnSpec('C:\\x\\claude.exe', ['-p']).file, 'C:\\x\\claude.exe');
});

test('settings: off by default; turning an agent on records consent', () => {
  assert.deepEqual(readSettings(join(tmp, 'nowhere')), { ...DEFAULT_SETTINGS, consented: [] });
  const on = mergeSettings(readSettings(join(tmp, 'nowhere')), { agent: 'claude', autoRun: true }, ['claude']);
  assert.deepEqual([on.agent, on.autoRun, on.consented], ['claude', true, ['claude']]);
  assert.equal(mergeSettings(on, { agent: 'manual' }, ['claude']).autoRun, false);
  assert.throws(() => mergeSettings(on, { agent: 'rm -rf' }, ['claude']), /agent must be/);
  assert.throws(() => mergeSettings(on, { autoRun: 'yes' }, ['claude']), /true or false/);
});

// ---------------------------------------------------------------- the studio's routes, with the fake agent

test('GET /api/agents and /api/settings: detected agents, and nothing runs until the user opts in', async () => {
  const a = await api('/api/agents');
  assert.equal(a.status, 200);
  assert.deepEqual(a.json.providers.map((p) => [p.id, p.installed, p.signedIn]), [['fake', true, true], ['gone', false, null]]);
  for (const p of a.json.providers) assert.deepEqual(Object.keys(p).sort(), ['experimental', 'id', 'installHint', 'installed', 'name', 'signInHint', 'signedIn', 'version', 'warning']);
  assert.deepEqual(a.json.settings, { agent: 'manual', autoRun: false, timeoutMin: 20, consented: [] });
  // consent first: an ask only queues the request, and run is refused
  if (existsSync(record)) rmSync(record);
  const r = await api('/api/ask', 'POST', { text: 'make the hook punchier' });
  assert.equal(r.status, 200);
  assert.equal(r.json.runner, undefined);
  await sleep(500);
  const q = await request(r.json.id);
  assert.equal(q.state, 'pending');
  assert.equal(q.runner, undefined);
  assert.ok(!existsSync(record), 'the agent did not start');
  assert.equal((await api(`/api/requests/${r.json.id}/run`, 'POST', { agent: 'fake' })).status, 403);
  assert.equal((await api('/api/settings', 'PUT', { agent: 'gone', autoRun: true })).status, 400, 'not installed');
  assert.equal((await api('/api/settings', 'PUT', { agent: 'nope' })).status, 400);
});

test('a run: ask → working with progress events → done, the summary as the note, a full log on disk', async () => {
  const s = await api('/api/settings', 'PUT', { agent: 'fake', autoRun: true });
  assert.equal(s.status, 200);
  assert.deepEqual([s.json.agent, s.json.autoRun, s.json.consented], ['fake', true, ['fake']]);
  assert.equal(JSON.parse(readFileSync(join(pageDir, '.trailerkit', 'studio', 'settings.json'), 'utf8')).agent, 'fake');
  const ev = listen();
  await sleep(150);
  const r = await api('/api/ask', 'POST', { text: 'make pricing punchier, edit it', scene: 'pricing', at: 4.2 });
  assert.equal(r.status, 200);
  assert.equal(r.json.runner.agent, 'fake');
  const done = await settled(r.json.id);
  ev.close();
  assert.equal(done.state, 'done');
  assert.match(done.note, /^Beat 4 `pricing`/);
  assert.equal(done.runner.exit, 0);
  assert.equal(done.runner.session, 'fake-session-1');
  assert.ok(done.runner.log.some((e) => e.kind === 'tool' && e.text === 'Editing trailerkit/video.html'));
  assert.ok(done.runner.log.length <= 200);
  const mine = ev.seen.filter((e) => e.event === 'request' && e.data.id === r.json.id);
  assert.ok(mine.some((e) => e.data.state === 'working' && e.data.event?.kind === 'tool'), 'progress streamed');
  assert.ok(mine.some((e) => e.data.state === 'done' && /pricing/.test(e.data.note)));
  const states = [...new Set(mine.map((e) => e.data.state))];
  assert.deepEqual(states, ['pending', 'working', 'done']);
  const logFile = join(pageDir, '.trailerkit', 'studio', 'runs', `${r.json.id}.log`);
  assert.match(readFileSync(logFile, 'utf8'), /"type":"result"/);
  // what the agent got: the project as its folder, the request on stdin, the guide as a file
  const rec = JSON.parse(readFileSync(record, 'utf8'));
  assert.equal(resolve(rec.cwd), resolve(proj));
  assert.match(rec.stdin, /Request r\d+ \(change\): "make pricing punchier, edit it"/);
  assert.match(rec.stdin, /Scene: pricing/);
  assert.match(readFileSync(rec.system, 'utf8'), /# Working with trailerkit studio/);
  assert.match(readFileSync(page, 'utf8'), /fake agent was here/, 'its edit landed');
  assert.ok(!alive(rec.pid));
});

test('a run on the timeline: the agent gets the MCP config, proposes for its request, and names the proposal', async () => {
  // what the studio learned about the page (the keynote example: one 32 s clip)
  writeFileSync(join(pageDir, '.trailerkit', 'studio', 'native.json'), JSON.stringify({ duration: 32, scenes: [], page: 'index.html' }));
  const r = await api('/api/ask', 'POST', { text: 'propose a faster open' });
  assert.equal(r.status, 200);
  const done = await settled(r.json.id);
  assert.equal(done.state, 'done', done.note);
  const pid = /Proposed (p\d+) "Faster open"/.exec(done.note)?.[1];
  assert.ok(pid, done.note);
  assert.match(done.note, /32\.0 s → 16\.0 s/);
  assert.deepEqual(done.proposals, [pid], 'the request lists it');
  const prop = (await api('/api/proposals')).json.find((p) => p.id === pid);
  assert.deepEqual([prop.request, prop.state, prop.author], [r.json.id, 'open', 'Test agent']);
  assert.ok(done.runner.log.some((e) => e.kind === 'tool' && e.text === 'trailerkit studio edit'), JSON.stringify(done.runner.log.map((e) => e.text)));
  const rec = JSON.parse(readFileSync(record, 'utf8'));
  assert.deepEqual(JSON.parse(readFileSync(rec.mcp, 'utf8')), mcpConfig(), 'the MCP config it was given');
  assert.match(rec.stdin, new RegExp(`studio_edit \\{[^}]*"request": "${r.json.id}"`));
});

test('a failed run keeps the error tail, and Retry runs it again', async () => {
  const r = await api('/api/ask', 'POST', { text: 'this one will fail' });
  const f = await settled(r.json.id);
  assert.equal(f.state, 'failed');
  assert.match(f.note, /page would not load|boom|error_during_execution|stopped/);
  assert.equal(f.runner.exit, 1);
  const again = await api(`/api/requests/${r.json.id}/run`, 'POST', {});
  assert.equal(again.status, 200);
  const f2 = await settled(r.json.id);
  assert.equal(f2.state, 'failed');
  assert.notEqual(f2.runner.started, f.runner.started, 'a new run');
});

test('one run at a time: the next waits; cancel kills the process tree and the queue moves on', async () => {
  const a = await api('/api/ask', 'POST', { text: 'slow one' });
  const b = await api('/api/ask', 'POST', { text: 'slow two' });
  const wa = await until(async () => { const x = await request(a.json.id); return x.state === 'working' && x.runner?.pid ? x : null; }, 10000, 'the first run');
  const qb = await request(b.json.id);
  assert.equal(qb.state, 'pending');
  assert.equal(qb.runner.queued, true);
  assert.equal((await api(`/api/requests/${a.json.id}/run`, 'POST', {})).status, 409, 'already running');
  await until(() => existsSync(record) && JSON.parse(readFileSync(record, 'utf8')).stdin.includes('slow one'), 5000, 'the fake to start');
  const pid = JSON.parse(readFileSync(record, 'utf8')).pid;
  assert.ok(alive(pid));
  assert.equal((await api(`/api/requests/${a.json.id}/cancel`, 'POST', {})).status, 200);
  const ca = await settled(a.json.id);
  assert.equal(ca.state, 'failed');
  assert.equal(ca.note, 'Stopped.');
  assert.equal(ca.runner.cancelled, true);
  await until(() => !alive(pid), 5000, 'the agent process to exit');
  assert.ok(wa.runner.pid);
  await until(async () => (await request(b.json.id)).state === 'working', 10000, 'the second run to start');
  assert.equal((await api(`/api/requests/${b.json.id}/cancel`, 'POST', {})).status, 200);
  assert.equal((await settled(b.json.id)).note, 'Stopped.');
  assert.equal((await api(`/api/requests/${b.json.id}/cancel`, 'POST', {})).status, 409, 'nothing to stop');
  assert.equal((await api('/api/requests/r999/run', 'POST', {})).status, 404);
});

test('a time limit, and closing the studio stops a run', async () => {
  const dir2 = join(tmp, 'proj2', 'trailerkit');
  cpSync(join(ROOT, 'examples', 'styles', 'keynote'), dir2, { recursive: true });
  const s2 = await startStudio({ page: join(dir2, 'index.html'), port: 0, env, agent: 'fake', agents: { providers: [fakeProvider(FAKE)], timeoutMs: 700 } });
  const call = (p, m, b) => { const old = base; base = s2.url; const r = api(p, m, b); base = old; return r; };
  try {
    assert.deepEqual((await call('/api/settings')).json.autoRun, true, '--agent turns it on');
    const t = await call('/api/ask', 'POST', { text: 'slow, time out' });
    const t2 = await until(async () => { const x = (await call('/api/requests')).json.find((r) => r.id === t.json.id); return x.runner?.finished ? x : null; }, 10000, 'the time limit');
    assert.equal(t2.state, 'failed');
    assert.equal(t2.runner.timedOut, true);
    assert.match(t2.note, /time limit/);
  } finally { /* below */ }
  await s2.close();
  // a run in progress when the studio closes (a studio with no time limit to speak of, so the close is what stops it)
  const s3 = await startStudio({ page: join(dir2, 'index.html'), port: 0, env, agent: 'fake', agents: { providers: [fakeProvider(FAKE)], timeoutMs: 120000 } });
  const call3 = (p, m, b) => { const old = base; base = s3.url; const r = api(p, m, b); base = old; return r; };
  const c = await call3('/api/ask', 'POST', { text: 'slow, closed' });
  void c;
  await sleep(50);
  const s3list = () => JSON.parse(readFileSync(join(dir2, '.trailerkit', 'studio', 'requests.json'), 'utf8'));
  await until(() => s3list().find((r) => r.text === 'slow, closed')?.state === 'working', 10000, 'the run to start');
  const pid = s3list().find((r) => r.text === 'slow, closed').runner.pid;
  await s3.close();
  const after = s3list().find((r) => r.text === 'slow, closed');
  assert.equal(after.state, 'failed');
  assert.match(after.note, /studio closed/);
  await until(() => !alive(pid), 5000, 'the agent process to exit');
});
