import { spawn as spawnChild } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { nodeCommand } from '../../../scripts/node-command.mjs';

const driver = fileURLToPath(new URL('./native-verification-driver.mjs', import.meta.url));

// These legacy E2Es hold an "open" adapter alive until their child.kill call.
// Windows signals forcibly terminate Node, so request its real daemon cleanup
// through IPC instead. A disconnected parent follows the same cleanup path.
export function spawn(program, args, options = {}) {
  const invocation = nodeCommand(program, args, { env: options.env });
  const ownsDaemon = process.platform === 'win32' && args[0] && resolve(args[0]) === driver && args[1] === 'open';
  const child = spawnChild(invocation.program, invocation.args, {
    ...options,
    windowsHide: true,
    ...(ownsDaemon ? { detached: true, stdio: [...(options.stdio ?? ['ignore', 'pipe', 'pipe']), 'ipc'] } : {}),
  });
  if (ownsDaemon) {
    const kill = child.kill.bind(child);
    child.kill = signal => {
      if ((!signal || signal === 'SIGTERM' || signal === 'SIGINT') && child.connected) {
        child.send({ type: 'stop' }, error => { if (error && child.exitCode === null) kill('SIGKILL'); });
        return true;
      }
      return kill(signal);
    };
  }
  return child;
}
