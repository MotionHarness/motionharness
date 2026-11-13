import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {delimiter,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture,execute} from './native-harness.mjs';

const binary=process.env.MH_NATIVE_TEST_BINARY||fileURLToPath(new URL(process.platform==='win32'?'../target/debug/MotionHarness.exe':'../target/debug/MotionHarness',import.meta.url));
const source=`import {defineComponent,defineComposition} from '@motionharness/sdk';
const Root=defineComponent({id:'sync-root',parameters:{},component:()=> <div style={{width:'100%',height:'100%',background:'#173044'}}>Sync test</div>});
export default defineComposition({id:'sync-test',component:Root,width:240,height:135,fps:10,duration:1});`;

function submit(f,directory,agent,session='sync-test'){
 return new Promise((resolve,reject)=>{
  const child=spawn(binary,['hook','context','--agent',agent],{env:f.env,cwd:directory,stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='';
  child.stdout.on('data',bytes=>stdout+=bytes);child.stderr.on('data',bytes=>stderr+=bytes);
  child.on('error',reject);child.on('close',code=>code===0?resolve(stdout):reject(new Error(stderr)));
  child.stdin.end(JSON.stringify({hook_event_name:'UserPromptSubmit',session_id:session,cwd:directory,prompt:'Continue'}));
 });
}
test('Studio repairs an unavailable Hook, reports its first run and preserves opt-out',{timeout:180000},async t=>{
 const f=await nativeFixture(t,'agent-sync');
 // Every write and status probe is confined to this fixture, including Codex
 // discovery. Never alter the real home or CODEX_HOME for integration tests.
 f.env.MH_SETTINGS_DIR=join(f.root,'settings');
 f.env.CODEX_HOME=join(f.root,'codex');f.env.CLAUDE_CONFIG_DIR=join(f.root,'claude');f.env.KIMI_CODE_HOME=join(f.root,'kimi');
 if(process.platform==='win32'){
  const bin=join(f.root,'bin');await mkdir(bin);
  await writeFile(join(bin,'mh.cmd'),`@"${binary}" %*\r\n`);
  const pathKey=Object.keys(f.env).find(key=>key.toLowerCase()==='path')??'PATH';
  f.env[pathKey]=bin+delimiter+(f.env[pathKey]??'');
 }
 await mkdir(f.env.MH_SETTINGS_DIR,{recursive:true,mode:0o700});
 const codexPath=join(f.env.CODEX_HOME,'hooks.json');
 const missingBinary=join(f.root,"old MotionHarness's bin",process.platform==='win32'?'MotionHarness.exe':'mh-darwin-arm64');
 const oldCommand=`'${missingBinary.replaceAll("'","'\\''")}' hook context`;
 const stop=[{hooks:[{type:'command',command:'other-stop'}]}];
 await mkdir(f.env.CODEX_HOME,{recursive:true});
 await writeFile(codexPath,JSON.stringify({hooks:{Stop:stop,UserPromptSubmit:[{hooks:[{type:'command',command:oldCommand}]}]}}));
 await writeFile(join(f.env.MH_SETTINGS_DIR,'agent-sync.json'),JSON.stringify({enabled:true,agents:{codex:{file:codexPath,command:oldCommand}}}));
 await mkdir(f.env.CLAUDE_CONFIG_DIR,{recursive:true});
 const claudePath=join(f.env.CLAUDE_CONFIG_DIR,'settings.json');
 await writeFile(claudePath,JSON.stringify({model:'keep',hooks:{Stop:[{hooks:[{type:'command',command:'other-hook'}]}]}}));
 for(const agent of ['claude-code','kimi-code']){
  const result=await f.run('hook','install','--agent',agent);assert.equal(result.configured,true);assert.equal(result.enabled,true);
  assert.equal((await f.run('hook','install','--agent',agent)).changed,false);
 }
 assert.equal(JSON.parse(await readFile(claudePath,'utf8')).model,'keep');
 const hookStatus=async(agent='codex')=>(await f.run('hook','status')).agents.find(item=>item.agent===agent);
 assert.equal((await hookStatus()).connection,'unavailable');
 assert.deepEqual((await hookStatus()).issue,{code:'missingExecutable',path:missingBinary});
 const {CODEX_HOME:registeredDirectory,...envWithoutCodexOverride}=f.env;
 const studioStatus=JSON.parse(await execute(binary,['hook','status'],envWithoutCodexOverride,f.root));
 assert.equal(studioStatus.agents.find(item=>item.agent==='codex').file,join(registeredDirectory,'hooks.json'));
 const cliHome=join(f.root,'cli-home');await mkdir(cliHome,{recursive:true});
 const cliInstall=JSON.parse(await execute(binary,['hook','install','--agent','codex'],{...envWithoutCodexOverride,HOME:cliHome},f.root));
 assert.ok(cliInstall.file.endsWith(join('cli-home','.codex','hooks.json')),'CLI install follows its own environment, not an earlier registration');
 assert.equal((await hookStatus('claude-code')).connection,'pending');
 const project=await f.project('project',source),run=(...args)=>f.run(...args,'--project',project.directory);
 await run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:'request',start:0,label:'User request',origin:'user'}]}));
 const before=(await run('inspect','--view','full')).document;
 const context=(agent)=>execute(binary,['hook','context','--project',project.directory,...(agent?['--agent',agent]:[])],f.env,f.root);
 assert.match(await context(),/User request/);
 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1050}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
  // Agent sync sits at the foot of Notes, in Pro as in Standard.
  const guide=page.getByRole('region',{name:'Automatic AI marker sync',exact:true});
  const openSettings=()=>page.locator('[data-telemetry-id="dock.notes"]').click();
  await page.goto(project.url+'/?lang=en');await page.getByRole('heading',{name:'MotionHarness Studio',exact:true}).waitFor();await openSettings();
  await guide.getByText('Waiting to run',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Turn off automatic sync',exact:true}).click();
  await guide.getByText('Off',{exact:true}).waitFor();
  assert.equal(await context(),'');assert.equal((await f.run('hook','status')).enabled,false);
  assert.deepEqual((await run('inspect','--view','full')).document,before,'switching sync must not change markers, revision or history');
  assert.equal((await f.run('hook','install','--agent','claude-code')).enabled,false,'installation must preserve an opt-out');
  await page.reload();await page.getByRole('heading',{name:'MotionHarness Studio',exact:true}).waitFor();await openSettings();
  await page.getByRole('button',{name:'Turn on automatic sync',exact:true}).waitFor();
  await page.getByRole('button',{name:'Turn on automatic sync',exact:true}).click();await guide.getByText('Waiting to run',{exact:true}).waitFor();
  assert.match(await context(),/User request/);
  const evidence=fileURLToPath(new URL('../../../.tmp/agent-sync/',import.meta.url));await mkdir(evidence,{recursive:true});
  await page.screenshot({path:join(evidence,'studio-sync.png'),animations:'disabled'});
  await page.keyboard.press('Escape');
  const trigger=page.locator('[data-telemetry-id="topbar.agent-hooks"]');
  assert.match(await trigger.getAttribute('aria-label'),/Codex · Not connected; Claude Code · Waiting to run; Kimi Code · Waiting to run/);
  const logo=trigger.locator('[data-agent="codex"]');
  await trigger.click();
  const manager=page.getByRole('dialog',{name:'Agent Hook manager',exact:true});
  const codex=manager.getByRole('region',{name:'Codex',exact:true});
  await codex.getByText(`Hook program not found: ${missingBinary}`,{exact:true}).waitFor();
  await codex.getByRole('button',{name:'Reconnect',exact:true}).click();
  await codex.getByText('Waiting to run',{exact:true}).waitFor();
  assert.equal(await logo.evaluate(el=>getComputedStyle(el,'::after').content),'""','pending logo has a visible slash');
  const config=JSON.parse(await readFile(codexPath,'utf8'));
  assert.deepEqual(config.hooks.Stop,stop);
  assert.equal(config.hooks.UserPromptSubmit.length,1);
  assert.match(config.hooks.UserPromptSubmit[0].hooks[0].command,/hook context --agent codex$/);
  assert.equal(config.hooks.UserPromptSubmit[0].hooks[0].statusMessage,'MotionHarness · Marker sync');
  assert.match(await context('codex'),/User request/);
  assert.equal(await submit(f,f.root,'codex'),'','a non-project chat stays quiet');
  assert.equal((await hookStatus()).connection,'pending','a manual read or unrelated chat does not count');
  const offline=join(f.root,'offline');await mkdir(offline);await writeFile(join(offline,'mh.json'),'{}');
  await writeFile(join(offline,'document.json'),'{broken');
  assert.match(await submit(f,offline,'codex'),/complete=false/);
  assert.equal((await hookStatus()).connection,'pending','a failed read is not a successful run');
  await writeFile(join(offline,'document.json'),'{}');
  assert.equal(await submit(f,offline,'codex'),'','an empty project still stays quiet');
  await codex.getByText('Has run',{exact:true}).waitFor(); // updates without manual refresh or a receipt
  assert.equal(await logo.evaluate(el=>getComputedStyle(el,'::after').content),'none','the Hook has run even without pending markers');
  assert.equal(await trigger.locator('[data-agent="kimi-code"]').getAttribute('data-slashed'),'true','run status is per Agent');
  assert.match(await submit(f,project.directory,'codex'),/User request/);
  config.hooks.UserPromptSubmit[0].hooks[0].timeout=8;
  await writeFile(codexPath,JSON.stringify(config));
  assert.equal((await hookStatus()).connection,'pending','a changed Hook waits for a new run');
  assert.match(await submit(f,project.directory,'codex'),/unchanged since the snapshot/);
  assert.equal((await hookStatus()).connection,'connected','the same chat can confirm a run without resending markers');
  config.hooks.Stop[0].hooks[0].command='edited-unrelated-stop';
  await writeFile(codexPath,JSON.stringify(config));
  assert.equal((await hookStatus()).connection,'connected','unrelated config changes keep the run status');

  await manager.getByRole('button',{name:'Pause automatic sync for Claude Code',exact:true}).click();
  await manager.getByRole('region',{name:'Claude Code',exact:true}).getByText('Paused',{exact:true}).waitFor();
  assert.equal(await context('claude-code'),'');
  assert.match(await context('kimi-code'),/User request/);
  assert.equal(await context(),'','cached unidentified hooks cannot bypass a per-Agent pause');
  assert.equal((await f.run('hook','install','--agent','claude-code')).agentEnabled,false);
  assert.deepEqual((await run('inspect','--view','full')).document,before);
  await page.screenshot({path:join(evidence,'hook-manager-pro.png'),animations:'disabled'});
  await page.reload();await trigger.click();
  await manager.getByRole('button',{name:'Resume automatic sync for Claude Code',exact:true}).click();
  await manager.getByRole('region',{name:'Claude Code',exact:true}).getByText('Waiting to run',{exact:true}).waitFor();
  assert.match(await context('claude-code'),/User request/);
  // Direct setup from Studio merges a missing Hook into the existing config.
  await writeFile(join(f.env.KIMI_CODE_HOME,'config.toml'),"# retain this comment\nmodel = 'keep'\n");
  await manager.getByRole('button',{name:'Refresh sync status',exact:true}).click();
  await manager.getByRole('button',{name:'Set up Kimi Code',exact:true}).click();
  await manager.getByRole('region',{name:'Kimi Code',exact:true}).getByText('Waiting to run',{exact:true}).waitFor();
  const kimi=await readFile(join(f.env.KIMI_CODE_HOME,'config.toml'),'utf8');
  assert.match(kimi,/# retain this comment/);assert.match(kimi,/hook context --agent kimi-code/);
  assert.equal((await f.run('hook','install','--agent','kimi-code')).changed,false);
  const standardDirectory=join(f.root,'standard');await f.run('new',standardDirectory);
  const standard=await f.run('open',standardDirectory);
  await page.goto(standard.url+'/?lang=zh-CN');
  await page.locator('[data-studio-shell][data-mode="standard"]').waitFor();
  await page.getByRole('button',{name:'Agent Hook 管理 · Codex · 已运行；Claude Code · 等待运行；Kimi Code · 等待运行',exact:true}).waitFor();
  await trigger.click();
  await page.getByRole('dialog',{name:'Agent Hook 管理',exact:true}).waitFor();
  await page.screenshot({path:join(evidence,'hook-manager-standard.png'),animations:'disabled'});
  await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();
  for(const width of [640,375]){
   await page.setViewportSize({width,height:800});
   await page.waitForFunction(()=>document.querySelectorAll('.studio-agent-hook-logo').length===3);
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   assert(await trigger.isVisible());
   const box=await trigger.boundingBox();assert(box&&box.x>=0&&box.x+box.width<=width,'Agent status stays on screen');
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await page.screenshot({path:join(evidence,`hook-topbar-${width}.png`),animations:'disabled'});
   await trigger.click();
   const narrowManager=page.getByRole('dialog',{name:'Agent Hook 管理',exact:true});
   await narrowManager.waitFor();
   await page.keyboard.press('Escape');await narrowManager.waitFor({state:'detached'});
  }
  config.hooks.UserPromptSubmit[0].hooks[0].timeout=9;
  await writeFile(codexPath,JSON.stringify(config));
  await trigger.click();
  await page.getByRole('dialog',{name:'Agent Hook 管理',exact:true}).getByRole('region',{name:'Codex',exact:true}).getByText('等待运行',{exact:true}).waitFor();
  assert.equal(await logo.getAttribute('data-slashed'),'true');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
 await writeFile(join(f.env.MH_SETTINGS_DIR,'agent-sync.json'),'{broken');
 assert.equal(await context(),'','an unreadable opt-out preference must never enable automatic delivery');
});
