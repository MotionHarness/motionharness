import { writeTestProject } from './test-project.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn} from 'node:child_process';
import {access, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execute, nativeFixture} from './native-harness.mjs';

const binary=process.env.MH_NATIVE_TEST_BINARY||fileURLToPath(new URL('../target/debug/MotionHarness',import.meta.url));
const sdk=process.env.MH_NATIVE_TEST_SDK||fileURLToPath(new URL('../../sdk',import.meta.url));
function command(args,env,cwd,input){return new Promise((resolve,reject)=>{
  const child=spawn(binary,args,{env,cwd,stdio:['pipe','pipe','pipe']});let stdout='',stderr='';
  child.stdout.on('data',value=>stdout+=value);child.stderr.on('data',value=>stderr+=value);
  child.on('error',reject);child.on('close',code=>code===0?resolve(stdout):reject(new Error(stderr)));
  child.stdin.end(input);
});}

test('agent command grammar, automatic sessions, JSON transports and package round-trip', {timeout:120000},async t=>{
  const f=await nativeFixture(t,'cli-shape');
  const directory=join(f.root,'new project');
  const raw=(args,input)=>command(args,f.env,directory,input);
  const run=async(args,input)=>JSON.parse(await raw(args,input));
  assert.equal((await f.run('daemon','status')).running,false);
  for(const args of [['--help'],['param','set','--help'],['render','--help'],['project','migrate','--help']]){
    assert.match(await command(args,f.env,f.root),/Usage:/);
  }
  const offline=await f.run('describe','param set','--project',directory);assert.match(offline.cli,/param set/);
  assert.equal((await f.run('daemon','status')).running,false);
  const created=await f.run('new',directory,'--type', 'pro', '--sdk',`file:${sdk}`);assert.equal(created.dependencies.prepared,true);
  await writeTestProject(directory);
  await access(join(directory,'node_modules/@motionharness/sdk/dist/host.js'));
  assert.equal((await run(['status'])).running,false);
  assert.equal((await f.run('daemon','status')).running,false);
  const first=await run(['inspect','--view','full']); // No open prerequisite.
  const opened=await run(['open','--local-only']);assert.equal(opened.event,'project-opened');assert.equal(opened.url,undefined);assert.equal(opened.urls.length,1);assert.match(opened.urls[0],/^http:\/\/127\.0\.0\.1:/);
  assert.equal((await run(['open'])).sessionId,opened.sessionId);
  assert.deepEqual((await run(['studio','sessions'])).sessions,[],'MH_NO_BROWSER suppresses automatic browser opening');
  const lifecycle=(await run(['status'])).lifecycle;assert.equal(lifecycle.idleTimeoutSeconds,1800);
  assert.equal((await f.run('daemon','status')).idleTimeoutSeconds,600);
  await run(['project','settings','--json','{"fps":24}']);
  const request=join(f.root,'settings.json');await writeFile(request,'{"fps":25}');
  await run(['project','settings','--file',request]);
  await run(['project','settings','--stdin'],'{"fps":30}');
  assert.equal((await run(['inspect','--view','full'])).document.settings.fps,30);
  await assert.rejects(raw(['project','settings','--json','{}','--stdin'],'{}'),/cannot be used/);
  const id=first.document.instances[first.document.rootInstanceId].values.main.$instance;
  await run(['param','set',id,'text','--value','"CLI round trip"']);
  const description=await run(['describe','param set',id,'text']);assert.match(description.cli,/--value/);
  assert.deepEqual(await run(['describe','param','set',id,'text']),description);
  assert.equal((await run(['describe','batch'])).id,'batch');
  await run(['instance','timing',id,'--start','0','--offset','.25']);
  assert.equal((await run(['inspect','--view','full'])).document.instances[id].timing.offset,.25);
  const frame=join(f.root,'before.png');await run(['preview','--time','0.8','--output',frame]);
  const videoPlan=await run(['render','plan','--json','{"format":"mp4"}']);assert(videoPlan);
  await run(['render',join(f.root,'before-export.png'),'--json','{"start":0.8}']);
  const archive=join(f.root,'work.vmg');await run(['pack',archive]);
  await run(['close']);assert.equal((await run(['status'])).running,false);
  assert.equal((await run(['render','status'])).running,false);
  assert.deepEqual((await run(['studio','sessions'])).sessions,[]);
  assert.equal((await f.run('daemon','status')).sessions.length,0);
  const recreated=await run(['inspect','--view','full']);assert.equal(recreated.document.instances[id].values.text,'CLI round trip');
  assert.notEqual((await run(['status'])).sessionId,opened.sessionId);
  await run(['close']);
  const restored=join(f.root,'restored');await f.run('unpack',archive,restored);
  const after=join(f.root,'after-export.png');await f.run('render',after,'--json','{"start":0.8}','--project',restored);
  const afterBytes=await readFile(after),beforeBytes=await readFile(join(f.root,'before-export.png'));
  if(!afterBytes.equals(beforeBytes)){
    const evidence=await mkdtemp(join(tmpdir(),'mh-cli-roundtrip-diff-'));
    await Promise.all([writeFile(join(evidence,'before.png'),beforeBytes),writeFile(join(evidence,'after.png'),afterBytes),writeFile(join(evidence,'before-document.json'),await readFile(join(directory,'document.json'))),writeFile(join(evidence,'after-document.json'),await readFile(join(restored,'document.json')))]);
    t.diagnostic(`Round-trip mismatch evidence: ${evidence}`);
  }
  assert.deepEqual(afterBytes,beforeBytes);
  assert.match(await raw(['skill','--output-format','text']),/This is a Pro project/);
  assert.match(await raw(['skill','--reference','pro','--output-format','text']),/Common edits/);
});

test('open explains missing dependency inputs and succeeds after the suggested install', {timeout:120000},async t=>{
  const f=await nativeFixture(t,'open-diagnostics');
  const directory=join(f.root,'unprepared project');
  await f.run('new',directory,'--type', 'pro', '--sdk',`file:${sdk}`,'--no-install');
  const root=await realpath(directory);
  const manifest=await readFile(join(directory,'package.json'));
  const install='pnpm install --ignore-workspace --ignore-scripts';
  async function fails(file,message,repair){
    await assert.rejects(command(['open'],f.env,directory),cause=>{
      const {error}=JSON.parse(cause.message);
      assert.match(error,message);
      assert(error.includes(join(root,file)),error);
      assert(error.includes(repair),error);
      return true;
    });
    assert.deepEqual((await f.run('daemon','status')).sessions,[]);
  }
  await fails('pnpm-lock.yaml',/Missing project lockfile/,install);
  await assert.rejects(access(join(directory,'node_modules')),{code:'ENOENT'});
  await rm(join(directory,'package.json'));
  await fails('package.json',/Missing project manifest/,'restore package.json');
  await mkdir(join(directory,'package.json'));
  await fails('package.json',/Cannot read project dependency file/,'readable file');
  await rm(join(directory,'package.json'),{recursive:true});
  await writeFile(join(directory,'package.json'),manifest);
  await execute('pnpm',install.split(' ').slice(1),f.env,directory);
  const opened=JSON.parse(await command(['open'],f.env,directory));
  assert.equal(opened.event,'project-opened');
  assert.match(opened.urls[0],/^http:\/\/127\.0\.0\.1:/);
});
