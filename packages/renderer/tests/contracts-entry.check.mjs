import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
const root = fileURLToPath(new URL('..', import.meta.url));
test('generic Renderer contracts type-check with Node/ES libraries and no DOM element/canvas globals', async () => {
  const temporary = fileURLToPath(new URL('../../../.tmp/renderer-contracts/', import.meta.url));
  await mkdir(temporary, { recursive: true });
  const folder = await mkdtemp(join(temporary, 'consumer-'));
  try {
    await mkdir(join(folder, 'node_modules/@motionharness'), { recursive: true });
    await symlink(root, join(folder, 'node_modules/@motionharness/renderer'), process.platform === 'win32' ? 'junction' : 'dir');
    const file = join(folder, 'consumer.mts');
    await writeFile(file, `import type { Renderer, RenderJob, SceneSession, RenderArtifact } from '@motionharness/renderer/contracts';
import { createRenderJob } from '@motionharness/renderer/jobs';
const scene: SceneSession = { prepareFrame: async (_time, {signal}) => { if (signal.aborted) throw new Error('cancelled'); }, dispose() {} };
const artifact: RenderArtifact = { blob: new Blob(['data']), mimeType: 'application/test', format: 'test', width: 1, height: 1 };
const renderer: Renderer<SceneSession> = {
  capabilities: () => ({ id: 'non-dom', outputs: [{format:'test',mimeType:'application/test'}], available:true, issues:[], requiresForeground:false, requiresUserAction:false, maxConcurrentJobs:1 }),
  createJob: (source, request): RenderJob => createRenderJob({ run: async context => { await source.prepareFrame(request.start, {signal:context.signal}); return artifact; }, dispose: () => source.dispose() }),
};
// @ts-expect-error DOM element globals must not be pulled in transitively
let element: HTMLElement;
// @ts-expect-error Canvas is not required by the generic task contracts
let canvas: HTMLCanvasElement;
void [scene, renderer, element, canvas];
`);
    const compiler = createRequire(import.meta.url).resolve('typescript/bin/tsc');
    const compiled = spawnSync(process.execPath, [compiler, '--noEmit', '--strict', '--skipLibCheck', 'false', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--target', 'ES2022', '--lib', 'ES2023', '--types', 'node', file], { cwd: root, encoding: 'utf8', timeout: 30_000 });
    assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
test('generic Job entry runs in a real Node process without touching window/document', () => {
  const script = `for(const name of ['window','document','navigator'])Object.defineProperty(globalThis,name,{configurable:true,get(){throw new Error('DOM global accessed: '+name);}});
const {createRenderJob}=await import('@motionharness/renderer/jobs');
const task=createRenderJob({run:async()=>({blob:new Blob(['ok']),mimeType:'application/test',format:'test',width:1,height:1}),dispose(){}});task.start();const result=await task.done;if(result.status!=='completed')throw new Error(JSON.stringify(result));
try { await import('@motionharness/renderer/contracts'); throw new Error('Contracts must be type-only'); } catch(error){ if(error.code!=='ERR_PACKAGE_PATH_NOT_EXPORTED')throw error; }
console.log('generic-job-no-dom');`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8', timeout: 20_000 });
  assert.equal(child.status, 0, child.stdout + child.stderr); assert.match(child.stdout, /generic-job-no-dom/);
});
