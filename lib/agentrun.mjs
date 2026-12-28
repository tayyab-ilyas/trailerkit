// The studio's agent runner: it runs the user's own coding-agent CLI on a studio request, with
// whatever sign-in that CLI already has (Claude Code signed in with a Claude plan, Codex with
// ChatGPT, …). trailerkit never asks for, reads, stores or passes an API key, and never reads a
// credential file: it starts the CLI the way the user would, in the project, and reads its output.
//
// A provider is { id, name, bin, experimental, detect, command, parser }:
//   detect()            → { installed, version, signedIn: true|false|null, path }
//   command(ctx)        → { args, stdin?, env?, unsetEnv? } (run as `<path> ...args` in the project);
//                         ctx: { prompt, systemFile, mcpFile, root, cli, features }
//   parser()            → { line(text) → [{ kind: 'text'|'tool'|'status', text }], end(code) → { ok, summary, error? } }
// The runner (createRunner) runs one request at a time and queues the rest, streams progress as
// `request` events, keeps a full log in .trailerkit/studio/runs/<id>.log, and kills the process
// tree on stop, on timeout and when the studio closes. See docs/studio.md and studio/CONTRACT.md §4.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cliCommand, skillDocs } from './init.mjs';

export const AGENT_LOG_MAX = 200;
export const DETECT_TTL = 60_000;
export const DEFAULT_SETTINGS = Object.freeze({ agent: 'manual', autoRun: false, timeoutMin: 20, consented: [] });
const isWin = process.platform === 'win32';
const PKG_NAME = '@txyyxb/trailerkit';
// this install's CLI: the MCP server a run gets is the same trailerkit as the studio's
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'trailerkit.mjs');

/** The MCP config a studio run gets: this install's `trailerkit mcp`, run with this Node. */
export const mcpConfig = () => ({ mcpServers: { trailerkit: { command: process.execPath, args: [BIN, 'mcp'] } } });

/** Gemini CLI's system settings as they are on this machine (its default path, or the env var's). */
export function geminiSystemSettingsPath(env = process.env, os = process.platform) {
  if (env.GEMINI_CLI_SYSTEM_SETTINGS_PATH) return env.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
  return os === 'darwin' ? '/Library/Application Support/GeminiCli/settings.json' : os === 'win32' ? 'C:\\ProgramData\\gemini-cli\\settings.json' : '/etc/gemini-cli/settings.json';
}
/**
 * The settings file a Gemini run gets: the machine's system settings (when there are any) with the
 * trailerkit MCP server added, trusted. → its path, or null when the system settings can't be read
 * (then the run has no MCP server rather than losing the admin's settings).
 */
export function geminiSettings(runsDir, env = process.env) {
  if (!runsDir) return null;
  const sys = geminiSystemSettingsPath(env);
  let base = {};
  if (existsSync(sys)) { try { base = JSON.parse(readFileSync(sys, 'utf8')); } catch { return null; } }
  const { command, args } = mcpConfig().mcpServers.trailerkit;
  const out = { ...base, mcpServers: { ...(base.mcpServers ?? {}), trailerkit: { command, args, trust: true, timeout: 120000 } } };
  mkdirSync(runsDir, { recursive: true });
  const file = join(runsDir, 'gemini-settings.json');
  writeFileSync(file, JSON.stringify(out, null, 2) + '\n');
  return file;
}

// ---------------------------------------------------------------- finding and starting a CLI

const envGet = (env, k) => env[Object.keys(env).find((x) => x.toUpperCase() === k) ?? k];
const isFile = (f) => { try { return statSync(f).isFile(); } catch { return false; } };

