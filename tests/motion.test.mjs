// Captured motion: the runtime's easing (cubic-bezier, steps, linear(), springs) as pure functions,
// and `trailerkit motion`, which turns reanimate's spec.md / inspect.json into rows for reel.motion().
// No browser needed: the runtime's easing is loaded with a stand-in window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fromSpecMd, fromInspect, readMotion, writeMotion, readMotionFile, checkRows } from '../lib/motion.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const T = (() => { const w = {}; new Function('window', readFileSync(join(ROOT, 'runtime', 'trailerkit.js'), 'utf8'))(w); return w.Trailerkit; })();

// an independent cubic-bezier: bisection on x(u), like reanimate's easing.ts
const ref = (x1, y1, x2, y2) => (x) => {
  const bx = (u) => 3 * (1 - u) ** 2 * u * x1 + 3 * (1 - u) * u ** 2 * x2 + u ** 3, by = (u) => 3 * (1 - u) ** 2 * u * y1 + 3 * (1 - u) * u ** 2 * y2 + u ** 3;
  let lo = 0, hi = 1; for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (bx(m) < x) lo = m; else hi = m; } return by((lo + hi) / 2);
};

test('cubic-bezier matches the curve at known points', () => {
  const ease = T.ease('ease');
  assert.ok(Math.abs(ease(0.5) - 0.8024033877) < 1e-6, `CSS ease at 0.5 is 0.8024, got ${ease(0.5)}`);
  assert.ok(Math.abs(T.ease('ease-in-out')(0.5) - 0.5) < 1e-7, 'symmetric curves pass through the middle');
  assert.equal(T.ease('cubic-bezier(0, 0, 1, 1)')(0.37), 0.37, 'the diagonal is linear');
  for (const c of [[0.2, 0.8, 0.2, 1], [0.16, 1, 0.3, 1], [0.34, 1.56, 0.64, 1], [0.68, -0.6, 0.32, 1.6], [0.42, 0, 1, 1]]) {
    const e = T.ease(`cubic-bezier(${c.join(', ')})`), r = ref(...c);
    for (const x of [0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99]) assert.ok(Math.abs(e(x) - r(x)) < 1e-5, `cubic-bezier(${c}) at ${x}: ${e(x)} vs ${r(x)}`);
    assert.equal(e(0), 0); assert.equal(e(1), 1);
  }
  assert.ok(T.ease('cubic-bezier(0.34, 1.56, 0.64, 1)')(0.6) > 1, 'a back curve overshoots');
  assert.equal(T.ease('easeOutExpo')(0.3), T.ease('cubic-bezier(0.16,1,0.3,1)')(0.3), 'reanimate\'s named curves');
  assert.throws(() => T.ease('cubic-bezier(1.2, 0, 0, 1)'), /x1 and x2 between 0 and 1/);
  assert.throws(() => T.ease('wobbly'), /unknown ease "wobbly"/);
});

test('steps() and linear() follow CSS', () => {
  assert.deepEqual([0, 0.24, 0.25, 0.99, 1].map(T.ease('steps(4)')), [0, 0, 0.25, 0.75, 1]);
  assert.deepEqual([0, 0.24, 0.25, 0.99].map(T.ease('steps(4, jump-start)')), [0.25, 0.25, 0.5, 1]);
  assert.deepEqual([0, 0.5, 0.99].map(T.ease('steps(3, jump-none)')), [0, 0.5, 1]);
  assert.deepEqual([0, 0.5].map(T.ease('step-start')), [1, 1]);
  const lin = T.ease('linear(0, 0.5 25%, 1.1 70%, 1)');
  assert.equal(lin(0.125), 0.25); assert.equal(lin(0.25), 0.5); assert.ok(Math.abs(lin(0.85) - 1.05) < 1e-9); assert.equal(lin(1), 1);
  assert.equal(T.ease('linear(0, 0.4, 1)')(0.25), 0.2, 'stops without positions are spread evenly');
});

