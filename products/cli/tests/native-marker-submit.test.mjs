import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {PNG} from 'pngjs';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

const proSource=`import {defineComponent,defineComposition,field,useTime} from '@motionharness/sdk';
const Scene=defineComponent({id:'scene',parameters:{late:field.text({label:'Late colour',default:'#0000ff'})},component({late}){const time=useTime();return <div style={{width:160,height:90,background:time<1?'#ff0000':late}}/>;}});
export default defineComposition({id:'capture',component:Scene,width:160,height:90,duration:3,fps:30});`;
const standardSource=`export default function({root}){const scene=document.createElement('div');Object.assign(scene.style,{width:'100%',height:'100%'});root.append(scene);return {prepareFrame(time){scene.style.background=time<1?'#ff0000':'#0000ff';},dispose(){scene.remove();}};}`;
function pixel(frame){const png=PNG.sync.read(Buffer.from(frame.base64,'base64'));assert.deepEqual([png.width,png.height],[160,90]);const at=(45*png.width+80)*4;return [...png.data.subarray(at,at+4)];}

for(const type of ['standard','pro'])test(`${type}: marker submission folds the composer before slow capture and keeps saves retryable`,{timeout:180000},async t=>{
 let release;t.after(()=>release?.());
 const f=await nativeFixture(t,`marker-submit-${type}`);
 let session;
 if(type==='pro')session=await f.project('project',proSource);
 else{
  const directory=join(f.root,'project');await f.run('new',directory);
  await writeFile(join(directory,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:160,height:90,duration:3,fps:30}));
  await writeFile(join(directory,'src/scene.js'),standardSource);
  session={directory,...await f.run('open',directory)};
 }
 const api=session.sessionUrl+'/api',state=()=>fetch(api+'/state').then(r=>r.json());
 const post=async(route,body)=>{const response=await fetch(api+'/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const value=await response.json();assert.equal(response.status,200,JSON.stringify(value));return value;};
 let current=await state();
 const capture=async time=>{const start=performance.now();const frame=await post('preview/capture',{time,format:'png',expectedBuildId:current.buildId,expectedRevision:current.document.revision});t.diagnostic(`${type} capture ${time}: ${Math.round(performance.now()-start)} ms`);return frame;};
 assert.deepEqual(pixel(await capture(.2)),[255,0,0,255]);
 const profiles=(await readdir(session.scratch)).filter(name=>name.startsWith('chrome-'));
 assert.equal(profiles.length,1,'captures share the existing session browser');
 const port=Number((await readFile(join(session.scratch,profiles[0],'DevToolsActivePort'),'utf8')).split('\n')[0]);
 const capturePages=()=>fetch(`http://127.0.0.1:${port}/json/list`).then(r=>r.json()).then(items=>items.filter(item=>item.type==='page'&&item.url.includes('/preview/frame/')));
 const targets=async()=>(await capturePages()).map(item=>item.id);
 const first=await targets();assert.equal(first.length,1);
 const [capturePage]=await capturePages();
 assert.equal(new URL(capturePage.url).hostname,type==='standard'?'localhost':'127.0.0.1','Standard keeps its read-only preview origin');
 assert.deepEqual((await state()).studioSessions,[],'capture does not mount or attach Studio');
 if(type==='standard'){
  const previewApi=new URL(session.sessionUrl+'/api/state');previewApi.hostname='localhost';
  assert.equal((await fetch(previewApi)).status,403,'a Standard capture cannot read project APIs');
 }
 assert.deepEqual(pixel(await capture(1.5)),[0,0,255,255]);assert.deepEqual(await targets(),first,'reuse the loaded capture page');
 const sequence=await post('preview/capture',{times:[1.5,.2],format:'png',contactSheet:true,expectedBuildId:current.buildId,expectedRevision:current.document.revision});
 assert.equal(sequence.complete,true);assert.deepEqual(sequence.frames.map(pixel),[[0,0,255,255],[255,0,0,255]]);assert(sequence.contactSheet.base64);
 assert.deepEqual(await targets(),first,'sequence and contact sheet use the same page');
 await post('markers',{operation:'upsert',markers:[{id:'existing',timeSpace:'project',start:.2,label:'Existing'}],expectedRevision:current.document.revision,expectedBuildId:current.buildId});current=await state();
 assert.deepEqual(pixel(await capture(.2)),[255,0,0,255]);assert.deepEqual(await targets(),first,'data revisions do not reload the project');
 if(type==='pro'){
  const id=current.document.rootInstanceId;
  await f.run('param','set',id,'late','--value','"#00ff00"','--project',session.directory);current=await state();
  assert.deepEqual(pixel(await capture(1.5)),[0,255,0,255]);
 }
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1280,height:900}});const errors=[];page.on('pageerror',error=>errors.push(String(error)));
 const gate=new Promise(resolve=>{release=resolve;});let started=0,writes=0;
 await page.route('**/preview/capture',async route=>{started++;await gate;await route.continue();});
 page.on('request',request=>{if(request.method()==='POST'&&request.url().endsWith('/markers'))writes++;});
 await page.goto(session.url);await page.waitForSelector('main[data-preview-current="true"]');
 const composer=page.locator('[data-telemetry-id="markers.compose"]').first();
 const row=page.locator('.studio-agent-pair'),rest=await row.boundingBox();assert(rest);
 const snapshot=async name=>{const output=process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR;if(output){await mkdir(output,{recursive:true});await page.screenshot({path:join(output,`${type}-composer-${name}.png`)});}};
 const collapsed=async()=>{
  await f.until(async()=>await row.getAttribute('data-state')==='rest','the submitted input row returns to rest',3000);
  assert.equal(await row.evaluate(node=>node.contains(node.ownerDocument.activeElement)),false,'another draft requires a new click');
  await f.until(async()=>{const box=await row.boundingBox();return box&&box.width<=rest.width+1&&box.height<=rest.height+1;},'the submitted input row visually folds',3000);
 };
 await composer.fill('Keep the whole note while saving');
 await f.until(()=>started>0,'capture starts before Enter');
 await snapshot('open');
 const start=performance.now();await composer.press('Enter');
 await page.waitForSelector('[data-save-state="saving"] .studio-mark-body',{timeout:1000});
 await page.waitForSelector('.studio-save-status[data-save-phase="saving"]',{timeout:1000});
 assert.equal(await composer.inputValue(),'');assert.equal(writes,0,'note is pending until its image is ready');
 t.diagnostic(`${type} Enter to saving feedback: ${Math.round(performance.now()-start)} ms`);
 await collapsed();await snapshot('sent');await page.keyboard.press('Enter');
 assert.equal(await row.getAttribute('data-state'),'rest','Enter after sending does not start a second draft');
 release();await page.waitForSelector('[data-save-state="saving"]',{state:'detached',timeout:20000});
 const saved=await state(),note=Object.values(saved.document.timeMarkers).find(item=>item.notes==='Keep the whole note while saving');
 assert(note);assert.match(note.screenshot?.name,/^marked-frame-/);assert.equal(note.attachments,undefined);assert.equal(writes,1,'one atomic note and image save');assert.deepEqual(errors,[]);
 const context=await fetch(api+'/marker-context').then(r=>r.json()),contextNote=context.markers.find(item=>item.id===note.id);
 assert(contextNote.screenshotFile);assert.equal(contextNote.attachmentFiles,undefined);
 assert((await readFile(contextNote.screenshotFile)).length>0,'the Agent can still read the hidden frame');
 const openNote=async()=>{
  await page.locator(`.studio-time-marker[data-time-marker-id="${note.id}"]`).click();
  const editor=page.locator('[data-telemetry-id="markers.quick-edit"]');await editor.locator('.studio-point-note').waitFor();return editor;
 };
 let editor=await openNote();assert.equal(await editor.locator('.studio-marker-images').count(),0,'reopening shows no automatic attachment');
 await editor.locator('[data-telemetry-id="markers.attachment.file"]').setInputFiles({name:'brief.txt',mimeType:'text/plain',buffer:Buffer.from('User-added reference')});
 await editor.getByText('brief.txt',{exact:true}).waitFor();
 assert((await editor.locator('.studio-marker-file small').textContent()).includes('1'),'manual attachment numbering starts at one');
 await editor.locator('[data-telemetry-id="markers.compose.save"]').click();await editor.waitFor({state:'detached'});
 await f.until(async()=>(await state()).document.timeMarkers[note.id].attachments?.length===1,'manual attachment saved');
 assert.deepEqual((await state()).document.timeMarkers[note.id].screenshot,note.screenshot);
 editor=await openNote();assert.equal(await editor.locator('.studio-marker-images > *').count(),1);
 await page.keyboard.press('Escape');await editor.waitFor({state:'detached'});
 const noteWithAttachment=(await state()).document.timeMarkers[note.id];
 let fail=true;const attempts=[];
 await page.route('**/markers',async route=>{
  const request=route.request();
  assert.match(request.headers()['content-type'],/^multipart\/form-data;/);
  const metadata=request.postData().split('\r\n\r\n')[1].split('\r\n',1)[0];
  attempts.push(JSON.parse(metadata).markers[0]);
  if(fail){fail=false;await route.fulfill({status:409,contentType:'application/json',body:JSON.stringify({error:'Test connection failure'})});}
  else await route.continue();
 });
 await composer.fill('Retain and retry this note');
 assert.equal(await row.getAttribute('data-state'),'open');
 await row.locator('[data-telemetry-id="markers.compose.save"]').click();await collapsed();
 await page.waitForSelector('[data-save-state="error"] .studio-mark-body');
 let archiveRequests=0,downloads=0;page.on('request',request=>{if(request.url().endsWith('/project/download'))archiveRequests++;});page.on('download',()=>downloads++);
 await page.evaluate(()=>{window.pickAttempts=0;window.showSaveFilePicker=async()=>{window.pickAttempts++;throw Error('Unexpected file picker');};});
 const exportEditable=async()=>{
  await page.locator('[data-slot="dropdown-menu-content"]').waitFor({state:'detached'});
  await page.locator('[data-telemetry-id="topbar.project-menu"]').click();
  await page.locator('[data-project-menu-group="project"]').press('ArrowRight');
  await page.locator('[data-telemetry-id="project.export-editable"]').click();
 };
 const retry=page.locator(`[data-pending-note-id="${attempts[0].id}"] [data-telemetry-id="markers.notes.retry"]`);
 const blocked=async()=>{
  await exportEditable();
  await retry.waitFor();
  await page.waitForFunction(()=>document.activeElement?.dataset.telemetryId==='markers.notes.retry');
  assert.equal(archiveRequests,0,'an unsaved annotation must block the archive request');
  assert.equal(downloads,0,'neither project type starts a download');
  assert.equal(await page.evaluate(()=>window.pickAttempts),0,'blocked saves do not create an empty destination');
 };
 await blocked();
 await page.locator('[data-telemetry-id="topbar.rename"]').click();
 const title=page.locator('[data-telemetry-id="topbar.rename.field"]');await title.fill('Rename after failed note');await title.press('Enter');
 await page.locator('[data-telemetry-id="topbar.rename"]').waitFor();
 await f.until(async()=>(await state()).document.title==='Rename after failed note','unrelated edit saved');
 await blocked();
 await retry.click();
 await page.waitForSelector('[data-save-state]',{state:'detached'});
 assert.equal(attempts.length,2);assert.deepEqual(attempts[1],attempts[0],'retry keeps the note, attachment and marker identity');
 const stored=(await state()).document.timeMarkers[attempts[0].id];assert.equal(stored.notes,'Retain and retry this note');
 await page.evaluate(()=>{window.showSaveFilePicker=undefined;});
 const downloaded=page.waitForEvent('download');await exportEditable();
 const archive=join(f.root,'saved.vmg');await (await downloaded).saveAs(archive);assert.equal(downloads,1);
 const unpacked=join(f.root,'unpacked');await f.run('unpack',archive,unpacked);const copy=await f.run('open',unpacked);
 const archived=await fetch(copy.sessionUrl+'/api/state').then(r=>r.json());assert.deepEqual(archived.document.timeMarkers[stored.id],stored);
 assert.deepEqual(archived.document.timeMarkers[note.id],noteWithAttachment);
 const copiedContext=await fetch(copy.sessionUrl+'/api/marker-context').then(r=>r.json()),copiedNote=copiedContext.markers.find(item=>item.id===note.id);
 assert(copiedNote.screenshotFile.startsWith(unpacked));assert((await readFile(copiedNote.screenshotFile)).length>0);
 assert.equal(archived.document.title,'Rename after failed note');
 await f.run('close',session.directory);const reopened=await f.run('open',session.directory);
 const restored=await fetch(reopened.sessionUrl+'/api/state').then(r=>r.json());assert.deepEqual(restored.document.timeMarkers[note.id],noteWithAttachment);
});
