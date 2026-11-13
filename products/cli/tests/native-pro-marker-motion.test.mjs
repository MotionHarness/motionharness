import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';
import {standardSource} from './fixtures/pro-handoff-projects.mjs';

const control=(page,id)=>page.locator(`[data-telemetry-id="${id}"]`);
const output=join(fileURLToPath(new URL('../../../.tmp/pro-marker-motion/',import.meta.url)),String(Date.now()));

async function inspectHover(page,source,name){
 await page.mouse.move(24,140);await source.hover();
 const frames=await source.evaluate(node=>{
  const animations=node.getAnimations().filter(animation=>Number.isFinite(animation.effect?.getComputedTiming().endTime));
  for(const animation of animations)animation.pause();
  const point=node.closest('.studio-pro-point').getBoundingClientRect(),area=node.closest('.studio-pro-canvas-area').getBoundingClientRect();
  const frames=[0,55,110,165,219].map(time=>{
   for(const animation of animations)animation.currentTime=time;
   const box=node.getBoundingClientRect();
   return {x:box.x,y:box.y,width:box.width,height:box.height,expectedX:Math.max(area.left+16,Math.min(area.right-16-box.width,point.x-box.width/2))};
  });
  for(const animation of animations)animation.play();return frames;
 });
 for(const frame of frames)assert(Math.abs(frame.x-frame.expectedX)<.75,`${name}: hover follows its original anchor without position overshoot`);
 await writeFile(join(output,`${name}-hover.json`),JSON.stringify(frames,null,2));
}

// Freeze the real opening animation before its first paint, then measure the
// visible glass (including clipping), not just the editor's final layout box.
async function inspectExpansion(page,source,editor,name){
 await source.evaluate((node,selector)=>{
  window.__markerOpening=undefined;
  const observer=new MutationObserver(()=>{
   const body=document.querySelector(selector),motion=body?.getAnimations().find(animation=>animation.effect?.getKeyframes().some(frame=>frame.clipPath));
   if(!motion)return;
   const animations=body.closest('.studio-point-note').getAnimations({subtree:true});
   for(const animation of animations){animation.pause();animation.currentTime=0;}
   window.__markerOpening={...window.__markerOpening,body,motion,animations};observer.disconnect();
  });
  observer.observe(document.querySelector('[data-studio-shell]'),{childList:true,subtree:true});
  (node.closest('button')??node).addEventListener('click',()=>{
   const rect=node.getBoundingClientRect();window.__markerOpening={from:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}};
  },{capture:true,once:true});
 },editor);
 await source.click();
 await page.waitForFunction(()=>Boolean(window.__markerOpening?.motion),{},{timeout:5000});
 const result=await page.evaluate(()=>{
  const {from,body,motion,animations}=window.__markerOpening;
  const point=body.closest('.studio-pending-point').getBoundingClientRect();
  const frames=[0,50,120,220,339].map(time=>{
   for(const animation of animations)animation.currentTime=time;
   const rect=body.getBoundingClientRect(),insets=getComputedStyle(body).clipPath.match(/inset\(([^r]+)/)?.[1].match(/[-+]?(?:\d*\.?\d+)(?:e[-+]?\d+)?/gi).slice(0,4).map(Number);
   if(!insets)throw Error('The editor did not open from a clipped plate');
   const [top,right=top,bottom=top,left=right]=insets;
   return {time,x:rect.x+left,y:rect.y+top,width:rect.width-right-left,height:rect.height-top-bottom};
  });
  const after=body.closest('.studio-pending-point').getBoundingClientRect();
  for(const animation of animations)animation.currentTime=0;
  return {from,frames,point:{x:point.x,y:point.y},after:{x:after.x,y:after.y}};
 });
 await writeFile(join(output,`${name}-frames.json`),JSON.stringify(result,null,2));
 for(const key of ['x','y','width','height'])assert(Math.abs(result.frames[0][key]-result.from[key])<.75,`${name}: opening ${key} starts at the existing plate (expected ${result.from[key]}, got ${result.frames[0][key]})`);
 assert.deepEqual(result.point,result.after,`${name}: the picture anchor stays fixed`);
 for(let index=1;index<result.frames.length;index++){
  assert(result.frames[index].width>=result.frames[index-1].width-.1,`${name}: width grows continuously`);
  assert(result.frames[index].height>=result.frames[index-1].height-.1,`${name}: height grows continuously`);
 }
 for(const time of [0,120,339]){
  await page.evaluate(time=>{for(const animation of window.__markerOpening.animations)animation.currentTime=time;},time);
  await page.screenshot({path:join(output,`${name}-${time}.png`)});
 }
 await page.evaluate(()=>{for(const animation of window.__markerOpening.animations)animation.play();});
 await page.locator(`${editor}[data-settling]`).waitFor({state:'detached'});
 return result;
}

