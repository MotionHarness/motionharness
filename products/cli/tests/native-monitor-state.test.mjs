import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

function scene(version){return `export default ({root})=>{
 const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;root.append(canvas);
 const gl=canvas.getContext('webgl2');if(!gl)throw Error('WebGL2 unavailable');
 const token=crypto.randomUUID(),timer=setInterval(()=>top.postMessage({kind:'monitor-worker',token,version:${version}},'*'),30);
 return {prepareFrame(time){gl.clearColor(.2,.3,.5,1);gl.clear(gl.COLOR_BUFFER_BIT);},dispose(){clearInterval(timer);gl.getExtension('WEBGL_lose_context')?.loseContext();canvas.remove();}};
};`;}
function composition(version){return `import {useLayoutEffect,useRef} from 'react';
 import {defineComponent,defineComposition} from '@motionharness/sdk';
 function Picture(){const ref=useRef(null);useLayoutEffect(()=>{
  const gl=ref.current.getContext('webgl2');if(!gl)throw Error('WebGL2 unavailable');gl.clearColor(.2,.3,.5,1);gl.clear(gl.COLOR_BUFFER_BIT);
  const token=crypto.randomUUID(),timer=setInterval(()=>top.postMessage({kind:'monitor-worker',token,version:${version}},'*'),30);
  return ()=>{clearInterval(timer);gl.getExtension('WEBGL_lose_context')?.loseContext();};
 },[]);return <canvas ref={ref} width={320} height={180}/>;}
 const C=defineComponent({id:'picture',parameters:{},component(){return <Picture/>;}});
 export default defineComposition({id:'monitor',component:C,width:320,height:180,duration:3,fps:30});`;}

