// `trailerkit doctor`: one line per check, --json, the exit code, and the API key never read out.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const CLI = join(resolve(dirname(fileURLToPath(import.meta.url)), '..'), 'bin', 'trailerkit.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'trailerkit-doctor-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const run = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd: tmp, encoding: 'utf8', env: { ...process.env, ...env } });
const SECRET = 'sk_doctor_test_value_0123456789';

test('doctor --json reports every check, and exits 1 while a required piece is missing', () => {
  const r = run(['doctor', '--json'], { BROWSER_PATH: join(tmp, 'no-browser'), ELEVENLABS_API_KEY: '' });
  const res = JSON.parse(r.stdout);
  assert.deepEqual(res.checks.map((c) => c.id), ['node', 'browser', 'ffmpeg', 'skill', 'kokoro', 'elevenlabs']);
  assert.deepEqual(res.checks.filter((c) => c.required).map((c) => c.id), ['node', 'browser', 'ffmpeg', 'skill']);
  const by = Object.fromEntries(res.checks.map((c) => [c.id, c]));
  assert.equal(by.node.ok, true);
  assert.equal(by.browser.ok, false);
  assert.match(by.browser.detail, /BROWSER_PATH is .*no-browser, which doesn't exist/);
  assert.equal(by.skill.ok, false, 'the temp dir has no skill');
  assert.match(by.skill.fix, /init/);
  assert.equal(by.elevenlabs.detail.startsWith('not set'), true);
  assert.equal(res.ok, false);
  assert.equal(r.status, 1);
});

test('after init the skill is found, and a project dir can be given', () => {
  const proj = join(tmp, 'proj');
  mkdirSync(proj);
  assert.equal(spawnSync(process.execPath, [CLI, 'init', proj], { encoding: 'utf8' }).status, 0);
  const r = run(['doctor', 'proj']);
  assert.match(r.stdout, /^ok +Skill +\.claude\/skills\/trailerkit\/SKILL\.md in /m);
  const res = JSON.parse(run(['doctor', proj, '--json']).stdout);
  assert.equal(res.checks.find((c) => c.id === 'skill').ok, true);
  // exit 0 exactly when nothing required is missing (ffmpeg is absent after npm ci --ignore-scripts)
  assert.equal(r.status, res.ok ? 0 : 1);
});

test('ELEVENLABS_API_KEY is reported as set, never printed', () => {
  const text = run(['doctor'], { ELEVENLABS_API_KEY: SECRET });
  const json = run(['doctor', '--json'], { ELEVENLABS_API_KEY: SECRET });
  for (const r of [text, json]) assert.ok(!(r.stdout + r.stderr).includes(SECRET), 'the key is not in the output');
  assert.match(text.stdout, /^ok +ELEVENLABS_API_KEY +set$/m);
  assert.equal(JSON.parse(json.stdout).checks.find((c) => c.id === 'elevenlabs').detail, 'set');
});

test('a missing FFMPEG_PATH is named with its fix', () => {
  const r = run(['doctor'], { FFMPEG_PATH: join(tmp, 'no-ffmpeg') });
  assert.match(r.stdout, /^missing +ffmpeg +FFMPEG_PATH is .*no-ffmpeg, which doesn't exist\. Fix: /m);
  assert.equal(r.status, 1);
});

test('doctor is in --help', () => {
  assert.match(run(['--help']).stdout, /trailerkit doctor \[project-dir\] \[--json\]/);
});

test('the browser gets --no-sandbox as root on Linux (Docker, CI) or when asked, and nowhere else', async () => {
  const { launchArgs } = await import('../lib/browser.mjs');
  assert.deepEqual(launchArgs({}, 'linux', 0), ['--no-sandbox']);
  assert.deepEqual(launchArgs({}, 'linux', 1000), []);
  assert.deepEqual(launchArgs({}, 'darwin', 0), []);
  assert.deepEqual(launchArgs({}, 'win32', undefined), []);
  assert.deepEqual(launchArgs({ TRAILERKIT_NO_SANDBOX: '1' }, 'linux', 1000), ['--no-sandbox']);
});
