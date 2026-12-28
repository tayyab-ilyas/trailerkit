// Finds a Chromium-based browser (Chrome, Edge, Chromium, Brave) to render with.
// BROWSER_PATH overrides the search.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

function candidates() {
  const env = process.env;
  if (process.platform === 'win32') {
    const roots = [env['PROGRAMFILES'], env['PROGRAMFILES(X86)'], env['LOCALAPPDATA']].filter(Boolean);
    const rel = [
      'Google/Chrome/Application/chrome.exe',
      'Microsoft/Edge/Application/msedge.exe',
      'Chromium/Application/chrome.exe',
      'BraveSoftware/Brave-Browser/Application/brave.exe',
    ];
    return roots.flatMap((r) => rel.map((p) => join(r, p)));
  }
  if (process.platform === 'darwin') {
    const apps = [
      'Google Chrome.app/Contents/MacOS/Google Chrome',
      'Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      'Chromium.app/Contents/MacOS/Chromium',
      'Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
    return ['/Applications', join(env.HOME ?? '', 'Applications')].flatMap((r) => apps.map((a) => join(r, a)));
  }
  return ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'];
}

function onPath(cmd) {
  try {
    return execFileSync('which', [cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

export function findBrowser() {
  if (process.env.BROWSER_PATH) return process.env.BROWSER_PATH;
  for (const c of candidates()) {
    if (c.includes('/') || c.includes('\\')) {
      if (existsSync(c)) return c;
    } else {
      const p = onPath(c);
      if (p) return p;
    }
  }
  throw new Error('No Chrome, Edge, Chromium or Brave found. Install one or set BROWSER_PATH.');
}

/**
 * Flags every launch needs on this machine. As root on Linux (a Docker container, most CI) Chromium
 * won't start with its sandbox, and has none to give there anyway: --no-sandbox. TRAILERKIT_NO_SANDBOX=1
 * asks for it elsewhere (a container that runs as another user without user namespaces).
 */
export function launchArgs(env = process.env, platform = process.platform, uid = process.getuid?.()) {
  return (platform === 'linux' && uid === 0) || env.TRAILERKIT_NO_SANDBOX === '1' ? ['--no-sandbox'] : [];
}