for(const type of ['standard','pro'])test(`${type} shares monitor feedback, releases live GPU scenes before rebuilding and keeps ordinary seeks unobscured`,{timeout:150000},async t=>{
 const f=await nativeFixture(t,'monitor-'+type);let project,opened,entry;
 if(type==='standard'){
  project=join(f.root,'project');await f.run('new',project);
  await writeFile(join(project,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:320,height:180,duration:3,fps:30}));
  entry=join(project,'src/scene.js');await writeFile(entry,scene(1));opened=await f.run('open',project);
 }else{opened=await f.project('project',composition(1));project=opened.directory;entry=join(project,'src/project.tsx');}
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:process.env.MH_MONITOR_HEADED!=='1'});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1360,height:900},deviceScaleFactor:2,locale:'zh-CN'}),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(()=>{window.monitorWorkers=[];window.monitorDocument=crypto.randomUUID();addEventListener('message',event=>{if(event.data?.kind==='monitor-worker')window.monitorWorkers.push({...event.data,at:performance.now()});});});
 const ready=()=>page.waitForSelector('main[data-preview-current="true"]');
 await page.goto(opened.url);await ready();
 const checkpoint=(await f.run('checkpoint','create','Original scene','--project',project)).checkpoint;
 const documentId=await page.evaluate(()=>window.monitorDocument);
 await f.run('studio','seek','1','--project',project);await f.run('studio','seek','2.5','--project',project);
 await page.waitForSelector('[data-monitor-state="normal"]',{state:'attached'});assert.equal(await page.locator('.studio-preview-loading').count(),0);
 const zoom=page.getByRole('slider',{name:'监视器画面缩放'});
 await zoom.focus();await page.keyboard.press('End');
 assert.equal(await zoom.getAttribute('aria-valuenow'),'250');
 const monitor=await page.locator('.studio-board-shell').boundingBox();assert(monitor);
 await page.mouse.move(monitor.x+monitor.width*.3,monitor.y+monitor.height*.3);
 await page.mouse.wheel(120,300);
 await page.waitForFunction(()=>window.monitorWorkers.length>3);
 const save=page.locator('.studio-save-status');assert.doesNotMatch(await save.innerText(),/预览|Preparing|preview/);
 let release;const held=new Promise(resolve=>release=resolve);t.after(()=>release());
 await page.route('**/build/**',async route=>{if(route.request().resourceType()==='script')await held;await route.continue();});
 await writeFile(entry,type==='standard'?scene(2):composition(2));
 await page.waitForSelector('[data-monitor-state="loading"]');
 assert.equal(await page.locator('.studio-preview-loading').count(),1);
 const oldTokens=await page.evaluate(()=>[...new Set(window.monitorWorkers.filter(x=>x.version===1).map(x=>x.token))]);
 assert(oldTokens.length>0);
 await page.waitForTimeout(150);const oldCount=await page.evaluate(tokens=>window.monitorWorkers.filter(x=>tokens.includes(x.token)).length,oldTokens);
 await page.waitForTimeout(250);
 assert.equal(await page.evaluate(tokens=>window.monitorWorkers.filter(x=>tokens.includes(x.token)).length,oldTokens),oldCount,'retired scene timers stop while the replacement is still loading');
 const footer=await page.locator('.studio-monitor-status').boundingBox(),board=await page.locator('.studio-board-shell').boundingBox();
 assert(footer&&board&&footer.x>board.x+board.width*.45&&footer.y>board.y+board.height*.5,'status remains in the monitor lower right after its old scene is gone');
 const controls=await page.locator('.studio-stage-float').boundingBox();
 assert(controls&&footer.y+footer.height<=controls.y,'the dedicated footer row stays clear of the floating controls');
 const mask=await page.locator('.studio-preview-loading').boundingBox();
 assert(mask&&['x','y','width','height'].every(key=>Math.abs(mask[key]-board[key])<=1),'loading covers the entire monitor after zooming and panning');
 assert(await page.getByRole('button',{name:'适合画布',exact:true}).evaluate(button=>{
  const box=button.getBoundingClientRect();return button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
 }),'floating controls stay above the loading background');
 assert.doesNotMatch(await save.innerText(),/预览|Preparing|preview/);
 if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR){await mkdir(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,{recursive:true});await page.screenshot({path:join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,type+'-loading.png')});}
 release();await ready();
 const update=page.locator('.studio-monitor-status[data-updated]');await update.waitFor();
 assert.equal(await update.innerText(),'源码已更新');
 const updateBox=await update.boundingBox();assert(updateBox);
 await page.unrouteAll({behavior:'wait'});
 await page.waitForFunction(()=>window.monitorWorkers.some(x=>x.version===2));
 assert.equal(await page.locator('.studio-preview-loading').count(),0);
 assert.equal(await page.evaluate(()=>window.monitorDocument),documentId,'source replacement preserves editor controls');
 await writeFile(entry,'export default function { broken source');
 await page.waitForSelector('[data-monitor-state="error"]');
 assert.equal(await page.locator('.studio-preview-loading').count(),0,'failed initialization stops the ball');
 const notice=page.locator('.studio-monitor-status [data-slot="notice"]');
 assert(await notice.isVisible());
 assert.match(await notice.locator('strong').innerText(),/新版源码无法预览/);
 assert.match(await notice.locator('p').innerText(),/Agent/);
 assert.equal(await notice.locator('details').getAttribute('open'),null);
 const failureBox=await page.locator('.studio-monitor-status').boundingBox(),controlBox=await page.locator('.studio-stage-float').boundingBox();
 assert(failureBox&&controlBox&&failureBox.y+failureBox.height<=controlBox.y,'error details and retry remain above monitor controls');
 assert(Math.abs(updateBox.x+updateBox.width-failureBox.x-failureBox.width)<1
  &&Math.abs(updateBox.y+updateBox.height-failureBox.y-failureBox.height)<1,
  'source feedback and error details share the same lower-right anchor');
 assert.equal(await page.locator('.studio-reconnect-overlay').count(),0);
 if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR)await page.screenshot({path:join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,type+'-error.png')});
 const toggle=page.locator('.studio-monitor-status [data-slot="notice-toggle"]');
 await toggle.click();
 assert.equal(await toggle.getAttribute('aria-expanded'),'false');
 assert.equal(await notice.isVisible(),false);
 assert.match(await toggle.innerText(),/新版源码无法预览\s+怎么解决/);
 const compact=await toggle.boundingBox();
 assert(compact&&compact.height<=26&&compact.height<failureBox.height&&Math.abs(compact.x+compact.width-failureBox.x-failureBox.width)<1&&Math.abs(compact.y+compact.height-failureBox.y-failureBox.height)<1,
  'the collapsed notice is one line at the same anchor');
 if(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR)await page.screenshot({path:join(process.env.MH_NATIVE_TEST_DIAGNOSTICS_DIR,type+'-collapsed.png')});
 await toggle.click();
 assert.equal(await toggle.getAttribute('aria-expanded'),'true');
 assert(await notice.isVisible());
 await writeFile(entry,type==='standard'?scene(3):composition(3));await ready();
 await page.waitForSelector('[data-monitor-state="normal"]',{state:'attached'});assert.equal(await page.locator('.studio-monitor-status [role="alert"]').count(),0);
 assert.equal(await page.locator(type==='standard'?'iframe[data-mh-preview]':'iframe[data-mh-composition-viewport]').count(),1);
 for(let round=0;round<3;round++){
  const restored=await f.run('checkpoint','restore',checkpoint.id,'--project',project);
  await page.waitForFunction(revision=>{const main=document.querySelector('main');return main?.dataset.previewCurrent==='true'&&Number(main.dataset.previewRevision??main.dataset.documentRevision)===revision;},restored.state.document.revision);
  await f.run('studio','seek','1.25','--project',project);
  assert.equal(await page.locator(type==='standard'?'iframe[data-mh-preview]':'iframe[data-mh-composition-viewport]').count(),1);
 }
 const png=join(f.root,'preview.png');await f.run('preview','--time','1.25','--output',png,'--project',project);
 const picture=PNG.sync.read(await readFile(png)),at=(Math.floor(picture.height/2)*picture.width+Math.floor(picture.width/2))*4;
 for(const [i,channel] of [51,77,128,255].entries())assert(Math.abs(picture.data[at+i]-channel)<=2,'restored native preview retains the authored GPU pixels');
 assert.deepEqual(errors,[]);
});