/** The full path of `name` on PATH (with PATHEXT on Windows), or null. */
export function which(name, env = process.env) {
  if (/[\\/]/.test(name)) return isFile(name) ? resolve(name) : null;
  const dirs = String(envGet(env, 'PATH') ?? '').split(isWin ? ';' : ':').map((d) => d.replace(/^"|"$/g, '')).filter(Boolean);
  // on Windows only executables count: npm also puts an extensionless sh script next to the .cmd
  const exts = isWin ? String(envGet(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const d of dirs) for (const e of exts) { const f = join(d, name + e.toLowerCase()); if (isFile(f)) return f; }
  return null;
}

// cmd.exe quoting, as cross-spawn does it: the last resort for a .cmd that isn't an npm shim
const META = /([()\][%!^"`<>&|;, *?])/g;
function cmdArg(a, twice) {
  a = String(a);
  if (/[\r\n\0]/.test(a)) throw new Error('an argument for a .cmd launcher cannot hold a line break');
  a = a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1');
  a = `"${a}"`.replace(META, '^$1');
  return twice ? a.replace(META, '^$1') : a;
}

/**
 * How to start `file ...args` without a shell. A Windows .exe runs as it is; an npm/pnpm .cmd shim
 * runs as `node <its script> ...args` (Node can't spawn a .cmd without a shell, and cmd.exe would
 * re-read the arguments); any other .cmd/.bat goes through cmd.exe with every argument escaped.
 */
export function spawnSpec(file, args) {
  if (!isWin || !/\.(cmd|bat)$/i.test(file)) return { file, args, verbatim: false };
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { /* unreadable: cmd.exe below */ }
  const m = /"%~?dp0%?\\?([^"%]+?\.(?:c?js|mjs))"/i.exec(text);
  if (m) {
    const script = resolve(dirname(file), m[1]);
    if (isFile(script)) return { file: process.execPath, args: [script, ...args], verbatim: false };
  }
  const line = [cmdArg(file, false), ...args.map((a) => cmdArg(a, true))].join(' ');
  return { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}

/** Runs a short command (version, sign-in status) → { code, out, err }; never throws. */
export function runQuick(file, args, { cwd, env = process.env, timeout = 8000 } = {}) {
  return new Promise((ok) => {
    let sp;
    try { sp = spawnSpec(file, args); } catch (e) { return ok({ code: -1, out: '', err: e.message }); }
    let out = '', err = '', done = false;
    const finish = (code) => { if (done) return; done = true; clearTimeout(t); ok({ code, out, err }); };
    let child;
    try { child = spawn(sp.file, sp.args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: sp.verbatim }); }
    catch (e) { return finish(-1); }
    const t = setTimeout(() => { killTree(child.pid); finish(-1); }, timeout);
    child.stdout.setEncoding('utf8'); child.stdout.on('data', (d) => { if (out.length < 65536) out += d; });
    child.stderr.setEncoding('utf8'); child.stderr.on('data', (d) => { if (err.length < 65536) err += d; });
    child.on('error', () => finish(-1));
    child.on('close', (code) => finish(code ?? -1));
  });
}

/** Kills a process and everything it started. */
export function killTree(pid) {
  if (!pid) return;
  try {
    if (isWin) spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
    else process.kill(-pid, 'SIGTERM');
  } catch {
    try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  }
}

const limitText = (ms) => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${(ms / 1000).toFixed(1)} s`);
const versionOf = (s) => /(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)/.exec(String(s))?.[1] ?? null;
const clip = (s, n = 160) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const short = (p) => { const s = String(p ?? '').replace(/\\/g, '/'); const parts = s.split('/').filter(Boolean); return parts.length > 2 ? parts.slice(-2).join('/') : s; };
const parseJson = (l) => { try { const v = JSON.parse(l); return v && typeof v === 'object' ? v : null; } catch { return null; } };

// ---------------------------------------------------------------- stream parsers

/** A tool call in plain words: "Reading video.html", "Running `… snap …`". */
export function describeTool(name, input = {}) {
  const n = String(name ?? '').replace(/^mcp__trailerkit__/, 'trailerkit ');
  const f = input.file_path ?? input.path ?? input.filePath ?? input.notebook_path ?? input.file;
  switch (n.toLowerCase()) {
    case 'read': case 'read_file': case 'readfile': case 'view': return `Reading ${short(f)}`;
    case 'edit': case 'multiedit': case 'replace': case 'edit_file': case 'str_replace': return `Editing ${short(f)}`;
    case 'write': case 'write_file': case 'writefile': case 'create': return `Writing ${short(f)}`;
    case 'glob': case 'list_directory': case 'ls': return `Looking for ${clip(input.pattern ?? input.path ?? f ?? 'files', 60)}`;
    case 'grep': case 'search_file_content': case 'search': return `Searching for ${clip(input.pattern ?? input.query ?? '', 60)}`;
    case 'bash': case 'shell': case 'run_shell_command': case 'command': return `Running \`${clip(input.command ?? input.cmd ?? '', 120)}\``;
    case 'todowrite': return 'Planning the steps';
    case 'task': case 'agent': return `Delegating: ${clip(input.description ?? '', 80)}`;
    case 'webfetch': case 'web_fetch': return `Fetching ${clip(input.url ?? '', 80)}`;
    case 'websearch': case 'google_web_search': return `Searching the web for ${clip(input.query ?? '', 60)}`;
    default: return f ? `${n} ${short(f)}` : n.startsWith('trailerkit ') ? n.replace(/_/g, ' ') : `Using ${n}`;
  }
}

/** Claude Code's `--output-format stream-json --verbose` (Cursor's agent prints much the same). */
export function claudeParser() {
  let result = null, lastText = '', session = null;
  return {
    get session() { return session; },
    line(l) {
      const o = parseJson(l);
      if (!o) return l.trim() ? [{ kind: 'status', text: clip(l, 200) }] : [];
      const ev = [];
      if (o.type === 'system' && o.subtype === 'init') {
        session = o.session_id ?? session;
        ev.push({ kind: 'status', text: `Started${o.model ? ` (${o.model})` : ''}` });
      } else if (o.type === 'assistant' && Array.isArray(o.message?.content)) {
        for (const c of o.message.content) {
          if (c.type === 'text' && c.text?.trim()) { lastText = c.text.trim(); ev.push({ kind: 'text', text: clip(c.text, 240) }); }
          else if (c.type === 'tool_use') ev.push({ kind: 'tool', text: describeTool(c.name, c.input) });
        }
      } else if (o.type === 'user' && Array.isArray(o.message?.content)) {
        for (const c of o.message.content) if (c.type === 'tool_result' && c.is_error) {
          const t = typeof c.content === 'string' ? c.content : Array.isArray(c.content) ? c.content.map((x) => x.text ?? '').join(' ') : '';
          ev.push({ kind: 'status', text: `A step failed: ${clip(t, 160)}` });
        }
      } else if (o.type === 'tool_call' && o.subtype === 'started' && o.tool_call) {
        // cursor-agent: { tool_call: { readToolCall: { args } } }
        const [k, v] = Object.entries(o.tool_call)[0] ?? [];
        if (k) ev.push({ kind: 'tool', text: describeTool(k.replace(/ToolCall$/, ''), v?.args ?? {}) });
      } else if (o.type === 'result') {
        result = o;
        const denied = Array.isArray(o.permission_denials) ? o.permission_denials.length : 0;
        if (denied) ev.push({ kind: 'status', text: `${denied} step${denied === 1 ? ' was' : 's were'} not allowed (outside this project or not a trailerkit command)` });
      }
      return ev;
    },
    end(code) {
      if (result) {
        const ok = !result.is_error && (result.subtype == null || result.subtype === 'success') && code === 0;
        const summary = String(result.result ?? lastText ?? '').trim();
        return { ok, summary: summary || lastText, error: ok ? null : summary || null, reason: ok ? null : result.subtype ?? 'error', session };
      }
      return { ok: false, summary: lastText, error: code === 0 ? 'the agent ended without a result' : null, session };
    },
  };
}