test('a spring overshoots as its damping says, settles, and lands on 1', () => {
  const s = T.spring({ stiffness: 300, damping: 20, mass: 1 });
  const z = 20 / (2 * Math.sqrt(300)), want = Math.exp((-Math.PI * z) / Math.sqrt(1 - z * z));
  let peak = 0; for (let i = 0; i <= 2000; i++) peak = Math.max(peak, s.value(i / 1000));
  assert.ok(Math.abs(peak - 1 - want) < 1e-3, `overshoot ${peak - 1} vs ${want}`);
  assert.ok(s.duration > 0.3 && s.duration < 1, `settles in ${s.duration} s`);
  for (let t = s.duration; t < s.duration + 2; t += 0.01) assert.ok(Math.abs(s.value(t) - 1) <= 0.001, 'stays at rest once settled');
  const e = s.ease(); assert.equal(e(0), 0); assert.equal(e(1), 1); assert.equal(e(0.5), s.value(s.duration / 2), 'plays in real time over its duration');
  const over = T.spring({ stiffness: 100, damping: 40 }); let max = 0; for (let i = 0; i < 3000; i++) max = Math.max(max, over.value(i / 1000));
  assert.ok(max <= 1 + 1e-9, 'an overdamped spring never overshoots');
  const crit = T.spring({ stiffness: 100, damping: 20 }); assert.ok(Math.abs(crit.zeta - 1) < 1e-9 && crit.value(crit.duration) > 0.998);
  const fit = T.spring({ overshoot: 0.1, settle: 0.6 }); let p2 = 0; for (let i = 0; i < 2000; i++) p2 = Math.max(p2, fit.value(i / 1000));
  assert.ok(Math.abs(p2 - 1.1) < 2e-3, `a fitted 10 % overshoot: ${p2}`);
  assert.equal(T.ease('spring(300, 20, 1)', 0.5)(0.5), s.value(0.25), 'spring() strings, with the tween\'s length');
  assert.equal(T.ease('spring(stiffness: 300, damping: 20)', 0.5)(0.5), s.value(0.25));
});

// reanimate's spec.md template (references/analysis.md), filled in
const SPEC = `# hero motion spec

Target: https://example.com + section.hero   Viewport: 1440x900   Fps: 25
Destination: trailerkit/video.html (GSAP)
Fidelity: motion-faithful

## Structure (static)
| element | role / selector (ref → clone) | box at rest (x,y,w,h) | notes |
| h1 | heading / .hero h1 → #title | 0,0,10,10 | – |

## Timeline (t=0 is the trigger)
| # | element | property | from → to | start ms | duration ms | easing | stagger / repeat | source |
| 1 | h1 | opacity | 0 → 1 | 200 | 700 | cubic-bezier(.16,1,.3,1) | – | inspect.json |
| 2 | h1 | translateY | 40px → 0 | 200 | 700 | same | – | inspect.json |
| 2b | canvas card | three:Card.rotation.x | 0 → 0.26 rad | 30 | 630 | ease-in-out (lag 0.004/ms) | follows pointer | gl-track.json |
| 3 | p | opacity, translateY | 0→1, 30px→0 | 400 | 700 | same | +200 ms after h1 | track.json + easing.ts |
| 4 | .cta li | opacity | 0 → 1 | 600 | 600 | easeOutQuint (approx.) | each +80 ms | frames #15–#30 |
| 5 | .dot | scale | 1 → 1.4 | 0 | 800 | ease-in-out | infinite alternate | frames |
| 6 | .card | translateY | 0 → -6px | 0 | 450 | spring, overshoot 12 %, settles in 450 ms | – | easing.ts |

Trigger: load | enters viewport (threshold ~25 %)
`;

test('spec.md: one row per property, selectors from the structure table, "same" easing, staggers, loops and springs', () => {
  const r = fromSpecMd(SPEC);
  assert.equal(r.name, 'hero'); assert.equal(r.trigger, 'load'); assert.equal(r.source, 'https://example.com + section.hero');
  assert.equal(r.rows.length, 7);
  assert.deepEqual(r.rows[0], { sel: '.hero h1', prop: 'opacity', from: 0, to: 1, delay: 0.2, dur: 0.7, ease: 'cubic-bezier(.16,1,.3,1)' });
  assert.deepEqual(r.rows[1], { sel: '.hero h1', prop: 'translateY', from: '40px', to: 0, delay: 0.2, dur: 0.7, ease: 'cubic-bezier(.16,1,.3,1)' });
  assert.deepEqual(r.rows.slice(2, 4).map((x) => [x.sel, x.prop, x.from, x.to, x.delay, x.ease, x.note]), [['p', 'opacity', 0, 1, 0.4, 'cubic-bezier(.16,1,.3,1)', '+200 ms after h1'], ['p', 'translateY', '30px', 0, 0.4, 'cubic-bezier(.16,1,.3,1)', '+200 ms after h1']]);
  assert.equal(r.rows[4].ease, 'easeOutQuint'); assert.equal(r.rows[4].stagger, 0.08);
  assert.equal(r.rows[5].repeat, -1); assert.equal(r.rows[5].yoyo, true);
  assert.deepEqual(r.rows[6].ease, { overshoot: 0.12, settle: 0.45 });
  assert.match(r.warnings.join('\n'), /row 2b \(canvas card\): a canvas\/WebGL channel/);
  assert.throws(() => fromSpecMd(SPEC.replace('| 200 | 700 | same', '| ? | 700 | same')), /row 2 \(h1\) still has a "\?"/);
  assert.throws(() => fromSpecMd('# x\n\nno tables'), /no Timeline table/);
});

