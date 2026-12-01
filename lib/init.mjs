// `trailerkit init`: installs the agent skill and the runtime into a project.
//   <project>/.claude/skills/trailerkit/   SKILL.md and its references
//   <project>/trailerkit/runtime/          trailerkit.js + trailerkit.css for video.html
//   <project>/trailerkit/.gitignore        ignores out/
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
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
    'storyboard.md': src('skill', 'storyboard.md'),
    'review.md': src('skill', 'review.md'),
    'template.html': src('skill', 'template.html'),
    'components.md': src('docs', 'components.md')
      .replace(/\]\(\.\.\/examples\/starter\/index\.html\)/g, '](example.html)')
      .replace(/\]\(\.\.\/NOTICE\)/g, '](https://github.com/bangtutorial/bang-motion)'),
    'page-contract.md': src('docs', 'page-contract.md').replace(/\]\(\.\.\/examples\/margin-notes\/index\.html\)/g, '](example.html)'),
    // the example lives next to the skill but is written as if it sat in trailerkit/, like video.html
    'example.html': src('examples', 'starter', 'index.html').replaceAll('../../runtime/', 'runtime/'),
  };
}

/** Returns [{ path, status: 'created' | 'updated' | 'unchanged' | 'skipped' }], paths relative to the project. */
export function init(target = '.', { force = false } = {}) {
  const project = resolve(target);
  if (!existsSync(project) || !statSync(project).isDirectory()) throw new Error(`Not a directory: ${project}`);
  const skill = join(project, '.claude', 'skills', 'trailerkit');
  const video = join(project, 'trailerkit');

  const files = [
    ...Object.entries(skillDocs()).map(([name, content]) => [join(skill, name), content]),
    [join(video, 'runtime', 'trailerkit.js'), src('runtime', 'trailerkit.js')],
    [join(video, 'runtime', 'trailerkit.css'), src('runtime', 'trailerkit.css')],
    [join(video, '.gitignore'), 'out/\n'],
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
