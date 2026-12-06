// The npm lifecycle must not wait for Studio, and headless/CI installs
// can always start it later with mh studio home.
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const desktop = process.platform === 'darwin' || process.platform === 'win32'
  || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
const globalInstall = process.env.npm_config_global === 'true';
if (desktop && globalInstall && !process.env.CI && !process.env.MH_SKIP_STUDIO_ON_INSTALL) {
  try {
    const launcher = fileURLToPath(new URL('./mh', import.meta.url));
    const child = spawn(process.execPath, [launcher, 'studio', 'home', '--first-install'], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.on('error', () => { /* mh studio home remains available */ });
    child.unref();
  } catch { /* Installation remains usable when the OS cannot open Studio. */ }
}
