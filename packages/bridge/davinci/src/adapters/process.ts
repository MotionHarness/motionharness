import { spawn } from 'node:child_process';
import { delimiter, dirname } from 'node:path';
import { BridgeError } from '../core/errors.js';

type RunOptions = { cwd?: string; input?: unknown; signal?: AbortSignal; timeoutMs?: number; maxBytes?: number; graceMs?: number };
export async function run(executable: string, args: string[], options: RunOptions = {}) {
  const result = await runBytes(executable, args, options);
  return { stdout: result.stdout.toString('utf8'), stderr: result.stderr };
}
export async function runBytes(executable: string, args: string[], options: RunOptions = {}) {
  if (options.signal?.aborted) throw new BridgeError('CANCELLED', '任务已取消。', 'process');
  return new Promise<{ stdout: Buffer; stderr: string }>((resolve, reject) => {
    const child = spawn(executable, args, { cwd: options.cwd, shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      env: { ...process.env, PATH: [dirname(process.execPath), process.env.PATH ?? ''].join(delimiter) } });
    const stdout: Buffer[] = [];
    let stdoutBytes = 0, stderr = '', failure: Error | undefined, exited = false, settled = false;
    let termTimer: ReturnType<typeof setTimeout> | undefined, killTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = (error: Error) => {
      if (failure) return;
      failure = error;
      // A descendant can retain pipes after the owned leader has exited.
      // Do not wait for another exit event which will never arrive.
      if (exited) { finish(child.exitCode, child.signalCode); return; }
      // Only this owned process receives SIGINT. Never use project-wide `mh render cancel`.
      child.kill('SIGINT');
      const grace = options.graceMs ?? 10000;
      termTimer = setTimeout(() => {
        failure = new BridgeError('PROCESS_OUTCOME_UNKNOWN', '子进程未确认正常取消，已终止本任务拥有的进程；MotionHarness 宿主结果需核对。', 'process');
        child.kill('SIGTERM');
      }, grace);
      killTimer = setTimeout(() => child.kill('SIGKILL'), grace * 2);
    };
    const abort = () => stop(new BridgeError('CANCELLED', '已向本任务启动的进程发送取消信号。', 'process'));
    options.signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => stop(new BridgeError('PROCESS_TIMEOUT', `${executable} 超时，进程结果需核对。`, 'process', false, {}, '保留原 taskId，先用 recover/check 读回实际结果；不要直接重复提交插入或应用请求。')), options.timeoutMs ?? 60000);
    const capture = (target: 'stdout' | 'stderr', chunk: Buffer | string) => {
      if (failure) return;
      if (target === 'stdout') { stdout.push(chunk as Buffer); stdoutBytes += chunk.length; } else stderr += chunk;
      if (stdoutBytes + Buffer.byteLength(stderr) > (options.maxBytes ?? 32 * 1024 * 1024)) stop(new BridgeError('PROCESS_OUTPUT_LIMIT', '子进程输出超出上限。', 'process'));
    };
    child.stdout.on('data', chunk => capture('stdout', chunk));
    child.stderr.setEncoding('utf8').on('data', chunk => capture('stderr', chunk));
    child.stdin.on('error', () => {});
    child.stdin.end(options.input === undefined ? undefined : JSON.stringify(options.input));
    child.on('error', error => { failure = new BridgeError('CAPABILITY_UNAVAILABLE', `无法运行 ${executable}: ${error.message}`, 'process', false, {}, '安装该依赖，或通过 MH_BRIDGE_* 环境变量指定可执行文件。'); });
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return; settled = true;
      clearTimeout(timer);
      clearTimeout(termTimer); clearTimeout(killTimer);
      options.signal?.removeEventListener('abort', abort);
      if (failure) {
        // Close only our descriptors. The process supervisor retains ownership
        // of the group and kills remaining descendants before releasing its lease.
        child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
        reject(failure);
      }
      else if (code !== 0) reject(new BridgeError('PROCESS_FAILED', `${executable} 执行失败。`, 'process', false, { code, signal, stderr: stderr.slice(-4000) }));
      else resolve({ stdout: Buffer.concat(stdout), stderr });
    };
    child.on('exit', (code, signal) => { exited = true; if (failure) finish(code, signal); });
    child.on('close', finish);
  });
}

export function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { throw new BridgeError('INVALID_ADAPTER_RESPONSE', '外部命令未返回完整 JSON。', 'adapter'); }
}
