import { spawn } from 'node:child_process';
import { nodeCommand } from '../../../scripts/node-command.mjs';

/** Release tooling owns only children it starts, including helper process groups. */
export function command(program, args, { cwd, env = process.env, timeoutMs = 300000, capture = false, expectedCode = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const invocation=nodeCommand(program,args,{env});
    const child = spawn(invocation.program, invocation.args, { cwd, env, detached: process.platform !== 'win32', windowsHide:true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', cancelled, escalation;
    const stop = reason => {
      if (cancelled) return; cancelled = reason;
      // Rust must receive a catchable signal so it can reap its separately
      // grouped Node bridge before this wrapper settles.
      try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
      escalation = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }, 5000);
    };
    const interrupt = () => stop(new Error('Release operation interrupted'));
    const timer = setTimeout(() => stop(new Error(`${program} timed out`)), timeoutMs);
    process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
    child.stdout.on('data', bytes => { stdout += bytes; if (!capture) process.stdout.write(bytes); }); child.stderr.on('data', bytes => { stderr += bytes; if (!capture) process.stderr.write(bytes); });
    let spawnError; child.once('error', error => { spawnError = error; });
    child.once('close', (code, signal) => {
      clearTimeout(timer); clearTimeout(escalation); process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
      if (cancelled || spawnError || code !== expectedCode) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} reject(cancelled ?? spawnError ?? new Error(`${program} failed (${signal ?? code}): ${stderr}\n${stdout}`)); }
      else resolve({ stdout, stderr, code });
    });
  });
}
export function cleanEnvironment() { const env = { ...process.env }; delete env.NODE_OPTIONS; delete env.NODE_PATH; delete env.MH_CLI_BRIDGE; delete env.MH_CACHE_DIR; delete env.MH_RESOURCE_ARCHIVE; delete env.MH_RESOURCE_INDEX; env.npm_config_manage_package_manager_versions = 'false'; return env; }