/** Codex: `codex exec --json` (thread.started, item.started/completed, turn.completed/failed, error). */
export function codexParser() {
  let lastText = '', failed = null, completed = false, session = null;
  return {
    get session() { return session; },
    line(l) {
      const o = parseJson(l);
      if (!o) return l.trim() ? [{ kind: 'status', text: clip(l, 200) }] : [];
      const it = o.item ?? {};
      if (o.type === 'thread.started') { session = o.thread_id ?? null; return [{ kind: 'status', text: 'Started' }]; }
      if (o.type === 'item.started' && it.type === 'command_execution') return [{ kind: 'tool', text: describeTool('bash', { command: it.command }) }];
      if (o.type === 'item.completed') {
        if (it.type === 'agent_message' && it.text?.trim()) { lastText = it.text.trim(); return [{ kind: 'text', text: clip(it.text, 240) }]; }
        if (it.type === 'file_change') return (it.changes ?? []).map((c) => ({ kind: 'tool', text: `${c.kind === 'add' ? 'Writing' : c.kind === 'delete' ? 'Deleting' : 'Editing'} ${short(c.path)}` }));
        if (it.type === 'mcp_tool_call') return [{ kind: 'tool', text: describeTool(`${it.server ?? ''}${it.tool ? ' ' + it.tool : ''}`.trim()) }];
        if (it.type === 'error') return [{ kind: 'status', text: clip(it.message, 200) }];
      }
      if (o.type === 'turn.completed') completed = true;
      if (o.type === 'turn.failed') { failed = o.error?.message ?? 'the turn failed'; return [{ kind: 'status', text: clip(failed, 200) }]; }
      if (o.type === 'error') { failed = o.message ?? 'error'; return [{ kind: 'status', text: clip(failed, 200) }]; }
      return [];
    },
    end(code) { const ok = code === 0 && !failed && (completed || !!lastText); return { ok, summary: lastText, error: ok ? null : failed, session }; },
  };
}

/** Gemini CLI: `--output-format stream-json` (init, message, tool_use, tool_result, error, result). */
export function geminiParser() {
  let text = '', result = null, session = null, err = null;
  return {
    get session() { return session; },
    line(l) {
      const o = parseJson(l);
      if (!o) return l.trim() ? [{ kind: 'status', text: clip(l, 200) }] : [];
      if (o.type === 'init') { session = o.session_id ?? null; return [{ kind: 'status', text: `Started${o.model ? ` (${o.model})` : ''}` }]; }
      if (o.type === 'message' && o.role === 'assistant') {
        const c = String(o.content ?? '');
        if (o.delta) { text += c; return []; }
        text = c; return c.trim() ? [{ kind: 'text', text: clip(c, 240) }] : [];
      }
      const flush = text.trim() ? [{ kind: 'text', text: clip(text.split(/\n\s*\n/).pop(), 240) }] : [];
      if (o.type === 'tool_use') return [...flush, { kind: 'tool', text: describeTool(o.tool_name, o.parameters ?? {}) }];
      if (o.type === 'tool_result' && o.status === 'error') return [{ kind: 'status', text: `A step failed: ${clip(o.error?.message ?? o.output, 160)}` }];
      if (o.type === 'error') { err = o.message ?? 'error'; return [{ kind: 'status', text: clip(err, 200) }]; }
      if (o.type === 'result') { result = o; if (o.status !== 'success') err = o.error?.message ?? err ?? 'the agent stopped'; return flush; }
      return [];
    },
    end(code) {
      // the summary is the last paragraph of what it said
      const summary = text.trim().split(/\n\s*\n/).slice(-1)[0] ?? '';
      const ok = code === 0 && (!result || result.status === 'success') && !(result == null && !summary);
      return { ok, summary, error: ok ? null : err, session };
    },
  };
}

/** opencode: `opencode run --format json` (text, tool_use, step_start/step_finish, error). */
export function opencodeParser() {
  let lastText = '', err = null, session = null;
  return {
    get session() { return session; },
    line(l) {
      const o = parseJson(l);
      if (!o) return l.trim() ? [{ kind: 'status', text: clip(l, 200) }] : [];
      session = o.sessionID ?? o.part?.sessionID ?? session;
      const p = o.part ?? {};
      if (o.type === 'text' && (p.text ?? o.text)?.trim()) { lastText = String(p.text ?? o.text).trim(); return [{ kind: 'text', text: clip(lastText, 240) }]; }
      if (o.type === 'tool_use' || p.type === 'tool') {
        const st = p.state ?? {};
        if (st.status && st.status !== 'running' && st.status !== 'pending' && st.status !== 'completed') return [];
        if (st.status === 'completed' && o.type !== 'tool_use') return [];
        return [{ kind: 'tool', text: st.title ? clip(st.title, 160) : describeTool(p.tool ?? o.tool, st.input ?? {}) }];
      }
      if (o.type === 'error') { err = o.error?.data?.message ?? o.error?.message ?? o.message ?? 'error'; return [{ kind: 'status', text: clip(err, 200) }]; }
      return [];
    },
    end(code) { const ok = code === 0 && !err; return { ok, summary: lastText, error: ok ? null : err, session }; },
  };
}

// ---------------------------------------------------------------- the providers

/** The rules that let an agent run trailerkit itself, and nothing else on the shell. */
export function trailerkitCommands(cli = cliCommand()) {
  return [...new Set([cli, `npx ${PKG_NAME}`, `npx -y ${PKG_NAME}`, 'trailerkit'])];
}

const statusFrom = (r, yes, no) => {
  const t = `${r.out}\n${r.err}`;
  if (no.test(t)) return false; // first: "not signed in" holds "signed in"
  if (yes.test(t)) return true;
  return null;
};

