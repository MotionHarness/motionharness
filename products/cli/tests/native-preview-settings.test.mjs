import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

function tone(){
 const rate=48000,bytes=Buffer.alloc(44+rate*2);bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
 bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write('data',36);bytes.writeUInt32LE(rate*2,40);
 for(let i=0;i<rate;i++)bytes.writeInt16LE(Math.round(Math.sin(i*440*2*Math.PI/rate)*1200),44+i*2);return bytes;
}
const standard=`export default({root,width,height,pixelRatio})=>{
 const canvas=document.createElement('canvas');canvas.width=Math.ceil(width*pixelRatio);canvas.height=Math.ceil(height*pixelRatio);canvas.style.width=width+'px';canvas.style.height=height+'px';canvas.dataset.probePreview='';root.append(canvas);const ctx=canvas.getContext('2d');
 return {async prepareFrame(time){if(globalThis.__testPreviewDelay)await new Promise(resolve=>setTimeout(resolve,globalThis.__testPreviewDelay));canvas.dataset.time=String(time);ctx.fillStyle='#176280';ctx.fillRect(0,0,canvas.width,canvas.height);},dispose(){canvas.remove();}};
};`;
const pro=`import {Canvas,defineComponent,defineComposition} from '@motionharness/sdk';
 const Scene=defineComponent({id:'scene',parameters:{},component(){return <Canvas width={320} height={180} draw={({context,output,time,width,height})=>{const until=performance.now()+(globalThis.__testPreviewDelay||0);while(performance.now()<until){}output.dataset.probePreview='';output.dataset.time=String(time);context.fillStyle='#176280';context.fillRect(0,0,width,height);}}/>;}});
 export default defineComposition({id:'preview-settings',component:Scene,width:320,height:180,duration:1.05,fps:30});`;

async function openStandard(f,name){
 const directory=join(f.root,name);
 await f.run('new',directory);await mkdir(join(directory,'assets'));
 await writeFile(join(directory,'assets/tone.wav'),tone());
 await writeFile(join(directory,'src/scene.js'),standard);
 await writeFile(join(directory,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:320,height:180,duration:1.05,fps:30,audio:[{src:'assets/tone.wav',loop:true,duration:1.05}]}));
 return {directory,...await f.run('open',directory)};
}

