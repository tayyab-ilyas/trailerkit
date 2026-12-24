# trailerkit installer for Windows (PowerShell 5.1 or 7). In your project's root:
#
#   irm https://raw.githubusercontent.com/tayyab-ilyas/trailerkit/main/install.ps1 | iex
#
# It checks for Node 22.12+, installs trailerkit's agent skill and runtime into the project with
# `npx @txyyxb/trailerkit@latest init`, and runs `trailerkit doctor`. It never installs Node, never
# asks for admin rights and downloads nothing itself (npx fetches the package from npm). Nothing is
# added to your package.json.
#
#   $env:TRAILERKIT_DIR   the project to install into (default: the current directory)
#   $env:TRAILERKIT_PKG   for testing only: the package npx runs, such as a local `npm pack` tarball
#                         (default: @txyyxb/trailerkit@latest)
#
# Everything runs from Install-Trailerkit, called on the last line, so a partial download does nothing.

function Write-TkError([string]$Message) {
    Write-Host "trailerkit: $Message" -ForegroundColor Red
}

# Ends the install with exit code 1: exits a script run as a file, and sets $LASTEXITCODE under iex
# (where exit would close the user's window).
function Stop-TkInstall {
    $global:LASTEXITCODE = 1
    if ($PSCommandPath) { exit 1 }
}

function Write-TkNodeHelp([string]$Reason) {
    Write-TkError $Reason
    Write-TkError 'trailerkit needs Node 22.12 or newer. Install it, then run this again:'
    Write-TkError '  https://nodejs.org/en/download'
    Write-TkError '  or: winget install OpenJS.NodeJS.LTS, or with a version manager: fnm install 22, nvm install 22'
}

function Install-Trailerkit {
    $pkg = '@txyyxb/trailerkit@latest'
    if ($env:TRAILERKIT_PKG) { $pkg = $env:TRAILERKIT_PKG }
    $dir = (Get-Location).Path
    if ($env:TRAILERKIT_DIR) { $dir = $env:TRAILERKIT_DIR }

    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        Write-TkNodeHelp 'Node is not installed (no node on PATH).'
        Stop-TkInstall; return
    }
    $v = (& node -p 'process.versions.node' 2>$null | Out-String).Trim()
    if ($v -notmatch '^\d+\.\d+\.\d+') {
        Write-TkNodeHelp "Could not read Node's version."
        Stop-TkInstall; return
    }
    if ([version]$Matches[0] -lt [version]'22.12.0') {
        Write-TkNodeHelp "Node $v is too old."
        Stop-TkInstall; return
    }
    # npx.cmd, not npx.ps1: the script shim can be blocked by the execution policy
    $npx = Get-Command npx.cmd -ErrorAction SilentlyContinue
    if (-not $npx) { $npx = Get-Command npx -ErrorAction SilentlyContinue }
    if (-not $npx) {
        Write-TkError "Node $v is installed but npx is not on PATH. Reinstall Node from https://nodejs.org (npx comes with npm)."
        Stop-TkInstall; return
    }
    Write-Host "Node $v"

    if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
        Write-TkError "Not a directory: $dir"
        Stop-TkInstall; return
    }

    Write-Host "Installing trailerkit into $dir ..."
    & $npx.Source -y --package $pkg trailerkit init $dir | Out-Host
    if ($LASTEXITCODE -ne 0) {
        Write-TkError 'init failed (see above).'
        Stop-TkInstall; return
    }

    if (Get-Command claude -ErrorAction SilentlyContinue) {
        Write-Host ''
        Write-Host "Claude Code is installed. To use trailerkit's MCP server there too, run:"
        Write-Host '  claude mcp add trailerkit -- npx -y @txyyxb/trailerkit mcp'
    }

    Write-Host ''
    & $npx.Source -y --package $pkg trailerkit doctor $dir | Out-Host
    $ready = $LASTEXITCODE -eq 0
    Write-Host ''
    if ($ready) {
        Write-Host 'Next: ask your coding agent: make a launch video for this project'
    } else {
        Write-Host 'trailerkit is installed. Fix what doctor lists as missing, then ask your coding agent:'
        Write-Host '  make a launch video for this project'
    }
    $global:LASTEXITCODE = 0
}

Install-Trailerkit
