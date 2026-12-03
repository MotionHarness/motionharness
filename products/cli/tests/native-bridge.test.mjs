import { completePackageFixture } from './fixtures/bridge-package.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, chmod, mkdir, mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const repository = fileURLToPath(new URL('../../..', import.meta.url));
const binary = join(repository, 'products/cli/target/debug/MotionHarness');
const component = join(repository, 'packages/bridge/davinci');

test('the optional bridge fetches the exact CLI version from the configured update registry', {timeout:15000,skip:process.platform==='win32'}, async t => {
  const temporary = join(repository, '.tmp/bridge-cli-tests');
  await mkdir(temporary, {recursive:true});
  const root = await mkdtemp(join(temporary, 'download-'));
  t.after(() => rm(root, {recursive:true,force:true}));
  const npm = join(root, 'npm'), npmArgs = join(root, 'npm-args.json');
  await writeFile(npm, '#!/usr/bin/env node\nimport("node:fs").then(({writeFileSync}) => { writeFileSync(process.env.MH_TEST_NPM_ARGS, JSON.stringify(process.argv.slice(2))); process.exitCode = 1; });\n');
  await chmod(npm, 0o755);
  const env = {...process.env, PATH:`${root}:${process.env.PATH}`, MH_TEST_NPM_ARGS:npmArgs,
    MH_BRIDGE_DIR:join(root,'components'), MH_SOFTWARE_UPDATE_DIR:join(root,'updates'),
    MH_TELEMETRY_DATA_DIR:join(root,'telemetry'), MH_NO_UPDATE_NOTIFIER:'1'};
  const run = (...args) => spawnSync(binary, args, {env,encoding:'utf8',timeout:10000});
  const version = JSON.parse(await readFile(join(repository, 'products/cli/package.json'), 'utf8')).version;
  const registry = 'http://127.0.0.1:4873';
  const channel = run('update','channel','set',registry,'--tag','internal');
  assert.equal(channel.status, 0, channel.stderr);
  const install = run('bridge','davinci','install');
  assert.match(install.stderr, /Optional component download failed/);
  const args = JSON.parse(await readFile(npmArgs, 'utf8'));
  assert(args.includes(`@motionharness/bridge-davinci@${version}`));
  assert.deepEqual(args.slice(-3), ['--registry', registry, `--@motionharness:registry=${registry}`]);
  assert.equal(run('update','channel','reset').status, 0);
  assert.match(run('bridge','davinci','install').stderr, /Optional component download failed/);
  const defaultArgs = JSON.parse(await readFile(npmArgs, 'utf8'));
  assert.equal(defaultArgs.at(-1), `@motionharness/bridge-davinci@${version}`);
});

