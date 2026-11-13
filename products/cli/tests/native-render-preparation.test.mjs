import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {access, mkdir, readFile, readlink, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PNG} from 'pngjs';
import {nativeFixture} from './native-harness.mjs';

const binary = fileURLToPath(new URL('../target/debug/MotionHarness', import.meta.url));
const scene = (color, delay = 0) => `export default ({root}) => ({async prepareFrame(t) {await new Promise(r => setTimeout(r, ${delay})); root.style.background = '${color}';}, dispose() {root.replaceChildren();}});`;
async function standard(f) {
  const directory = join(f.root, 'standard');
  await f.run('new', directory);
  await writeFile(join(directory, 'mh.json'), JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:64,height:48,duration:2,fps:4}));
  await writeFile(join(directory, 'src/scene.js'), scene('red'));
  return {directory, ...await f.run('open', directory)};
}
async function pixel(path) {
  const png = PNG.sync.read(await readFile(path));
  return [...png.data.subarray((24 * png.width + 32) * 4, (24 * png.width + 32) * 4 + 4)];
}
async function api(project, path, input) {
  const response = await fetch(`${project.sessionUrl}/api/${path}`, input === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
  return {ok:response.ok, body:await response.json()};
}

test('render rejects occupied destinations and invalid parents before opening a project', {timeout:30000}, async t => {
  const f = await nativeFixture(t, 'render-output-preflight');
  const directory = join(f.root, 'project');
  await f.run('new', directory);
  // Destination errors must win without trying to build this broken source.
  await writeFile(join(directory, 'src/scene.js'), 'export default ( => syntaxError');
  const output = join(f.root, 'existing video.mp4'), original = Buffer.from('preserved video');
  await writeFile(output, original);
  await assert.rejects(f.run('render', output, '--project', directory), /Output already exists:.*Choose a new output path/);
  assert.deepEqual(await readFile(output), original);

  const occupiedDirectory = join(f.root, 'directory.mp4');
  await mkdir(occupiedDirectory);
  await assert.rejects(f.run('render', occupiedDirectory, '--project', directory), /Output already exists/);
  const invalidParent = join(f.root, 'parent-is-a-file');
  await writeFile(invalidParent, 'preserved parent');
  await assert.rejects(f.run('render', join(invalidParent, 'video.mp4'), '--project', directory), /Inspect output|Create output directory/);
  assert.equal(await readFile(invalidParent, 'utf8'), 'preserved parent');

  if (process.platform !== 'win32') {
    const link = join(f.root, 'dangling.mp4');
    await symlink('missing.mp4', link);
    await assert.rejects(f.run('render', link, '--project', directory), /Output already exists/);
    assert.equal(await readlink(link), 'missing.mp4');
  }
  await assert.rejects(access(f.env.MH_DAEMON_DIR), {code:'ENOENT'});
  await assert.rejects(access(join(directory, '.mh/session.json')), {code:'ENOENT'});
});

test('render prepares changed Standard source and handoff files without preview', {timeout:120000}, async t => {
  const f = await nativeFixture(t, 'render-preparation'), p = await standard(f);
  await writeFile(join(p.directory, 'src/scene.js'), scene('blue', 800));
  const output = join(f.root, 'nested-output', 'new-source.png');
  await f.run('render', output, '--project', p.directory);
  assert.deepEqual(await pixel(output), [0,0,255,255]);
  const before = (await api(p, 'state')).body;
  await writeFile(join(p.directory, 'HANDOFF.md'), 'The latest scene is blue.\n');
  const handoff = join(f.root, 'after-handoff.png');
  await f.run('render', handoff, '--project', p.directory);
  assert.deepEqual(await pixel(handoff), [0,0,255,255]);
  const prepared = (await api(p, 'state')).body;
  assert.notEqual(prepared.sourceHash, before.sourceHash, 'documentation remains part of the complete source snapshot');
  await writeFile(join(p.directory, 'src/scene.js'), 'export default ( => syntaxError');
  const failed = join(f.root, 'invalid.png'), started = Date.now();
  await assert.rejects(f.run('render', failed, '--project', p.directory), /(?:Expected|Unexpected|syntax|Transform failed|Build failed)/i);
  assert(Date.now() - started < 30000, 'stable syntax errors must fail without waiting for the preparation deadline');
  await assert.rejects(access(failed));
  const state = (await api(p, 'state')).body;
  assert.equal(state.export.id, prepared.export.id, 'a compile failure must not create a job using the old image');
});

test('render preserves explicit version conflicts and leaves an existing export running', {timeout:120000}, async t => {
  const f = await nativeFixture(t, 'render-versions'), p = await standard(f);
  const old = (await api(p, 'state')).body;
  await writeFile(join(p.directory, 'src/scene.js'), scene('green', 500));
  const prepared = await api(p, 'exports/prepare', {});
  assert.equal(prepared.ok, true, JSON.stringify(prepared.body));
  const stale = await api(p, 'exports/start', {owner:'stale-caller',expectedBuildId:old.buildId,expectedRevision:old.document.revision,request:{format:'png'}});
  assert.equal(stale.ok, false);
  assert.match(stale.body.error, /Work changed before export/);
  const state = (await api(p, 'exports/prepare', {})).body;
  const started = await api(p, 'exports/start', {owner:'existing-job',expectedBuildId:state.buildId,expectedRevision:state.document.revision,request:{format:'mp4',duration:2,fps:4}});
  assert.equal(started.ok, true, JSON.stringify(started.body));
  await assert.rejects(f.run('render', join(f.root, 'second.png'), '--project', p.directory), /export is already running/i);
  const existing = (await api(p, `exports/${started.body.id}/state`)).body;
  assert.notEqual(existing.cancelRequested, true);
  const finished = await f.until(async () => {const job = (await api(p, `exports/${started.body.id}/state`)).body; return !job.locked && job;}, 'original export finishes', 60000);
  assert.equal(finished.phase, 'completed');
  await writeFile(join(p.directory, 'HANDOFF.md'), 'Changed after selecting the prepared source.\n');
  const raced = await api(p, 'exports/start', {owner:'changed-after-prepare',expectedBuildId:state.buildId,expectedRevision:state.document.revision,expectedSourceHash:state.sourceHash,request:{format:'png'}});
  assert.equal(raced.ok, false);
  assert.match(raced.body.error, /Work changed before export/);
  assert.equal((await api(p, 'exports/prepare', {})).ok, true);
  const staleHash = await api(p, 'exports/start', {owner:'stale-snapshot',expectedBuildId:state.buildId,expectedRevision:state.document.revision,expectedSourceHash:state.sourceHash,request:{format:'png'}});
  assert.equal(staleHash.ok, false);
  assert.match(staleHash.body.error, /Work changed before export/);
  const documentPath = join(p.directory, 'document.json');
  const document = JSON.parse(await readFile(documentPath, 'utf8'));
  document.title = 'Changed outside the session';
  await writeFile(documentPath, JSON.stringify(document));
  await assert.rejects(f.run('render', join(f.root, 'conflict.png'), '--project', p.directory), /Project data changed outside this session.*reload/);
  assert.equal((await api(p, 'state')).body.export.id, started.body.id);
});

test('interrupt during render preparation exits and cannot create a late export', {timeout:90000, skip:process.platform === 'win32'}, async t => {
  const f = await nativeFixture(t, 'render-prepare-cancel'), p = await standard(f);
  await writeFile(join(p.directory, 'src/scene.js'), scene('blue', 5000));
  const output = join(f.root, 'cancelled.png');
  const child = spawn(binary, ['render', output, '--project', p.directory], {env:f.env,stdio:['ignore','pipe','pipe']});
  let stderr = ''; child.stderr.on('data', bytes => stderr += bytes);
  t.after(() => {if (child.exitCode === null) child.kill('SIGKILL');});
  const exited = once(child, 'exit');
  await f.until(async () => (await api(p, 'state')).body.buildPhase === 'validating', 'slow source validation');
  // The CLI has opened the session and is waiting for the preparation RPC.
  // Allow its local HTTP connection to arrive before delivering the signal.
  await new Promise(resolve => setTimeout(resolve, 250));
  const start = Date.now(); child.kill('SIGINT');
  const [code] = await exited;
  assert.notEqual(code, 0);
  assert.match(stderr, /cancelled during workspace preparation/i);
  assert(Date.now() - start < 2000, 'cancellation does not wait for the blocking preparation RPC');
  await f.until(async () => {const state = (await api(p, 'state')).body; return state.sourceCurrent && state.buildsInFlight === 0;}, 'preparation eventually completes');
  const state = (await api(p, 'state')).body;
  assert.notEqual(state.export?.locked, true);
  assert.equal(state.export?.id, undefined, 'the cancelled CLI must never submit exports/start');
  await assert.rejects(access(output));
});

test('Pro render uses the same source preparation before selecting its version', {timeout:120000}, async t => {
  const f = await nativeFixture(t, 'render-pro-preparation');
  const source = color => `import {defineComponent,defineComposition} from '@motionharness/sdk'; const Scene=defineComponent({id:'scene',parameters:{},component(){return <div style={{width:64,height:48,background:'${color}'}}/>;}}); export default defineComposition({id:'prepared',component:Scene,width:64,height:48,duration:1,fps:4});`;
  const p = await f.project('pro', source('red'));
  await writeFile(join(p.directory, 'src/project.tsx'), source('blue'));
  await writeFile(join(p.directory, 'HANDOFF.md'), 'Updated Pro scene.\n');
  const output = join(f.root, 'pro.png');
  await f.run('render', output, '--project', p.directory);
  assert.deepEqual(await pixel(output), [0,0,255,255]);
});
