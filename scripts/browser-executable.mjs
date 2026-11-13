import { accessSync, constants, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

function isExecutableFile(path, platform) {
  try {
    if(platform==='win32'&&win32.extname(path).toLowerCase()!=='.exe')return false;
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Resolve the same installed Chrome/Chromium for all browser checks.
 * Explicit overrides must be valid; never silently launch a different browser.
 * Options keep discovery tests independent of the host's installed browsers. */
export function findBrowserExecutable({
  env = process.env, platform = process.platform, home = homedir(),
  isExecutable = path => isExecutableFile(path, platform),
} = {}) {
  const path = platform === 'win32' ? win32 : posix;
  const searchPath = env.PATH ?? (platform === 'win32' ? env.Path : undefined) ?? '';
  const directories = searchPath.split(path.delimiter).filter(Boolean);
  const override = env.MH_BROWSER_PATH;
  if (override !== undefined) {
    if (override && isExecutable(override)) return override;
    if (override && path.basename(override) === override) {
      const executable = directories.map(directory => path.resolve(directory, override)).find(isExecutable);
      if (executable) return executable;
    }
    throw new Error(`MH_BROWSER_PATH is not an executable file or command on PATH: ${JSON.stringify(override)}. Set it to an installed Chrome or Chromium executable, or unset it to search PATH.`);
  }

  const names = platform === 'win32'
    ? ['chrome.exe', 'chromium.exe']
    : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'Google Chrome'];
  const candidates = names
    .flatMap(name => directories.map(directory => path.resolve(directory, name)));

  if (platform === 'darwin') {
    for (const directory of ['/Applications', path.join(home, 'Applications')]) {
      for (const name of ['Google Chrome', 'Chromium']) {
        candidates.push(path.join(directory, `${name}.app`, 'Contents', 'MacOS', name));
      }
    }
  } else if (platform === 'win32') {
    for (const directory of [env.LOCALAPPDATA, env.PROGRAMFILES, env['PROGRAMFILES(X86)']].filter(Boolean)) {
      candidates.push(
        path.join(directory, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(directory, 'Chromium', 'Application', 'chrome.exe'),
      );
    }
  }

  const executable = candidates.find(isExecutable);
  if (executable) return executable;
  throw new Error(`No executable Chrome or Chromium browser found. Install Chrome/Chromium on PATH (${names.join(', ')}), or set MH_BROWSER_PATH to its executable path.`);
}
