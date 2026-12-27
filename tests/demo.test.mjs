// `trailerkit studio --demo` (lib/demo.mjs): the sample folder and its sample suggestions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareDemo, seedDemo, demoReady, DEMO_AUTHOR } from '../lib/demo.mjs';
import { readProposals } from '../lib/proposals.mjs';

const scenes = [['prompt', 0, 4.615], ['build', 4.615, 9.231], ['theme', 9.231, 13.846], ['share', 13.846, 15], ['answers', 15, 19.615], ['end', 19.615, 24.6]].map(([id, at, end]) => ({ id, at, end }));

test('the demo folder is made once, reused, and never takes over a folder that is something else', () => {
  const root = mkdtempSync(join(tmpdir(), 'tk-demo-'));
  try {
    const a = prepareDemo(join(root, 'demo'));
    assert.equal(a.fresh, true);
    assert.ok(existsSync(a.page));
    assert.ok(existsSync(join(root, 'demo', 'runtime', 'trailerkit.js')), 'its own runtime');
    assert.doesNotMatch(readFileSync(a.page, 'utf8'), /\.\.\/\.\.\/runtime/, 'loaded from the copy');
    assert.equal(prepareDemo(join(root, 'demo')).fresh, false);
    mkdirSync(join(root, 'mine'));
    assert.throws(() => prepareDemo(join(root, 'mine')), /not a trailerkit demo/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('once the scenes are known, the sample suggestions go on the timeline once: 3 variants and 1 on its own', () => {
  const root = mkdtempSync(join(tmpdir(), 'tk-demo-'));
  try {
    const { dir } = prepareDemo(join(root, 'demo'));
    assert.equal(demoReady(dir), false);
    mkdirSync(join(dir, '.trailerkit', 'studio'), { recursive: true });
    writeFileSync(join(dir, '.trailerkit', 'studio', 'native.json'), JSON.stringify({ duration: 24.6, scenes }));
    assert.equal(demoReady(dir), true);
    const made = seedDemo(dir);
    assert.equal(made.length, 4);
    assert.ok(made.every((p) => p.author === DEMO_AUTHOR && p.state === 'open' && /sample/i.test(p.note)));
    assert.equal(new Set(made.slice(0, 3).map((p) => p.group)).size, 1, 'the three variants share a group');
    assert.ok(made[0].after < made[0].before, 'the fast cut is shorter');
    assert.deepEqual(seedDemo(dir), [], 'not again');
    assert.equal(readProposals(dir).length, 4);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
