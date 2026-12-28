// `trailerkit studio --demo`: the studio on a sample video, with nothing of your own needed. The
// starter example (a made-up form builder, Formwell) is copied into a folder of its own, and once the
// studio has read its scenes, a few sample suggestions are put on its timeline, so the review (Before
// and After, variants, partial accept) can be tried without an agent. Ask your agent for real ones.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { propose, readProposals } from './proposals.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEMO_SOURCE = join(ROOT, 'examples', 'starter');
const RUNTIME = join(ROOT, 'runtime');
const MARK = '.trailerkit-demo';
export const DEMO_AUTHOR = 'trailerkit demo';

/** The demo folder, made (or reused, when it already is one). Refuses a folder that is something else. */
export function prepareDemo(dir = 'trailerkit-demo') {
  const d = resolve(dir);
  if (existsSync(d)) {
    if (existsSync(join(d, MARK))) return { dir: d, page: join(d, 'index.html'), fresh: false };
    throw new Error(`${d} already exists and is not a trailerkit demo: pass another folder (trailerkit studio --demo <folder>)`);
  }
  mkdirSync(d, { recursive: true });
  cpSync(DEMO_SOURCE, d, { recursive: true });
  // the page loads the runtime from the repo (../../runtime/); the copy gets its own, so it renders anywhere
  mkdirSync(join(d, 'runtime'), { recursive: true });
  for (const f of readdirSync(RUNTIME)) if (/\.(js|css)$/.test(f)) cpSync(join(RUNTIME, f), join(d, 'runtime', f));
  const page = join(d, 'index.html');
  writeFileSync(page, readFileSync(page, 'utf8').replaceAll('../../runtime/', 'runtime/'));
  writeFileSync(join(d, MARK), 'Made by `trailerkit studio --demo`. Delete this folder when you are done with it.\n');
  return { dir: d, page: join(d, 'index.html'), fresh: true };
}

/** The sample suggestions, as the agent would propose them (ops on the starter's scenes). */
export const DEMO_PROPOSALS = [
  {
    title: 'Make it punchier', author: DEMO_AUTHOR,
    variants: [
      { title: 'Fast cut', note: 'A sample suggestion, so you can try the review without an agent. The build and theme scenes play 1.35 times as fast and the answers 1.2 times, so the demo gets to the result sooner.', ops: [{ op: 'speed', clip: 'build', speed: 1.35 }, { op: 'speed', clip: 'theme', speed: 1.35 }, { op: 'speed', clip: 'answers', speed: 1.2 }] },
      { title: 'Lead with the answers', note: 'A sample suggestion. Opens on the answers coming in, the payoff, then shows how the form was made; the share beat goes.', ops: [{ op: 'move', clip: 'answers', to: 1 }, { op: 'delete', clip: 'share' }] },
      { title: 'Hype style', note: 'A sample suggestion. Same cut in the hype style, cut on the beat with one big word at a time.', ops: [{ op: 'style', name: 'hype' }] },
    ],
  },
  { title: 'A shorter end card', author: DEMO_AUTHOR, note: 'A sample suggestion. The end card holds for 3 seconds instead of 5.', ops: [{ op: 'length', clip: 'end', seconds: 3 }] },
];

/** Puts the sample suggestions on the demo's timeline once (when it has no proposals yet). Needs native.json. */
export function seedDemo(dir) {
  if (!existsSync(join(dir, MARK)) || readProposals(dir).length) return [];
  const out = [];
  for (const body of DEMO_PROPOSALS) out.push(...propose(dir, body));
  return out;
}

/** Whether the studio has read the page's scenes (native.json), which proposals need. */
export function demoReady(dir) {
  try { return !!JSON.parse(readFileSync(join(dir, '.trailerkit', 'studio', 'native.json'), 'utf8')).scenes?.length; } catch { return false; }
}
