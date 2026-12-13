# AGENTS.md

Guidance for coding agents working in this repository.

## The project

trailerkit turns a project into a launch video. An agent skill reads the repo and writes
`storyboard.json`; the agent then rebuilds the product's UI as one HTML page with its real styles, and
`bin/trailerkit.mjs` renders that page frame by frame in a headless browser to MP4.

- `bin/` — the CLI (`init`, `render`, `snap`, `mcp`)
- `lib/` — renderer, browser driver, audio and mix, and the MCP server (`mcp.mjs`, see `docs/mcp.md`)
- `tests/` — `npm test`; drives the MCP server over stdio
- `runtime/` — `trailerkit.css` / `trailerkit.js` building blocks
- `skill/` — the agent skill that `init` installs into a project
- `examples/` — real demo videos; `docs/` — page contract and component API

## Checks

Node 22.12+ is required. CI runs on 22; the release job uses 24 for `npm stage`.

```sh
npm ci --ignore-scripts   # ffmpeg-static's download is not needed to run the checks
node bin/trailerkit.mjs --help
node -e "new Function(require('fs').readFileSync('runtime/trailerkit.js','utf8'))"
mkdir -p "$TMPDIR/proj" && node bin/trailerkit.mjs init "$TMPDIR/proj"
test -f "$TMPDIR/proj/.claude/skills/trailerkit/SKILL.md"
npm pack --dry-run
npm test                  # MCP server; its snap/render tests skip without a browser
```

`render` and `snap` need Chrome, Edge, Chromium or Brave (or `BROWSER_PATH`), so they are not part of
CI. When a change affects the renderer or the runtime, review a real render or its contact sheet.

## Pull requests opened by agents

- Branch from `main` as `opencode/<topic>` or `claude/<topic>`, and say in the PR body which agent
  opened it.
- Do not change `.github/workflows/`, the `version` field in `package.json`, or `CHANGELOG.md` in an
  agent PR unless the user asked for a release.
- Merging a version bump stages that version on npm. A maintainer must approve it with 2FA before it
  becomes public.

## Merging

The maintainer has authorized the OpenCode agent to merge **agent** pull requests, on request, and
only when all of the following hold:

- the PR is not a draft;
- every check has completed successfully — none pending, failed or cancelled;
- the PR is mergeable with no conflicts, and its branch is up to date with `main`;
- the head branch starts with `opencode/` or `claude/`.

Squash merge, delete the branch, and report the merge URL with the checks that passed. Never
force-merge, never bypass or re-run a failing check to manufacture a pass, and never merge a PR from
any other branch.
