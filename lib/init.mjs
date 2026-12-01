// `launchreel init`: installs the agent skill and the runtime into a project.
//   <project>/.claude/skills/launchreel/   SKILL.md and its references
//   <project>/launchreel/runtime/          launchreel.js + launchreel.css for video.html
//   <project>/launchreel/.gitignore        ignores out/
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The command the skill tells the agent to run. */
export function cliCommand() {
  if (process.env.LAUNCHREEL_CLI) return process.env.LAUNCHREEL_CLI;
  const bin = join(ROOT, 'bin', 'launchreel.mjs').replaceAll('\\', '/');
  return bin.includes('/node_modules/') ? 'npx launchreel-cli' : `node "${bin}"`;
}

/** Returns [{ path, status: 'created' | 'updated' | 'skipped' }], paths relative to the project. */
export function init(target = '.', { force = false } = {}) {
  const project = resolve(target);
  if (!existsSync(project) || !statSync(project).isDirectory()) throw new Error(`Not a directory: ${project}`);
  const cli = cliCommand();
  const src = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
  const skill = join(project, '.claude', 'skills', 'launchreel');
  const video = join(project, 'launchreel');

  const files = [
    [join(skill, 'SKILL.md'), src('skill', 'SKILL.md').replaceAll('{{CLI}}', cli)],
    [join(skill, 'style.md'), src('skill', 'style.md')],
    [join(skill, 'storyboard.md'), src('skill', 'storyboard.md')],
    [join(skill, 'review.md'), src('skill', 'review.md')],
    [join(skill, 'template.html'), src('skill', 'template.html')],
    [join(skill, 'components.md'), src('docs', 'components.md').replace(/\]\(\.\.\/examples\/starter\/index\.html\)/g, '](example.html)').replace(/\]\(\.\.\/NOTICE\)/g, '](https://github.com/bangtutorial/bang-motion)')],
    [join(skill, 'page-contract.md'), src('docs', 'page-contract.md').replace(/\]\(\.\.\/examples\/margin-notes\/index\.html\)/g, '](example.html)')],
    // the example lives next to the skill but is written as if it sat in launchreel/, like video.html
    [join(skill, 'example.html'), src('examples', 'starter', 'index.html').replaceAll('../../runtime/', 'runtime/')],
    [join(video, 'runtime', 'launchreel.js'), src('runtime', 'launchreel.js')],
    [join(video, 'runtime', 'launchreel.css'), src('runtime', 'launchreel.css')],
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