test('inspect.json: CSS animations become rows with their exact timing, segments, loops and fill', () => {
  const kf = (o, e, t, op) => ({ offset: o, easing: e, transform: t, opacity: op });
  const j = { url: 'https://example.com/', animations: [
    { kind: 'CSSAnimation', name: 'rise', target: 'h1#hero-h', timing: { delay: 60, duration: 900, easing: 'linear', fill: 'both', iterations: 1, direction: 'normal' },
      keyframes: [kf(0, 'cubic-bezier(0.2, 0.8, 0.2, 1)', 'translateY(18px)', '0'), kf(1, 'cubic-bezier(0.2, 0.8, 0.2, 1)', 'none', '1')] },
    { kind: 'CSSAnimation', name: 'pulse', target: 'span.dot', timing: { delay: 0, duration: 1000, easing: 'linear', fill: 'none', iterations: null, direction: 'normal' },
      keyframes: [{ offset: 0, easing: 'ease-in', opacity: '1' }, { offset: 0.5, easing: 'ease-out', opacity: '0.4' }, { offset: 1, easing: 'linear', opacity: '1' }] },
    { kind: 'CSSAnimation', name: 'in', target: 'li.card', timing: { delay: 0, duration: 400, easing: 'linear', fill: 'forwards', iterations: 1 }, keyframes: [{ offset: 0, opacity: '0' }, { offset: 1, opacity: '1' }] },
    { kind: 'CSSAnimation', name: 'in', target: 'li.card', timing: { delay: 100, duration: 400, easing: 'linear', fill: 'forwards', iterations: 1 }, keyframes: [{ offset: 0, opacity: '0' }, { offset: 1, opacity: '1' }] },
  ] };
  const r = fromInspect(j, { trigger: 'load', url: 'https://example.com/' });
  assert.equal(r.trigger, 'load');
  assert.deepEqual(r.rows.slice(0, 2), [
    { sel: '#hero-h', prop: 'transform', from: 'translateY(18px)', to: 'none', delay: 0.06, dur: 0.9, ease: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    { sel: '#hero-h', prop: 'opacity', from: 0, to: 1, delay: 0.06, dur: 0.9, ease: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
  ]);
  assert.deepEqual(r.rows.slice(2, 4), [
    { sel: 'span.dot', prop: 'opacity', from: 1, to: 0.4, delay: 0, dur: 0.5, ease: 'ease-in', repeat: -1, repeatDelay: 0.5 },
    { sel: 'span.dot', prop: 'opacity', from: 0.4, to: 1, delay: 0.5, dur: 0.5, ease: 'ease-out', repeat: -1, repeatDelay: 0.5 },
  ]);
  assert.deepEqual(r.rows.slice(4).map((x) => [x.sel, x.nth, x.delay, x.hold]), [['li.card', 0, 0, undefined], ['li.card', 1, 0.1, false]], 'the same animation on two elements: nth; a delay without backwards fill: no hold');
  assert.throws(() => fromInspect({ animations: [] }), /no animations/);
});

test('readMotion names a capture after its folder, and writeMotion keeps the other motions in the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tk-motion-'));
  mkdirSync(join(dir, '.reanimate', 'card-hover'), { recursive: true });
  writeFileSync(join(dir, '.reanimate', 'card-hover', 'spec.md'), SPEC.replace('# hero motion spec', '# Card motion'));
  const a = readMotion(join(dir, '.reanimate', 'card-hover'));
  assert.deepEqual(Object.keys(a.motions), ['card-hover']);
  writeFileSync(join(dir, 'rows.json'), JSON.stringify([{ sel: '#a', prop: 'opacity', from: 0, to: 1, dur: 0.3, ease: 'power2.out' }]));
  const b = readMotion(join(dir, 'rows.json'), { name: 'fade' });
  const out = join(dir, 'trailerkit', 'motion.js');
  writeMotion(out, a.motions); writeMotion(out, b.motions);
  const src = readFileSync(out, 'utf8');
  assert.match(src, /^\/\/ Captured motion for trailerkit/); assert.match(src, /window\.TRAILERKIT_MOTION = \{/);
  assert.deepEqual(Object.keys(readMotionFile(out)), ['card-hover', 'fade']);
  assert.throws(() => checkRows([{ sel: '#a', prop: 'opacity', to: 1, ease: 'cubic-bezier(2,0,0,1)' }]), /x1 and x2/);
  assert.match(checkRows([{ sel: '#a', prop: 'opacity', to: 1, dur: 700 }]).join(), /in seconds, not milliseconds/);
});

test('init installs motion.md with the CLI command filled in', async () => {
  const { skillDocs } = await import('../lib/init.mjs');
  const md = skillDocs('node tk.mjs')['motion.md'];
  assert.match(md, /^# The product's real motion/);
  assert.match(md, /node tk\.mjs motion \.reanimate\/hero\/ref\/inspect\.json/);
  assert.doesNotMatch(md, /\{\{CLI\}\}/);
});