test('optional bridge installation is isolated, repairable and preserves user modifications and associations', {timeout:30000,skip:process.platform!=='darwin'}, async t => {
  const temporary = join(repository, '.tmp/bridge-cli-tests'); await mkdir(temporary, {recursive:true});
  const root = await mkdtemp(join(temporary, 'installation-')); t.after(() => rm(root, {recursive:true,force:true}));
  const fakeResolve = join(root,'fake-resolve.mjs');
  await writeFile(fakeResolve, '#!/usr/bin/env node\nimport {existsSync} from \"node:fs\";\nif(!existsSync(process.argv[2]))process.exit(2);\nprocess.stdout.write(JSON.stringify({ok:true,result:{connected:false,reason:\"fixture offline\"}}));\n');
  await chmod(fakeResolve,0o755);
  const env = {...process.env, MH_BRIDGE_PYTHON:fakeResolve, MH_NO_UPDATE_NOTIFIER:'1', MH_TELEMETRY_ENDPOINT:'', MH_TELEMETRY_DATA_DIR:join(root,'telemetry'),
    MH_DAEMON_DIR:join(root,'daemon'), MH_BRIDGE_DIR:join(root,'components'), MH_DAVINCI_OFX_DIR:join(root,'ofx'), MH_DAVINCI_SCRIPTS_DIR:join(root,'scripts'), MH_DAVINCI_NATIVE_CONFIG:join(root,'native-entry.json')};
  const run = (...args) => {
    const result = spawnSync(binary, args, {env,encoding:'utf8',timeout:15000});
    assert.equal(result.status,0,result.stderr); return JSON.parse(result.stdout);
  };
  assert.deepEqual(run('bridge','davinci','status').bindings,[]);
  await assert.rejects(access(join(root,'components')), {code:'ENOENT'});
  const help=spawnSync(binary,['bridge','davinci','--help'],{env,encoding:'utf8'});assert.equal(help.status,0);assert.match(help.stdout,/install/);
  const incomplete = spawnSync(binary, ['bridge','davinci','install','--package',component], {env,encoding:'utf8',timeout:15000});
  assert.notEqual(incomplete.status, 0); assert.match(incomplete.stderr, /NATIVE_PACKAGE_INCOMPLETE/);
  await assert.rejects(access(join(root,'components/davinci/installation.json')), {code:'ENOENT'});
  await assert.rejects(access(join(root,'native-entry.json')), {code:'ENOENT'});
  const packageRoot = join(root, 'complete-package');
  await completePackageFixture(packageRoot);
  const configuredWorkspace = join(root, 'custom-workspace');
  const installed = run('bridge','davinci','install','--package',packageRoot,'--workspace',configuredWorkspace);assert.equal(installed.installed,true);assert.equal(installed.native.entry.automaticAttachment,false);
  assert.equal(installed.workspace, configuredWorkspace);
  assert.equal(installed.native.entry.menusInstalled,true);
  assert.equal(installed.native.entry.ofx,'manual-attachment');
  assert.equal(installed.native.complete,true);
  assert.equal(run('bridge','davinci','status').connected,false);
  const gui=spawnSync(binary,['bridge','davinci','status'],{env:{...env,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',MH_NODE:undefined},encoding:'utf8',timeout:15000});
  assert.equal(gui.status,0,gui.stderr); assert.equal(JSON.parse(gui.stdout).connected,false);
  const workspace = installed.workspace;await mkdir(workspace,{recursive:true});await writeFile(join(workspace,'source-preserved.txt'),'editable source');
  assert.equal(run('bridge','davinci','install','--package',packageRoot).workspace, configuredWorkspace);
  const activationBeforeDamage=JSON.parse(await readFile(join(root,'components/davinci/installation.json'),'utf8'));
  const damagedRunner=join(root,'components/davinci',activationBeforeDamage.package,'dist/runner.mjs');
  const originalRunner=await readFile(damagedRunner,'utf8'), damaged=originalRunner+'\n// retained damaged payload\n';
  await writeFile(damagedRunner,damaged);
  const catalogPath=join(configuredWorkspace,'catalog.json');
  const activeCatalog={schemaVersion:1,revision:0,sources:{},bindings:{},artifacts:{},idempotency:{},jobs:{'fixture-active':{phase:'queued'}}};
  await writeFile(catalogPath,JSON.stringify(activeCatalog));
  for(const args of [[],['--workspace',join(root,'other-workspace')]]){
    const blocked=spawnSync(binary,['bridge','davinci','install','--package',packageRoot,...args],{env,encoding:'utf8',timeout:15000});
    assert.notEqual(blocked.status,0);assert.match(blocked.stderr,/TASK_BUSY/);
    assert.equal(await readFile(damagedRunner,'utf8'),damaged);
  }
  await writeFile(catalogPath,JSON.stringify({...activeCatalog,jobs:{}}));
  const repairedPayload=run('bridge','davinci','install','--package',packageRoot);
  assert.equal(repairedPayload.workspace,configuredWorkspace);assert.equal(typeof repairedPayload.quarantinedPackage,'string');
  assert(repairedPayload.quarantinedPackage.startsWith(join(root,'components/davinci/quarantine/')));
  assert.equal(await readFile(join(repairedPayload.quarantinedPackage,'dist/runner.mjs'),'utf8'),damaged);
  assert.equal(await readFile(damagedRunner,'utf8'),originalRunner);
  assert.equal(await readFile(join(workspace,'source-preserved.txt'),'utf8'),'editable source');
  assert.equal(run('bridge','davinci','status').entry.menusInstalled,true);
  const connectionBefore = await readFile(join(root, 'native-entry.json'));
  await writeFile(catalogPath, JSON.stringify(activeCatalog));
  const busyRepair = spawnSync(binary, ['bridge','davinci','doctor','--json',JSON.stringify({repairConnection:true})], {env,encoding:'utf8',timeout:15000});
  assert.notEqual(busyRepair.status, 0); assert.match(busyRepair.stderr, /TASK_BUSY/);
  assert.deepEqual(await readFile(join(root, 'native-entry.json')), connectionBefore);
  await writeFile(catalogPath, JSON.stringify({...activeCatalog,jobs:{}}));
  const repairedConnection = run('bridge','davinci','doctor','--json',JSON.stringify({repairConnection:true}));
  assert.equal(repairedConnection.repaired, true);
  assert.equal(repairedConnection.connected, false); // refreshed launcher is not a live Resolve connection
  assert.equal(repairedConnection.restartResolveRequired, false);
  assert.equal(await readFile(join(workspace,'source-preserved.txt'),'utf8'),'editable source');
  const script=join(root,'scripts','编辑工程.py'),contents=await readFile(script,'utf8');assert(contents.includes('"edit"'));assert(!contents.includes('__HOTION_'));
  const nativeConfig=JSON.parse(await readFile(join(root,'native-entry.json'),'utf8'));assert.equal((await stat(nativeConfig.statusExecutable)).mode&0o777,0o755);
  // Missing menus can be repaired from the verified pinned package offline.
  await rm(script);
  const offline=spawnSync(binary,['bridge','davinci','install'],{env:{...env,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},encoding:'utf8',timeout:15000});
  assert.equal(offline.status,0,offline.stderr);assert.equal(await readFile(script,'utf8'),contents);
  const activation=JSON.parse(await readFile(join(root,'components/davinci/installation.json'),'utf8'));
  await access(join(root,'components/davinci',activation.package,'README.md'));
  assert.equal(run('bridge','davinci','install','--package',packageRoot).installed,true);
  await writeFile(script,contents+'\n# User customization\n');
  const rejected=spawnSync(binary,['bridge','davinci','install','--package',packageRoot],{env,encoding:'utf8'});assert.notEqual(rejected.status,0);assert.match(rejected.stderr,/INSTALL_CONFLICT/);
  const removed = run('bridge','davinci','uninstall');assert.equal(removed.installed,false);assert(removed.retained.includes(script));
  assert.match(await readFile(script,'utf8'),/User customization/);assert.equal(await readFile(join(workspace,'source-preserved.txt'),'utf8'),'editable source');
  assert.equal(run('bridge','davinci','status').installed,false);
  const description=run('describe','bridge.davinci.send');assert.equal(description.optionalComponent,'davinci');assert(description.cliRequestSchema.required.includes('idempotencyKey'));
});

test('an interrupted inline runner reaps native descendants while detached task workers survive', { timeout: 20000, skip: process.platform === 'win32' }, async t => {
  const temporary = join(repository, '.tmp/bridge-cli-tests'); await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(join(temporary, 'lease-')); t.after(() => rm(root, { recursive: true, force: true }));
  const packageRoot = join(root, 'package'); await mkdir(join(packageRoot, 'dist'), { recursive: true });
  const script = `import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
let input='';for await(const bytes of process.stdin)input+=bytes;const request=JSON.parse(input);
if(request.operation==='install'){console.log(JSON.stringify({ok:true,result:{installed:true}}));}
else{await mkdir(request.workspace,{recursive:true});
const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
const worker=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',detached:true});worker.unref();
await writeFile(join(request.workspace,'owned-pids.json'),JSON.stringify({child:child.pid,worker:worker.pid}));setInterval(()=>{},1000);}
`;
  await writeFile(join(packageRoot, 'dist/runner.mjs'), script);
  const cliVersion = JSON.parse(await readFile(join(repository, 'products/cli/package.json'), 'utf8')).version;
  await writeFile(join(packageRoot, 'bridge-manifest.json'), JSON.stringify({ schemaVersion: 1, protocol: 1, name: '@motionharness/bridge-davinci', version: 'fixture', cliVersion,
    files: [{ path: 'dist/runner.mjs', sha256: createHash('sha256').update(script).digest('hex') }] }));
  const env = { ...process.env, MH_BRIDGE_DIR: join(root, 'components'), MH_TELEMETRY_ENDPOINT: '', MH_TELEMETRY_DATA_DIR: join(root, 'telemetry'), MH_NO_UPDATE_NOTIFIER: '1' };
  const installed = spawnSync(binary, ['bridge', 'davinci', 'install', '--package', packageRoot], { env, encoding: 'utf8', timeout: 10000 });
  assert.equal(installed.status, 0, installed.stderr);
  const workspace = JSON.parse(installed.stdout).workspace;
  const request = spawn(binary, ['bridge', 'davinci', 'status'], { env, stdio: 'ignore' });
  let pids;
  t.after(() => { request.kill('SIGKILL'); for (const pid of Object.values(pids ?? {})) { try { process.kill(pid, 'SIGKILL'); } catch {} } });
  const until = async check => { const end = Date.now() + 5000; while (Date.now() < end) { if (await check()) return; await new Promise(done => setTimeout(done, 20)); } throw new Error('Owned process did not settle'); };
  await until(async () => { pids = await readFile(join(workspace, 'owned-pids.json'), 'utf8').then(JSON.parse).catch(() => undefined); return pids; });
  request.kill('SIGKILL');
  await until(() => { try { process.kill(pids.child, 0); return false; } catch (error) { if (error.code !== 'ESRCH') throw error; return true; } });
  assert.doesNotThrow(() => process.kill(pids.worker, 0));
});

test('component compatibility diagnostics never load incompatible code and retain exact legacy contracts',{timeout:15000},async t=>{
  const temporary=join(repository,'.tmp/bridge-cli-tests');await mkdir(temporary,{recursive:true});const directory=await mkdtemp(join(temporary,'compatibility-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const root=join(directory,'components/davinci'),packageRoot=join(root,'versions/fixture');await mkdir(join(packageRoot,'dist'),{recursive:true});
  const runner='throw new Error("incompatible runner must not execute");\n';await writeFile(join(packageRoot,'dist/runner.mjs'),runner);
  const version=JSON.parse(await readFile(join(repository,'products/cli/package.json'),'utf8')).version;
  const env={...process.env,MH_BRIDGE_DIR:join(directory,'components'),MH_NODE:join(directory,'missing-node'),MH_TELEMETRY_ENDPOINT:'',MH_TELEMETRY_DATA_DIR:join(directory,'telemetry'),MH_NO_UPDATE_NOTIFIER:'1'};
  const writeInstallation=async extra=>{const manifest={schemaVersion:1,protocol:1,name:'@motionharness/bridge-davinci',version:'fixture',cliVersion:version,
    files:[{path:'dist/runner.mjs',sha256:createHash('sha256').update(runner).digest('hex')}],...extra};await writeFile(join(packageRoot,'bridge-manifest.json'),JSON.stringify(manifest));
    await writeFile(join(root,'installation.json'),JSON.stringify({protocol:1,component:'davinci',version:'fixture',package:'versions/fixture',manifestSha256:createHash('sha256').update(JSON.stringify(manifest)).digest('hex'),workspace:join(directory,'workspace')}));};
  const probe=()=>{const r=spawnSync(binary,['--internal-bridge-compatibility'],{env,encoding:'utf8',timeout:5000});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
  await writeInstallation({});assert.equal(probe().component.available,true);await assert.rejects(access(join(directory,'telemetry')),{code:'ENOENT'});await assert.rejects(access(join(root,'install.lock')),{code:'ENOENT'});
  for(const[extra,code]of[[{cliVersion:'99.0.0'},'COMPONENT_INCOMPATIBLE'],[{protocol:2},'COMPONENT_INCOMPATIBLE'],[{cliRange:{minInclusive:'0.0.0'}},'COMPONENT_INVALID']]){
    await writeInstallation(extra);const before=await readFile(join(root,'installation.json'));const report=probe();assert.equal(report.component.installed,true);assert.equal(report.component.available,false);assert.equal(report.component.code,code);assert.equal(report.component.repairCommand,'mh bridge davinci install');
    for(const action of['status','doctor']){const r=spawnSync(binary,['bridge','davinci',action],{env,encoding:'utf8',timeout:5000});assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).code,code);}
    assert.deepEqual(await readFile(join(root,'installation.json')),before);
  }
  await writeInstallation({cliVersion:'0.0.1',cliRange:{minInclusive:'0.0.0',maxExclusive:'99.0.0'}});assert.equal(probe().component.available,true);
  await writeFile(join(root,'native-install.pending.json'),'{"schemaVersion":1,"token":"pending-fixture"}');assert.equal(probe().component.code,'INSTALLATION_REPAIR_REQUIRED');assert.equal(probe().component.installationPending,true);
  const blocked=spawnSync(binary,['bridge','davinci','edit'],{env,encoding:'utf8',timeout:5000});assert.notEqual(blocked.status,0);assert.match(blocked.stderr,/INSTALLATION_REPAIR_REQUIRED/);
  await rm(join(root,'installation.json'));const partial=probe();assert.equal(partial.component.installed,false);assert.equal(partial.component.installationPending,true);
});

test('interrupted native publication retains its lease and repairs before activating a replacement', {timeout:30000,skip:process.platform!=='darwin'}, async t => {
  const temporary=join(repository,'.tmp/bridge-cli-tests'); await mkdir(temporary,{recursive:true});
  const root=await mkdtemp(join(temporary,'interrupted-install-'));
  const env={...process.env,MH_NODE:process.execPath,MH_BRIDGE_DIR:join(root,'components'),MH_DAVINCI_SCRIPTS_DIR:join(root,'scripts'),
    MH_DAVINCI_NATIVE_CONFIG:join(root,'native-entry.json'),MH_DAVINCI_OFX_DIR:join(root,'ofx'),MH_DAEMON_DIR:join(root,'daemon'),
    MH_TELEMETRY_ENDPOINT:'',MH_TELEMETRY_DATA_DIR:join(root,'telemetry'),MH_NO_UPDATE_NOTIFIER:'1',MH_TEST_INSTALL_MARKER:join(root,'marker.json')};
  let child,pids;
  const alive=pid=>{try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}};
  const until=async check=>{const end=Date.now()+7000;while(Date.now()<end){if(await check())return;await new Promise(done=>setTimeout(done,25));}throw new Error('Owned install fixture did not settle');};
  t.after(async()=>{
    try{if(pids?.guard)process.kill(pids.guard,'SIGCONT');}catch{}
    child?.kill('SIGKILL');
    for(const pid of Object.values(pids??{})){try{process.kill(pid,'SIGKILL');}catch{}}
    await until(()=>Object.values(pids??{}).every(pid=>!alive(pid)));
    await rm(root,{recursive:true,force:true});
  });
  const pack=async(name,hold)=>{
    const directory=join(root,name),manifest=await completePackageFixture(directory,name);
    if(hold){
      const path=join(directory,'dist/runner.mjs');
      // Intercept only this disposable package's successful install reply. The
      // real installer has published its files, but the CLI has not activated.
      const prelude=`import{writeFileSync as fixtureWrite}from'node:fs';
const fixtureOutput=process.stdout.write.bind(process.stdout);process.stdout.write=(bytes,...args)=>{let value;try{value=JSON.parse(String(bytes))}catch{}if(value?.ok&&value.result?.entry){fixtureWrite(process.env.MH_TEST_INSTALL_MARKER,JSON.stringify({node:process.pid,guard:process.ppid}));setInterval(()=>{},1000);return true;}return fixtureOutput(bytes,...args);};\n`;
      const bytes=prelude+await readFile(path,'utf8');await writeFile(path,bytes);
      manifest.files.find(entry=>entry.path==='dist/runner.mjs').sha256=createHash('sha256').update(bytes).digest('hex');
    }
    await writeFile(join(directory,'bridge-manifest.json'),JSON.stringify(manifest));return directory;
  };
  const first=await pack('v1',false),second=await pack('v2',true);
  const run=(...args)=>spawnSync(binary,['bridge','davinci',...args],{env,encoding:'utf8',timeout:10000});
  const installed=run('install','--package',first);assert.equal(installed.status,0,installed.stderr);
  const config=JSON.parse(await readFile(env.MH_DAVINCI_NATIVE_CONFIG,'utf8'));
  const activation=join(root,'components/davinci/installation.json');
  const original=await readFile(activation),oldHelper=await readFile(config.statusExecutable);
  child=spawn(binary,['bridge','davinci','install','--package',second],{env,stdio:'ignore'});
  await until(async()=>{pids=await readFile(env.MH_TEST_INSTALL_MARKER,'utf8').then(JSON.parse).catch(()=>null);return pids;});
  assert.notDeepEqual(await readFile(config.statusExecutable),oldHelper);
  assert.deepEqual(await readFile(activation),original);
  process.kill(pids.guard,'SIGSTOP');child.kill('SIGKILL');
  await until(()=>child.exitCode!==null||child.signalCode!==null);
  for(const args of [['uninstall'],['install','--package',first]]){
    const blocked=run(...args);assert.notEqual(blocked.status,0);assert.match(blocked.stderr,/TASK_BUSY/);
  }
  assert(alive(pids.node));process.kill(pids.guard,'SIGCONT');
  await until(()=>Object.values(pids).every(pid=>!alive(pid)));
  const pending=join(root,'components/davinci/native-install.pending.json');await access(pending);
  const repaired=run('install','--package',first);assert.equal(repaired.status,0,repaired.stderr);
  assert.deepEqual(await readFile(config.statusExecutable),oldHelper);
  await assert.rejects(access(pending),{code:'ENOENT'});
  const final=JSON.parse(await readFile(activation,'utf8')),before=JSON.parse(original);
  assert.equal(final.package,before.package);assert.equal(final.workspace,before.workspace);
});