/** Claude Code's rules for a studio run: read and edit the project, run trailerkit, nothing else. */
export const claudeAllowedTools = (cli = cliCommand()) => ['Read(./**)', 'Edit(./**)', 'Glob', 'Grep', 'TodoWrite', 'mcp__trailerkit', ...trailerkitCommands(cli).flatMap((c) => [`Bash(${c} *)`, `PowerShell(${c} *)`])];
// no secrets from the project, no web, no publishing (none of it is allowed anyway: belt and braces)
export const CLAUDE_DENY = ['Read(./**/.env)', 'Read(./**/.env.*)', 'WebFetch', 'WebSearch', 'Bash(git push *)', 'Bash(npm publish *)'];

export const PROVIDERS = [
  {
    id: 'claude', name: 'Claude Code', bin: 'claude', experimental: false,
    signInHint: 'run `claude` once in a terminal to sign in', installHint: 'https://code.claude.com',
    async detect(path, { env }) {
      const v = await runQuick(path, ['--version'], { env });
      // `claude auth status` prints JSON; only `loggedIn` is read (never the account details)
      const a = await runQuick(path, ['auth', 'status', '--json'], { env });
      const j = parseJson(a.out.trim());
      const signedIn = typeof j?.loggedIn === 'boolean' ? j.loggedIn : a.code === 0 ? null : a.code === 1 ? false : null;
      const help = await runQuick(path, ['--help'], { env });
      return { version: versionOf(v.out), signedIn, features: { permissionPrompts: help.out.includes('--permission-prompts') } };
    },
    command({ prompt, systemFile, mcpFile, cli, features = {} }) {
      const tools = claudeAllowedTools(cli);
      return {
        // the prompt goes on stdin: no quoting, no length limit. acceptEdits approves edits inside
        // the project; the rules approve reading it and running trailerkit; anything else would
        // ask, and --permission-prompts none turns every such ask into a no. The run gets this
        // install's trailerkit MCP server (studio_state, studio_edit, studio_look, …) and no other.
        args: ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits',
          ...(features.permissionPrompts ? ['--permission-prompts', 'none'] : []),
          '--allowedTools', ...tools, '--disallowedTools', ...CLAUDE_DENY,
          '--settings', JSON.stringify({ permissions: { allow: tools, deny: CLAUDE_DENY } }),
          ...(mcpFile ? ['--mcp-config', mcpFile, '--strict-mcp-config'] : []),
          '--append-system-prompt-file', systemFile],
        stdin: prompt,
        // started from inside a Claude Code session, the child must not think it is nested in it
        unsetEnv: ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT'],
        systemInPrompt: false,
      };
    },
    parser: claudeParser,
  },
  {
    id: 'codex', name: 'Codex', bin: 'codex', experimental: true,
    signInHint: 'run `codex login` once to sign in', installHint: 'npm i -g @openai/codex',
    async detect(path, { env }) {
      const v = await runQuick(path, ['--version'], { env });
      const a = await runQuick(path, ['login', 'status'], { env });
      // `codex login status` exits 0 when signed in
      const no = /not logged in|not signed in|no credentials/i.test(`${a.out}\n${a.err}`);
      return { version: versionOf(v.out), signedIn: no ? false : a.code === 0 ? true : null };
    },
    command({ prompt, root }) {
      // workspace-write: edits inside the project only; exec never stops to ask. The trailerkit MCP
      // server for this run only, through -c overrides (TOML values: JSON strings and arrays are
      // valid TOML), its tools pre-approved, since exec turns down any approval it would ask for.
      const { command, args } = mcpConfig().mcpServers.trailerkit;
      const mcp = ['-c', `mcp_servers.trailerkit.command=${JSON.stringify(command)}`, '-c', `mcp_servers.trailerkit.args=${JSON.stringify(args)}`, '-c', 'mcp_servers.trailerkit.default_tools_approval_mode="approve"'];
      return { args: ['exec', '--json', '--sandbox', 'workspace-write', '--skip-git-repo-check', ...mcp, '-C', root, '-'], stdin: prompt, systemInPrompt: true };
    },
    parser: codexParser,
  },
  {
    id: 'gemini', name: 'Gemini CLI', bin: 'gemini', experimental: true,
    signInHint: 'run `gemini` once to sign in', installHint: 'npm i -g @google/gemini-cli',
    async detect(path, { env }) {
      const v = await runQuick(path, ['--version'], { env });
      return { version: versionOf(v.out), signedIn: null }; // the CLI has no sign-in status command
    },
    command({ prompt, runsDir, env = process.env }) {
      // auto_edit: file edits are approved, shell commands are not (so it can't run snap itself). The
      // trailerkit MCP server comes in a settings file for this run (GEMINI_CLI_SYSTEM_SETTINGS_PATH),
      // trusted so its tools don't ask; it is the machine's own system settings, when there are
      // any, plus that server, so an admin's rules still apply. The folder is trusted for this run:
      // headless, an untrusted folder exits at once and connects no MCP server.
      const file = geminiSettings(runsDir, env);
      return {
        args: ['--output-format', 'stream-json', '--approval-mode', 'auto_edit', '--allowed-mcp-server-names', 'trailerkit', '-p', 'Work the trailerkit studio request above.'],
        stdin: prompt, systemInPrompt: true,
        env: { ...(file ? { GEMINI_CLI_SYSTEM_SETTINGS_PATH: file } : {}), GEMINI_CLI_TRUST_WORKSPACE: 'true' },
      };
    },
    parser: geminiParser,
  },
  {
    id: 'opencode', name: 'opencode', bin: 'opencode', experimental: true,
    signInHint: 'run `opencode auth login` once to sign in', installHint: 'npm i -g opencode-ai',
    async detect(path, { env }) {
      const v = await runQuick(path, ['--version'], { env });
      return { version: versionOf(v.out), signedIn: null };
    },
    command({ prompt, cli }) {
      const bash = { '*': 'deny' };
      for (const c of trailerkitCommands(cli)) bash[`${c} *`] = 'allow';
      // its permissions, for this run only: edits yes, the shell only for trailerkit, no web
      // and the trailerkit MCP server (the V1 shape, which V2 still reads and migrates)
      const { command, args } = mcpConfig().mcpServers.trailerkit;
      const config = { permission: { edit: 'allow', bash, webfetch: 'deny', external_directory: 'deny' }, mcp: { trailerkit: { type: 'local', command: [command, ...args], enabled: true } } };
      return { args: ['run', '--format', 'json', prompt], env: { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) }, systemInPrompt: true, promptInArgs: true };
    },
    parser: opencodeParser,
  },
  {
    id: 'cursor-agent', name: 'Cursor Agent', bin: 'cursor-agent', experimental: true,
    signInHint: 'run `cursor-agent login` once to sign in', installHint: 'https://cursor.com/cli',
    warning: 'Cursor\'s CLI has no edits-only mode: with --force it can also run commands in this project without asking.',
    async detect(path, { env }) {
      const v = await runQuick(path, ['--version'], { env });
      const a = await runQuick(path, ['status'], { env });
      const help = await runQuick(path, ['--help'], { env });
      return { version: versionOf(v.out), signedIn: statusFrom(a, /logged in as|signed in/i, /not logged in|not signed in|login required/i), features: { trust: /--trust\b/.test(help.out), approveMcps: /--approve-mcps\b/.test(help.out) } };
    },
    command({ prompt, features = {} }) {
      // print mode only proposes edits unless --force (which also lets it run commands, so it works
      // the request through `trailerkit studio …` in the shell: Cursor reads MCP servers only from
      // .cursor/mcp.json, and the studio writes nothing into your project to add one). Headless, an
      // untrusted folder needs --trust; an MCP server you configured needs --approve-mcps.
      return { args: ['-p', '--output-format', 'stream-json', '--force', ...(features.trust ? ['--trust'] : []), ...(features.approveMcps ? ['--approve-mcps'] : []), prompt], systemInPrompt: true, promptInArgs: true };
    },
    parser: claudeParser,
  },
];