test('Pro glass expands from its visible plate at the center, edges and below the point', {timeout:180000},async t=>{
 await mkdir(output,{recursive:true});t.diagnostic(`Artifacts: ${output}`);
 const f=await nativeFixture(t,'pro-marker-motion'),root=join(f.root,'standard');await f.run('new',root);
 await writeFile(join(root,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:640,height:360,duration:3,fps:30}));
 await writeFile(join(root,'src/scene.js'),standardSource);
 const opened=await f.run('open',root),args=['--project',root];
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1280,height:800},locale:'zh-CN',reducedMotion:'no-preference'}),errors=[];page.on('pageerror',error=>errors.push(String(error)));
 await page.goto(opened.url);await page.locator('[data-preview-current="true"]').first().waitFor();await f.run('studio','seek','1',...args);await control(page,'mode.pro').click();
 const cases=[['center',320,180,1280],['left',8,180,1280],['right',632,180,1280],['below',320,8,1280],['flip',320,90,1280],['narrow',320,180,390],['mid-hover',320,180,1280]];
 const results=[];
 for(const [name,x,y,width] of cases){
  await page.setViewportSize({width,height:800});
  const notes=`${name}：将标题拆成可编辑图层，保留文字样式、画面位置和原有动画，后续可以自己修改。`;
  await f.run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:'motion-choice',label:'Pro',start:1,origin:'user',onResolve:'delete',anchor:{x,y},notes,intent:{kind:'pro-edit'}}]}),...args);
  const source=page.locator('[data-pro-request-id="motion-choice"] .studio-mark-body');await source.waitFor();await page.waitForFunction(notes=>document.querySelector('[data-pro-request-id="motion-choice"] .studio-mark-note')?.textContent===notes,notes);
  if(name==='mid-hover')await source.hover();else await inspectHover(page,source,name);
  results.push({name,...await inspectExpansion(page,source,'.studio-pro-editor .studio-point-note-body',name)});
  await page.locator('.studio-pro-editor textarea').press('Escape');await page.locator('.studio-pro-editor').waitFor({state:'detached'});
 }
 await writeFile(join(output,'frames.json'),JSON.stringify(results,null,2));
 // The shared motion keeps the ordinary marker editor's existing behavior too.
 await page.setViewportSize({width:1280,height:800});await control(page,'pro.cancel').click();await control(page,'pro.confirm-return').click();await page.locator('[data-pro-workflow]').waitFor({state:'detached'});
 await f.run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:'ordinary-motion',label:'AI 标记',start:1,origin:'user',anchor:{x:320,y:180},notes:'普通浮窗仍从原来的标记框展开。'}]}),...args);
 const ordinary=page.locator('.studio-canvas-marker[data-time-marker-id="ordinary-motion"] .studio-mark-body');await ordinary.waitFor();await ordinary.hover();await inspectExpansion(page,ordinary,'.studio-quick-edit-layer .studio-point-note-body','ordinary');
 await page.locator('.studio-quick-edit-layer textarea').press('Escape');await page.locator('.studio-quick-edit-layer').waitFor({state:'detached'});
 await page.emulateMedia({reducedMotion:'reduce'});await control(page,'mode.pro').click();
 await f.run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:'reduced',label:'Pro',start:1,origin:'user',anchor:{x:320,y:180},notes:'Reduced motion',intent:{kind:'pro-edit'}}]}),...args);
 await page.locator('[data-pro-request-id="reduced"] .studio-mark-body').click();await page.locator('.studio-pro-editor textarea').waitFor();
 assert.equal(await page.locator('.studio-pro-editor .studio-point-note-body').evaluate(node=>node.getAnimations().some(animation=>animation.effect?.getKeyframes().some(frame=>frame.clipPath))),false,'reduced motion skips the morph');
 assert.deepEqual(errors,[]);
});