for(const type of ['standard','pro'])test(`${type} shares preview quality and slow playback without changing authored inputs`,{timeout:180000},async t=>{
 const f=await nativeFixture(t,'preview-settings-'+type);let project,opened;
 if(type==='standard'){
  opened=await openStandard(f,'project');project=opened.directory;
 }else{
  opened=await f.project('project',pro,{'tone.wav':tone()});project=opened.directory;
  const state=await f.run('inspect','--view','full','--project',project),asset=await f.run('asset','import',join(project,'tone.wav'),'--project',project);
  await f.run('audio','edit','--json',JSON.stringify({operation:'add',ownerId:state.document.rootInstanceId,asset:asset.reference.$asset,duration:1.05}),'--project',project);
 }
 const api=opened.sessionUrl+'/api',before=await(await fetch(api+'/state')).json(),config=await readFile(join(project,'mh.json'),'utf8'),entry=join(project,type==='standard'?'src/scene.js':'src/project.tsx'),source=await readFile(entry,'utf8');
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true,args:['--mute-audio']});
 const page=await browser.newPage({viewport:{width:1440,height:1000},deviceScaleFactor:2,locale:'zh-CN'}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 t.after(async()=>{try{if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR){await mkdir(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,{recursive:true});await writeFile(join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,type+'-settings-state.json'),JSON.stringify(await page.evaluate(()=>({menu:document.querySelector('.studio-preview-settings')?.textContent,settings:localStorage.getItem('mh.studio.preview-settings'),sequential:localStorage.getItem('mh.studio.frame-playback'),preview:document.querySelector('main')?.dataset})),null,2));await page.screenshot({path:join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,type+'-settings-final.png'),timeout:5000});}}finally{await browser.close();}});
 await page.goto(opened.url);const ready=()=>page.waitForSelector('main[data-preview-current="true"]');await ready();
 if(type==='pro'){
  await page.locator('[data-telemetry-id="topbar.project-menu"]').click();
  await page.locator('[data-telemetry-id="topbar.theme"]').click();
  await page.locator('.studio-stage-hud[data-studio-theme="light"]').waitFor();
 }
 const clientId=await page.locator('meta[name="mh-client"]').getAttribute('content');
 const playback=async()=>{const result=await(await fetch(api+'/studio/sessions')).json();return result.sessions.find(view=>view.clientId===clientId)?.state?.playback;};
 const canvas=()=>type==='standard'?page.frameLocator('iframe[data-mh-preview]').frameLocator('iframe').locator('canvas[data-probe-preview]'):page.frameLocator('iframe[data-mh-composition-viewport]').locator('[data-mh-preview-buffer="visible"] canvas[data-probe-preview]');
 const dimensions=()=>canvas().evaluate(c=>({width:c.width,height:c.height,logicalWidth:c.ownerDocument.defaultView.innerWidth,logicalHeight:c.ownerDocument.defaultView.innerHeight}));
 const menu=page.locator('.studio-preview-settings');
 const open=async()=>{
  await menu.waitFor({state:'detached'});await page.locator('[data-telemetry-id="preview.settings"]').click();await menu.waitFor();
  await menu.evaluate(async element=>{await Promise.all(element.getAnimations({subtree:true}).map(animation=>animation.finished.catch(()=>{})));});
 };
 const choose=async id=>{await open();await page.locator(`[data-telemetry-id="${id}"]`).click();await menu.waitFor({state:'detached'});};
 const loopToggle=page.locator('[data-telemetry-id="preview.loop-playback"]');
 await open();
 assert.equal(await page.locator('[data-telemetry-id="preview.frame-playback"]').getAttribute('aria-checked'),'false');
 if(type==='pro')assert.equal(await loopToggle.getAttribute('aria-checked'),'true');
 else assert.equal(await loopToggle.count(),0);
 await page.keyboard.press('Escape');
 assert.deepEqual(await dimensions(),{width:320,height:180,logicalWidth:320,logicalHeight:180});
 await choose('preview.resolution.0.5');await f.until(async()=>(await dimensions()).width===160,'Preview canvas uses the selected drawing density');await ready();assert.deepEqual(await dimensions(),{width:160,height:90,logicalWidth:320,logicalHeight:180});
 await choose('preview.resolution.0.25');await f.until(async()=>(await dimensions()).width===80,'Quarter preview density');
 assert.deepEqual(await dimensions(),{width:80,height:45,logicalWidth:320,logicalHeight:180});
 await choose('preview.resolution.0.5');await f.until(async()=>(await dimensions()).width===160,'Restore half preview density');
 await choose('preview.fps.8');await ready();
 const record=()=>page.evaluate(()=>{window.frameTimes=[];window.frameObserver?.disconnect();window.frameObserver=new MutationObserver(()=>{const value=Number(document.querySelector('main').dataset.previewTime);if(window.frameTimes.at(-1)!==value)window.frameTimes.push(value);});window.frameObserver.observe(document.querySelector('main'),{attributes:true,attributeFilter:['data-preview-time']});});
 const play=page.locator('[data-telemetry-id="components.timeline.timeline-transport.button.001"]');
 await record();await play.click();
 await f.until(async()=>{const value=await playback();return value?.playing&&!value.starting&&value.time>.1;},'Real audio starts with preview rate 8');
 if(type==='pro'){
  await page.waitForFunction(()=>window.frameTimes.some((time,index,times)=>index>0&&time<times[index-1]));
  await choose('preview.loop-playback');
 }
 const ended=async()=>{const value=await playback();return value&&!value.playing&&value.time===1.05;};
 await f.until(ended,'Real-time preview stops at the project end');
 const realtime=await page.evaluate(()=>window.frameTimes);
 assert(realtime.some(time=>time>0&&time<1.05));
 assert(realtime.every(time=>time===1.05||Math.abs(time*8-Math.round(time*8))<1e-6),`Actual preview requests use 8 fps: ${realtime}`);
 await choose('preview.frame-playback');
 const seek=await fetch(api+'/studio/control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clientId,operation:{type:'playback',operation:{type:'seek',time:0}}})});assert.equal(seek.status,200,await seek.text());await ready();
 const notice=page.getByRole('note',{name:'预览性能提示'});
 assert.equal(await notice.count(),0);
 await canvas().evaluate(c=>{c.ownerDocument.defaultView.__testPreviewDelay=400;});
 await record();await play.click();
 await f.until(async()=>{const value=await playback();return value?.playing&&!value.starting&&value.time>.1;},'Sequential audio and picture advance');
 await notice.waitFor({state:'visible'});assert.match(await notice.textContent(),/逐帧慢放中 · 监视器右下角齿轮可调整/);
 const hud = page.locator('.studio-stage-hud');
 const [hintBox, hudBox] = await Promise.all([notice.boundingBox(), hud.boundingBox()]);
 assert(hintBox && hudBox);
 assert(hintBox.y + hintBox.height < hudBox.y, 'The hint sits above the preview zoom bar');
 assert(Math.abs(hintBox.x - hudBox.x) < 1 && Math.abs(hintBox.width - hudBox.width) < 1, 'The hint matches the expanded bar width');
 const rim = surface => surface.evaluate(element => {
  const style = getComputedStyle(element, '::before');
  return {animation:style.animationName, mask:style.maskImage, radius:style.borderRadius,
   sizeA:style.getPropertyValue('--mh-ui-rim-size-a'), sizeB:style.getPropertyValue('--mh-ui-rim-size-b')};
 });
 const [hintRim, hudRim] = await Promise.all([rim(page.locator('.studio-playback-notice')), rim(hud)]);
 assert.equal(hintRim.animation, 'mh-ui-rim-flow');
 assert.deepEqual(hintRim, hudRim, 'The hint uses the same glass rim as the zoom bar');
 if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR){await mkdir(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,{recursive:true});await page.screenshot({path:join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,type+'-slow-playback-notice.png'),animations:'disabled'});}
 await notice.getByRole('button',{name:'关闭预览性能提示'}).click();
 await notice.waitFor({state:'detached'});
 await canvas().evaluate(c=>{c.ownerDocument.defaultView.__testPreviewDelay=0;});
 await f.until(ended,'Sequential preview releases the final audio interval and stops');
 await ready();
 const times=await page.evaluate(()=>window.frameTimes);
 for(const time of [.125,.25,.375,.5,.625,.75,.875,1,1.05])assert(times.includes(time),`Sequential playback presents ${time}s: ${times}`);
 await notice.waitFor({state:'detached'});
 await open();
 assert.equal(await page.locator('[data-telemetry-id="preview.frame-playback"]').getAttribute('aria-checked'),'true');
 assert.equal(await page.locator('[data-telemetry-id="preview.resolution.0.5"]').getAttribute('aria-checked'),'true');
 assert.equal(await page.locator('[data-telemetry-id="preview.fps.8"]').getAttribute('aria-checked'),'true');
 const spacing=await page.locator('.studio-preview-settings [aria-checked="true"]').evaluateAll(items=>items.map(item=>{
  const marker=item.querySelector('[data-slot="dropdown-menu-item-indicator"] svg'),text=[...item.childNodes].find(node=>node.nodeType===Node.TEXT_NODE&&node.textContent.trim());
  if(!marker||!text)return {valid:false,label:item.textContent,html:item.innerHTML};const range=document.createRange();range.selectNode(text);
  // Chrome menus can inherit presentation scaling. Compare the gap in the
  // same coordinate space instead of treating CSS units as viewport pixels.
  const markerRight=marker.getBoundingClientRect().right,textLeft=range.getBoundingClientRect().left,scale=item.getBoundingClientRect().width/item.offsetWidth;
  return {valid:markerRight+4*scale<=textLeft,label:item.textContent,markerRight,textLeft,scale};
 }));
 assert(spacing.length>=3);assert(spacing.every(item=>item.valid),`Selection indicators must not overlap text: ${JSON.stringify(spacing)}`);
 if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR){await mkdir(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,{recursive:true});await page.screenshot({path:join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,type+'-preview-settings.png')});}
 await page.keyboard.press('Escape');await page.reload();await ready();await open();
 for(const id of ['preview.frame-playback','preview.resolution.0.5','preview.fps.8'])assert.equal(await page.locator(`[data-telemetry-id="${id}"]`).getAttribute('aria-checked'),'true');
 if(type==='pro')assert.equal(await loopToggle.getAttribute('aria-checked'),'false');
 assert.deepEqual(await dimensions(),{width:160,height:90,logicalWidth:320,logicalHeight:180});
 await page.keyboard.press('Escape');
 const image=join(f.root,'unchanged-output.png');await f.run('render',image,'--json',JSON.stringify({start:.25}),'--project',project);
 const png=await readFile(image);assert.equal(png.readUInt32BE(16),320);assert.equal(png.readUInt32BE(20),180);
 const after=await(await fetch(api+'/state')).json();assert.deepEqual(after.document,before.document);assert.equal(after.sourceHash,before.sourceHash);
 assert.equal(await readFile(join(project,'mh.json'),'utf8'),config);assert.equal(await readFile(entry,'utf8'),source);
 assert.equal(after.uiPreferences.previewPerformanceNoticeDismissed,true);

 await page.goto('about:blank');
 await f.run('close',project);
 const reopened=await f.run('open',project);
 assert.notEqual(reopened.sessionId,opened.sessionId);
 await page.goto(reopened.url);await ready();
 await canvas().evaluate(c=>{c.ownerDocument.defaultView.__testPreviewDelay=400;});
 await play.click();
 await page.waitForFunction(()=>Number(document.querySelector('main').dataset.previewTime)>=.125);
 assert.equal(await notice.count(),0,'The notice stays dismissed during slow playback after reopening');

 if(type==='standard'){
  const other=await openStandard(f,'other');
  assert.equal(new URL(other.url).origin,new URL(reopened.url).origin);
  await page.goto(other.url);await ready();
  await canvas().evaluate(c=>{c.ownerDocument.defaultView.__testPreviewDelay=400;});
  await play.click();
  await notice.waitFor({state:'visible'});
 }
 assert.deepEqual(errors,[]);
});