/** A provider that runs a node script printing Claude-style stream-json: for tests and screenshots. */
export function fakeProvider(script, { id = 'fake', name = 'Test agent', signedIn = true } = {}) {
  return {
    id, name, bin: process.execPath, experimental: false, fake: true, signInHint: '', installHint: '',
    path: process.execPath,
    async detect() { return { version: 'test', signedIn }; },
    command({ prompt, systemFile, mcpFile, root }) { return { args: [script], stdin: prompt, env: { TRAILERKIT_AGENT_SYSTEM: systemFile, TRAILERKIT_AGENT_ROOT: root, ...(mcpFile ? { TRAILERKIT_AGENT_MCP: mcpFile } : {}) }, systemInPrompt: false }; },
    parser: claudeParser,
  };
}

/** The providers for a studio: the built-in ones, plus TRAILERKIT_AGENT_FAKE=<script> as "fake". */
export function defaultProviders(env = process.env) {
  const list = [...PROVIDERS];
  if (env.TRAILERKIT_AGENT_FAKE) list.unshift(fakeProvider(resolve(env.TRAILERKIT_AGENT_FAKE), { name: env.TRAILERKIT_AGENT_FAKE_NAME || 'Test agent' }));
  return list;
}

/** Detects every provider, cached for DETECT_TTL. → { list(force) → Promise<[...]>, get(id) } */
export function createDetector(providers, { env = process.env, ttl = DETECT_TTL } = {}) {
  let cache = null, at = 0, inflight = null;
  async function one(p) {
    const path = p.path ?? which(p.bin, env);
    const base = { id: p.id, name: p.name, experimental: !!p.experimental, signInHint: p.signInHint ?? '', installHint: p.installHint ?? '', warning: p.warning ?? null };
    if (!path) return { ...base, installed: false, version: null, signedIn: null, path: null };
    try {
      const d = await p.detect(path, { env });
      return { ...base, installed: true, version: d.version ?? null, signedIn: d.signedIn ?? null, features: d.features ?? {}, path };
    } catch (e) { return { ...base, installed: true, version: null, signedIn: null, path, error: e.message }; }
  }
  return {
    async list(force = false) {
      if (!force && cache && Date.now() - at < ttl) return cache;
      inflight ??= Promise.all(providers.map(one)).then((r) => { cache = r; at = Date.now(); return r; }).finally(() => { inflight = null; });
      return inflight;
    },
    async get(id, force) { return (await this.list(force)).find((p) => p.id === id) ?? null; },
  };
}
export const publicProvider = ({ id, name, installed, signedIn, version, experimental, signInHint, installHint, warning }) => ({ id, name, installed, signedIn, version, experimental, signInHint, installHint, warning });

// ---------------------------------------------------------------- settings

