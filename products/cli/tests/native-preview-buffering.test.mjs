import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

const scene=`export default ({root})=>{
 const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;root.append(canvas);
 const gl=canvas.getContext('webgl2',{preserveDrawingBuffer:true});if(!gl)throw Error('WebGL2 unavailable');
 const token=crypto.randomUUID(),timer=setInterval(()=>top.postMessage({kind:'buffer-worker',token},'*'),30);
 return {async prepareFrame(time){await new Promise(resolve=>setTimeout(resolve,15));gl.clearColor(time/3,.3,.5,1);gl.clear(gl.COLOR_BUFFER_BIT);root.dataset.time=String(time);},
 dispose(){clearInterval(timer);gl.getExtension('WEBGL_lose_context')?.loseContext();canvas.remove();}};
};`;
const composition=`import {useLayoutEffect,useRef} from 'react';
 import {defineComponent,defineComposition,useTime} from '@motionharness/sdk';
 function Picture({time}){const ref=useRef(null),context=useRef(null);useLayoutEffect(()=>{
  const gl=ref.current.getContext('webgl2',{preserveDrawingBuffer:true});if(!gl)throw Error('WebGL2 unavailable');context.current=gl;
  const token=crypto.randomUUID(),timer=setInterval(()=>top.postMessage({kind:'buffer-worker',token},'*'),30);
  return ()=>{clearInterval(timer);gl.getExtension('WEBGL_lose_context')?.loseContext();};
 },[]);useLayoutEffect(()=>{const gl=context.current;gl.clearColor(time/3,.3,.5,1);gl.clear(gl.COLOR_BUFFER_BIT);},[time]);return <canvas ref={ref} width={320} height={180}/>;}
 const C=defineComponent({id:'picture',parameters:{},component(){const time=useTime();if(globalThis.failBufferPreview)throw Error('buffer preview render failure');return <Picture time={time}/>;}});
 export default defineComposition({id:'buffering',component:C,width:320,height:180,duration:3,fps:30});`;

for(const type of ['standard','pro'])test(`${type} defaults to one scene, persists optional double buffering and releases retired previews`,{timeout:150000},async t=>{
 const f=await nativeFixture(t,`preview-buffering-${type}`);let opened,project;
 if(type==='standard'){
  project=join(f.root,'project');await f.run('new',project);
  await writeFile(join(project,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:320,height:180,duration:3,fps:30}));
  await writeFile(join(project,'src/scene.js'),scene);opened=await f.run('open',project);
 }else{opened=await f.project('project',composition);project=opened.directory;}
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:process.env.MH_MONITOR_HEADED!=='1'});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1360,height:900},deviceScaleFactor:2,locale:'zh-CN'}),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(()=>{window.bufferDocument=crypto.randomUUID();window.bufferWorkers=[];addEventListener('message',event=>{if(event.data?.kind==='buffer-worker')window.bufferWorkers.push({...event.data,at:performance.now()});});});
 const ready=()=>page.waitForSelector('main[data-preview-current="true"]');
 await page.goto(opened.url);await ready();
 const documentId=await page.evaluate(()=>window.bufferDocument),api=opened.sessionUrl+'/api';
 const before=await(await fetch(api+'/state')).json();
 const owner=async()=>{const element=await page.locator(type==='standard'?'iframe[data-mh-preview]':'iframe[data-mh-composition-viewport]').elementHandle();assert(element);return element.contentFrame();};
 const count=async()=>{const frame=await owner();return frame.locator(type==='standard'?'iframe':'[data-mh-preview-buffer]').count();};
 const pixels=async time=>{
  let frame=await owner();
  if(type==='standard'){
   for(const element of await frame.locator('iframe').elementHandles())if(await element.evaluate(node=>node.style.opacity==='1')){frame=await element.contentFrame();break;}
  }
  const value=await frame.evaluate(()=>{
   const canvas=document.querySelector('[data-mh-preview-buffer="visible"] canvas')??document.querySelector('canvas');
   const gl=canvas.getContext('webgl2'),pixel=new Uint8Array(4);gl.readPixels(160,90,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);return [...pixel];
  });
  for(const [i,expected] of [Math.round(time/3*255),77,128,255].entries())assert(Math.abs(value[i]-expected)<=2,`Current WebGL frame at ${time}s: ${value}`);
 };
 const control=async time=>{
  const clientId=await page.locator('meta[name="mh-client"]').getAttribute('content');
  return fetch(api+'/studio/control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clientId,operation:{type:'playback',operation:{type:'seek',time}}})});
 };
 const seek=async time=>{
  const response=await control(time);
  assert.equal(response.status,200,await response.text());
  await page.waitForFunction(time=>{const m=document.querySelector('main');return m?.dataset.previewCurrent==='true'&&Math.abs(Number(m.dataset.previewTime)-time)<1e-6;},time);
 };
 const setting=async expected=>{
  await page.locator('[data-telemetry-id="preview.settings"]').click();
  const item=page.getByRole('menuitemcheckbox',{name:'双缓冲预览',exact:true});await item.waitFor();
  assert.equal(await item.getAttribute('aria-checked'),String(expected));return item;
 };
 assert.equal(await count(),1);await setting(false);
 if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR){const output=process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR;await mkdir(output,{recursive:true});await page.screenshot({path:join(output,`${type}-buffer-setting.png`)});}
 await page.keyboard.press('Escape');
 for(const time of [.25,2.5,.5])await seek(time);assert.equal(await count(),1);
 for(const [index,enabled] of [true,false,true].entries()){
  const previous=await owner(),oldWorkers=await page.evaluate(()=>[...new Set(window.bufferWorkers.map(value=>value.token))]);
  await(await setting(!enabled)).click();await ready();await seek(.75+index*.75);
  assert(previous.isDetached(),'Changing buffering releases the old browsing context');
  assert.equal(await count(),enabled?2:1);
  await pixels(.75+index*.75);
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('mh.studio.preview-settings')).doubleBuffered),enabled);
  const at=await page.evaluate(()=>performance.now());await page.waitForTimeout(150);
  assert.equal(await page.evaluate(({at,oldWorkers})=>window.bufferWorkers.filter(value=>value.at>at&&oldWorkers.includes(value.token)).length,{at,oldWorkers}),0,'Retired scene workers stop');
  assert.equal(await page.locator('[data-monitor-state="loading"]').count(),0);
  assert.equal(await page.evaluate(()=>window.bufferDocument),documentId);
 }
 await page.reload();await ready();await seek(2);assert.equal(await count(),2);
 await(await setting(true)).click();await ready();await seek(.75);assert.equal(await count(),1);
 await page.reload();await ready();await seek(1);assert.equal(await count(),1);await setting(false);await page.keyboard.press('Escape');
 await pixels(1);
 if(type==='pro'){
  await(await owner()).evaluate(()=>{globalThis.failBufferPreview=true;});
  await(await control(1.25)).text();await page.waitForSelector('main[data-preview-error]');
  assert.equal(await page.locator('main').getAttribute('data-preview-current'),'false');
  await page.locator('[data-monitor-state="error"]').waitFor();
  await page.reload();await ready();await seek(1);assert.equal(await count(),1);
 }
 const after=await(await fetch(api+'/state')).json();assert.equal(after.sourceHash,before.sourceHash);assert.deepEqual(after.document,before.document);
 assert.deepEqual(errors.filter(message=>!message.includes('buffer preview render failure')),[]);
});
