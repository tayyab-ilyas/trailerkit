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

/**
 * How long one call into the page may take. Puppeteer's default is 3 minutes, but a page builds its
 * whole generated score in one call, which takes minutes for a long video (about 7.5 min for a
 * 3-minute one on a laptop), so the render failed with "Runtime.callFunctionOn timed out".
 */
export const PROTOCOL_TIMEOUT = 30 * 60 * 1000;

/**
 * Opens a page to render or measure. It waits for the load event, then up to 10 s for the network to
 * go quiet. A page with many <video> clips can keep fetching ranges of them and never go quiet, and
 * waiting for that (networkidle0) failed its load after 30 s. The runtime's ready already waits for
 * every clip and the fonts, so the caller waits for window.trailerkit.ready next.
 */
export async function openUrl(page, url, { timeout = 60000 } = {}) {
  await page.goto(url, { waitUntil: 'load', timeout });
  await page.waitForNetworkIdle({ idleTime: 500, timeout: 10000 }).catch(() => {});
}
