import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';
import {proSource,standardSource} from './fixtures/pro-handoff-projects.mjs';

const control=(page,id)=>page.locator(`[data-telemetry-id="${id}"]`);

for(const type of ['standard','pro'])test(`${type}: split choice controls stay interactive during continuous picking`,{timeout:120000},async t=>{
 const f=await nativeFixture(t,`pro-marker-interaction-${type}`);
 let session;
 if(type==='pro')session=await f.project('project',proSource);
 else{
  const directory=join(f.root,'project');await f.run('new',directory);
  await writeFile(join(directory,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:640,height:360,duration:3,fps:30}));
  await writeFile(join(directory,'src/scene.js'),standardSource);session={directory,...await f.run('open',directory)};
 }
 const state=()=>fetch(session.sessionUrl+'/api/state').then(response=>response.json());
 const choices=async()=>Object.values((await state()).document.timeMarkers??{}).filter(marker=>marker.intent?.kind==='pro-edit');
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN'}),errors=[];page.on('pageerror',error=>errors.push(String(error)));
 await page.goto(session.url);await page.locator('[data-preview-current="true"]').first().waitFor();
 await f.run('studio','seek','1','--project',session.directory);await control(page,'mode.pro').click();
 const picture=()=>page.locator('.studio-canvas-gate').boundingBox();
 const point=async(x,y)=>{const bounds=await picture();assert(bounds);await page.mouse.click(bounds.x+bounds.width*x,bounds.y+bounds.height*y);};
 const editor=control(page,'pro.choice-editor');
 await point(.7,.55);await editor.waitFor();
 const first=await f.until(async()=>{const markers=await choices();return markers.length===1&&markers[0];},'one point choice saved');
 const remove=control(page,'pro.remove-choice');await remove.waitFor();await f.until(()=>remove.isEnabled(),'new choice can be removed after its save');
 // A real mouse click must focus the field without picking the picture beneath it.
 await editor.getByRole('textbox',{name:'拆分需求'}).click();
 await page.keyboard.type('Keep this title editable');
 await f.run('studio','seek','2','--project',session.directory);await editor.waitFor({state:'hidden'});
 await f.run('studio','seek','1','--project',session.directory);await editor.waitFor();
 assert.equal(await editor.getByRole('textbox',{name:'拆分需求'}).inputValue(),'Keep this title editable','seeking preserves the mounted draft');
 await editor.locator('[data-telemetry-id="markers.attachment.file"]').setInputFiles({name:'reference.txt',mimeType:'text/plain',buffer:Buffer.from('Keep the original animation')});
 await editor.getByText('reference.txt',{exact:true}).waitFor();
 const beforeScroll=await picture();await editor.locator('.studio-point-note-body').hover({position:{x:8,y:8}});await page.mouse.wheel(30,80);
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 assert.deepEqual(await picture(),beforeScroll,'scrolling over the note never moves the picture beneath it');
 await control(page,'pro.marker.content').click();await control(page,'pro.save-choice').click();
 await editor.waitFor({state:'detached'});
 const updated=await choices();assert.equal(updated.length,1,'editor clicks never add choices');assert.equal(updated[0].id,first.id);assert.equal(updated[0].notes,'Keep this title editable');assert.deepEqual(updated[0].intent.controls,['content']);
 await page.locator(`[data-pro-request-id="${first.id}"] .studio-mark-body`).click();await editor.waitFor();
 assert.equal(await editor.getByRole('textbox',{name:'拆分需求'}).inputValue(),'Keep this title editable');
 await editor.getByText('reference.txt',{exact:true}).waitFor();
 await page.setViewportSize({width:390,height:800});
 await f.until(async()=>{const box=await editor.boundingBox();return box&&box.x>=15&&box.x+box.width<=375;},'the open editor follows narrow window bounds');
 assert.equal(await editor.getByRole('textbox',{name:'拆分需求'}).inputValue(),'Keep this title editable');
 await page.setViewportSize({width:1280,height:800});
 await remove.click();await editor.waitFor({state:'detached'});await f.until(async()=>(await choices()).length===0,'choice deleted without creating a replacement');
 // Continue picking after removal and preserve the normalized rectangle gesture.
 const bounds=await picture();assert(bounds);
 await page.mouse.move(bounds.x+bounds.width*.65,bounds.y+bounds.height*.8);await page.mouse.down();await page.mouse.move(bounds.x+bounds.width*.35,bounds.y+bounds.height*.5,{steps:6});await page.mouse.up();
 await editor.waitFor();const region=await f.until(async()=>{const markers=await choices();return markers.length===1&&markers[0].anchor?.width&&markers[0];},'one region choice saved');
 for(const [key,value] of Object.entries({x:224,y:180,width:192,height:108}))assert(Math.abs(region.anchor[key]-value)<2,`${key} retains picture coordinates`);
 await control(page,'pro.save-choice').click();await editor.waitFor({state:'detached'});
 await point(.9,.85);await editor.waitFor();await f.until(async()=>(await choices()).length===2,'another picture click adds exactly one choice');
 await page.keyboard.press('Escape');await editor.waitFor({state:'detached'});
 // Ordinary drafts and reopened notes use the same shell after leaving Pro.
 await control(page,'pro.cancel').click();await control(page,'pro.confirm-return').click();await page.locator('[data-pro-workflow]').waitFor({state:'detached'});
 await control(page,'markers.point').click();await point(.04,.05);
 const draft=page.locator('[data-pending] .studio-point-note');await draft.waitFor();
 const ordinaryInput=draft.getByRole('textbox',{name:'AI 标记评论'});
 await draft.getByText('范围',{exact:true}).click();
 assert(await draft.isVisible(),'clicking the range label keeps the empty draft open');
 assert.equal(await draft.getByRole('checkbox',{name:'范围'}).getAttribute('aria-checked'),'true');
 await draft.locator('.studio-point-note-body').click({position:{x:7,y:7}});
 assert(await draft.isVisible(),'clicking the note padding keeps the empty draft open');
 await ordinaryInput.fill('Ordinary note at the edge');
 await page.setViewportSize({width:390,height:800});
 await f.until(async()=>{const box=await draft.boundingBox();return box&&box.x>=15&&box.x+box.width<=375;},'ordinary draft also follows the narrow bounds');
 await page.locator('[data-preview-current="true"]').first().waitFor();
 assert.equal(await ordinaryInput.inputValue(),'Ordinary note at the edge','preview replacement preserves the pending note');
 await draft.locator('[data-telemetry-id="markers.compose.save"]').click();await draft.waitFor({state:'detached'});
 await page.setViewportSize({width:1280,height:800});
 const ordinary=await f.until(async()=>Object.values((await state()).document.timeMarkers??{}).find(marker=>marker.notes==='Ordinary note at the edge'),'ordinary note saved');
 assert(ordinary.end>ordinary.start,'the range chosen before typing is saved with the note');
 await page.locator(`.studio-canvas-marker[data-time-marker-id="${ordinary.id}"] .studio-mark-body`).click();
 const quick=control(page,'markers.quick-edit');await quick.locator('.studio-point-note').waitFor();assert.equal(await quick.getByRole('textbox',{name:'AI 标记评论'}).inputValue(),'Ordinary note at the edge');
 await quick.locator('[data-telemetry-id="markers.compose.delete"]').click();await quick.waitFor({state:'detached'});
 await f.until(async()=>!(await state()).document.timeMarkers?.[ordinary.id],'ordinary deletion removes its own record');
 assert.deepEqual(errors,[]);
});
