import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

const source=`import {defineComponent,defineComposition,field} from '@motionharness/sdk';
const Scene=defineComponent({id:'scene',parameters:{title:field.text({label:'Title',default:'Before'})},component:({title})=><div data-marker-scene style={{width:'100%',height:'100%',background:'#173044',color:'white'}}>{title}</div>});
export default defineComposition({id:'marker-review',component:Scene,width:240,height:135,fps:10,duration:1});`;

test('AI annotations survive browser creation, explicit completion, undo and packaged reopen',{timeout:180000},async t=>{
 const f=await nativeFixture(t,'ai-markers'),project=await f.project('project',source);
 const run=(...args)=>f.run(...args,'--project',project.directory);
 const initial=await run('inspect','--view','full'),instanceId=initial.document.rootInstanceId;
 const before=join(f.root,'before.png'),annotated=join(f.root,'annotated.png');
 await run('preview','--time','.5','--output',before);
 await run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[
  {id:'keep',timeSpace:'object',target:{kind:'parameter',instanceId,parameter:'title'},label:'Change title',notes:'Use After',origin:'user'},
  {id:'delete',timeSpace:'project',start:.5,anchor:{x:30,y:30},label:'Delete on completion',onResolve:'delete'},
 ]}));
 const listed=await run('marker','list'),keep=listed.markers.find(marker=>marker.id==='keep');
 assert.equal(keep.start,undefined);assert.deepEqual(keep.occurrences,[]);assert.equal(keep.context.value,'Before');
 assert.equal(listed.markers.find(marker=>marker.id==='delete').origin,'agent');
 await run('preview','--time','.5','--output',annotated);
 const beforeFrame=PNG.sync.read(await readFile(before)),annotatedFrame=PNG.sync.read(await readFile(annotated));
 assert.deepEqual([annotatedFrame.width,annotatedFrame.height],[beforeFrame.width,beforeFrame.height]);
 assert.equal(Buffer.compare(annotatedFrame.data,beforeFrame.data),0,'annotations must not enter authored pixels');
 await run('param','set',instanceId,'title','--value',JSON.stringify('After'));
 const current=(await run('marker','list')).markers.find(marker=>marker.id==='keep');
 assert.equal(current.context.value,'Before');assert.equal(current.targetInfo.value,'After');
 await run('marker','complete','--json',JSON.stringify({completions:listed.markers.map(marker=>({id:marker.id,requestVersion:marker.requestVersion,summary:'Edited and verified'}))}));
 let state=await run('inspect','--view','full');
 assert.equal(state.document.timeMarkers.delete,undefined);assert.equal(state.document.timeMarkers.keep.completion.summary,'Edited and verified');
 assert.equal(state.editHistory.at(-1).source,'agent');
 await run('history','undo');state=await run('inspect','--view','full');
 assert(state.document.timeMarkers.delete);assert.equal(state.document.timeMarkers.keep.completion,undefined);
 assert.equal(state.document.instances[instanceId].values.title,'After','completion undo must preserve the animation edit');
 await run('history','redo');
 await run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:'keep',notes:'A new instruction'}]}));
 const unchanged=(await run('inspect','--view','full')).document;
 await assert.rejects(run('marker','complete','--json',JSON.stringify({completions:[{id:'keep',requestVersion:keep.requestVersion}]})),/instruction changed/);
 assert.deepEqual((await run('inspect','--view','full')).document,unchanged);
 for(const invalid of ['[]','42','null'])await assert.rejects(run('marker','complete','--json',invalid),error=>!/panicked/.test(error.message)&&/object/i.test(error.message));
 await run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:'manual',start:0,label:'Pending',onResolve:'delete'}]}));
 const history=(await run('inspect','--view','full')).editHistory;
 await run('marker','edit','--json',JSON.stringify({operation:'remove',ids:['manual']}));
 assert.deepEqual((await run('inspect','--view','full')).editHistory,history,'ordinary deletion must not claim Agent confirmation');

 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1050}}),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(project.url+'/?lang=en');
  await page.getByRole('heading',{name:'MotionHarness Studio',exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('[data-testid="composition-stage"]')?.hasAttribute('data-ai-marker-time'));
  const scene=page.frameLocator('iframe[data-mh-composition-viewport]').locator('[data-mh-preview-buffer="visible"] [data-marker-scene]');
  await scene.waitFor();const box=await scene.boundingBox();assert(box);
  // Pro picks a place with To Agent's key, as Standard does; the note is written on the
  // picture and the marker is saved with it.
  const pointKey=page.locator('[data-telemetry-id="markers.point"]');
  await pointKey.click();
  await page.mouse.click(box.x+box.width*.4,box.y+box.height*.4);
  const note=page.locator('.studio-point-note [data-telemetry-id="markers.compose"]');
  const beforePoint=(await run('inspect','--view','full')).document;
  await note.fill('Browser annotation');
  assert.deepEqual((await run('inspect','--view','full')).document,beforePoint,'a picked place is view state until its note is saved');
  await note.press('Enter');
  const created=await f.until(async()=>Object.values((await run('inspect','--view','full')).document.timeMarkers).find(marker=>marker.notes==='Browser annotation'),'browser annotation created');
  assert(created.anchor);assert.equal(created.timeSpace,'project');
  assert.equal(created.onResolve,'delete','fresh Studio markers default to automatic resolution');
  assert.equal(created.target,undefined);assert.equal(created.context,undefined,'monitor candidates must stay out of saved data until opt-in');
  assert.equal(await pointKey.getAttribute('aria-pressed'),'false');
  // As in Standard, saving opens no card; in Notes the request's explicit keep action
  // overrides the creation default.
  assert.equal(await page.locator('.studio-note[data-expanded]').count(),0,'saving a note opens no card');
  await page.locator('[data-telemetry-id="dock.notes"]').click();
  await page.locator(`.studio-note[data-note-id="${created.id}"] [data-telemetry-id="markers.manager.edit"]`).click();
  await page.locator(`.studio-note[data-note-id="${created.id}"] [data-telemetry-id="markers.details.keep"]`).click();
  await page.locator(`.studio-note[data-note-id="${created.id}"] [data-telemetry-id="markers.save"]`).click();
  const saved=await f.until(async()=>{const marker=(await run('inspect','--view','full')).document.timeMarkers[created.id];return marker?.onResolve==='keep'?marker:undefined;},'explicit keep saved');
  const count=Object.keys((await run('inspect','--view','full')).document.timeMarkers).length;
  await page.mouse.click(box.x+box.width*.7,box.y+box.height*.7);
  assert.equal(Object.keys((await run('inspect','--view','full')).document.timeMarkers).length,count,'the marker tool is single use');
  // The pending row leaves the list, but the completion light still starts there.
  await page.locator(`.studio-note[data-note-id="${saved.id}"]`).scrollIntoViewIfNeeded();
  await page.emulateMedia({reducedMotion:'no-preference'});
  await Promise.all([
    page.locator('.studio-confirm-dot').waitFor({state:'visible'}),
    run('marker','complete','--json',JSON.stringify({completions:[{id:saved.id,requestVersion:saved.requestVersion}]})),
  ]);
  // A kept request stays on the picture with its completion tick.
  await page.waitForFunction(id=>document.querySelector(`.studio-canvas-marker[data-time-marker-id="${id}"][data-done] .studio-marker-token-check`),saved.id);
  // A mark clicked on the picture opens in place, as in Standard.
  await page.locator(`.studio-canvas-marker[data-time-marker-id="${saved.id}"]`).click();
  await page.locator('[data-timeline-link="point"] .studio-timeline-link-line[d]').waitFor({state:'attached'});
  const quick=page.locator('[data-telemetry-id="markers.quick-edit"] textarea');
  await quick.fill('Browser annotation, revised');await quick.press('Enter');
  await f.until(async()=>(await run('inspect','--view','full')).document.timeMarkers[saved.id]?.notes==='Browser annotation, revised','quick edit saved');
  await page.locator('[data-telemetry-id="markers.quick-edit"]').waitFor({state:'detached'});
  // Pro's input row creates an ordinary timed request through the existing
  // marker API; its inline editor preserves deletion and undo semantics.
  const composer=page.locator('[data-telemetry-id="markers.compose"]');
  const beforeDraft=(await run('inspect','--view','full')).document;
  await composer.fill('Request from the Pro input');
  await page.locator('[data-timeline-link="under"]').waitFor({state:'visible'});
  assert.deepEqual((await run('inspect','--view','full')).document,beforeDraft,'the draft guide is view state only');
  await composer.press('Enter');
  const composed=await f.until(async()=>Object.values((await run('inspect','--view','full')).document.timeMarkers).find(marker=>marker.notes==='Request from the Pro input'),'Pro input persisted');
  assert.equal(composed.timeSpace,'project');assert.equal(composed.intent,undefined);assert.equal(composed.anchor,undefined);
  assert.equal(composed.onResolve,'delete');assert.match(composed.screenshot.name,/^marked-frame-/);assert.equal(composed.attachments,undefined);
  const card=page.locator(`.studio-note[data-note-id="${composed.id}"]`);
  await card.locator('[data-telemetry-id="markers.manager.edit"]').click();
  await card.locator('[data-telemetry-id="markers.delete"]').click();
  await f.until(async()=>!(await run('inspect','--view','full')).document.timeMarkers[composed.id],'inline deletion persisted');
  await run('history','undo');
  await card.waitFor();assert.equal((await run('inspect','--view','full')).document.timeMarkers[composed.id].notes,'Request from the Pro input');
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
 const saved=(await run('inspect','--view','full')).document;
 const archive=join(f.root,'markers.vmg'),restored=join(f.root,'restored');
 await run('pack',archive);await f.run('unpack',archive,restored);await f.run('open',restored);
 const reopened=(await f.run('inspect','--view','full','--project',restored)).document;
 assert.deepEqual(reopened.timeMarkers,saved.timeMarkers);
 assert.equal(reopened.instances[instanceId].values.title,'After');
});
