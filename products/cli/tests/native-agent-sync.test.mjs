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
  const trigger=page.locator('[data-telemetry-id="topbar.agent-hooks"]');
  const manager=page.getByRole('dialog',{name:'Automatic marker sync',exact:true});
  const openManager=async()=>{
   await page.getByRole('button',{name:'Project menu',exact:true}).click();
   await page.locator('[data-project-menu-group="settings"]').press('ArrowRight');
   await page.getByRole('menuitem',{name:/^(Automatic marker sync|Reconnect marker sync)…$/}).click();
   await manager.waitFor();
  };
  const claude=manager.getByRole('region',{name:'Claude Code',exact:true});
  await page.goto(project.url+'/?lang=en');await page.getByRole('heading',{name:'MotionHarness Studio',exact:true}).waitFor();
  await page.locator('[data-telemetry-id="dock.notes"]').click();
  const notes=page.getByRole('region',{name:'Notes',exact:true});
  await notes.getByRole('button',{name:'Copy marker prompt',exact:true}).waitFor();
  assert.equal(await notes.locator('[data-marker-sync-status]').count(),0);
  await openManager();
  await manager.getByText(project.directory,{exact:true}).waitFor();
  await claude.getByText('Configured',{exact:true}).waitFor();
  assert.equal(await trigger.count(),0,'the bar stays clear before a Hook first runs');
  await manager.getByRole('button',{name:'Turn off automatic sync',exact:true}).click();
  await claude.getByText('Off',{exact:true}).waitFor();
  assert.equal(await context(),'');assert.equal((await f.run('hook','status')).enabled,false);
  assert.deepEqual((await run('inspect','--view','full')).document,before,'switching sync must not change markers, revision or history');
  assert.equal((await f.run('hook','install','--agent','claude-code')).enabled,false,'installation must preserve an opt-out');
  await page.reload();await openManager();
  await manager.getByRole('button',{name:'Turn on automatic sync',exact:true}).click();
  await claude.getByText('Configured',{exact:true}).waitFor();
  assert.match(await context(),/User request/);
  const evidence=fileURLToPath(new URL('../../../.tmp/agent-sync-ui/',import.meta.url));await mkdir(evidence,{recursive:true});
  const codex=manager.getByRole('region',{name:'Codex',exact:true});
  await codex.getByText('The old Hook program is missing. Reconnect to use the current installation.',{exact:true}).waitFor();
  await codex.getByRole('button',{name:'Reconnect',exact:true}).click();
  await codex.getByText('Configured',{exact:true}).waitFor();
  assert.equal(await trigger.count(),0,'configuring a Hook does not show the shortcut');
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
  await trigger.waitFor({state:'attached'});
  await manager.getByRole('region',{name:'Kimi Code',exact:true}).getByText('Configured',{exact:true}).waitFor();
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
  await manager.getByRole('region',{name:'Claude Code',exact:true}).getByText('Configured',{exact:true}).waitFor();
  assert.match(await context('claude-code'),/User request/);
  // Direct setup from Studio merges a missing Hook into the existing config.
  await writeFile(join(f.env.KIMI_CODE_HOME,'config.toml'),"# retain this comment\nmodel = 'keep'\n");
  await manager.getByRole('button',{name:'Refresh sync status',exact:true}).click();
  await manager.getByRole('button',{name:'Set up Kimi Code',exact:true}).click();
  await manager.getByRole('region',{name:'Kimi Code',exact:true}).getByText('Configured',{exact:true}).waitFor();
  const kimi=await readFile(join(f.env.KIMI_CODE_HOME,'config.toml'),'utf8');
  assert.match(kimi,/# retain this comment/);assert.match(kimi,/hook context --agent kimi-code/);
  assert.equal((await f.run('hook','install','--agent','kimi-code')).changed,false);
  const standardDirectory=join(f.root,'standard');await f.run('new',standardDirectory);
  const standard=await f.run('open',standardDirectory);
  await page.goto(standard.url+'/?lang=zh-CN');
  await page.locator('[data-studio-shell][data-mode="standard"]').waitFor();
  await page.getByRole('button',{name:'标记自动同步',exact:true}).waitFor();
  await trigger.click();
  const standardManager=page.getByRole('dialog',{name:'标记自动同步',exact:true});
  await standardManager.getByText(standard.directory,{exact:true}).waitFor();
  await page.screenshot({path:join(evidence,'hook-manager-standard.png'),animations:'disabled'});
  await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();
  for(const width of [640,375]){
   await page.setViewportSize({width,height:800});
   await trigger.waitFor();
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   assert(await trigger.isVisible());
   const box=await trigger.boundingBox();assert(box&&box.x>=0&&box.x+box.width<=width,'Agent status stays on screen');
   assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await page.screenshot({path:join(evidence,`hook-topbar-${width}.png`),animations:'disabled'});
   await trigger.click();
   await standardManager.waitFor();
   await page.keyboard.press('Escape');await standardManager.waitFor({state:'detached'});
  }
  config.hooks.UserPromptSubmit[0].hooks[0].timeout=9;
  await writeFile(codexPath,JSON.stringify(config));
  await page.getByRole('button',{name:'工程菜单',exact:true}).click();
  await page.getByRole('menuitem',{name:'标记自动同步…',exact:true}).click();
  await standardManager.getByRole('region',{name:'Codex',exact:true}).getByText('已配置',{exact:true}).waitFor();
  assert.equal(await trigger.count(),0);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
 await writeFile(join(f.env.MH_SETTINGS_DIR,'agent-sync.json'),'{broken');
 assert.equal(await context(),'','an unreadable opt-out preference must never enable automatic delivery');
});
