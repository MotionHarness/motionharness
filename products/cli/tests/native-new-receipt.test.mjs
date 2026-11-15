import assert from 'node:assert/strict';
import {test} from 'node:test';
import {access, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {isAbsolute, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execute, nativeFixture} from './native-harness.mjs';

const binary=fileURLToPath(new URL('../target/debug/MotionHarness',import.meta.url));

test('new returns readable config and entry paths without starting a daemon or overwriting files', async t=>{
  const temporary=fileURLToPath(new URL('../../../.tmp/native-tests/',import.meta.url));
  await mkdir(temporary,{recursive:true});
  const root=await mkdtemp(join(temporary,'mh-new-receipt-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const env={...process.env,MH_DAEMON_DIR:join(root,'daemon'),MH_TELEMETRY_DATA_DIR:join(root,'telemetry'),MH_TELEMETRY_ENDPOINT:''};
  const run=async(...args)=>JSON.parse(await execute(binary,args,env,root));
  for(const kind of ['standard','pro']) {
    for(const existingAssets of [false,true]) {
      const directory=join(root,`${kind}-${existingAssets ? 'assets' : 'fresh'}`);
      if(existingAssets) {
        await mkdir(join(directory,'assets'),{recursive:true});
        await writeFile(join(directory,'assets/original.svg'),'original asset');
        await writeFile(join(directory,'.gitignore'),'custom-rule\n');
        // Standard keeps only a custom .gitignore, so its missing .ignore is still created.
        if(kind==='pro') await writeFile(join(directory,'.ignore'),'custom-search-rule\n');
      }
      const created=await run('new',directory,'--type',kind,'--no-install');
      assert.equal(created.event,'created');
      assert.equal(created.directory,directory);
      assert.equal(created.projectType,kind);
      assert.equal(created.config,'mh.json');
      assert.equal(isAbsolute(created.entry),false,'entry is relative to directory');
      const configBytes=await readFile(join(created.directory,created.config));
      assert.equal(created.entry,JSON.parse(configBytes).entry);
      const entryBytes=await readFile(join(created.directory,created.entry));
      assert(entryBytes.length>0);
      if(kind==='standard') {
        assert.deepEqual(JSON.parse(await readFile(join(directory,'package.json'),'utf8')),{private:true,dependencies:{}});
        await assert.rejects(access(join(directory,'pnpm-lock.yaml')),{code:'ENOENT'});
        await assert.rejects(access(join(directory,'node_modules')),{code:'ENOENT'});
      }
      assert.equal((await run('daemon','status')).running,false);
      await assert.rejects(run('new',directory,'--type',kind,'--no-install'),/Project config already exists/);
      assert.deepEqual(await readFile(join(directory,created.config)),configBytes);
      assert.deepEqual(await readFile(join(directory,created.entry)),entryBytes);
      const ignoreRules='node_modules/\n.mh/\n.tmp/\n';
      if(existingAssets) {
        assert.equal(await readFile(join(directory,'assets/original.svg'),'utf8'),'original asset');
        assert.equal(await readFile(join(directory,'.gitignore'),'utf8'),'custom-rule\n');
        assert.equal(await readFile(join(directory,'.ignore'),'utf8'),kind==='pro'?'custom-search-rule\n':ignoreRules);
      } else {
        assert.equal(await readFile(join(directory,'.gitignore'),'utf8'),ignoreRules);
        assert.equal(await readFile(join(directory,'.ignore'),'utf8'),ignoreRules,'search tools skip dependencies outside a git repository');
      }
      if(!existingAssets) continue;
      const conflict=join(root,`${kind}-conflict`);
      await mkdir(join(conflict,'src'),{recursive:true});
      await writeFile(join(conflict,created.entry),'existing entry');
      await assert.rejects(run('new',conflict,'--type',kind,'--no-install'),/would overwrite/);
      assert.equal(await readFile(join(conflict,created.entry),'utf8'),'existing entry');
      assert.deepEqual(await readdir(conflict),['src']);
      await assert.rejects(access(join(conflict,created.config)),{code:'ENOENT'});
    }
  }
});

test('Standard creates a local package boundary beneath a parent using another pnpm store', {timeout:60000}, async t=>{
  const temporary=fileURLToPath(new URL('../../../.tmp/native-tests/',import.meta.url));
  await mkdir(temporary,{recursive:true});
  const root=await mkdtemp(join(temporary,'mh-new-package-boundary-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const env={...process.env,MH_DAEMON_DIR:join(root,'daemon'),MH_TELEMETRY_DATA_DIR:join(root,'telemetry'),MH_TELEMETRY_ENDPOINT:''};
  const parent=join(root,'parent'),project=join(parent,'child'),dependency=join(root,'local-dependency');
  await mkdir(dependency);
  await writeFile(join(dependency,'package.json'),JSON.stringify({name:'local-dependency',version:'1.0.0',main:'index.js'}));
  await writeFile(join(dependency,'index.js'),'module.exports = 42;\n');
  await mkdir(parent);
  await writeFile(join(parent,'package.json'),JSON.stringify({private:true,dependencies:{'local-dependency':`file:${dependency}`}}));
  const installArgs=['--ignore-workspace','--ignore-scripts','--offline'];
  await execute('pnpm',['install',...installArgs,'--store-dir',join(root,'parent-store')],env,parent);
  const parentFiles=await Promise.all(['package.json','pnpm-lock.yaml','node_modules/.modules.yaml'].map(name=>readFile(join(parent,name))));
  await execute(binary,['new',project],env,root);
  await execute('pnpm',['add',`file:${dependency}`,...installArgs,'--store-dir',join(root,'child-store')],env,project);
  for(const [index,name] of ['package.json','pnpm-lock.yaml','node_modules/.modules.yaml'].entries()) {
    assert.deepEqual(await readFile(join(parent,name)),parentFiles[index],`child pnpm add must preserve parent ${name}`);
  }
  const manifest=JSON.parse(await readFile(join(project,'package.json'),'utf8'));
  assert.equal(manifest.private,true);
  assert.deepEqual(Object.keys(manifest.dependencies),['local-dependency']);
  assert.equal(manifest.type,undefined,'initialization preserves the default Node helper-script mode');
  await access(join(project,'pnpm-lock.yaml'));
  assert.match(await readFile(join(project,'node_modules/.modules.yaml'),'utf8'),/child-store/);
  assert.equal(JSON.parse(await execute(binary,['daemon','status'],env,root)).running,false);
});

test('dependency-free Standard keeps its package boundary through preview and package re-export', {timeout:120000}, async t=>{
  const f=await nativeFixture(t,'standard-empty-dependencies');
  const project=join(f.root,'project'),reopened=join(f.root,'reopened');
  await f.run('new',project);
  const config=JSON.parse(await readFile(join(project,'mh.json'),'utf8'));
  Object.assign(config,{width:64,height:48,duration:0.2,fps:10});
  await writeFile(join(project,'mh.json'),JSON.stringify(config));
  await f.run('preview','--time','0','--output',join(f.root,'preview.png'),'--project',project);
  const rendered=await f.run('render',join(f.root,'video.mp4'),'--project',project);
  assert.equal(rendered.saved,true);
  const archive=join(f.root,'work.vmg');
  const packed=await f.run('pack',archive,'--project',project);
  assert.equal(packed.delivery.dependencies.required,false);
  const restored=await f.run('unpack',archive,reopened);
  assert.equal(restored.delivery.dependencies.required,false);
  assert.equal((await f.run('render',join(f.root,'reopened.png'),'--project',reopened)).saved,true);
  for(const directory of [project,reopened]) {
    assert.deepEqual(JSON.parse(await readFile(join(directory,'package.json'),'utf8')),{private:true,dependencies:{}});
    for(const path of ['node_modules','pnpm-lock.yaml']) {
      await assert.rejects(access(join(directory,path)),{code:'ENOENT'});
    }
  }
});

test('unfinished dependency fields report unknown requirement and can be repaired after unpack', {timeout:60000}, async t=>{
  const f=await nativeFixture(t,'dependency-diagnostic');
  const project=join(f.root,'project'),restored=join(f.root,'restored');
  await f.run('new',project);
  await writeFile(join(project,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:64,height:48,duration:0.2,fps:10}));
  const manifest='{"private":true,"dependencies":[]}';
  await writeFile(join(project,'package.json'),manifest);
  const archive=join(f.root,'unfinished.vmg');
  const packed=await f.run('pack',archive,'--project',project);
  assert.equal(packed.delivery.dependencies.required,null);
  assert.match(packed.delivery.dependencies.diagnostic,/package.json dependencies must be an object/);
  assert.equal(packed.integrity.verified,true);
  assert.equal(packed.delivery.dependencies.preparation,undefined);
  await assert.rejects(f.run('unpack',archive,restored),/package.json dependencies must be an object/);
  assert.equal(await readFile(join(restored,'package.json'),'utf8'),manifest,'failed preparation retains the original editable files');
  await assert.rejects(f.run('open',restored),/package.json dependencies must be an object/);
  await writeFile(join(restored,'package.json'),'{"private":true,"dependencies":{}}');
  assert.equal((await f.run('render',join(f.root,'repaired.png'),'--project',restored)).saved,true);
});
