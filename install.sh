#!/bin/sh
# trailerkit installer for macOS and Linux. In your project's root:
#
#   curl -fsSL https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/install.sh | sh
#
# It checks for Node 22.12+, installs trailerkit's agent skill and runtime into the project with
# `npx @txyyxb/trailerkit@latest init`, and runs `trailerkit doctor`. It never installs Node, never
# uses sudo and downloads nothing itself (npx fetches the package from npm). Nothing is added to
# your package.json.
#
#   TRAILERKIT_DIR   the project to install into (default: the current directory)
#   TRAILERKIT_PKG   for testing only: the package npx runs, such as a local `npm pack` tarball
#                    (default: @txyyxb/trailerkit@latest)
#
# Everything runs from main, called on the last line, so a partial download does nothing.

tk_say() { printf '%s\n' "$*"; }
tk_err() { printf 'trailerkit: %s\n' "$*" >&2; }

tk_node_help() {
  tk_err "$1"
  tk_err "trailerkit needs Node 22.12 or newer. Install it, then run this again:"
  tk_err "  https://nodejs.org/en/download"
  tk_err "  or with a version manager: nvm install 22, fnm install 22, or brew install node (macOS)"
}

# Succeeds if `node` is 22.12 or newer.
tk_check_node() {
  if ! command -v node >/dev/null 2>&1; then
    tk_node_help "Node is not installed (no node on PATH)."
    return 1
  fi
  tk_v=$(node -p 'process.versions.node' 2>/dev/null </dev/null) || tk_v=''
  tk_major=${tk_v%%.*}
  tk_rest=${tk_v#*.}
  tk_minor=${tk_rest%%.*}
  case "$tk_major$tk_minor" in
    '' | *[!0-9]*)
      tk_node_help "Could not read Node's version."
      return 1
      ;;
  esac
  if [ "$tk_major" -lt 22 ] || { [ "$tk_major" -eq 22 ] && [ "$tk_minor" -lt 12 ]; }; then
    tk_node_help "Node $tk_v is too old."
    return 1
  fi
  if ! command -v npx >/dev/null 2>&1; then
    tk_err "Node $tk_v is installed but npx is not on PATH. Reinstall Node from https://nodejs.org (npx comes with npm)."
    return 1
  fi
  tk_say "Node $tk_v"
}

main() {
  tk_pkg=${TRAILERKIT_PKG:-@txyyxb/trailerkit@latest}
  tk_dir=${TRAILERKIT_DIR:-.}

  tk_check_node || exit 1
  if [ ! -d "$tk_dir" ]; then
    tk_err "Not a directory: $tk_dir"
    exit 1
  fi

  tk_say "Installing trailerkit into $tk_dir ..."
  # stdin is the piped script: keep npx from reading it
  if ! npx -y --package "$tk_pkg" trailerkit init "$tk_dir" </dev/null; then
    tk_err "init failed (see above)."
    exit 1
  fi

  if command -v claude >/dev/null 2>&1; then
    tk_say ""
    tk_say "Claude Code is installed. To use trailerkit's MCP server there too, run:"
    tk_say "  claude mcp add trailerkit -- npx -y @txyyxb/trailerkit mcp"
  fi

  tk_say ""
  if npx -y --package "$tk_pkg" trailerkit doctor "$tk_dir" </dev/null; then
    tk_say ""
    tk_say "Next: ask your coding agent: make a launch video for this project"
  else
    tk_say ""
    tk_say "trailerkit is installed. Fix what doctor lists as missing, then ask your coding agent:"
    tk_say "  make a launch video for this project"
  fi
}

main "$@"
