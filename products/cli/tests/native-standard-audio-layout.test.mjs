import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,readFile,writeFile,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {inspectCompositionPackage} from '../../../packages/project-format/dist/index.js';
import {standardAudioEntries} from '../../../packages/studio/dist/standard/audio-keys.js';

/** The saved row of reference `index` in `audio`, as Studio keys it. */
const rowOf=(layout,audio,index)=>layout?.clips.find(clip=>clip.key===standardAudioEntries(audio)[index].key)?.row;
import {nativeFixture} from './native-harness.mjs';

test('Standard audio rows save before GUI export while CLI packages only saved metadata',{timeout:180000},async t=>{
 const f=await nativeFixture(t,'standard-audio-layout'),directory=join(f.root,'project');
 await f.run('new',directory);await mkdir(join(directory,'assets'));
 const wave=Buffer.alloc(44+96000);wave.write('RIFF');wave.writeUInt32LE(wave.length-8,4);wave.write('WAVEfmt ',8);wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(48000,24);wave.writeUInt32LE(96000,28);wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write('data',36);wave.writeUInt32LE(96000,40);
 for(let at=44;at<wave.length;at+=2)wave.writeInt16LE(8192,at);
 await writeFile(join(directory,'assets/hit.wav'),wave);
 const config=JSON.parse(await readFile(join(directory,'mh.json'),'utf8'));
 config.duration=6;config.audio=[{src:'assets/hit.wav',start:0,duration:.5},{src:'assets/hit.wav',start:0,duration:.5},{src:'assets/hit.wav',start:3,duration:.5}];
 await writeFile(join(directory,'mh.json'),JSON.stringify(config));
 const scene=await readFile(join(directory,'src/scene.js'),'utf8');
 const session=await f.run('open',directory),run=(...args)=>f.run(...args,'--project',directory);
 const state=async()=>{const r=await fetch(`${session.sessionUrl}/api/state`);assert(r.ok);return r.json();};
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'}),errors=[];page.on('pageerror',error=>errors.push(String(error)));
 const evidence=process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR?join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,'standard-audio-layout'):fileURLToPath(new URL('../../../.tmp/native-tests/standard-audio-layout/',import.meta.url));await mkdir(evidence,{recursive:true});
 async function ready(page){try{await page.locator('main[data-preview-current="true"]').waitFor();const toggle=page.locator('.studio-timeline-toggle');if(await toggle.getAttribute('aria-expanded')==='false')await toggle.click();await page.locator('[data-audio-clip="2"]').waitFor();}catch(error){
  await page.screenshot({path:join(evidence,'failure.png')});await writeFile(join(evidence,'failure.json'),JSON.stringify({errors,host:await state().catch(error=>String(error)),dom:await page.locator('body').innerText(),frames:page.frames().map(frame=>frame.url()),stage:await page.locator('.standard-stage').innerHTML()},null,2));throw error;
 }}
 await page.goto(session.url);await ready(page);
 await page.getByRole('button',{name:'解锁全部音频',exact:true}).click();
 const lane=index=>page.locator(`[data-audio-clip="${index}"]`).getAttribute('data-lane');
 assert.equal(await lane(1),'1');
 const clientId=await page.locator('meta[name="mh-client"]').getAttribute('content');
 const clip=page.locator('[data-audio-clip="1"]');await clip.scrollIntoViewIfNeeded();
 const box=await clip.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
 await page.mouse.move(x,y);await page.mouse.down();
 try{
  await page.mouse.move(x+10,y);
  const response=await fetch(`${session.sessionUrl}/api/studio/control`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clientId,operation:{type:'project-transition',phase:'prepare'}})});
  assert.equal(response.status,409,await response.clone().text());
  assert.match((await response.json()).error,/请先确认或取消当前编辑/);
  await page.keyboard.press('Escape');
 }finally{await page.mouse.up();}
 async function drag(index,seconds,rows){
  await page.locator('[data-telemetry-id="timeline.standard.audio.lock"]:enabled').waitFor();
  const clip=page.locator(`[data-audio-clip="${index}"]`);await clip.scrollIntoViewIfNeeded();const box=await clip.boundingBox();
  const pps=box.width/.5,x=box.x+box.width/2,y=box.y+box.height/2;
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+seconds*pps,y+rows*46,{steps:10});await page.mouse.up();
 }
 await drag(1,1,0);
 await f.until(async()=>Math.abs(JSON.parse(await readFile(join(directory,'mh.json'),'utf8')).audio[1].start-1)<.02,'horizontal move saved');
 await ready(page);assert.equal(await lane(1),'1','moving into a gap must retain its original row');
 await drag(2,0,2);
 await f.until(async()=>await lane(2)==='2','vertical move changes only display row');
 const authored=await readFile(join(directory,'mh.json'),'utf8'),audio=JSON.parse(authored).audio;
 await f.until(async()=>rowOf((await state()).audioLayout,audio,2)===2,'first layout saved');
 // A failed atomic replacement must not publish unsaved layout in host state.
 const savedLayout=(await state()).audioLayout,sidecar=join(directory,'.mh/audio-layout.json');
 await rename(sidecar,sidecar+'.saved');await mkdir(sidecar);
 try{
  const rejected=await fetch(`${session.sessionUrl}/api/studio/audio-layout`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...savedLayout,clips:savedLayout.clips.map(clip=>({...clip,row:0}))})});
  assert.equal(rejected.ok,false);assert.deepEqual((await state()).audioLayout,savedLayout);
 }finally{await rm(sidecar,{recursive:true});await rename(sidecar+'.saved',sidecar);}
 // Multiple live pages must not require picking a client for CLI pack.
 const other=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});await other.goto(session.url);await ready(other);
 let blocked,release;
 const blockedRequest=new Promise(resolve=>{blocked=resolve;}),held=new Promise(resolve=>{release=resolve;});
 await page.route('**/api/studio/audio-layout',async route=>{blocked();await held;await route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({error:'Layout storage unavailable'})});});
 await drag(2,0,-1);await blockedRequest;
 assert.equal(await lane(2),'1');assert.equal(await readFile(join(directory,'mh.json'),'utf8'),authored,'row-only drag never writes author data');
 const output=join(f.root,'portable.vmg');await run('pack',output);
 const packed=await inspectCompositionPackage(await readFile(output)),saved=packed.manifest.editor?.audioLayout;
 assert(saved);assert.equal(rowOf(saved,audio,1),1);assert.equal(rowOf(saved,audio,2),2,'CLI reads the saved sidecar without collecting unsaved page rows');
 assert([...packed.files.keys()].every(path=>!path.includes('/.mh/')));
 await other.close();
 // GUI export waits for its writer; an explicit failure cannot request an
 // archive or start a browser download. Retry persists the current rows first.
 let archiveRequests=0,downloads=0;const exportEvents=[];
 page.on('request',request=>{if(/\/(studio\/audio-layout|project\/download)$/.test(new URL(request.url()).pathname))exportEvents.push({at:Date.now(),type:'request',url:request.url(),method:request.method(),body:request.postData()});});
 page.on('response',response=>{if(/\/(studio\/audio-layout|project\/download)$/.test(new URL(response.url()).pathname))exportEvents.push({at:Date.now(),type:'response',url:response.url(),status:response.status()});});
 page.on('download',download=>exportEvents.push({at:Date.now(),type:'download',name:download.suggestedFilename()}));
 await page.evaluate(()=>{
  window.__audioLayoutExportEvents=[];
  for(const type of ['pointerdown','pointerup','click','keydown'])document.addEventListener(type,event=>{
   const target=event.target instanceof Element?event.target.closest('[data-telemetry-id]'):null;
   if(target&&['topbar.project-menu','project.export-editable'].includes(target.getAttribute('data-telemetry-id')))
    window.__audioLayoutExportEvents.push({at:Date.now(),type,key:event.key,target:target.getAttribute('data-telemetry-id')});
  },true);
 });
 const recordExport=async label=>{
  exportEvents.push({at:Date.now(),type:'state',label,archiveRequests,downloads,errors:[...errors],host:await state(),saved:JSON.parse(await readFile(sidecar,'utf8')),
   page:await page.evaluate(()=>({events:window.__audioLayoutExportEvents,focused:document.activeElement?.outerHTML,menu:[...document.querySelectorAll('[data-telemetry-id="topbar.project-menu"],[data-telemetry-id="project.export-editable"]')].map(element=>({html:element.outerHTML,rect:element.getBoundingClientRect().toJSON()})),text:document.body.innerText}))});
  await writeFile(join(evidence,'export-events.json'),JSON.stringify(exportEvents,null,2));
 };
 page.on('request',request=>{if(new URL(request.url()).pathname.endsWith('/project/download'))archiveRequests++;});
 page.on('download',()=>downloads++);
 await page.evaluate(()=>{Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true});});
 const exportProject=async label=>{
  try{
   await recordExport(`${label}:before-open`);
   // A failed save can show its status before the previous menu's exit
   // animation unmounts. A visible closing item is not a fresh open menu.
   const menu=page.locator('.studio-brand-menu-content'),trigger=page.locator('[data-telemetry-id="topbar.project-menu"]');
   await menu.waitFor({state:'detached'});await trigger.click();
   await f.until(async()=>await trigger.getAttribute('aria-expanded')==='true','project menu is open');
   await page.locator('[data-project-menu-group="project"]').press('ArrowRight');
   const item=page.locator('[data-telemetry-id="project.export-editable"]');await item.waitFor({state:'visible'});
   assert.equal(await menu.getAttribute('data-state'),'open');
   assert.equal(await item.getAttribute('role'),'menuitem');assert.equal(await item.getAttribute('data-disabled'),null);
   assert.notEqual(await item.getAttribute('aria-disabled'),'true');
   await recordExport(`${label}:menu-open`);await item.click();
   await menu.waitFor({state:'detached'});await recordExport(`${label}:selected`);
  }catch(error){await recordExport(`${label}:failed`);await page.screenshot({path:join(evidence,'export-failure.png')});throw error;}
 };
 await exportProject('expected-failure');release();
 await page.getByText('显示行保存失败，请重试导出工程。',{exact:true}).first().waitFor();
 assert.equal(archiveRequests,0);assert.equal(downloads,0);
 await page.unroute('**/api/studio/audio-layout');
 const downloading=page.waitForEvent('download');void downloading.catch(()=>{});await exportProject('retry');
 const downloaded=await downloading,guiPackage=join(f.root,'gui.vmg');await downloaded.saveAs(guiPackage);
 const layout=(await inspectCompositionPackage(await readFile(guiPackage))).manifest.editor?.audioLayout;
 assert(layout);assert.equal(rowOf(layout,audio,1),1);assert.equal(rowOf(layout,audio,2),1);
 assert.equal(archiveRequests,1);assert.equal(downloads,1);await recordExport('download-complete');
 await page.screenshot({path:join(evidence,'before-pack.png')});
 const beforeAudio=join(f.root,'before.wav');await run('render',beforeAudio,'--json',JSON.stringify({start:1.1,duration:.1}));
 await page.close();
 const restored=join(f.root,'restored');await f.run('unpack',guiPackage,restored);const reopened=await f.run('open',restored);
 const imported=await browser.newPage({viewport:{width:1440,height:900},locale:'zh-CN'});imported.on('pageerror',error=>errors.push(String(error)));
 await imported.goto(reopened.url);await ready(imported);
 assert.equal(await imported.locator('[data-audio-clip="1"]').getAttribute('data-lane'),'1');
 assert.equal(await imported.locator('[data-audio-clip="2"]').getAttribute('data-lane'),'1');
 assert.deepEqual(JSON.parse(await readFile(join(restored,'mh.json'),'utf8')).audio,JSON.parse(authored).audio);
 const afterAudio=join(f.root,'after.wav');await f.run('render',afterAudio,'--project',restored,'--json',JSON.stringify({start:1.1,duration:.1}));
 const before=await readFile(beforeAudio),after=await readFile(afterAudio);assert.deepEqual(after,before);assert(before.subarray(44).some(byte=>byte!==0),'the moved sound is audible after package reopen');
 assert.equal(await readFile(join(directory,'src/scene.js'),'utf8'),scene);assert.deepEqual(errors,[]);
 await imported.screenshot({path:join(evidence,'after-unpack.png')});
 await imported.close();
 // Background packing remains available for unfinished source. Rows follow
 // each reference rather than its position, so an outside reorder keeps them.
 const changed=JSON.parse(authored);changed.audio.reverse();await writeFile(join(directory,'mh.json'),JSON.stringify(changed));
 await writeFile(join(directory,'src/scene.js'),'export default () => {');
 const unfinished=join(f.root,'unfinished.vmg');await run('pack',unfinished);
 const background=await inspectCompositionPackage(await readFile(unfinished));
 assert.equal(background.manifest.workState,'unverified');assert.equal(rowOf(background.manifest.editor?.audioLayout,changed.audio,0),rowOf(layout,audio,2));
});
