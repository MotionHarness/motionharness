import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {test} from 'node:test';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {execute,nativeFixture} from './native-harness.mjs';
import {proSource} from './fixtures/pro-handoff-projects.mjs';

const control=(page,id)=>page.locator('[data-telemetry-id="'+id+'"]');
const light=page=>control(page,'markers.settings').locator('.studio-note-policy-light');
const binary=process.env.MH_NATIVE_TEST_BINARY||fileURLToPath(new URL('../target/debug/MotionHarness',import.meta.url));

test('Agent marker reads and updates use the Studio retention policy across settings directories',{timeout:60000},async t=>{
 const f=await nativeFixture(t,'marker-retention-policy'),directory=join(f.root,'standard');
 const agentSettings=join(f.root,'agent-settings'),agentEnv={...f.env,MH_SETTINGS_DIR:agentSettings};
 const run=async(...args)=>JSON.parse(await execute(binary,[...args,'--project',directory],agentEnv,f.root));
 const hook=async()=>JSON.parse((await execute(binary,['hook','context','--project',directory],agentEnv,f.root)).split('\n')[1]);
 const setPolicy=(settings,agentDecides)=>writeFile(join(settings,'marker-completion.json'),JSON.stringify({agentDecides}));
 const add=(...ids)=>run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:ids.map(id=>({
  id,label:id,timeSpace:'none',origin:'user',onResolve:'delete',
 }))}));
 await mkdir(agentSettings);
 await f.run('new',directory);
 await f.run('open',directory);
 await add('pending');

 for(const agentDecides of [true,false]){
  await setPolicy(f.env.MH_SETTINGS_DIR,agentDecides);
  await setPolicy(agentSettings,!agentDecides);
  const id=agentDecides?'retain':'remove';
  const added=await add(id);
  const [list,context,inspect]=await Promise.all([run('marker','list'),hook(),run('inspect')]);
  assert.equal(list.markerAgentDecides,agentDecides);
  assert.equal(context.markerAgentDecides??false,agentDecides);
  assert.equal(list.markerSnapshot.version,context.version);
  for(const receipt of [list,added,inspect])assert.equal(receipt.userMarkers.version,context.version);

  const {requestVersion}=list.markers.find(marker=>marker.id===id);
  const done=await run('marker','complete','--json',JSON.stringify({completions:[{id,requestVersion}]}));
  const [updated,current]=await Promise.all([run('marker','list'),hook()]);
  const completed=updated.markers.find(marker=>marker.id===id);
  if(agentDecides)assert.equal(completed?.completion?.requestVersion,requestVersion);
  else assert.equal(completed,undefined);
  assert.equal(done.userMarkers.pendingCount,1);
  assert.equal(done.userMarkers.version,current.version);
 }
});

