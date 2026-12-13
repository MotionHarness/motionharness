import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {nativeFixture,openBrowserPage,sessionApi} from './native-harness.mjs';

for(const type of ['standard','pro'])test(`${type}: range drafts follow visible zoom, preview without saving and roundtrip through VMG`,{timeout:240000},async t=>{
 const f=await nativeFixture(t,`marker-range-${type}`);
 const create=(name,duration)=>type==='pro'
  ? f.project(name,`import {defineComponent,defineComposition} from '@motionharness/sdk';
export default defineComposition({id:'range',width:320,height:180,duration:${duration},fps:30,component:defineComponent({id:'root',parameters:{},component:()=> <div style={{width:320,height:180,background:'#234567'}}>Range preview</div>})});`)
  : f.standardProject(name,{
     config:{width:320,height:180,duration,fps:30},
     scene:`export default function({root}){const scene=document.createElement('div');Object.assign(scene.style,{width:'100%',height:'100%',background:'#234567'});scene.textContent='Range preview';root.append(scene);return {prepareFrame(){},dispose(){scene.remove();}};}`,
    });
 const session=await create('long',30),api=sessionApi(session);
 const state=api.state,post=(route,body)=>api.post('/'+route,body);
 let current=await state();
 const {page,errors}=await openBrowserPage(t,{viewport:{width:1440,height:1000},locale:'zh-CN',reducedMotion:'reduce',formatError:error=>error.message});
 const evidence=process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR;
 const snapshot=async name=>{if(evidence){await mkdir(evidence,{recursive:true});await page.screenshot({path:join(evidence,`${type}-range-${name}.png`)});}};
 const ready=async(url,lang='zh-CN')=>{await page.goto(url+'?lang='+lang);await page.locator('main[data-preview-current="true"]').waitFor();const toggle=page.locator('.studio-timeline-toggle:visible');if(await toggle.getAttribute('aria-expanded')==='false')await toggle.click();};
 const marker=id=>page.locator(`.studio-time-marker[data-time-marker-id="${id}"]:visible`).first();
 const editor=page.locator('[data-telemetry-id="markers.quick-edit"]');
 const startField=scope=>scope.locator('[data-telemetry-id="markers.compose.start"]');
 const endField=scope=>scope.locator('[data-telemetry-id="markers.compose.end"]');
 await ready(session.url);
 const row=page.locator('.studio-agent-pair'),field=row.locator('textarea');
 await field.fill('The first range in an empty project');await row.locator('[data-telemetry-id="markers.compose.range"]').click();
 await page.locator('[data-time-marker-draft] .studio-marker-range:visible').waitFor();assert.equal(await endField(row).inputValue(),'5');assert.equal(Object.keys((await state()).document.timeMarkers??{}).length,0);
 await row.locator('[data-telemetry-id="markers.compose.delete"]').click();
 await post('markers',{operation:'upsert',markers:[{id:'zero',start:0,label:'Zero'},{id:'unit',start:1,label:'One second'}],expectedRevision:current.document.revision});await marker('unit').waitFor();
 const ruler=page.locator('.studio-time-ruler:visible').first();await ruler.focus();
 for(let index=0;index<6;index++)await ruler.press('Equal');
 const geometry=await marker('zero').evaluate(element=>({width:element.parentElement.clientWidth,x:parseFloat(element.style.left)}));
 const unit=await marker('unit').evaluate(element=>parseFloat(element.style.left));const pps=unit-geometry.x;
 const expected=Math.min(geometry.width/pps/3,5);
 await field.fill('A range using the current zoom');
 await row.locator('[data-telemetry-id="markers.compose.range"]').click();
 const actual=Number(await endField(row).inputValue());await snapshot('zoom-default');assert(Math.abs(actual-expected)<1e-4,JSON.stringify({actual,expected,geometry,pps}));
 assert(await page.locator('[data-time-marker-draft] .studio-marker-range:visible').count());
 assert.equal(Object.keys((await state()).document.timeMarkers).length,2,'the range is an unsaved draft');
 const handle=page.locator('[data-marker-range-draft]:visible').first(),box=await handle.boundingBox();assert(box);
 await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+40,box.y+box.height/2,{steps:4});await page.mouse.up();
 assert(Number(await endField(row).inputValue())>expected);assert.equal(Object.keys((await state()).document.timeMarkers).length,2);
 await startField(row).fill('2');await endField(row).fill('12');await snapshot('new-preview');await field.press('Enter');
 const saved=await f.until(async()=>Object.values((await state()).document.timeMarkers).find(marker=>marker.notes==='A range using the current zoom'),'range saved');
 assert.equal(saved.start,2);assert.equal(saved.end,12);
 await marker(saved.id).click({position:{x:5,y:8}});await editor.locator('.studio-point-note').waitFor();
 assert.equal(await startField(editor).inputValue(),'2');assert.equal(await endField(editor).inputValue(),'12');
 await endField(editor).fill('4');
 const quickHandle=page.locator(`[data-time-marker-resize-id="${saved.id}"][data-marker-range-draft]:visible`).first(),quickBox=await quickHandle.boundingBox();assert(quickBox);
 await page.mouse.move(quickBox.x+quickBox.width/2,quickBox.y+8);await page.mouse.down();await page.mouse.move(quickBox.x-30,quickBox.y+8,{steps:4});await page.mouse.up();
 assert(await editor.locator('.studio-point-note').isVisible(),'resizing the preview keeps the note open');assert(Number(await endField(editor).inputValue())<4);
 assert.equal((await state()).document.timeMarkers[saved.id].end,12,'resizing does not save the quick edit');
 await page.keyboard.press('Escape');await editor.waitFor({state:'detached'});
 assert.equal((await state()).document.timeMarkers[saved.id].end,12,'Escape keeps the original range');
 await snapshot('cancelled');
 const archive=join(f.root,'range.vmg'),unpacked=join(f.root,'unpacked');await f.run('pack',archive,'--project',session.directory);await f.run('unpack',archive,unpacked);
 const copy=await f.run('open',unpacked),restored=await fetch(copy.sessionUrl+'/api/state').then(response=>response.json());assert.deepEqual(restored.document.timeMarkers[saved.id],saved);
 await ready(copy.url,'en');await marker(saved.id).click({position:{x:5,y:8}});await editor.locator('.studio-point-note').waitFor();assert.equal(await endField(editor).inputValue(),'12');assert.equal(await endField(editor).getAttribute('aria-label'),'AI marker range end');
 await page.setViewportSize({width:440,height:760});
 await page.waitForFunction(()=>{const note=document.querySelector('[data-telemetry-id="markers.quick-edit"] .studio-point-note'),input=note?.querySelector('[data-telemetry-id="markers.compose.end"]');if(!note||!input)return false;const box=note.getBoundingClientRect(),field=input.getBoundingClientRect();return box.left>=0&&box.right<=innerWidth&&field.width>40&&field.left>=box.left&&field.right<=box.right;});
 await snapshot('english-narrow');await page.keyboard.press('Escape');await editor.waitFor({state:'detached'});await page.setViewportSize({width:1440,height:1000});

 const short=await create('short',2),shortApi=short.sessionUrl+'/api';current=await fetch(shortApi+'/state').then(response=>response.json());
 const response=await fetch(shortApi+'/markers',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:'upsert',markers:[{id:'near',start:1.8,label:'Near end'},{id:'end',start:2,label:'At end'}],expectedRevision:current.document.revision})});assert(response.ok,await response.text());
 await ready(short.url);await marker('near').click({position:{x:3,y:8}});await editor.locator('.studio-point-note').waitFor();await editor.locator('[data-telemetry-id="markers.compose.range"]').click();
 assert.equal(await startField(editor).inputValue(),'1.8');assert.equal(await endField(editor).inputValue(),'2');assert(await marker('near').locator('.studio-marker-range-end').count());await snapshot('short-preview');
 await page.keyboard.press('Escape');await editor.waitFor({state:'detached'});
 await marker('end').click({position:{x:3,y:8}});await editor.locator('.studio-point-note').waitFor();await editor.locator('[data-telemetry-id="markers.compose.range"]').click();
 assert.equal(await editor.locator('[data-telemetry-id="markers.compose.range"]').getAttribute('aria-checked'),'false');assert.match(await editor.getByRole('alert').textContent(),/已到工程末尾/);await snapshot('at-end');
 assert.deepEqual(errors,[]);
});