export const settingsFile = (stateDir) => join(stateDir, 'settings.json');
export function readSettings(stateDir) {
  let s = {};
  try { s = JSON.parse(readFileSync(settingsFile(stateDir), 'utf8')) ?? {}; } catch { /* none yet */ }
  return normalizeSettings(s);
}
function normalizeSettings(s) {
  const out = { ...DEFAULT_SETTINGS, consented: [] };
  if (typeof s.agent === 'string' && /^[\w-]{1,40}$/.test(s.agent)) out.agent = s.agent;
  if (typeof s.autoRun === 'boolean') out.autoRun = s.autoRun;
  if (Number.isFinite(+s.timeoutMin) && +s.timeoutMin >= 1 && +s.timeoutMin <= 240) out.timeoutMin = +s.timeoutMin;
  if (Array.isArray(s.consented)) out.consented = [...new Set(s.consented.filter((x) => typeof x === 'string' && /^[\w-]{1,40}$/.test(x)))];
  if (out.agent === 'manual') out.autoRun = false;
  return out;
}
/** Validates a PUT /api/settings body against the current settings and the provider ids → the new settings. */
export function mergeSettings(cur, body, ids) {
  const next = { ...cur, consented: [...cur.consented] };
  if (body.agent != null) {
    if (typeof body.agent !== 'string' || (body.agent !== 'manual' && !ids.includes(body.agent))) throw Object.assign(new Error(`agent must be "manual" or one of ${ids.join(', ')}`), { status: 400 });
    next.agent = body.agent;
  }
  if (body.autoRun != null) {
    if (typeof body.autoRun !== 'boolean') throw Object.assign(new Error('autoRun must be true or false'), { status: 400 });
    next.autoRun = body.autoRun;
  }
  if (body.timeoutMin != null) {
    if (!(Number.isFinite(+body.timeoutMin) && +body.timeoutMin >= 1 && +body.timeoutMin <= 240)) throw Object.assign(new Error('timeoutMin must be 1-240 minutes'), { status: 400 });
    next.timeoutMin = +body.timeoutMin;
  }
  // turning a run on for an agent is the user's consent to it (the UI asks first)
  if (next.agent !== 'manual' && next.autoRun && !next.consented.includes(next.agent)) next.consented.push(next.agent);
  if (next.agent === 'manual') next.autoRun = false;
  return next;
}
export function writeSettings(stateDir, s) {
  const f = settingsFile(stateDir), tmp = `${f}.${process.pid}.tmp`;
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  try { renameSync(tmp, f); } catch { writeFileSync(f, JSON.stringify(s, null, 2) + '\n'); try { unlinkSync(tmp); } catch { /* gone */ } }
}

// ---------------------------------------------------------------- the prompt

/** The folder the agent runs in: the project (the folder holding trailerkit/), else the page's folder. */
export const projectRoot = (pageDir) => (basename(pageDir) === 'trailerkit' ? dirname(pageDir) : pageDir);

