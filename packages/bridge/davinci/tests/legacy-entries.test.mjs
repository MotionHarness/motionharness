import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, readdir, lstat, chmod, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fixture } from './helpers.mjs';
import { Bridge } from '../dist/core/bridge.js';
import { execute } from '../dist/runner.js';
import { installNative, uninstallNative } from '../dist/native-install.js';
import { finishNativeInstall } from '../dist/native-transaction.js';
import { retireLegacyEntries, recognizeLegacyLauncher } from '../dist/legacy-entries.js';
const mac = {skip:process.platform !== 'darwin'};
const text = path => readFile(path,'utf8');
const lua = value => '"' + value.replace(/[\\"\x00-\x1f\x7f]/g,c=>c==='\\'?'\\\\':c==='"'?'\\"':'\\'+c.charCodeAt(0).toString().padStart(3,'0')) + '"';
function oldLua(template,workspace,version=1) {
  const values={NODE:'/fixture/node',CLI:`/fixture/legacy v${version}/bin/cli.js`,WORKSPACE:workspace,MH:'/fixture/mh',NODE_DIR:'/fixture'};
  return template.replace(/@@(NODE|CLI|WORKSPACE|MH|NODE_DIR)@@/g,(_token,key)=>lua(values[key]));
}
async function tree(root) {
  const result={};
  async function visit(path,relative='') {
    const info=await lstat(path);result[relative]={kind:info.isDirectory()?'directory':'file',mode:info.mode&0o777};
    if(info.isDirectory())for(const name of (await readdir(path)).sort())await visit(join(path,name),relative?relative+'/'+name:name);
    else result[relative].bytes=(await readFile(path)).toString('base64');
  }
  await visit(root);return result;
}
async function setup(t) {
  const f=await fixture(t),destination=join(f.root,'migrated');
  await execute({operation:'migrate',workspace:destination,input:{legacyWorkspace:f.bridge.store.root,apply:true},
    configRoot:join(f.root,'config'),componentRoot:join(f.root,'component'),cliPath:'/fixture/mh',workerMode:'manual'});
  const copy=new Bridge(destination,f.mh,f.host,f.media);
  for(const key of ['capabilities','selection','call','media','timeline'])f.host[key]=async()=>{throw new Error('Entry retirement must not call Resolve');};
  const root=join(f.root,'native'),componentRoot=join(root,'component'),resources=join(componentRoot,'resources');await mkdir(resources,{recursive:true});
  for(const name of ['menu-entry.py','legacy-forwarder.lua','legacy-inspector-v1.lua'])await writeFile(join(resources,name),await readFile(new URL('../resources/'+name,import.meta.url)));
  await writeFile(join(resources,'HotionHarnessStatus'),'fixture helper v1');
  const keys=['MH_DAVINCI_SCRIPTS_DIR','MH_DAVINCI_OFX_DIR','MH_DAVINCI_NATIVE_CONFIG'],saved={...process.env};
  Object.assign(process.env,{MH_DAVINCI_SCRIPTS_DIR:join(root,'menus'),MH_DAVINCI_OFX_DIR:join(root,'ofx'),MH_DAVINCI_NATIVE_CONFIG:join(root,'entry.json')});
  t.after(()=>{for(const key of keys){if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];}});
  const options={cliPath:'/fixture/mh',componentRoot,configRoot:join(root,'config'),workspace:destination};
  await installNative(options);
  const template=await text(join(resources,'legacy-inspector-v1.lua')),launcher=join(root,'shared/MHBridgeInspector.lua'),original=oldLua(template,f.bridge.store.root);
  await mkdir(dirname(launcher),{recursive:true});await writeFile(launcher,original);await chmod(launcher,0o644);
  const api={bridge:copy,cliPath:options.cliPath,componentRoot,configRoot:options.configRoot};
  const request={legacyWorkspace:f.bridge.store.root,launcherPath:launcher};
  return {...f,copy,destination,root:f.root,nativeRoot:root,resources,options,api,request,template,launcher,original,manifest:join(options.configRoot,'native-install.json'),helper:join(options.configRoot,'bin/HotionHarnessStatus')};
}
async function apply(f,preview) {
  preview??=await retireLegacyEntries(f.api,f.request);
  return retireLegacyEntries(f.api,{...f.request,apply:true,expectedFingerprint:preview.fingerprint});
}

test('entry retirement preview is completely read-only and an ordinary install never takes the old launcher',mac,async t=>{
  const f=await setup(t),before=await tree(f.root);
  const p=await retireLegacyEntries(f.api,f.request);
  assert.equal(p.applied,false);assert.equal(p.canApply,true);assert.equal(p.alreadyForwarded,false);
  assert.deepEqual(await tree(f.root),before);assert.equal(await text(f.launcher),f.original);
  await installNative({...f.options,workspace:join(f.root,'another-default')});
  assert.equal(await text(f.launcher),f.original);assert.equal(JSON.parse(await text(f.manifest)).legacyForwarder,undefined);
  await assert.rejects(readFile(p.backup),{code:'ENOENT'});
});

test('legacy forwarding uses the installed app helper after upgrading from a bare helper',mac,async t=>{
  const f=await setup(t),application=join(f.resources,'MotionHarnessBridge.app');
  const executable=join(application,'Contents/MacOS/MotionHarnessBridge');
  await mkdir(dirname(executable),{recursive:true});
  await writeFile(executable,'fixture app helper');await chmod(executable,0o755);
  await writeFile(join(application,'Contents/Info.plist'),'<plist><dict/></plist>');
  await rm(join(f.resources,'HotionHarnessStatus'));
  await installNative(f.options);
  await assert.rejects(readFile(f.helper),{code:'ENOENT'});
  const manifest=JSON.parse(await text(f.manifest));
  const helper=join(f.options.configRoot,'bin/MotionHarnessBridge.app/Contents/MacOS/MotionHarnessBridge');
  assert.equal(manifest.statusExecutable,helper);
  const result=await apply(f);
  assert.equal(result.applied,true);
  assert((await text(f.launcher)).includes(lua(helper)));
  await uninstallNative(f.options);
  assert.equal(await text(f.launcher),f.original);
});

test('only the exact legacy generator is recognized, including its literal escaping',mac,async t=>{
  const f=await setup(t),strange='/旧目录/"quote"/slash\\name/control\n';
  assert.equal(recognizeLegacyLauncher(f.template,Buffer.from(oldLua(f.template,strange))).WORKSPACE,strange);
  for(const customized of [f.original+'-- user change\n',f.original.replace('os.execute(command','print(command')]) {
    await writeFile(f.launcher,customized);const before=await tree(f.root);
    await assert.rejects(retireLegacyEntries(f.api,f.request),{code:'INSTALL_CONFLICT'});
    assert.deepEqual(await tree(f.root),before);
  }
});

test('explicit apply preserves both catalogs, records ownership and replays a lost acknowledgement without writes',mac,async t=>{
  const f=await setup(t),oldCatalog=await readFile(f.bridge.store.path('catalog.json')),newCatalog=await readFile(f.copy.store.path('catalog.json'));
  const preview=await retireLegacyEntries(f.api,f.request);
  await assert.rejects(retireLegacyEntries(f.api,{...f.request,apply:true}),{code:'VERSION_CONFLICT'});
  const result=await apply(f,preview),manifest=JSON.parse(await text(f.manifest));
  assert.equal(result.applied,true);assert.equal(result.reused,false);assert.equal(result.mcpRetired,false);
  assert.equal(await text(result.backup),f.original);assert.equal((await lstat(result.backup)).mode&0o777,0o600);
  assert.equal(manifest.legacyForwarder.workspace,f.destination);assert.equal(manifest.legacyForwarder.planFingerprint,preview.fingerprint);
  assert.equal(manifest.files.filter(file=>file.path===f.launcher).length,1);assert(!manifest.files.some(file=>file.path===result.backup));
  assert.match(await text(f.launcher),/^-- Motion Harness legacy entry forwarder v1/);
  assert.deepEqual(await readFile(f.bridge.store.path('catalog.json')),oldCatalog);assert.deepEqual(await readFile(f.copy.store.path('catalog.json')),newCatalog);
  const before=await tree(f.root);assert.equal((await apply(f,preview)).reused,true);assert.deepEqual(await tree(f.root),before);
});

test('repair preserves the registered workspace, recreates a missing owned forwarder and refuses a helper-less downgrade',mac,async t=>{
  const f=await setup(t),preview=await retireLegacyEntries(f.api,f.request);await apply(f,preview);
  const originalForwarder=await text(f.launcher),other=join(f.root,'new-default');
  await writeFile(join(f.resources,'HotionHarnessStatus'),'fixture helper v2');
  await rm(f.launcher);await installNative({...f.options,workspace:other});
  assert.equal(await text(f.launcher),originalForwarder);assert.equal(await text(f.helper),'fixture helper v2');
  const manifest=JSON.parse(await text(f.manifest));assert.equal(manifest.legacyForwarder.workspace,f.destination);
  assert.equal(JSON.parse(await text(manifest.nativeConfig)).workspace,other);
  assert.equal((await apply(f,preview)).reused,true);
  await rm(join(f.resources,'HotionHarnessStatus'));const before=await tree(f.root);
  await assert.rejects(installNative({...f.options,workspace:other}),{code:'INSTALL_CONFLICT'});assert.deepEqual(await tree(f.root),before);
});

test('uninstall restores exact original bytes and mode, retaining the private backup',mac,async t=>{
  const f=await setup(t),applied=await apply(f),result=await uninstallNative(f.options);
  assert.equal(result.legacyForwarder.restored,true);assert.equal(await text(f.launcher),f.original);
  assert.equal((await lstat(f.launcher)).mode&0o777,0o644);assert.equal(await text(applied.backup),f.original);
  assert.equal((await lstat(applied.backup)).mode&0o777,0o600);
  const manifest=JSON.parse(await text(f.manifest));assert.equal(manifest.legacyForwarder,undefined);assert(!manifest.files.some(file=>file.path===f.launcher));
  await assert.rejects(readFile(f.helper),{code:'ENOENT'});
});

test('retiring a later original at the same path preserves both historical backups',mac,async t=>{
  const f=await setup(t),first=await apply(f);await uninstallNative(f.options);
  const later=oldLua(f.template,f.bridge.store.root,2);await writeFile(f.launcher,later);await chmod(f.launcher,0o640);
  await installNative(f.options);assert.equal(await text(f.launcher),later);
  const second=await apply(f);assert.notEqual(second.backup,first.backup);
  assert.equal(await text(first.backup),f.original);assert.equal(await text(second.backup),later);
  await uninstallNative(f.options);assert.equal(await text(f.launcher),later);assert.equal((await lstat(f.launcher)).mode&0o777,0o640);
});

test('user edits to the forwarder, its permissions or backup block repair and uninstall before removing the helper',mac,async t=>{
  for(const kind of ['contents','mode','backup'])await t.test(kind,async st=>{
    const f=await setup(st),applied=await apply(f);
    if(kind==='contents')await writeFile(f.launcher,(await text(f.launcher))+'-- user customization\n');
    if(kind==='mode')await chmod(f.launcher,0o600);
    if(kind==='backup')await writeFile(applied.backup,'user modified backup');
    const before=await tree(f.root);
    await assert.rejects(installNative(f.options),{code:'INSTALL_CONFLICT'});assert.deepEqual(await tree(f.root),before);
    await assert.rejects(uninstallNative(f.options),{code:'INSTALL_CONFLICT'});assert.deepEqual(await tree(f.root),before);
    assert.equal(await text(f.helper),'fixture helper v1');
  });
});

test('old operation locks, active jobs and unknown jobs prevent entry takeover without interruption or writes',mac,async t=>{
  await t.test('held operation lock',async st=>{
    const f=await setup(st);
    await f.bridge.store.withLock('operations',async()=>{
      const before=await tree(f.root),preview=await retireLegacyEntries(f.api,f.request);
      assert.equal(preview.canApply,false);assert(preview.blockers.some(value=>value.code==='TASK_BUSY' && value.locks.includes('operations')));
      await assert.rejects(apply(f,preview),{code:'TASK_BUSY'});assert.deepEqual(await tree(f.root),before);
    });
  });
  for(const phase of ['queued','outcome-unknown'])await t.test(phase,async st=>{
    const f=await setup(st);await f.bridge.store.mutate(c=>{c.jobs['legacy-pending']={id:'legacy-pending',phase};});
    const before=await tree(f.root),preview=await retireLegacyEntries(f.api,f.request),code=phase==='queued'?'TASK_BUSY':'APPLY_OUTCOME_UNKNOWN';
    assert.equal(preview.canApply,false);assert(preview.blockers.some(value=>value.code===code));
    await assert.rejects(apply(f,preview),{code});assert.deepEqual(await tree(f.root),before);
  });
});

test('source or target catalog drift after preview rejects the stale takeover',mac,async t=>{
  for(const side of ['old','target'])await t.test(side,async st=>{
    const f=await setup(st),preview=await retireLegacyEntries(f.api,f.request),store=side==='old'?f.bridge.store:f.copy.store;
    await store.mutate(c=>{c.sources[f.source.id].name='changed after preview';});
    const before=await tree(f.root);await assert.rejects(apply(f,preview),{code:'VERSION_CONFLICT'});assert.deepEqual(await tree(f.root),before);
    assert.equal(await text(f.launcher),f.original);
  });
});

test('an interrupted component activation rolls the registered forwarder and config back together',mac,async t=>{
  const f=await setup(t);await apply(f);
  await writeFile(join(f.resources,'HotionHarnessStatus'),'fixture helper v2');const before=await tree(f.root);
  const previousConfig=process.env.MH_DAVINCI_NATIVE_CONFIG;
  process.env.MH_DAVINCI_NATIVE_CONFIG=join(f.nativeRoot,'replacement-entry.json');
  try {
    await installNative({...f.options,workspace:join(f.root,'another-default'),activationToken:randomUUID()});
    assert.match(await text(f.launcher),/replacement-entry\.json/);
    await finishNativeInstall(f.options.configRoot,false);
  } finally {process.env.MH_DAVINCI_NATIVE_CONFIG=previousConfig;}
  assert.deepEqual(await tree(f.root),before);
  assert.equal(await text(f.helper),'fixture helper v1');
});
