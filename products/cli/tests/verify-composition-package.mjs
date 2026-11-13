import assert from 'node:assert/strict';
import { spawn } from './verification-process.mjs';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { inspectCompositionPackage } from '@motionharness/project-format';

const project = resolve(process.argv[2]), output = resolve(process.argv[3]);
await mkdir(output, { recursive: true });
const cli = resolve('products/cli/tests/native-verification-driver.mjs');
const executable = process.env.MH_CLI_EXECUTABLE ?? process.execPath;
const prefix = process.env.MH_CLI_EXECUTABLE ? [] : [cli];
const source = join(project, 'src/project.tsx'), original = await readFile(source);
const report = { status: 'running', steps: [] };
let child;
async function run(args) {
  return new Promise((resolve, reject) => {
    const process = spawn(executable, [...prefix, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }); let text = '';
    process.stdout.on('data', bytes => text += bytes); process.stderr.on('data', bytes => text += bytes);
    process.once('error', reject); process.once('exit', code => code === 0 ? resolve(JSON.parse(text)) : reject(new Error(text)));
  });
}
try {
  child = spawn(executable, [...prefix, 'open', project], { stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '', errors = '', session;
  child.stdout.on('data', bytes => text += bytes); child.stderr.on('data', bytes => errors += bytes);
  const deadline = Date.now() + 60000;
  while (!session && Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(errors || text);
    const line = text.split('\n').find(line => line.includes('project-opened'));
    if (line) session = JSON.parse(line); else await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(session, 'host ready');
  const state = await run(["inspect", "--view", "full", "--project", project]);
  const history = JSON.stringify(state.history);
  await writeFile(source, 'export const incomplete = <');
  const file = join(output, 'current.vmg');
  const result = await run(["pack", file, "--project", project]);
  assert.equal(result.workState, 'unverified');
  const packed = await inspectCompositionPackage(await readFile(file));
  assert.equal(Buffer.from(packed.files.get('work/src/project.tsx')).toString(), 'export const incomplete = <');
  assert.equal([...packed.files.keys()].some(path => path.includes('.mh')), false);
  assert.equal(JSON.stringify((await run(["inspect", "--view", "full", "--project", project])).history), history);
  const restored = join(output, 'opened');
  const opened = await run(["unpack", file, restored]);
  assert.equal(opened.dependencies.prepared, true);
  assert.deepEqual(await readFile(join(restored, 'pnpm-lock.yaml')), Buffer.from(packed.files.get('work/pnpm-lock.yaml')));
  await readFile(join(restored, 'node_modules/.pnpm/lock.yaml'));
  assert.equal(await readFile(join(restored, 'src/project.tsx'), 'utf8'), 'export const incomplete = <');
  report.steps.push('CLI exported actual broken source while Studio host remained active, preserved local history, and opened an independent current-work package');
  report.steps.push('opening in a directory without dependencies prepared the frozen dependency graph and preserved the exact packaged lockfile');
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = error.stack; process.exitCode = 1; }
finally {
  await writeFile(source, original);
  if (child && child.exitCode === null) await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Host shutdown timed out')); }, 20000);
    child.once('exit', () => { clearTimeout(timer); resolve(); }); child.kill('SIGTERM');
  });
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
}
