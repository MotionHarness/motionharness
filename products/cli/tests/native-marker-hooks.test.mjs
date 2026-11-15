import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

const binary=fileURLToPath(new URL('../target/debug/MotionHarness',import.meta.url));
const evidence=fileURLToPath(new URL('../../../.tmp/agent-markers/',import.meta.url));
function hook(f,args=[],input){return new Promise((resolve,reject)=>{
 const child=spawn(binary,['hook','context',...args],{env:f.env,cwd:f.root,stdio:['pipe','pipe','pipe']});let stdout='',stderr='';
 child.stdout.on('data',bytes=>stdout+=bytes);child.stderr.on('data',bytes=>stderr+=bytes);
 child.on('error',reject);child.on('close',code=>code===0?resolve({stdout,stderr}):reject(new Error(stderr)));
 child.stdin.end(input===undefined?'':JSON.stringify(input));
});}
const snapshot=output=>JSON.parse(output.stdout.split('\n')[1]);

test('one Hook command handles all three event payloads, offline reads and missing-context fallback',{timeout:60000},async t=>{
 const f=await nativeFixture(t,'hook-protocol'),directory=join(f.root,'project with spaces');
 f.env.MH_SETTINGS_DIR=join(f.root,'settings');
 f.env.CODEX_HOME=join(f.root,'codex');f.env.CLAUDE_CONFIG_DIR=join(f.root,'claude');f.env.KIMI_CODE_HOME=join(f.root,'kimi');
 await mkdir(join(directory,'src'),{recursive:true});await writeFile(join(directory,'mh.json'),'{}');
 const doc={timeMarkers:{user:{id:'user',timeSpace:'project',start:0,label:'User request',requestVersion:2},cue:{id:'cue',timeSpace:'project',start:0,label:'Beat',origin:'agent',requestVersion:1}}};
 await writeFile(join(directory,'document.json'),JSON.stringify(doc));
 const events=[{turn_id:'turn-a'},{permission_mode:'default'},{client_type:'kimi_code_cli'}].map((extra,index)=>({hook_event_name:'UserPromptSubmit',session_id:`session-${index}`,cwd:join(directory,'src'),prompt:'Continue',...extra}));
 const outputs=[];for(const event of events)outputs.push(snapshot(await hook(f,[],event)));
 assert.deepEqual(outputs[0],outputs[1]);assert.deepEqual(outputs[1],outputs[2]);
 assert.equal(outputs[0].pendingCount,1);assert.equal(outputs[0].markers[0].id,'user');assert.equal(outputs[0].complete,true);
 assert.deepEqual(snapshot(await hook(f,['--project',directory])),outputs[0],'a direct probe always receives the full snapshot');
 const repeated=(await hook(f,[],events[0])).stdout;assert.match(repeated,/unchanged since the snapshot shown earlier/);assert.match(repeated,/mh marker list/);
 assert.ok(repeated.length<400,'one conversation receives an unchanged snapshot once');
 assert.equal((await f.run('daemon','status')).running,false,'Hook must not launch a daemon or prepare dependencies');
 assert.equal((await hook(f,[],{cwd:f.root})).stdout,'','unrelated projects are quiet');
 const config=await Promise.all(['codex','claude-code','kimi-code'].map(agent=>f.run('hook','config','--agent',agent)));
 for(const item of config)assert.ok(item.command.endsWith(` hook context --agent ${item.agent}`));
 await f.run('hook','disable','--agent','claude-code');
 assert.equal((await hook(f,['--agent','claude-code'],events[1])).stdout,'');
 assert.deepEqual(snapshot(await hook(f,['--agent','codex'],events[0])),outputs[0]);
 assert.deepEqual(snapshot(await hook(f,['--agent','kimi-code'],events[2])),outputs[0]);
 assert.equal((await hook(f,[],events[1])).stdout,'','unidentified legacy commands respect the pause');
 await f.run('hook','disable');await f.run('hook','enable','--agent','claude-code');
 assert.equal((await hook(f,['--agent','claude-code'],events[1])).stdout,'','per-Agent resume preserves global off');
 await f.run('hook','enable');
 assert.deepEqual(snapshot(await hook(f,['--agent','claude-code'],events[1])),outputs[0]);
 for(const invalid of ['{broken','42','{"timeMarkers":{"a":false}}']){
  await writeFile(join(directory,'document.json'),invalid);
  const failed=await hook(f,[],events[0]);assert.match(failed.stdout,/complete=false/);assert.match(failed.stdout,/mh marker list/);
 }
 await writeFile(join(directory,'document.json'),JSON.stringify({timeMarkers:{user:{...doc.timeMarkers.user,notes:'x'.repeat(30000)}}}));
 const large=snapshot(await hook(f,[],events[0]));assert.equal(large.complete,false);assert.equal(large.markers,undefined);
});

