// server.json is trailerkit's entry in the official MCP registry. The registry checks it against the
// npm package, so its name must match package.json's mcpName and its versions the package's version:
// a release PR that bumps package.json bumps server.json with it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const srv = JSON.parse(readFileSync(new URL('../server.json', import.meta.url), 'utf8'));

test('server.json matches package.json', () => {
  assert.equal(srv.name, pkg.mcpName);
  assert.ok(srv.description.length <= 100, 'the registry limits the description to 100 characters');
  assert.equal(srv.version, pkg.version);
  const npm = srv.packages.find((p) => p.registryType === 'npm');
  assert.equal(npm.identifier, pkg.name);
  assert.equal(npm.version, pkg.version);
  assert.deepEqual(npm.packageArguments.map((a) => a.value), ['mcp']);
});
