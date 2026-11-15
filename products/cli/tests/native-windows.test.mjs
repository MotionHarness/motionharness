import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeFixture, execute } from './native-harness.mjs';
import { chromium } from 'playwright-core';
import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
const windows={skip:process.platform!=='win32',timeout:120000};
const binary=fileURLToPath(new URL('../target/debug/MotionHarness.exe',import.meta.url));

test('Windows project paths, editing, preview, PNG/MP4 and pack/reopen',windows,async t=>{
  const f=await nativeFixture(t,'windows');
  const {directory}=await f.project('中文 工程 & 测试');
  assert.equal((await f.run('status','--project',directory)).running,true);
  const original=await f.run('open',directory.toLowerCase());
  const state=await f.run('inspect','--view','full','--project',directory),main=state.document.instances[state.document.rootInstanceId].values.main.$instance;
  await f.run('param','set',main,'text','--value',JSON.stringify('Windows 原生 中文目录'),'--project',directory);
  await f.run('daemon','stop');
  const restarted=await f.run('open',directory);assert.notEqual(restarted.pid,original.pid);
  assert.equal((await f.run('inspect','--view','full','--project',directory)).document.instances[main].values.text,'Windows 原生 中文目录');
  const daemon=JSON.parse(await readFile(join(f.root,'daemon/daemon.json'),'utf8'));
  const refused=await fetch(daemon.url+'/daemon/prepare-update',{method:'POST',headers:{Authorization:`Bearer ${daemon.token}`}});
  assert.equal(refused.status,409);assert.match((await refused.json()).error,/Close active MotionHarness sessions/);
  await f.run('render',join(f.root,'预览 图.png'),'--project',directory,'--json','{"start":0}');
  assert((await readFile(join(f.root,'预览 图.png'))).subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])));
  const movie=await f.run('render',join(f.root,'动画 输出.mp4'),'--project',directory,'--json','{"start":0,"duration":3}');
  assert.equal(movie.progress.completed,90,'repeated captures cover the requested three-second range');
  assert((await readFile(join(f.root,'动画 输出.mp4'))).length>100);
  await f.run('pack',join(f.root,'工程.mh'),'--project',directory);
  const reopened=join(f.root,'重开 工程');
  await f.run('unpack',join(f.root,'工程.mh'),reopened);
  await f.run('open',reopened);
  await f.run('render',join(f.root,'重开.png'),'--project',reopened,'--json','{"start":0}');
  assert.deepEqual(await readFile(join(f.root,'预览 图.png')),await readFile(join(f.root,'重开.png')));
});

test('Windows guard kills descendants after its owner is forcibly terminated',windows,async t=>{
  const base=fileURLToPath(new URL('../../../.tmp/',import.meta.url));await mkdir(base,{recursive:true});
  const root=await mkdtemp(join(base,'win-job-'));t.after(()=>rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const worker=join(root,'worker.mjs'), ready=join(root,'ready.json');
  await writeFile(worker,`import {spawn} from 'node:child_process';import {writeFileSync} from 'node:fs';const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)']);writeFileSync(process.argv[2],JSON.stringify({pid:process.pid,child:child.pid}));setInterval(()=>{},1000);`);
  const owner=spawn(process.execPath,['-e',`require('child_process').spawn(${JSON.stringify(binary)},['--internal-process-guard',String(process.pid),process.execPath,${JSON.stringify(worker)},${JSON.stringify(ready)}],{stdio:'ignore'});setInterval(()=>{},1000);`],{stdio:'ignore'});
  t.after(()=>{if(owner.exitCode===null)owner.kill();});
  let pids;for(let i=0;i<200;i++){try{pids=JSON.parse(await readFile(ready,'utf8'));break;}catch{}await new Promise(r=>setTimeout(r,25));}
  assert(pids,'guarded worker started');owner.kill();
  for(const pid of [pids.pid,pids.child]) {
    let alive=true;for(let i=0;i<200;i++){try{process.kill(pid,0);}catch{alive=false;break;}await new Promise(r=>setTimeout(r,25));}
    assert.equal(alive,false,`descendant ${pid} cleaned`);
  }
});

test('Windows Studio edits parameters and seeks deterministically',windows,async t=>{
  const f=await nativeFixture(t,'windows-studio');const project=await f.project('中文 Studio & 空格');
  const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:950},locale:'zh-CN'});
  await page.goto(project.url);await page.getByRole('heading',{name:'MotionHarness Studio'}).waitFor();
  const state=await f.run('inspect','--view','full','--project',project.directory),main=state.document.instances[state.document.rootInstanceId].values.main.$instance;
  await page.locator(`[data-effect-drop-instance="${main}"]`).first().locator('button.studio-timeline-heading').click();
  await page.getByRole('button',{name:'属性 PROP',exact:true}).click();
  const input=page.getByTestId(`field-${main}-text`).locator('input:not([type="color"]),textarea').first();
  await input.fill('Windows Studio 参数');await input.press('Enter');
  await f.until(async()=> (await f.run('inspect','--view','full','--project',project.directory)).document.instances[main].values.text==='Windows Studio 参数','Studio edit persisted');
  const time=page.getByLabel('Time (seconds)',{exact:true});
  const seek=async value=>{await time.fill(String(value));await time.press('Enter');await f.until(async()=>{const response=await fetch(project.url+project.api+'/state');const s=await response.json();return s.displayed?.revision===s.document.revision&&s.displayed?.buildId===s.buildId&&Math.abs(s.displayed.time-value)<1e-8;},`Studio displayed ${value}`);};
  await seek(.8);const stage=page.getByTestId('composition-stage'),before=await stage.screenshot();
  await seek(.2);assert.notDeepEqual(await stage.screenshot(),before);
  await seek(.8);assert.deepEqual(await stage.screenshot(),before);
});

test('Windows authentication persists pending codes and credentials, then logs out',windows,async t=>{
  const base=fileURLToPath(new URL('../../../.tmp/',import.meta.url));await mkdir(base,{recursive:true});
  const root=await mkdtemp(join(base,'win-auth-'));t.after(()=>rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  const session={user:{id:'test-user',providerKey:'local'},credential:{id:'test-credential',deviceName:'Windows test',createdAt:1,expiresAt:4102444800,scope:'hub'}};
  const server=createServer((request,response)=>{
    const route=new URL(request.url,'http://localhost').pathname;
    const result=route==='/auth/device/code'?{device_code:'a'.repeat(43),user_code:'TEST-CODE',verification_uri:`http://localhost:${server.address().port}/verify`,expires_in:60,interval:1}:route==='/auth/device/token'?{access_token:'mh_cli_'+'a'.repeat(43),token_type:'Bearer',expires_in:60,scope:'hub',...session}:route==='/auth/cli/session'?session:{status:'signed_out'};
    request.resume();response.setHeader('Content-Type','application/json');response.end(JSON.stringify(result));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const env={...process.env,MH_AUTH_DIR:join(root,'auth'),MH_API_BASE_URL:`http://localhost:${server.address().port}`,MH_TELEMETRY_ENDPOINT:''};
  const auth=async(...args)=>JSON.parse(await execute(binary,['auth',...args],env,root));
  assert.equal((await auth('status')).status,'signed_out');
  assert.equal((await auth('login','--no-wait','--name','Windows 测试')).status,'authorization_pending');
  assert.equal((await auth('wait')).status,'signed_in');
  assert.equal((await auth('status')).user.id,session.user.id);
  assert.equal((await auth('logout')).status,'signed_out');
  assert.equal((await auth('status')).status,'signed_out');
});