/** What the agent is told: the request, where it is in the video, and how to work it. */
export function buildPrompt(req, { root, pagePath, cli = cliCommand() }) {
  const rel = (f) => relative(root, f).replace(/\\/g, '/') || '.';
  const page = rel(pagePath), pageDir = dirname(page) === '.' ? '' : `${dirname(page)}/`;
  const L = [];
  L.push(`A request from trailerkit studio, the user's video editor for ${page}. You are running inside the studio: the user watches your progress there, and the page reloads in their preview whenever you save a file.`);
  L.push('');
  L.push(`Request ${req.id} (${req.kind === 'bake' ? 'bake' : req.kind === 'notes' ? 'notes' : 'change'}): ${JSON.stringify(req.text)}`);
  if (req.scene) L.push(`Scene: ${req.scene} (the reel.scene('${req.scene}', …) block in the page and its beat in storyboard.json)`);
  if (req.at != null) L.push(`Playhead: ${req.at} s in the edited video${req.pageAt != null ? `, ${req.pageAt} s in the page's own timeline (use this one to find it in the page)` : ''}`);
  if (req.selection) L.push(`Selection: ${JSON.stringify(req.selection)}`);
  L.push(`Page: ${page}${existsSync(join(root, pageDir, 'storyboard.json')) ? ` · storyboard: ${pageDir}storyboard.json` : ''} · studio edit: ${existsSync(join(root, pageDir, 'edit.json')) ? `${pageDir}edit.json` : 'none (no edit.json yet)'}`);
  L.push('');
  if (req.kind === 'bake') {
    L.push('Follow the "Bake" procedure in the trailerkit studio guide (studio.md). The edit to bake and the page\'s native timeline:');
    L.push('```json');
    L.push(JSON.stringify({ edit: req.edit ?? null, native: req.native ?? null }));
    L.push('```');
  } else {
    const dir = JSON.stringify(page);
    if (req.kind === 'notes' && req.notes?.length) {
      L.push(`The user pinned ${req.notes.length === 1 ? 'a note' : `${req.notes.length} notes`} on the timeline. Answer EACH with its own proposal (or one set of 2-3 variants when the note is open-ended), passing "answers": the note's id, so the studio shows it on that note:`);
      for (const n of req.notes) L.push(`- ${n.id} at ${n.at} s in the video${n.pageAt != null ? ` (${n.pageAt} s in the page)` : ''}${n.scene ? `, scene ${n.scene}` : ''}: ${JSON.stringify(n.text)}`);
      L.push('Keep each proposal to what its note asks, so the user can take some and leave others. A note the edit can\'t express: change the page as step 4 says, or say why in your answer.');
      L.push('');
    }
    L.push('Work it on the studio\'s timeline first, with the trailerkit MCP tools ("Work one" in the trailerkit studio guide, studio.md):');
    L.push(`1. Read the timeline: studio_state { "dir": ${dir} }. It numbers the clips, lists the texts by key, and shows the open proposals.`);
    L.push(`2. Anything the edit can express (cuts, trims, order, speed, the texts on screen, the style, the score, muting sfx, music or voice), PROPOSE with studio_edit { "dir": ${dir}, "title", "note", "ops", "request": ${JSON.stringify(req.id)}${req.kind === 'notes' ? ', "answers": "<the note id>"' : ''} }. Nothing changes until the user accepts it in the studio. When the ask is open-ended ("make it punchier", "tighter", "try another feel"), pass 2-3 "variants" instead of "ops", each a different idea with its own title.`);
    L.push(`3. Look at what you proposed: studio_look { "dir": ${dir}, "proposal": "<its id>" }. If a frame reads badly, propose a better one with "replaces": [the old ids] (or withdraw it with studio_withdraw), so the user only ever sees your finished proposals, never drafts.`);
    L.push(`4. Only for what the edit can't do (new visuals, animation, layout, a different camera move), change the page with the one-scene workflow (revise.md): only that scene's block, its markup and CSS, and its storyboard entry; keep edit.json pointing at the same footage if a scene got longer or shorter; check it with \`${cli} snap ${page} --beat <id> --out-dir ${pageDir}out\` and look at the contact sheet.`);
    L.push(`If the MCP tools aren't available in this run, use the same from the shell: \`${cli} studio state --dir ${page}\` and \`${cli} studio propose '<ops JSON>' --title "…" --request ${req.id}${req.kind === 'notes' ? ' --answers <note id>' : ''} --dir ${page}\` (a JSON list of ops, or {"variants": [{"title", "ops"}, …]}). If neither works, change the page's files as step 4 says.`);
  }
  L.push('');
  L.push('Rules for this run:');
  L.push(`- The studio tracks this request itself: it marked it working and marks it done or failed when you exit. Do not call studio_resolve or \`${cli} studio resolve\`, and don't work other requests.`);
  L.push(`- trailerkit's own docs (the page contract, components, styles) come from the guide tool (topic "page-contract", "components", …), not from files outside this folder, which you can't read here.`);
  L.push(`- Stay in this project folder. Use the shell only for trailerkit (\`${cli} …\`); other commands are not allowed in this run.`);
  L.push('- Don\'t render the whole video, commit, push or install anything.');
  L.push('- End with one short paragraph, no heading or list: name each proposal you made (its id and title, e.g. p3 "Tighter hook") and what it does, and what you changed in the page\'s files and where (scene, file), or why you could not. The studio shows it to the user as your answer.');
  return L.join('\n');
}

/** The guide the agent works by: studio.md and revise.md, with this install's command. */
export function systemPrompt(cli = cliCommand()) {
  const d = skillDocs(cli);
  return `# trailerkit studio guide\n\nYou are working a request from trailerkit studio. These are the trailerkit skill's instructions for it (studio.md), and the one-scene workflow it points to (revise.md).\n\n${d['studio.md']}\n\n---\n\n${d['revise.md']}`;
}

// ---------------------------------------------------------------- the runner

/**
 * Runs requests with the user's agent CLI, one at a time.
 * `store` is { get(id), patch(id, patch) → request } over requests.json; `emit(request, event?)`
 * tells the UI. Returns { enqueue(id, agent), cancel(id), busy(), close() }.
 */
export function createRunner({ pageDir, pagePath, stateDir, providers, detector, store, emit, env = process.env, settings = () => DEFAULT_SETTINGS, cli = cliCommand(), log = () => {}, timeoutMs }) {
  const root = projectRoot(pageDir);
  const runsDir = join(stateDir, 'runs');
  const byId = new Map(providers.map((p) => [p.id, p]));
  const queue = [];
  let running = null, closed = false;

  const pubRunner = (r) => r && ({ agent: r.agent, name: r.name, pid: r.pid ?? null, queued: !!r.queued, started: r.started ?? null, finished: r.finished ?? null, exit: r.exit ?? null, session: r.session ?? null, cancelled: !!r.cancelled, timedOut: !!r.timedOut, log: r.log ?? [] });

  function save(id, patch, event) {
    const item = store.patch(id, patch);
    if (item) emit(item, event);
    return item;
  }

  function enqueue(id, agent) {
    if (closed) throw Object.assign(new Error('the studio is closing'), { status: 503 });
    const req = store.get(id);
    if (!req) throw Object.assign(new Error(`no request "${id}"`), { status: 404 });
    const p = byId.get(agent);
    if (!p) throw Object.assign(new Error(`no agent "${agent}"`), { status: 400 });
    if (running?.id === id || queue.some((j) => j.id === id)) throw Object.assign(new Error(`${id} is already ${running?.id === id ? 'running' : 'queued'}`), { status: 409 });
    const job = { id, agent, name: p.name };
    queue.push(job);
    save(id, { state: 'pending', note: null, runner: pubRunner({ agent, name: p.name, queued: true, log: [] }) });
    pump();
    return job;
  }

  function pump() {
    if (running || closed || !queue.length) return;
    const job = queue.shift();
    running = job;
    start(job).catch((e) => finish(job, { ok: false, error: e.message }));
  }

  async function start(job) {
    const p = byId.get(job.agent);
    const det = await detector.get(job.agent);
    if (job.cancelled) return finish(job, { ok: false, error: 'Stopped before it started.' });
    if (!det?.installed) return finish(job, { ok: false, error: `${p.name} is not installed${p.installHint ? ` (${p.installHint})` : ''}.` });
    if (det.signedIn === false) return finish(job, { ok: false, error: `${p.name} is not signed in: ${p.signInHint}.` });
    const req = store.get(job.id);
    if (!req) return finish(job, { ok: false, error: 'the request is gone' });
    mkdirSync(runsDir, { recursive: true });
    const systemFile = join(runsDir, 'system.md');
    const guide = systemPrompt(cli);
    writeFileSync(systemFile, guide);
    const mcpFile = join(runsDir, 'mcp.json');
    writeFileSync(mcpFile, JSON.stringify(mcpConfig(), null, 2) + '\n');
    let prompt = buildPrompt(req, { root, pagePath, cli });
    const spec = p.command({ prompt, systemFile, mcpFile, root, cli, runsDir, env, features: det.features ?? {} });
    if (spec.systemInPrompt) {
      prompt = `${guide}\n\n---\n\n${prompt}`;
      if (spec.promptInArgs) spec.args[spec.args.length - 1] = prompt;
      else spec.stdin = prompt;
    }
    const childEnv = { ...env, ...(spec.env ?? {}) };
    for (const k of spec.unsetEnv ?? []) for (const key of Object.keys(childEnv)) if (key.toUpperCase() === k) delete childEnv[key];
    const sp = spawnSpec(det.path, spec.args);
    job.logFile = join(runsDir, `${job.id}.log`);
    writeFileSync(job.logFile, `# ${new Date().toISOString()} ${p.name} ${det.version ?? ''}\n# cwd ${root}\n# ${[det.path, ...spec.args.map((a) => (a.length > 120 ? a.slice(0, 117) + '...' : a))].join(' ')}\n\n`);
    job.log = [];
    job.parser = p.parser();
    const child = spawn(sp.file, sp.args, { cwd: root, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !isWin, windowsVerbatimArguments: sp.verbatim });
    job.child = child;
    job.started = new Date().toISOString();
    job.runner = { agent: job.agent, name: p.name, pid: child.pid ?? null, started: job.started, log: job.log };
    save(job.id, { state: 'working', note: null, runner: pubRunner(job.runner) }, { kind: 'status', text: `${p.name} started` });
    log(`studio: ${job.id} → ${p.name} (pid ${child.pid})`);
    child.stdin.on('error', () => {});
    child.stdin.end(spec.stdin ?? '');
    const limit = timeoutMs ?? (settings().timeoutMin ?? 20) * 60_000;
    job.timer = setTimeout(() => { job.timedOut = true; push(job, { kind: 'status', text: `Stopped at the time limit (${limitText(limit)})` }); killTree(child.pid); }, limit);
    let buf = '', errTail = '', lastWrite = 0;
    const onLine = (l) => {
      if (!l.trim()) return;
      let evs = [];
      try { evs = job.parser.line(l); } catch { /* a line it can't read */ }
      for (const e of evs) push(job, e);
      const now = Date.now();
      if (evs.length && now - lastWrite > 700) { lastWrite = now; store.patch(job.id, { runner: pubRunner({ ...job.runner, session: job.parser.session }) }); }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      try { appendFileSync(job.logFile, d); } catch { /* disk */ }
      buf += d;
      const parts = buf.split(/\r?\n/);
      buf = parts.pop();
      parts.forEach(onLine);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { errTail = (errTail + d).slice(-4000); try { appendFileSync(job.logFile, d.replace(/^/gm, '[stderr] ')); } catch { /* disk */ } });
    child.on('error', (e) => finish(job, { ok: false, error: `could not start ${p.name}: ${e.message}` }));
    child.on('close', (code, signal) => {
      if (buf) onLine(buf);
      const r = job.parser.end(code ?? -1);
      const tail = errTail.trim().split('\n').slice(-6).join('\n');
      if (job.closing) return finish(job, { ok: false, exit: code, error: 'The studio closed while this ran. Retry it.' });
      if (job.cancelled) return finish(job, { ok: false, exit: code, error: 'Stopped.' });
      if (job.timedOut) return finish(job, { ok: false, exit: code, error: `Stopped at the studio's time limit (${limitText(limit)}).${r.summary ? ' ' + r.summary : ''}` });
      if (r.ok && code === 0) return finish(job, { ok: true, exit: code, summary: r.summary, session: r.session });
      // what it said went wrong, else the end of its stderr, else how it stopped
      const why = r.error || tail || (r.reason ? `${p.name} stopped (${r.reason.replace(/_/g, ' ')})` : '') || r.summary || `${p.name} exited with ${signal ?? `code ${code}`}`;
      finish(job, { ok: false, exit: code, error: why, session: r.session });
    });
  }

  function push(job, e) {
    const ev = { kind: e.kind, text: String(e.text ?? '').slice(0, 400), t: Date.now() };
    job.log.push(ev);
    if (job.log.length > AGENT_LOG_MAX) job.log.splice(0, job.log.length - AGENT_LOG_MAX);
    const req = store.get(job.id);
    if (req) emit({ ...req, state: 'working', runner: pubRunner({ ...job.runner, session: job.parser?.session }) }, ev);
  }

  function finish(job, { ok, exit = null, summary, error, session }) {
    if (job.finished) return;
    clearTimeout(job.timer);
    job.finished = new Date().toISOString();
    if (job.logFile) { try { appendFileSync(job.logFile, `\n# ${job.finished} ${ok ? 'done' : 'failed'}${exit != null ? ` (exit ${exit})` : ''}${ok ? '' : `: ${error}`}\n`); } catch { /* disk */ } }
    const runner = pubRunner({ ...(job.runner ?? { agent: job.agent, name: job.name, log: job.log ?? [] }), finished: job.finished, exit, session: session ?? job.parser?.session ?? null, cancelled: !!job.cancelled, timedOut: !!job.timedOut, queued: false });
    const note = ok ? (summary?.trim() || 'Done.') : String(error || 'failed');
    save(job.id, { state: ok ? 'done' : 'failed', note: note.slice(0, 2000), runner }, { kind: 'status', text: ok ? 'Finished' : note.split('\n')[0].slice(0, 200) });
    if (running === job) running = null;
    delete job.child;
    pump();
  }

  function cancel(id) {
    const qi = queue.findIndex((j) => j.id === id);
    if (qi >= 0) { const [job] = queue.splice(qi, 1); job.cancelled = true; finish(job, { ok: false, error: 'Stopped before it started.' }); return true; }
    if (running?.id === id) {
      running.cancelled = true;
      if (running.child) killTree(running.child.pid);
      return true;
    }
    return false;
  }

  /** Requests a previous studio left "working" with a runner: that run is gone. */
  function recover(list) {
    for (const r of list) if (r.runner && !r.runner.finished && (r.state === 'working' || (r.state === 'pending' && r.runner.queued))) {
      store.patch(r.id, { state: 'failed', note: 'The studio stopped while this ran. Retry it.', runner: { ...r.runner, queued: false, finished: new Date().toISOString() } });
    }
  }

  async function close() {
    closed = true;
    for (const job of queue.splice(0)) { job.cancelled = true; finish(job, { ok: false, error: 'The studio closed before it started.' }); }
    const job = running;
    if (job?.child) {
      job.cancelled = job.closing = true;
      const gone = new Promise((ok) => { job.child.once('close', ok); setTimeout(ok, 3000); });
      killTree(job.child.pid);
      await gone;
      if (!job.finished) finish(job, { ok: false, error: 'The studio closed while this ran. Retry it.' });
    }
  }

  return { enqueue, cancel, recover, close, root, busy: () => running?.id ?? null, queued: () => queue.map((j) => j.id) };
}