function source(withBadge=true){return `import {defineComponent,defineComposition,field,Instance} from '@motionharness/sdk';
const Badge=defineComponent({id:'badge',parameters:{},component:()=> <div data-marker-badge style={{position:'absolute',left:20,top:20,width:80,height:60,background:'#ff0000'}}/>});
const Item=defineComponent({id:'item',parameters:{},component:()=> <div style={{position:'absolute',left:150,top:20,width:50,height:60,background:'#0000ff'}}/>});
const Root=defineComponent({id:'root',parameters:{knob:field.number({label:'Knob',default:0}),${withBadge?"badge:field.component({label:'Brand badge',component:Badge}),":''}items:field.componentList({label:'Items',component:Item,initialItems:[{}]})},component:({${withBadge?'badge,':''}items})=><div style={{width:'100%',height:'100%',background:'#000000'}}>${withBadge?'<Instance value={badge}/>':''}{items.map(item=><Instance key={item.$instance} value={item}/>)}</div>});
export default defineComposition({id:'marker-deletion',component:Root,width:240,height:135,fps:10,duration:2});`;}

test('Studio deletion, live Hook snapshots, source removal, completion and packaged reopen',{timeout:240000},async t=>{
 const f=await nativeFixture(t,'deletion-hook');
 f.env.MH_SETTINGS_DIR=join(f.root,'settings');
 f.env.CODEX_HOME=join(f.root,'codex');f.env.CLAUDE_CONFIG_DIR=join(f.root,'claude');f.env.KIMI_CODE_HOME=join(f.root,'kimi');
 const project=await f.project('project',source());
 const run=(...args)=>f.run(...args,'--project',project.directory);
 const initial=await run('inspect','--view','full'),root=initial.document.rootInstanceId,id=initial.document.instances[root].values.badge.$instance;
 const item=initial.document.instances[root].values.items[0].$instance;
 const deletion=await run('instance','delete','--json',JSON.stringify({instanceIds:[item]}));
 assert.equal(deletion.applied,true);assert.equal(deletion.saved,true);
 const removed=await run('inspect','--view','full');
 assert.equal(removed.document.instances[item],undefined);
 assert.deepEqual(removed.document.instances[root].values.items,[]);
 assert.equal(Object.values(removed.document.timeMarkers??{}).length,0,'removable list items need no source-edit request');
 const before=join(f.root,'visible.png'),after=join(f.root,'hidden.png');
 await run('preview','--time','0.5','--output',before);
 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1050}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(project.url+'/?lang=en');await page.getByRole('heading',{name:'MotionHarness Studio',exact:true}).waitFor();
  await page.locator('[data-studio-shell][data-mode="pro"]').waitFor();
  const row=page.locator(`.studio-timeline-row[data-timeline-instance="${id}"]`).filter({visible:true}).first();
  const select=()=>row.locator('[data-telemetry-id="timeline.layer.select"]').click();
  await select();await page.keyboard.press('Delete');
  const pending=await f.until(async()=>{const state=await run('inspect','--view','full');return Object.values(state.document.timeMarkers??{}).some(marker=>marker.intent?.kind==='delete-instance')&&state;},'pending deletion');
  assert.equal(pending.document.instances[id].visible,false);
  await page.waitForFunction(id=>[...document.querySelectorAll(`[data-timeline-instance="${id}"]`)].some(row=>row.dataset.pendingDeletion==='true'),id);
  await row.hover();await page.getByText('Agent will delete this next turn',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Why does deletion need another turn?'}).hover();
  await page.getByText('This layer is defined in component code.',{exact:false}).first().waitFor();
  await mkdir(evidence,{recursive:true});await page.screenshot({path:join(evidence,'pending-deletion.png'),animations:'disabled'});
  let marker=Object.values(pending.document.timeMarkers).find(marker=>marker.intent);
  const first=snapshot(await hook(f,[],{cwd:project.directory,hook_event_name:'UserPromptSubmit',session_id:'live',turn_id:'one',prompt:'Continue'}));
  assert.equal(first.pendingCount,1);assert.equal(first.markers[0].id,marker.id);assert.equal(first.version,pending.userMarkers.version);
  await assert.rejects(run('marker','complete','--json',JSON.stringify({completions:[{id:marker.id,requestVersion:marker.requestVersion}]})),/Layer still exists/);
  await run('param','set',root,'knob','--value','1');
  assert.equal((await run('inspect')).userMarkers.version,first.version,'parameter changes do not require marker rereads');
  const filtered=await run('marker','list','--instance',id);assert.equal(filtered.markerSnapshot.complete,false);
  await run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:'manual',start:0,label:'Manual request',origin:'user'}]}));
  assert.notEqual((await run('inspect')).userMarkers.version,first.version);
  await run('preview','--time','0.5','--output',after);
  const a=PNG.sync.read(await readFile(before)),b=PNG.sync.read(await readFile(after));
  const redPixels=image=>{let count=0;for(let at=0;at<image.data.length;at+=4)if(image.data[at]>200&&image.data[at+1]<30&&image.data[at+2]<30)count++;return count;};
  assert(redPixels(a)>100,'the original prepared frame contains the red layer');assert.equal(redPixels(b),0,'pending layer is absent from prepared pixels');
  await page.keyboard.press('Escape');await page.mouse.move(1300,900);
  await row.locator('[data-telemetry-id="studio.composition-timeline.button.003"]').click();
  await f.until(async()=>!(await run('inspect','--view','full')).document.timeMarkers?.[marker.id],'eye cancels deletion');
  assert.notEqual((await run('inspect','--view','full')).document.instances[id].visible,false);
  await select();await page.keyboard.press('Delete');
  let state=await f.until(async()=>{const s=await run('inspect','--view','full');return Object.values(s.document.timeMarkers??{}).some(m=>m.intent)&&s;},'second deletion');
  marker=Object.values(state.document.timeMarkers).find(m=>m.intent);
  await run('history','undo');assert.notEqual((await run('inspect','--view','full')).document.instances[id].visible,false);
  await run('history','redo');assert.equal((await run('inspect','--view','full')).document.instances[id].visible,false);
  const archive=join(f.root,'pending.vmg'),restored=join(f.root,'restored');
  await run('pack',archive);await f.run('unpack',archive,restored);await f.run('open',restored);
  const reopened=await f.run('inspect','--view','full','--project',restored);
  assert.deepEqual(reopened.document.timeMarkers,(await run('inspect','--view','full')).document.timeMarkers);
  assert.equal(reopened.document.instances[id].visible,false);await f.run('close',restored);
  await writeFile(join(project.directory,'src/project.tsx'),source(false));
  state=await f.until(async()=>{const s=await run('inspect','--view','full');return (s.migration||!s.document.instances[id])&&s;},'source deletion preparation');
  if(state.document.instances[id])await run('project','migrate','drop','root','badge');
  await f.until(async()=>!(await run('inspect','--view','full')).document.instances[id],'source target removal');
  const done=await run('marker','complete','--json',JSON.stringify({completions:[{id:marker.id,requestVersion:marker.requestVersion,summary:'Removed the source ownership and verified preparation'}]}));
  assert.equal(done.userMarkers.pendingCount,1,'unrelated user marker remains pending');
  assert.equal((await run('inspect','--view','full')).document.timeMarkers[marker.id],undefined);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
