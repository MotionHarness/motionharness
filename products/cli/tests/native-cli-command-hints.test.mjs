import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execute, nativeFixture } from './native-harness.mjs';

const binary = process.env.MH_NATIVE_TEST_BINARY || fileURLToPath(new URL('../target/debug/MotionHarness', import.meta.url));
const sdk = process.env.MH_NATIVE_TEST_SDK || fileURLToPath(new URL('../../sdk', import.meta.url));
const standardSource = "export default function({root}) { root.style.background='#11bb77'; return {prepareFrame() {},dispose() {}}; }\n";
const proSource = "import {defineComponent,defineComposition} from '@motionharness/sdk';\n"
  + "import {createElement} from 'react';\n"
  + "const Scene=defineComponent({id:'scene',parameters:{},component(){return createElement('div',{style:{position:'absolute',inset:0,background:'#11bb77'}});}});\n"
  + "export default defineComposition({id:'composition',component:Scene,width:64,height:48,fps:10,duration:0.2});\n";

async function shell(command, env, cwd) {
  return execute(process.platform === 'win32' ? 'powershell.exe' : 'sh',
    process.platform === 'win32' ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command], env, cwd);
}

async function createProject(f, kind) {
  const project = join(f.root, kind + " film's $HOME");
  const args = ['new', project];
  if (kind === 'pro') {
    const localSdk = process.env.MH_NATIVE_TEST_SDK
      ? join(f.root, (await stat(sdk)).isDirectory() ? 'sdk' : 'sdk.tgz') : sdk;
    args.push('--type', 'pro', '--sdk', 'file:' + localSdk, '--no-install');
  }
  const created = JSON.parse(await execute(binary, args, f.env, f.root));
  if (kind === 'standard') {
    const config = JSON.parse(await readFile(join(project, created.config), 'utf8'));
    Object.assign(config, { width: 64, height: 48, fps: 10, duration: 0.2 });
    await writeFile(join(project, created.config), JSON.stringify(config));
    await writeFile(join(project, created.entry), standardSource);
  } else {
    await writeFile(join(project, created.entry), proSource);
    await execute('pnpm', ['install', '--ignore-workspace', '--ignore-scripts'], f.env, project);
  }
  const outside = join(f.root, 'independent-command-cwd');
  await mkdir(outside, { recursive: true });
  return { project, created, outside };
}

for (const kind of ['standard', 'pro']) {
  test(kind + ' new receipt keeps editing paths without repeating command hints', { timeout: 180000 }, async t => {
    const f = await nativeFixture(t, 'command-hints-' + kind);
    const { project, created, outside } = await createProject(f, kind);
    assert.equal(created.event, 'created');
    assert.equal(created.projectType, kind);
    assert.equal(created.nextSteps, undefined);
    assert.equal(typeof created.config, 'string');
    assert.equal(typeof created.entry, 'string');
    assert.equal((await stat(join(project, created.config))).isFile(), true);
    assert.equal((await stat(join(project, created.entry))).isFile(), true);
    assert.equal((await f.run('daemon', 'status')).running, false, 'creation only initializes files');
    const preview = JSON.parse(await execute(binary, ['preview', '--project', project, '--times', '[0]', '--contact-sheet'], f.env, outside));
    assert.equal(preview.complete, true);
    assert.equal(preview.frames.length, 1);
    assert.equal(preview.frames[0].time, 0);
    const output = join(project, '.tmp', 'output.mp4');
    const rendered = JSON.parse(await execute(binary, ['render', output, '--project', project], f.env, outside));
    assert.equal(rendered.saved, true);
    const media = JSON.parse(await execute(binary, ['preview', '--file', output], f.env, outside));
    assert.equal(media.width, 64);
    assert.equal(media.height, 48);
    assert.equal(media.fps, 10);
    assert.equal(media.frameCount, 2);
  });
}

test('render conflict retry preserves export inputs, output format and existing files across directories', { timeout: 180000 }, async t => {
  const f = await nativeFixture(t, 'render-retry');
  const { project, outside } = await createProject(f, 'standard');
  const output = join(project, '.tmp', "revision's $HOME.mp4");
  const next = join(project, '.tmp', "revision's $HOME-2.mp4");
  const final = join(project, '.tmp', "revision's $HOME-3.mp4");
  await mkdir(join(project, '.tmp'), { recursive: true });
  await writeFile(output, 'existing output must remain unchanged');
  await mkdir(next);
  if (process.platform !== 'win32') await symlink('missing', final);
  const expected = join(project, '.tmp', "revision's $HOME-" + (process.platform === 'win32' ? '3' : '4') + '.mp4');
  const options = { start: 0.1, duration: 0.1, width: 96, height: 64, fps: 10 };
  let retry;
  await assert.rejects(execute(binary, ['render', output, '--project', project, '--json', JSON.stringify(options),
    '--owner', "author's $HOME task", '--output-format', 'text'], f.env, outside), error => {
    assert.match(error.message, /Output already exists/);
    retry = error.message.split('Retry with a new output path:\n')[1]?.split('\n')[0].trim();
    assert(retry, 'failure includes an executable retry');
    assert.match(retry, /--output-format/);
    assert.match(retry, /--owner/);
    return true;
  });
  assert.equal((await f.run('daemon', 'status')).running, false, 'collision fails before preparing a project');
  const result = JSON.parse(await shell(retry, f.env, outside));
  assert.equal(result.saved, true);
  assert.equal(await readFile(output, 'utf8'), 'existing output must remain unchanged');
  assert.equal((await stat(next)).isDirectory(), true);
  const media = JSON.parse(await execute(binary, ['preview', '--file', expected], f.env, outside));
  assert.equal(media.width, 96);
  assert.equal(media.height, 64);
  assert.equal(media.fps, 10);
  assert.equal(media.frameCount, 1);
  assert(Math.abs(media.duration - 0.1) < 0.001);
});
