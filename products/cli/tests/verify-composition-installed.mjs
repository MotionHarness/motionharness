import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, join, delimiter } from 'node:path';
import { createRegistry } from './fixtures/registry.mjs';
import { nodeCommand } from '../../../scripts/node-command.mjs';
const executable = resolve(process.argv[2]), root = resolve(process.argv[3]);
await mkdir(root, { recursive: true });
const project = join(root, '中文 工程 & 测试');
const env = { ...process.env, MH_CACHE_DIR: join(root, 'cache'), MH_DAEMON_DIR: join(root, 'daemon'), MH_DEVICE_LIBRARY_PATH: join(root, 'device-assets'), MH_TELEMETRY_DATA_DIR: join(root, 'telemetry') }; delete env.NODE_PATH; delete env.MH_CLI_BRIDGE;
delete env.MH_FFMPEG; delete env.MH_FFPROBE;
const systemMedia = process.platform === 'linux';
if (!systemMedia) {
  const trap=join(root,'unusable-media-on-path');await mkdir(trap);
  for(const name of ['ffmpeg','ffprobe']){
    const file=join(trap,name+(process.platform==='win32'?'.exe':''));
    await writeFile(file,'#!/bin/sh\nexit 77\n');await chmod(file,0o755);
  }
  env.PATH=trap+delimiter+(env.PATH??env.Path??'');
}
delete env.Path;
const report = { status: 'running', steps: [] }; let session, registry;
async function command(program, args, cwd = root) {
  return new Promise((resolve, reject) => {
    const invocation=nodeCommand(program,args,{env});
    const process = spawn(invocation.program, invocation.args, { cwd, env, windowsHide:true, stdio: ['ignore', 'pipe', 'pipe'] }); let output = '';
    process.stdout.on('data', data => output += data); process.stderr.on('data', data => output += data);
    process.once('error', reject); process.once('exit', code => code === 0 ? resolve(output) : reject(new Error(`${program} ${args.join(' ')} (${code}): ${output}`)));
  });
}
const run = async args => JSON.parse(await command(executable, args));
async function launch(directory) {
  session = await run(["open", directory]);
  assert.equal(session.event, 'project-opened');
  assert((await fetch(session.urls[0])).ok);
}
async function stop() {
  if (!session) return;
  const deadline=Date.now()+30000;
  while(true){
    try { await run(["close",session.directory]);session=undefined;return; }
    catch(error){if(!/Project is busy/.test(error.message)||Date.now()>=deadline)throw error;await new Promise(resolve=>setTimeout(resolve,100));}
  }
}
try {
  const doctor = await run(['doctor', '--output-format', 'json']);
  assert.equal(doctor.resources.source, 'embedded');
  assert.equal(doctor.cli.identityError,undefined);
  assert.match(doctor.cli.hostIdentity,/^[a-f0-9]{64}$/);
  const suffix=process.platform==='win32'?'.exe':'';
  const mediaRoot = doctor.mediaTools.sources ? resolve(doctor.mediaTools.sources, '../..') : doctor.resources.root;
  for(const name of ['ffmpeg','ffprobe'])assert.equal(doctor.mediaTools[name],systemMedia ? name : join(mediaRoot,'media',name+suffix));
  const dependencies=JSON.parse(await readFile(join(doctor.resources.root,'package.json'),'utf8')).dependencies;
  assert(!dependencies['@motionharness/renderer']);assert(!dependencies['@mediabunny/aac-encoder']);assert(!dependencies.typescript);assert(!dependencies['@motionharness/builder']);assert(dependencies[`@typescript/typescript-${process.platform}-${process.arch}`]);
  if (systemMedia) {
    assert.equal(doctor.mediaTools.sources, null);
    await assert.rejects(stat(join(doctor.resources.root, 'media')), { code: 'ENOENT' });
  } else assert(await stat(join(doctor.mediaTools.sources ?? join(doctor.resources.root,'licenses/media'),'rebuild/sources.json')));
  registry = await createRegistry({ cliPackageJson: join(doctor.resources.root, 'package.json') });
  env.npm_config_registry = registry.url;
  await run(["new", project, "--type", "pro", "--no-install"]);
  const manifest = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));
  const candidate = await stat(join(doctor.resources.root, 'node/sdk-candidate.tgz')).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
  assert.equal(manifest.dependencies['@motionharness/sdk'], candidate ? 'file:./vendor/mh-sdk.tgz' : doctor.cli.version);
  await command('pnpm', ['install', '--ignore-workspace', '--ignore-scripts'], project);
  await launch(project);
  const state = await run(["inspect", "--view", "full", "--project", project]);
  const main = state.document.instances[state.document.rootInstanceId].values.main.$instance;
  const a = (await run(["checkpoint", 'create', 'Initial', "--project", project])).checkpoint.id;
  await run(["param", "set", main, 'text', "--value", JSON.stringify('Installed candidate'), "--project", project]);
  await run(["checkpoint", 'create', 'Edited', "--project", project]);
  await run(["checkpoint", "restore", a, "--project", project]);
  assert.equal((await run(["inspect", "--view", "full", "--project", project])).document.instances[main].values.text, '新品发布');
  await run(["preview", "--time", '.8', "--output", join(root, 'preview.png'), "--project", project]);
  const rendered = await run(["render", join(root, 'render.png'), "--json", JSON.stringify({ start: .8 }), "--project", project]);
  assert.equal(rendered.saved, true);
  const video = await run(["render", join(root, 'render.mp4'), "--project", project]);
  assert.equal(video.saved, true);
  assert.equal(video.progress.completed, state.document.settings.duration * state.document.settings.fps);
  const media=await run(['preview','--file',join(root,'render.mp4'),'--times','[0,0.1]','--contact-sheet','--output-dir',join(root,'encoded-preview')]);
  assert.equal(media.frames.length,2);assert(media.contactSheet);
  await run(["pack", join(root, 'current.vmg'), "--project", project]); await stop();
  const opened = join(root, 'opened'); await run(["unpack", join(root, 'current.vmg'), opened]);
  await launch(opened);
  await run(["render",join(root,'reopened.png'),"--json",JSON.stringify({start:.8}),"--project",opened]);
  assert.deepEqual(await readFile(join(root,'reopened.png')),await readFile(join(root,'render.png')));
  const restored = await run(["inspect", "--view", "full", "--project", opened]);
  assert.equal(restored.history.entries.length, 0);
  assert.equal(restored.document.instances[main].values.text, '新品发布');
  await run(["param", "set", main, 'text', "--value", JSON.stringify('Continue elsewhere'), "--project", opened]);
  report.steps.push('embedded native release created a portable SDK-backed project outside the repository, edited and restored Checkpoints, produced preview, real PNG and a full-duration MP4, packaged and reopened with frozen dependencies and no history, then continued editing');
  const sourcePath = join(opened, 'src/project.ts'), source = await readFile(sourcePath);
  const broken = 'export default <unfinished';
  await writeFile(sourcePath, broken);
  await run(["pack", join(root, 'unfinished.vmg'), "--project", opened]); await stop();
  const unfinished = join(root, 'unfinished');
  const imported = await run(["unpack", join(root, 'unfinished.vmg'), unfinished]);
  assert.equal(imported.workState, 'unverified');
  assert.equal(await readFile(join(unfinished, 'src/project.ts'), 'utf8'), broken);
  await writeFile(join(unfinished, 'src/project.ts'), source);
  await launch(unfinished);
  assert.equal((await run(["inspect", "--view", "full", "--project", unfinished])).document.instances[main].values.text, 'Continue elsewhere');
  await run(["checkpoint", 'create', 'Repaired after transfer', "--project", unfinished]);
  report.steps.push('unfinished current code travelled unchanged; after repair in the recipient directory the saved values remained and a new runnable Checkpoint was created');
  const standard=join(root,'standard');await run(['new',standard,'--type','standard','--no-install']);
  const standardVideo=await run(['render',join(root,'standard.mp4'),'--project',standard,'--json',JSON.stringify({duration:0.1,width:320,height:180,fps:30})]);
  assert.equal(standardVideo.saved,true);assert.equal(standardVideo.progress.completed,3);
  report.steps.push(systemMedia
    ? 'Linux native release exported Standard and Pro plus contact sheets using system FFmpeg and ffprobe'
    : 'native release excluded browser export/AAC WASM, supplied corresponding media sources, and exported Standard and Pro plus contact sheets while unusable ffmpeg/ffprobe commands shadowed PATH');
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = error.stack; process.exitCode = 1; }
finally {
  try{await stop();}catch(error){report.cleanupError=error.stack;process.exitCode=1;}
  try{await run(['daemon','stop']);}catch(error){report.daemonCleanupError=error.stack;process.exitCode=1;}
  await registry?.close();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
}
