// `trailerkit init`: installs the agent skill and the runtime into a project.
//   <project>/.claude/skills/trailerkit/   SKILL.md and its references
//   <project>/trailerkit/runtime/          trailerkit.js + trailerkit.css (and plugins) for video.html
//   <project>/trailerkit/.gitignore        ignores out/ and voice-cache/
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = (...p) => readFileSync(join(ROOT, ...p), 'utf8');

/** The command the skill tells the agent to run. */
export function cliCommand() {
  if (process.env.TRAILERKIT_CLI) return process.env.TRAILERKIT_CLI;
  const bin = join(ROOT, 'bin', 'trailerkit.mjs').replaceAll('\\', '/');
  // run from npm: use the published package name, never a hard-coded one
  const { name } = JSON.parse(src('package.json'));
  return bin.includes('/node_modules/') ? `npx ${name}` : `node "${bin}"`;
}

/**
 * The skill's files by name, as installed into .claude/skills/trailerkit/ and served by the MCP
 * server (`guide` tool and resources). `cli` is the command the instructions tell the agent to run.
 */
export function skillDocs(cli = cliCommand()) {
  return {
    'SKILL.md': src('skill', 'SKILL.md').replaceAll('{{CLI}}', cli),
    'style.md': src('skill', 'style.md'),
    'styles.md': src('skill', 'styles.md'),
    'storyboard.md': src('skill', 'storyboard.md'),
    'review.md': src('skill', 'review.md'),
    'music.md': src('skill', 'music.md').replaceAll('{{CLI}}', cli),
    'voice.md': src('skill', 'voice.md').replaceAll('{{CLI}}', cli),
    'motion.md': src('skill', 'motion.md').replaceAll('{{CLI}}', cli),
    'revise.md': src('skill', 'revise.md').replaceAll('{{CLI}}', cli),
    'template.html': src('skill', 'template.html'),
    'components.md': src('docs', 'components.md')
      .replace(/\]\(\.\.\/examples\/starter\/index\.html\)/g, '](example.html)')
      .replace(/\]\(\.\.\/NOTICE\)/g, '](https://github.com/bangtutorial/bang-motion)')
      .replace(/\]\(\.\.\/skill\/revise\.md\)/g, '](revise.md)'),
    'page-contract.md': src('docs', 'page-contract.md').replace(/\]\(\.\.\/examples\/margin-notes\/index\.html\)/g, '](example.html)'),
    // the example lives next to the skill but is written as if it sat in trailerkit/, like video.html
    'example.html': src('examples', 'starter', 'index.html').replaceAll('../../runtime/', 'runtime/'),
  };
}

/**
 * Throws, before anything is written, if a folder on the way to `dir` exists as a file. The usual
 * cause is a symlink (`.claude/skills` -> `../agents/skills`) that git checked out with symlinks
 * off, as on Windows by default: a small file holding the link's target.
 */
function assertFolders(project, dir) {
  const parts = relative(project, dir).split(/[\\/]/);
  for (let i = 1; i <= parts.length; i++) {
    const path = join(project, ...parts.slice(0, i));
    const st = statSync(path, { throwIfNoEntry: false });
    if (!st) return; // the rest is created
    if (st.isDirectory()) continue;
    const rel = parts.slice(0, i).join('/');
    const body = st.isFile() && st.size > 0 && st.size <= 1024 ? readFileSync(path, 'utf8') : '';
    if (body && !/[\r\n\0]/.test(body)) {
      const win = (p) => p.replaceAll('/', '\\');
      const target = posix.normalize(posix.join(posix.dirname(rel), body.replaceAll('\\', '/')));
      throw new Error(
        `${rel} is a file, not a folder. It holds "${body}": the project links ${rel} to that folder with a ` +
        `symlink, and git checked the link out as a plain file because symlinks are off (the default on Windows). ` +
        `Turn symlinks on, restore the link, then run init again:\n` +
        `  git config core.symlinks true\n` +
        `  delete the file ${rel}, then: git checkout -- ${rel}\n` +
        `On Windows, creating symlinks needs Developer Mode (Settings > System > For developers) or an admin shell.\n` +
        `Without either, a directory junction works as the folder link: delete the file ${rel}, then in cmd run\n` +
        `  mklink /J ${win(rel)} ${win(target)}\n` +
        `(git then lists ${rel} as changed; don't commit that).`);
    }
    throw new Error(`${rel} is a file, not a folder, so trailerkit cannot install into ${relative(project, dir).replaceAll('\\', '/')}/.`);
  }
}

/** Returns [{ path, status: 'created' | 'updated' | 'unchanged' | 'skipped' }], paths relative to the project. */
export function init(target = '.', { force = false } = {}) {
  const project = resolve(target);
  if (!existsSync(project) || !statSync(project).isDirectory()) throw new Error(`Not a directory: ${project}`);
  const skill = join(project, '.claude', 'skills', 'trailerkit');
  const video = join(project, 'trailerkit');
  assertFolders(project, skill);
  assertFolders(project, join(video, 'runtime'));

  const files = [
    ...Object.entries(skillDocs()).map(([name, content]) => [join(skill, name), content]),
    // every runtime file: trailerkit.js/.css and plugins such as fx.js/.css
    ...readdirSync(join(ROOT, 'runtime')).filter((f) => /\.(js|css)$/.test(f)).sort().map((f) => [join(video, 'runtime', f), src('runtime', f)]),
    [join(video, '.gitignore'), 'out/\nvoice-cache/\n'], // renders, and generated voice lines (paid for once, kept locally)
  ];

  return files.map(([path, content]) => {
    const rel = relative(project, path).replaceAll('\\', '/');
    const exists = existsSync(path);
    if (exists && !force) {
      if (readFileSync(path, 'utf8') === content) return { path: rel, status: 'unchanged' };
      return { path: rel, status: 'skipped' };
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return { path: rel, status: exists ? 'updated' : 'created' };
  });
}
