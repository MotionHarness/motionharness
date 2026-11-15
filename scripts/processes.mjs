import { spawn } from 'node:child_process';
import { nodeCommand } from './node-command.mjs';
import { constants } from 'node:os';

const grouped = process.platform !== 'win32';
function signalChild(child, signal) {
  if (!child.pid) return;
  try {
    if (grouped) process.kill(-child.pid, signal);
    else if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}
function failure(id, code, signal) {
  return Object.assign(new Error(`${id} failed (${signal ?? code})`), {
    exitCode: signal ? 128 + (constants.signals[signal] ?? 1) : code || 1,
  });
}

/** Run one command, or a group of companion services. Any exit stops its companions.
 * A command's own `stdio` (for example a log file descriptor) overrides the shared one.
 * Forward interrupts to owned process groups and wait for children to close before settling.
 * argv stays an array: callers never construct shell command strings.
 */
export async function runProcesses(commands, {
  cwd, env = process.env, stdio = 'inherit', signalSource = process, killAfterMs = 5000,
} = {}) {
  const children = [];
  let stopping = false, result, escalation;
  function signalAll(signal) {
    for (const child of children) {
      try { signalChild(child, signal); }
      catch (error) { result ??= error; }
    }
  }
  function stop(error, signal = 'SIGTERM') {
    if (stopping) return;
    stopping = true;
    result = error;
    signalAll(signal);
    escalation = setTimeout(() => signalAll('SIGKILL'), killAfterMs);
    escalation.unref();
  }
  const interrupt = () => stop(failure('process group', null, 'SIGINT'), 'SIGINT');
  const terminate = () => stop(failure('process group', null, 'SIGTERM'), 'SIGTERM');
  signalSource.on('SIGINT', interrupt);
  signalSource.on('SIGTERM', terminate);
  const completions = [];
  try {
    for (const { id, argv: [program, ...args], stdio: own } of commands) {
      if (stopping) break;
      let child;
      try { const invocation=nodeCommand(program,args,{env}); child = spawn(invocation.program, invocation.args, { cwd, env, stdio: own ?? stdio, detached: grouped,windowsHide:true }); }
      catch (error) { stop(Object.assign(error, { exitCode: 1 })); break; }
      children.push(child);
      completions.push(new Promise(resolve => {
        child.once('error', error => stop(Object.assign(error, { exitCode: 1 })));
        child.once('close', (code, signal) => {
          // A finished leader must not leave descendants behind in its process group.
          if (grouped) {
            try { signalChild(child, 'SIGKILL'); }
            catch (error) { stop(Object.assign(error, { exitCode: 1 })); }
          }
          stop(code === 0 && !signal ? null : failure(id, code, signal));
          resolve();
        });
      }));
    }
    await Promise.all(completions);
    if (result) throw result;
  } finally {
    clearTimeout(escalation);
    signalSource.off('SIGINT', interrupt);
    signalSource.off('SIGTERM', terminate);
  }
}
