import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {execute,nativeFixture} from './native-harness.mjs';
import {proSource} from './fixtures/pro-handoff-projects.mjs';

const control=(page,id)=>page.locator('[data-telemetry-id="'+id+'"]');
const binary=process.env.MH_NATIVE_TEST_BINARY||fileURLToPath(new URL('../target/debug/MotionHarness',import.meta.url));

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
 const hint=async(page,enabled)=>{
  await control(page,'markers.settings').hover();
  const content=enabled?'AI 标记设置 · 由 Agent 决定是否保留':'AI 标记设置';
  await f.until(async()=>await page.getByRole('tooltip').textContent().catch(()=>undefined)===content,'marker settings tooltip reflects the policy');
  await page.mouse.move(0,0);
  await page.getByRole('tooltip').waitFor({state:'hidden'});
 };
 const iconStyles=page=>control(page,'markers.settings').locator('svg circle, svg path').evaluateAll(elements=>elements.map(element=>{
  const {fill,stroke,filter}=getComputedStyle(element);
  return {fill,stroke,filter};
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
 const originalIcon=await iconStyles(page);
 assert.equal(originalIcon.length,4);
 await hint(page,false);
 await toggle(page,true);
 await hint(page,true);await hint(other,true);
 assert.deepEqual(await layout(page),before,'the sidebar controls keep their geometry');
 assert.equal(await control(page,'markers.settings').textContent(),'');
 assert.deepEqual(await iconStyles(page),originalIcon);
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
  await control(page,'markers.settings').hover();
  const tooltip=page.locator('[data-slot="tooltip-content"]').filter({hasText:'由 Agent 决定是否保留'});
  await tooltip.waitFor();
  const view=page.viewportSize(),dock=await page.locator('.studio-notes').boundingBox(),hint=await tooltip.boundingBox();
  const x=Math.max(0,Math.floor(Math.min(dock.x,hint.x)-10)),y=Math.max(0,Math.floor(hint.y-10));
  await page.screenshot({path:join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,'marker-settings-tooltip.png'),clip:{x,y,width:view.width-x,height:Math.min(view.height-y,150)},animations:'disabled'});
  await page.mouse.move(0,0);
 }
 const hook=JSON.parse((await execute(binary,['hook','context','--project',directory],f.env,f.root)).split('\n')[1]);
 assert.equal(hook.markerAgentDecides,true);
 assert.equal(hook.markers[0].agentComment,progress);
 assert.equal(hook.markers[0].requestVersion,marker.requestVersion);

 const complete=(path,item)=>run(path,'marker','complete','--json',JSON.stringify({completions:[item]}));
 const summary='已统一标题与片尾字号，并检查了预览。';
 await complete(directory,{...standardTask,summary});
 await page.getByRole('tab',{name:/历史记录/}).click();
 await card.getByText(summary,{exact:true}).waitFor({state:'attached'});
 assert.equal((await list(directory)).markers[0].agentComment,undefined);

 await toggle(other,false);
 await hint(page,false);
 await assert.rejects(complete(pro.directory,{...proTask,decision:'delete'}),/Agent marker decisions are off/);
 const normal=await add(page,directory,'默认删除的普通标记',2);
 const normalTask={id:normal.id,requestVersion:normal.requestVersion};
 await leaveProgress(directory,normalTask);
 await complete(directory,{...normalTask,summary});
 assert.equal((await list(directory)).markers.length,1,'progress does not stop normal automatic removal');
 assert.equal((await list(pro.directory)).markers[0].id,proMarker.id);
 await toggle(page,true);
 await hint(other,true);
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

test('completed AI marker history survives removal and packaged reopen in Standard and Pro',{timeout:120000},async t=>{
 const f=await nativeFixture(t,'marker-history'),directory=join(f.root,'standard');
 await f.run('new',directory);
 const standard={directory,...await f.run('open',directory)},pro=await f.project('pro',proSource);
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
 const errors=[];
 const open=async(session)=>{
  const page=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN'});
  page.on('pageerror',error=>errors.push(String(error)));
  await page.goto(session.url);
  await page.locator('[data-preview-current="true"]').first().waitFor();
  if(!await control(page,'notes.add').isVisible()){
   await control(page,'dock.handle').click();
   if(!await control(page,'notes.add').isVisible())await control(page,'dock.notes').click();
  }
  return page;
 };
 const setHistory=async(page,wasEnabled,enabled)=>{
  await control(page,'markers.settings').click();
  const toggle=page.getByRole('switch',{name:'记录标记历史'});
  assert.equal(await toggle.isChecked(),wasEnabled);
  if(wasEnabled!==enabled){
   await toggle.click();
   await f.until(async()=>await toggle.isChecked()===enabled,'marker history setting saved');
  }
  await page.locator('.studio-notes-settings').getByRole('button',{name:'完成',exact:true}).click();
 };
 const run=(path,...args)=>f.run(...args,'--project',path);
 const inspect=async path=>(await run(path,'inspect','--view','full')).document;
 const openHistory=page=>page.getByRole('tab',{name:/历史记录/}).click();
 const summary='已修改并验证预览';
 const png=new PNG({width:1,height:1});png.data.fill(255);
 const image=PNG.sync.write(png),file=Buffer.from('Marker history reference');
 const upload=(bytes,kind,name)=>({reference:{$asset:createHash('sha256').update(bytes).digest('hex'),kind,name},base64:bytes.toString('base64')});
 const screenshot=upload(image,'image','marked-frame.png'),attachment=upload(file,'file','revision.txt');
 const seekable={id:'timed',label:'移动标题',notes:'把左边的标题向右移',origin:'user',timeSpace:'project',start:.25,anchor:{x:35,y:30},onResolve:'delete'};
 const create=async(path,marker,withFiles=false)=>{
  const change=withFiles?{...marker,screenshot:screenshot.reference,attachments:[attachment.reference]}:marker;
  await run(path,'marker','edit','--json',JSON.stringify({operation:'upsert',markers:[change],...(withFiles?{attachmentUploads:[screenshot,attachment]}:{})}));
  return (await run(path,'marker','list')).markers.find(item=>item.id===marker.id);
 };
 const complete=(path,marker)=>run(path,'marker','complete','--json',JSON.stringify({completions:[{id:marker.id,requestVersion:marker.requestVersion,summary}]}));

 for(const project of [standard,pro]){
  const path=project.directory,page=await open(project);
  assert.equal((await run(path,'marker','list')).recordMarkerHistory,false);
  await setHistory(page,false,true);
  const marker=await create(path,seekable,true);
  const list=await run(path,'marker','list');
  assert.equal(list.recordMarkerHistory,true);
  assert.equal(list.markers.length,1);
  const hook=JSON.parse((await execute(binary,['hook','context','--project',path],f.env,f.root)).split('\n')[1]);
  assert.equal(hook.recordMarkerHistory,true);
  const receipt=await complete(path,marker);
  assert.equal(receipt.userMarkers.pendingCount,0);
  const completed=await inspect(path);
  assert.equal(completed.timeMarkers?.[marker.id],undefined);
  const [entry]=Object.values(completed.markerHistory);
  assert.equal(entry.summary,summary);
  assert.deepEqual(entry.screenshot,screenshot.reference);
  assert.deepEqual(entry.attachments,[attachment.reference]);
  assert.equal(entry.position.start,.25);
  assert.equal(await page.locator(`[data-time-marker-id="${marker.id}"]`).count(),0);

  await openHistory(page);
  const card=page.locator('.studio-marker-history-card');
  await card.getByRole('button',{name:/查看标记记录/}).click();
  await card.getByText(summary,{exact:true}).waitFor();
  const original=card.getByRole('img',{name:'原始标注'});
  await f.until(async()=>await original.evaluate(node=>node.naturalWidth===1),'original marker screenshot loaded');
  const download=await card.getByRole('link',{name:/revision.txt/}).getAttribute('href');
  assert.equal(await (await page.request.get(new URL(download,page.url()).href)).text(),file.toString());
  await card.getByRole('button',{name:'定位标记'}).click();
  await f.until(async()=>Math.abs((await run(path,'studio','sessions')).sessions[0]?.state.playback.time-.25)<.06,'marker history seeks the playhead');
  if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR&&project===standard){
   await page.locator('.studio-notes').screenshot({path:join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,'marker-history.png')});
  }

  await setHistory(page,true,false);
  await complete(path,await create(path,{id:'after',label:'关闭后完成',timeSpace:'none',origin:'user',onResolve:'delete'}));
  assert.deepEqual((await inspect(path)).markerHistory,completed.markerHistory);
  const archive=join(f.root,`${project===standard?'standard':'pro'}.vmg`),restored=archive.replace(/\.vmg$/,'-restored');
  await run(path,'pack',archive);await f.run('unpack',archive,restored);
  const restoredSession=await f.run('open',restored);
  const reopened=await inspect(restored);
  assert.equal(reopened.recordMarkerHistory,false);
  assert.deepEqual(reopened.markerHistory,completed.markerHistory);
  const reopenedPage=await open(restoredSession);
  await openHistory(reopenedPage);
  const reopenedCard=reopenedPage.locator('.studio-marker-history-card');
  await reopenedCard.getByRole('button',{name:/查看标记记录/}).click();
  const restoredImage=reopenedCard.getByRole('img',{name:'原始标注'});
  await f.until(async()=>await restoredImage.evaluate(node=>node.naturalWidth===1),'packed history screenshot loaded');
  assert.equal(await reopenedCard.getByText(seekable.notes,{exact:true}).count(),1);
 }
 assert.deepEqual(errors,[]);
});