test('Studio adds unpositioned notes, and one user policy governs both projects and Agent receipts',{timeout:120000},async t=>{
 const f=await nativeFixture(t,'marker-decisions'),directory=join(f.root,'standard');
 const run=(path,...args)=>f.run(...args,'--project',path);
 await f.run('new',directory);
 const standard=await f.run('open',directory),pro=await f.project('pro',proSource);
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
 const errors=[];
 const pageFor=async session=>{
  const page=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN'});
  page.on('pageerror',error=>errors.push(String(error)));
  await page.goto(session.url);await page.locator('[data-preview-current="true"]').first().waitFor();
  if(!await control(page,'notes.add').isVisible()){
   await control(page,'dock.handle').click();if(!await control(page,'notes.add').isVisible())await control(page,'dock.notes').click();
  }
  await control(page,'notes.add').waitFor();
  return page;
 };
 const page=await pageFor(standard),other=await pageFor(pro);
 const list=path=>run(path,'marker','list');
 const toggle=async(page,enabled)=>{
  await control(page,'markers.settings').click();
  const setting=page.getByRole('switch',{name:'由 Agent 决定是否保留'});
  assert.equal(await setting.isChecked(),!enabled);
  await setting.click();
  await f.until(async()=>await setting.isChecked()===enabled,'the local policy is reflected in settings');
  await page.locator('.studio-notes-settings').getByRole('button',{name:'完成',exact:true}).click();
 };
 const layout=page=>page.locator('.studio-notes-head button').evaluateAll(nodes=>nodes.map(node=>{
  const {x,y,width,height}=node.getBoundingClientRect();return {x,y,width,height};
 }));
 const add=async(page,path,text,number=1)=>{
  await control(page,'notes.add').click();
  const draft=page.locator('[data-note-draft]'),comment=draft.getByRole('textbox',{name:'AI 标记评论'});
  await comment.waitFor();assert.equal(await comment.evaluate(node=>node===document.activeElement),true);
  assert.equal(await draft.getByLabel('AI 标记时间',{exact:true}).count(),0);
  await comment.fill(text);await control(draft,'markers.save').click();await draft.waitFor({state:'detached'});
  const result=await list(path),marker=result.markers.find(marker=>marker.notes===text);
  assert.equal(marker.timeSpace,'none');assert.equal(marker.number,number);assert.deepEqual(marker.occurrences,[]);
  for(const key of ['start','end','anchor','target','screenshot','screenshotFile'])assert(!(key in marker),key);
  assert.equal(await page.locator('[data-time-marker-id="'+marker.id+'"]').count(),0);
  return marker;
 };
 await control(page,'notes.add').click();
 await page.locator('[data-note-draft]').getByRole('button',{name:'取消',exact:true}).click();
 assert.deepEqual((await list(directory)).markers,[]);
 const marker=await add(page,directory,'统一标题与片尾字幕');
 const proMarker=await add(other,pro.directory,'调整全片强调色');
 const before=await layout(page);
 assert.equal(await light(page).count(),0);
 await toggle(page,true);
 await light(page).waitFor();await light(other).waitFor();
 assert.deepEqual(await layout(page),before,'the light never changes the sidebar controls geometry');
 assert.equal(await page.locator('.studio-agent-row .studio-note-policy-light').count(),0);
 assert.equal(await light(page).evaluate(node=>getComputedStyle(node).position),'absolute');
 assert.equal((await list(directory)).markerAgentDecides,true);
 assert.equal((await list(pro.directory)).markerAgentDecides,true);

 const progress='已统一标题；片尾字幕还需检查。';
 const standardTask={id:marker.id,requestVersion:marker.requestVersion};
 const proTask={id:proMarker.id,requestVersion:proMarker.requestVersion};
 const leaveProgress=(path,item)=>run(path,'marker','edit','--json',JSON.stringify({operation:'progress',...item,summary:progress}));
 await leaveProgress(directory,standardTask);
 const card=page.locator('[data-note-id="'+marker.id+'"]');
 await card.locator('.studio-note-summary').filter({hasText:progress}).waitFor({state:'attached'});
 assert.equal(await card.getAttribute('data-done'),null);
 const pending=(await list(directory)).markers[0];
 assert.equal(pending.notes,marker.notes);
 assert.equal(pending.agentComment,progress);
 if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR){
  await page.locator('.studio-notes').screenshot({path:join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,'marker-sidebar.png')});
 }
 const hook=JSON.parse((await execute(binary,['hook','context','--project',directory],f.env,f.root)).split('\n')[1]);
 assert.equal(hook.markerAgentDecides,true);
 assert.equal(hook.markers[0].agentComment,progress);
 assert.equal(hook.markers[0].requestVersion,marker.requestVersion);

 const complete=(path,item)=>run(path,'marker','complete','--json',JSON.stringify({completions:[item]}));
 const summary='已统一标题与片尾字号，并检查了预览。';
 await complete(directory,{...standardTask,summary});
 await page.getByRole('tab',{name:/已完成/}).click();
 await card.getByText(summary,{exact:true}).waitFor({state:'attached'});
 assert.equal((await list(directory)).markers[0].agentComment,undefined);

 await toggle(other,false);
 await light(page).waitFor({state:'detached'});
 await assert.rejects(complete(pro.directory,{...proTask,decision:'delete'}),/Agent marker decisions are off/);
 const normal=await add(page,directory,'默认删除的普通标记',2);
 const normalTask={id:normal.id,requestVersion:normal.requestVersion};
 await leaveProgress(directory,normalTask);
 await complete(directory,{...normalTask,summary});
 assert.equal((await list(directory)).markers.length,1,'progress does not stop normal automatic removal');
 assert.equal((await list(pro.directory)).markers[0].id,proMarker.id);
 await toggle(page,true);
 await light(other).waitFor();
 await complete(pro.directory,{...proTask,decision:'delete'});
 assert.deepEqual((await list(pro.directory)).markers,[]);

 const archive=join(f.root,'notes.vmg'),restored=join(f.root,'restored');
 await run(directory,'pack',archive);await f.run('unpack',archive,restored);
 await f.run('open',restored);
 const [reopened]=(await list(restored)).markers;
 assert.equal(reopened.timeSpace,'none');assert.equal(reopened.notes,marker.notes);
 assert.equal(reopened.completion.summary,summary);
 assert.deepEqual(errors,[]);
});
