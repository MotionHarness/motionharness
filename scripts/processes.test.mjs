import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { runProcesses } from './processes.mjs';

async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mh-processes-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
async function waitFor(check) {
  const deadline = Date.now() + 5000;
  while (!await check()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for child');
    await delay(10);
  }
}
const exists = path => access(path).then(() => true, () => false);
const command = (id, code, ...args) => ({ id, argv: [process.execPath, '-e', code, ...args] });

// Exercise the real argv/cwd/env transport, not a mocked spawn implementation.
test('process runner preserves literal arguments and removes signal handlers', async t => {
  const dir = await temporary(t), out = join(dir, 'out.json'), signals = new EventEmitter();
  const args = ['space separated', '$(false); `false`', "quote'\"value"];
  await runProcesses([command('argv', `require('fs').writeFileSync(process.argv[1], JSON.stringify({args:process.argv.slice(2),cwd:process.cwd(),env:process.env.MH_PROCESS_TEST}))`, out, ...args)], {
    cwd: dir, env: { ...process.env, MH_PROCESS_TEST: 'value' }, stdio: 'ignore', signalSource: signals,
  });
  const data = JSON.parse(await readFile(out));
  assert.deepEqual(data.args, args);
  assert.equal(data.env, 'value');
  // macOS may canonicalize /var to /private/var.
  assert(data.cwd.endsWith(dir.split('/').at(-1)));
  assert.equal(signals.listenerCount('SIGINT'), 0);
  assert.equal(signals.listenerCount('SIGTERM'), 0);
});

test('one failed companion stops the others and waits for graceful cleanup', { skip: process.platform === 'win32' }, async t => {
  const dir = await temporary(t), ready = join(dir, 'ready'), cleaned = join(dir, 'cleaned');
  await assert.rejects(runProcesses([
    command('service', `const fs=require('fs'); process.on('SIGTERM',()=>setTimeout(()=>{fs.writeFileSync(process.argv[2],'done');process.exit(0)},60));fs.writeFileSync(process.argv[1],'ready');setInterval(()=>{},1000)`, ready, cleaned),
    command('failure', `const fs=require('fs');setInterval(()=>{if(fs.existsSync(process.argv[1]))process.exit(7)},10)`, ready),
  ], { stdio: 'ignore' }), error => error.exitCode === 7);
  assert.equal(await readFile(cleaned, 'utf8'), 'done');
});

test('SIGINT reaches the process group and stopped leaders leave no descendants', { skip: process.platform === 'win32' }, async t => {
  const dir = await temporary(t), ready = join(dir, 'pids'), cleaned = join(dir, 'cleaned');
  const signals = new EventEmitter();
  const running = runProcesses([command('service', `
    const fs=require('fs'), {spawn}=require('child_process');
    const child=spawn(process.execPath,['-e',"process.on('SIGINT',()=>{});setInterval(()=>{},1000)"],{stdio:'ignore'});
    process.on('SIGINT',()=>setTimeout(()=>{fs.writeFileSync(process.argv[2],'done');process.exit(0)},60));
    fs.writeFileSync(process.argv[1],String(child.pid));setInterval(()=>{},1000);
  `, ready, cleaned)], { stdio: 'ignore', signalSource: signals });
  const result = running.catch(error => error);
  t.after(async () => { signals.emit('SIGTERM'); await result; });
  await waitFor(() => exists(ready));
  signals.emit('SIGINT');
  assert.equal((await result).exitCode, 130);
  assert.equal(await readFile(cleaned, 'utf8'), 'done');
  const pid = Number(await readFile(ready, 'utf8'));
  await waitFor(() => { try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; } });
  assert.equal(signals.listenerCount('SIGINT'), 0);
});

test('unresponsive services are killed after the grace period', { skip: process.platform === 'win32' }, async t => {
  const dir = await temporary(t), ready = join(dir, 'ready'), signals = new EventEmitter();
  const result = runProcesses([command('stubborn', `process.on('SIGTERM',()=>{});require('fs').writeFileSync(process.argv[1],'ready');setInterval(()=>{},1000)`, ready)], {
    stdio: 'ignore', signalSource: signals, killAfterMs: 80,
  }).catch(error => error);
  t.after(async () => { signals.emit('SIGTERM'); await result; });
  await waitFor(() => exists(ready));
  signals.emit('SIGTERM');
  assert.equal((await result).exitCode, 143);
  assert.equal(signals.listenerCount('SIGTERM'), 0);
});

test('spawn errors propagate and stop companion services', async () => {
  const signals = new EventEmitter();
  await assert.rejects(runProcesses([
    command('service', 'setInterval(()=>{},1000)'),
    { id: 'missing', argv: ['mh-intentionally-missing-executable'] },
  ], { stdio: 'ignore', signalSource: signals }), error => error.code === 'ENOENT' && error.exitCode === 1);
  assert.equal(signals.listenerCount('SIGINT'), 0);
});
