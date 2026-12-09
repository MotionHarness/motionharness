import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

const binary=fileURLToPath(new URL('../target/debug/MotionHarness',import.meta.url));
const evidence=fileURLToPath(new URL('../../../.tmp/marker-files/',import.meta.url));
const source=`import {defineComponent,defineComposition,field} from '@motionharness/sdk';
const Scene=defineComponent({id:'scene',parameters:{title:field.text({label:'Title',default:'Reference images'})},component:({title})=><div data-image-scene style={{width:'100%',height:'100%',background:'#173044',color:'white',fontSize:22,padding:16}}>{title}</div>});
export default defineComposition({id:'marker-attachments',component:Scene,width:320,height:180,fps:10,duration:1});`;
function hookContext(f,project){return new Promise((resolve,reject)=>{
 const child=spawn(binary,['hook','context','--project',project],{env:f.env,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
 child.stdout.on('data',bytes=>stdout+=bytes);child.stderr.on('data',bytes=>stderr+=bytes);child.once('error',reject);child.once('close',code=>code===0?resolve({stdout,stderr}):reject(Error(stderr)));
});}
function original(color,name){
 const image=new PNG({width:96,height:64});
 for(let y=0;y<64;y++)for(let x=0;x<96;x++){const at=(y*96+x)*4;image.data.set(x>20&&x<76&&y>16&&y<48?color:[240,240,240,255],at);}
 const bytes=PNG.sync.write(image),reference={$asset:createHash('sha256').update(bytes).digest('hex'),kind:'image',name};
 return {bytes,reference,base64:bytes.toString('base64')};
}

test('mixed annotation files are atomic, readable and portable without changing rendered pixels',{timeout:240000},async t=>{
 const f=await nativeFixture(t,'marker-images');f.env.MH_SETTINGS_DIR=join(f.root,'settings');
 const project=await f.project('project',source),run=(...args)=>f.run(...args,'--project',project.directory);
 const red=original([220,40,50,255],'red.png'),green=original([30,175,90,255],'green.png');
 const screenshot=original([30,80,220,255],'marked-frame-0s.jpg');
 const file=(name,bytes,kind='file')=>({bytes,reference:{$asset:createHash('sha256').update(bytes).digest('hex'),kind,name},base64:bytes.toString('base64')});
 const brief=file('design-brief.txt',Buffer.from('Use the attached palette.')),
  empty=file('empty',Buffer.alloc(0)),binaryFile=file('unknown.weird',Buffer.from([0,255,1,37])),
  brokenImage=file('broken.png',Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(16)]),'image');
 const largeBytes=Buffer.alloc(76*1024*1024+23,0x37);
 const browserFile={reference:{$asset:createHash('sha256').update(largeBytes).digest('hex'),kind:'file',name:'reference.bin'}};
 const browserPath=join(f.root,browserFile.reference.name);
 await writeFile(browserPath,largeBytes);
 const before=join(f.root,'before.png'),after=join(f.root,'after.png');
 await run('preview','--time','0','--output',before);
 await run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:'reference',label:'Reference',origin:'user',timeSpace:'project',start:0,anchor:{x:90,y:70},notes:'Keep this text',screenshot:screenshot.reference,attachments:[red.reference,brief.reference]},{id:'other-files',label:'Files of any type',origin:'user',timeSpace:'project',start:.5,attachments:[empty.reference,binaryFile.reference,brokenImage.reference]}],attachmentUploads:[screenshot,red,brief,empty,binaryFile,brokenImage].map(({reference,base64})=>({reference,base64}))}));
 let listed=await run('marker','list'),marker=listed.markers.find(item=>item.id==='reference');
 assert.equal(marker.origin,'user');assert.equal(marker.target,undefined);assert.equal(marker.context,undefined);assert.equal(marker.targetInfo,undefined);
 assert.equal(marker.attachmentFiles[0].attachment,1);assert.deepEqual(await readFile(marker.attachmentFiles[0].path),red.bytes);
 assert.deepEqual(await readFile(marker.screenshotFile),screenshot.bytes);
 const contextResponse=await fetch(project.url+project.api+'/marker-context');assert.equal(contextResponse.status,200,await contextResponse.text());
 const hookResult=await hookContext(f,project.directory),hook=hookResult.stdout;
 assert(hook.includes('attachmentFiles'),hookResult.stderr);assert(hook.includes(marker.attachmentFiles[0].path));assert(hook.includes('open every attachmentFiles.path'));
 assert(!hook.includes(red.base64));
 assert(hook.includes(marker.screenshotFile));assert(hook.includes('Open each screenshotFile'));
 const initial=(await run('inspect','--view','full')).document;
 await assert.rejects(run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:'reference',attachments:[green.reference]}],attachmentUploads:[{reference:green.reference,base64:red.base64}]})),/content differs/);
 assert.deepEqual((await run('inspect','--view','full')).document,initial,'failed uploads must not publish partial comments');
 const metadata=await fetch(project.url+project.api+`/assets/info?hash=${brief.reference.$asset}&metadata=true`);
 assert.equal(metadata.status,200);assert.equal((await metadata.json()).bytes,brief.bytes.length);
 const download=await fetch(project.url+project.api+`/assets/${brief.reference.$asset}`);
 assert.equal(download.headers.get('content-type'),'application/octet-stream');assert.equal(download.headers.get('content-disposition'),'attachment');assert.equal(download.headers.get('x-content-type-options'),'nosniff');assert.deepEqual(Buffer.from(await download.arrayBuffer()),brief.bytes);
 const other=(await run('marker','list')).markers.find(item=>item.id==='other-files');
 for(const [index,attachment] of other.attachmentFiles.entries())assert.deepEqual(await readFile(attachment.path),[empty,binaryFile,brokenImage][index].bytes);
 await run('preview','--time','0','--output',after);
 assert.deepEqual(PNG.sync.read(await readFile(after)).data,PNG.sync.read(await readFile(before)).data,'reference attachments must not alter authored pixels');

 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage({viewport:{width:1200,height:800}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const openCard=async()=>{
   await page.locator('.studio-canvas-marker[data-time-marker-id="reference"]').click();
   await page.locator('[data-telemetry-id="markers.quick-edit"] .studio-point-note').waitFor();
   await page.keyboard.press('Escape');await page.locator('[data-telemetry-id="markers.quick-edit"]').waitFor({state:'detached'});
   await page.locator('[data-telemetry-id="dock.notes"]').click();
   const head=page.locator('.studio-note[data-note-id="reference"] [data-telemetry-id="markers.manager.edit"]');
   if(await head.getAttribute('aria-expanded')!=='true')await head.click();
   await page.locator('.studio-note-editor').waitFor();
  };
  await page.goto(project.url+'/?lang=en');
  await openCard();
  const comment=page.getByLabel('AI marker comment',{exact:true});await comment.waitFor();
  assert.equal(await page.getByRole('checkbox',{name:'Associate object',exact:true}).getAttribute('aria-checked'),'false');
  const briefLink=page.getByRole('link',{name:/design-brief.txt/});await briefLink.waitFor();
  assert.equal(await briefLink.getAttribute('download'),'design-brief.txt');
  await f.until(async()=>(await briefLink.textContent()).includes(`${brief.bytes.length} B`),'saved file size');
  const [downloaded]=await Promise.all([page.waitForEvent('download'),briefLink.click()]);
  assert.equal(downloaded.suggestedFilename(),'design-brief.txt');
  await downloaded.saveAs(join(evidence,'downloaded-brief.txt'));
  assert.deepEqual(await readFile(join(evidence,'downloaded-brief.txt')),brief.bytes);
  const first=page.getByRole('button',{name:'Preview image 1',exact:true});await first.hover();
  assert.equal(await page.locator('.studio-note-editor .studio-marker-images > *').count(),2,'hidden screenshot does not appear among user attachments');
  await page.locator('.studio-marker-image-preview > img[alt="Image 1 preview"]').waitFor();
  await mkdir(evidence,{recursive:true});await page.screenshot({path:join(evidence,'attachments.png')});
  await comment.evaluate((element,{base64})=>{
   const transfer=new DataTransfer();transfer.items.add(new File([Uint8Array.from(atob(base64),value=>value.charCodeAt(0))],'green.png',{type:'image/png'}));
   element.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:transfer}));
  },{base64:green.base64});
  await page.getByRole('button',{name:'Preview image 3',exact:true}).waitFor();assert.equal(await comment.inputValue(),'Keep this text');
  await page.locator('.studio-note-editor').getByLabel('Choose annotation attachments',{exact:true}).setInputFiles(browserPath);
  await page.getByText(browserFile.reference.name,{exact:true}).waitFor();
  await comment.fill('Use the green in image 3');
  let fail=true;
  await page.route('**/api/markers',route=>{if(fail&&route.request().method()==='POST'){fail=false;return route.fulfill({status:500,json:{error:'Temporary image save failure'}});}return route.continue();});
  await page.locator('[data-telemetry-id="markers.save"]').click();
  await page.locator('.studio-marker-form [role="alert"]').waitFor();
  assert.equal(await comment.inputValue(),'Use the green in image 3');assert.equal(await page.getByRole('button',{name:'Preview image 3',exact:true}).count(),1);
  assert.equal((await run('marker','list')).markers.find(item=>item.id==='reference').attachments.length,2);
  await page.locator('[data-telemetry-id="markers.save"]').click();
  await f.until(async()=>{const current=(await run('marker','list')).markers.find(item=>item.id==='reference');return current.attachments.length===4&&current.notes==='Use the green in image 3';},'image and comment saved together');
  await openCard();
  await page.getByRole('button',{name:'Preview image 3',exact:true}).hover();await page.locator('.studio-marker-image-preview > img[alt="Image 3 preview"]').waitFor();
  await page.screenshot({path:join(evidence,'attachments-saved.png')});
  await page.setViewportSize({width:320,height:720});
  await comment.waitFor();await page.screenshot({path:join(evidence,'attachments-narrow.png')});
  const form=page.locator('.studio-note-editor');assert((await form.boundingBox()).width<=296);
  await page.setViewportSize({width:1200,height:800});
  await page.mouse.move(600,760);await page.locator('.studio-marker-image-preview').waitFor({state:'hidden'});
  await page.locator('.studio-note-editor [data-telemetry-id="markers.save"]').click();await page.locator('.studio-note-editor').waitFor({state:'detached'});
  await openCard();
  await page.getByRole('button',{name:'Preview image 3',exact:true}).hover();
  await page.locator('.studio-marker-image-preview > img[alt="Image 3 preview"]').waitFor();
  await page.screenshot({path:join(evidence,'attachments-reopened.png')});
  await page.goto(project.url+'/?lang=zh-CN');
  await openCard();
  await page.getByRole('button',{name:'预览图 3',exact:true}).hover();
  await page.locator('.studio-marker-image-preview > img[alt="图 3 预览"]').waitFor();
  await page.screenshot({path:join(evidence,'attachments-zh.png')});
  await page.setViewportSize({width:320,height:720});await page.screenshot({path:join(evidence,'attachments-zh-narrow.png')});
  await page.setViewportSize({width:1200,height:800});
  await page.locator('[data-telemetry-id="markers.attachment.remove"]').first().click();
  await page.locator('[data-telemetry-id="markers.save"]').click();
  await f.until(async()=>{const current=(await run('marker','list')).markers.find(item=>item.id==='reference');return current.attachments.length===3&&current.attachments[1].$asset===green.reference.$asset;},'remove one image');
  await run('history','undo');
  assert.deepEqual((await run('marker','list')).markers.find(item=>item.id==='reference').attachments,[red.reference,brief.reference,green.reference,browserFile.reference]);
  await openCard();
  await page.locator('[data-telemetry-id="markers.delete"]').click();
  await f.until(async()=>!(await run('marker','list')).markers.some(item=>item.id==='reference'),'delete annotation');
  await run('history','undo');
  assert.equal((await run('marker','list')).markers.find(item=>item.id==='reference').attachments.length,4);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}

 listed=await run('marker','list');marker=listed.markers.find(item=>item.id==='reference');
 const largePath=marker.attachmentFiles[3].path;
 assert.equal(createHash('sha256').update(await readFile(largePath)).digest('hex'),browserFile.reference.$asset);
 const streamedHook=await hookContext(f,project.directory);
 assert(streamedHook.stdout.includes(largePath));assert(streamedHook.stdout.length<64*1024);
 const version=marker.requestVersion;
 await run('marker','complete','--json',JSON.stringify({completions:[{id:marker.id,requestVersion:version}]}));
 await run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:marker.id,attachments:[green.reference,brief.reference,red.reference,browserFile.reference]}]}));
 assert.equal((await run('marker','list')).markers.find(item=>item.id===marker.id).completion,undefined);
 await assert.rejects(run('marker','complete','--json',JSON.stringify({completions:[{id:marker.id,requestVersion:version}]})),/instruction changed/);
 marker=(await run('marker','list')).markers.find(item=>item.id==='reference');assert.deepEqual(marker.attachments,[green.reference,brief.reference,red.reference,browserFile.reference]);
 for(const image of marker.attachmentFiles)assert((await readFile(image.path)).length>0,'undo must retain original image bytes');
 const saved=(await run('inspect','--view','full')).document;
 assert(!JSON.stringify(saved).includes('attachmentFiles'));assert(!JSON.stringify(saved).includes('base64'));
 const checkpoint=(await run('checkpoint','create','Mixed attachments')).checkpoint;
 await run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:marker.id,notes:'Uncheckpointed comment'}]}));
 await run('checkpoint','restore',checkpoint.id);
 assert.deepEqual((await run('inspect','--view','full')).document.timeMarkers.reference.attachments,saved.timeMarkers.reference.attachments);
 const recovery=join(f.root,'recovered-work');await run('checkpoint','recover-work',recovery);await f.run('open',recovery);
 const recovered=await f.run('marker','list','--project',recovery);
 assert.equal(recovered.markers.find(item=>item.id==='reference').notes,'Uncheckpointed comment');
 const recoveredFiles=recovered.markers.find(item=>item.id==='other-files');
 for(const [index,attachment] of recoveredFiles.attachmentFiles.entries())assert.deepEqual(await readFile(attachment.path),[empty,binaryFile,brokenImage][index].bytes);
 const exported=await run('render',join(f.root,'with-attachments.mp4'),'--json',JSON.stringify({format:'mp4',duration:.2,fps:10,quality:'high'}));
 assert.equal(exported.saved,true);assert((await readFile(exported.output)).includes(Buffer.from('ftyp')));
 const archive=join(f.root,'images.vmg'),restored=join(f.root,'restored');
 await run('pack',archive);await f.run('unpack',archive,restored);await f.run('open',restored);
 const reopened=await f.run('marker','list','--project',restored),restoredMarker=reopened.markers.find(item=>item.id==='reference');
 assert.deepEqual(restoredMarker.attachments,saved.timeMarkers.reference.attachments);
 assert.deepEqual(restoredMarker.screenshot,screenshot.reference);assert(restoredMarker.screenshotFile.startsWith(restored));
 assert.deepEqual(await readFile(restoredMarker.screenshotFile),screenshot.bytes);
 const restoredFiles=reopened.markers.find(item=>item.id==='other-files');
 for(const [index,attachment] of restoredFiles.attachmentFiles.entries())assert.deepEqual(await readFile(attachment.path),[empty,binaryFile,brokenImage][index].bytes);
 for(const attachment of restoredMarker.attachmentFiles){assert(attachment.path.startsWith(restored));assert((await readFile(attachment.path)).length>0);}
 assert.equal(createHash('sha256').update(await readFile(restoredMarker.attachmentFiles[3].path)).digest('hex'),browserFile.reference.$asset);
});
