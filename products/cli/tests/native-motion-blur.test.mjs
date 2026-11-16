import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile,writeFile,access,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {PNG} from 'pngjs';
import {nativeFixture,execute} from './native-harness.mjs';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';

const blur={shutterAngle:180,samples:8};
const pro=`import {defineComponent,defineComposition,useTime} from '@motionharness/sdk';
const Scene=defineComponent({id:'motion',parameters:{},component(){const time=useTime();return <div style={{position:'relative',width:320,height:180}}><div style={{position:'absolute',left:time*240,top:40,width:40,height:60,background:time<.5?'#ff0000':'#0000ff'}}/></div>;}});
export default defineComposition({id:'motion',component:Scene,width:320,height:180,fps:30,duration:1});`;
const standard=`export default function({root}){const box=document.createElement('div');Object.assign(box.style,{position:'absolute',top:'40px',width:'40px',height:'60px'});root.append(box);return {prepareFrame(time){box.style.left=time*240+'px';box.style.background=time<.5?'#ff0000':'#0000ff';},dispose(){box.remove();}};}`;
async function project(f,type){
 if(type==='pro')return f.project(type,pro);
 const directory=join(f.root,type);await f.run('new',directory);
 await writeFile(join(directory,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:320,height:180,duration:1,fps:30}));
 await writeFile(join(directory,'src/scene.js'),standard);
 return {directory,...await f.run('open',directory)};
}
const pixel=(image,x,y)=>[...image.data.subarray((y*image.width+x)*4,(y*image.width+x)*4+4)];
async function samePixels(actual,expected,label){
 assert.equal(actual.width,expected.width);assert.equal(actual.height,expected.height);
 const differences=[];let count=0;
 for(let i=0;i<actual.data.length;i+=4)if(actual.data.subarray(i,i+4).some((value,c)=>value!==expected.data[i+c])){
  count++;if(differences.length<16)differences.push({x:(i/4)%actual.width,y:Math.floor(i/4/actual.width),actual:[...actual.data.subarray(i,i+4)],expected:[...expected.data.subarray(i,i+4)]});
 }
 if(count&&process.env.MH_EXPORT_ACCEPTANCE_DIR){await mkdir(process.env.MH_EXPORT_ACCEPTANCE_DIR,{recursive:true});for(const [side,image] of [['actual',actual],['expected',expected]])await writeFile(join(process.env.MH_EXPORT_ACCEPTANCE_DIR,`${label}-${side}.png`),PNG.sync.write(image));}
 assert.equal(count,0,`${label}: ${count} differing pixels; ${JSON.stringify(differences)}`);
}
async function api(project,path,body){
 const response=await fetch(project.url+project.api+'/'+path,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
 const data=await response.json();assert(response.ok,JSON.stringify(data));return data;
}
async function render(f,p,name,options){const output=join(f.root,name);await f.run('render',output,'--json',JSON.stringify(options),'--project',p.directory);return output;}
async function preview(f,p,request,selection){
 const state=await api(p,'state');
 const job=await api(p,'exports/start',{expectedRevision:state.document.revision,expectedBuildId:state.buildId,request,preview:selection});
 assert.equal(job.previewOnly,true);
 const done=await f.until(async()=>{const task=await api(p,`exports/${job.id}/state`);return !task.locked&&task;},'native preview',60000);
 assert.equal(done.phase,'completed',JSON.stringify(done));assert.equal(done.saved,true);
 const response=await fetch(p.url+p.api+`/exports/${job.id}/artifact`);assert(response.ok);return Buffer.from(await response.arrayBuffer());
}

for(const type of ['standard','pro'])test(`${type}: motion blur preserves straight alpha, deterministic seeking, preview bounds and packaged pixels`,{timeout:240000},async t=>{
 const f=await nativeFixture(t,`blur-${type}`),p=await project(f,type);
 const request={start:.25,alpha:'straight',motionBlur:blur};
 const output=await render(f,p,'blur.png',request),image=PNG.sync.read(await readFile(output));
 assert.deepEqual(pixel(image,75,60),[255,0,0,255]);
 const edge=Array.from({length:12},(_,i)=>pixel(image,54+i,60)).filter(p=>p[3]>0&&p[3]<255);
 assert(edge.length>=3,'Temporal samples must produce a multi-pixel motion trail');
 for(const rgba of edge)assert(rgba[0]>=254&&rgba[1]===0&&rgba[2]===0,`Straight alpha edge darkened: ${rgba}`);
 const single=PNG.sync.read(await readFile(await render(f,p,'single.png',{start:.25,alpha:'straight'})));
 assert.equal(Array.from({length:12},(_,i)=>pixel(single,54+i,60)).filter(p=>p[3]>0&&p[3]<255).length,0);
 await render(f,p,'later.png',{...request,start:.75});
 const again=await readFile(await render(f,p,'again.png',request));assert.deepEqual(PNG.sync.read(again).data,image.data,'Backward seeking must be deterministic');
 // The shutter at .25 must still extend to both sides of the selected frame.
 const matching=await preview(f,p,{format:'mov',start:0,duration:.5,alpha:'straight',motionBlur:blur},{kind:'frame',time:.25});
 assert.deepEqual(PNG.sync.read(matching).data,image.data,'Preview must use the final native alpha-weighted pipeline');
 // A cut exactly outside the selected range must never bleed into its first frame.
 const bounded=PNG.sync.read(await preview(f,p,{format:'mov',start:.5,duration:.25,alpha:'straight',motionBlur:{shutterAngle:360,samples:8}},{kind:'frame',time:.5}));
 assert.deepEqual(pixel(bounded,140,60),[0,0,255,255]);
 const clip=await preview(f,p,{format:'mp4',start:.5,duration:.1001,fps:30000/1001,motionBlur:blur},{kind:'clip',time:.5});
 const clipPath=join(f.root,'preview.mp4');await writeFile(clipPath,clip);
 const info=JSON.parse(await execute('ffprobe',['-v','error','-show_streams','-of','json',clipPath],f.env));
 assert.equal(info.streams[0].nb_frames,'3');assert.equal(info.streams[0].r_frame_rate,'30000/1001');assert.equal(info.streams[0].color_transfer,'iec61966-2-1');
 const archive=join(f.root,'work.mh');await f.run('pack',archive,'--project',p.directory);
 const reopened=join(f.root,'reopened');await f.run('unpack',archive,reopened);await f.run('open',reopened);
 for(let attempt=0;attempt<Number(process.env.MH_TEST_EXPORT_REPEAT??1);attempt++){
  const packed=await render(f,{directory:reopened},`reopened-${attempt}.png`,request);
  await samePixels(PNG.sync.read(await readFile(packed)),image,`${type}-reopened-${attempt}`);
 }
});

test('blurred exports validate options, cancel cleanly and keep PNG independent of FFmpeg',{timeout:150000},async t=>{
 const f=await nativeFixture(t,'blur-cancel');f.env.MH_FFMPEG=join(f.root,'absent-ffmpeg');
 const p=await project(f,'standard');
 await render(f,p,'independent.png',{start:.25,alpha:'straight',motionBlur:blur});
 for(const motionBlur of [{samples:1,shutterAngle:180},{samples:8.5,shutterAngle:180},{samples:8,shutterAngle:361}])await assert.rejects(render(f,p,'invalid.png',{motionBlur}),/motionBlur/);
 // Cancel while subframes are in flight, without relying on encoder availability.
 const output=join(f.root,'cancelled.png');
 const pending=f.run('render',output,'--json',JSON.stringify({width:1920,height:1080,start:.25,motionBlur:{shutterAngle:180,samples:32}}),'--project',p.directory);pending.catch(()=>{});
 await f.until(async()=>{const status=await f.run('render','status','--project',p.directory);return status?.locked;},'blur lock');
 await f.run('render','cancel','--project',p.directory);await assert.rejects(pending,/cancelled/i);await assert.rejects(access(output));
 assert.equal((await f.run('render','status','--project',p.directory)).locked,false);
 await f.run('project','rename','Editable after blur cancellation','--project',p.directory);
});

for(const type of ['standard','pro'])test(`${type}: Studio effect previews remain in settings, play and cancel, then export the chosen blur`,{timeout:180000},async t=>{
 const f=await nativeFixture(t,`blur-studio-${type}`),p=await project(f,type);
 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width:1440,height:1000},locale:'zh-CN'}),errors=[];page.on('pageerror',error=>errors.push(String(error)));
 await page.addInitScript(()=>{window.showSaveFilePicker=undefined;});await page.goto(p.url);
 await page.getByRole('button',{name:type==='standard'?'导出视频':'导出',exact:true}).click();
 await page.locator('.studio-export-dialog').waitFor();
 // At phone widths both editors must keep the controls reachable below the picture.
 const grid=page.locator('.studio-export-workspace');
 await page.locator('.studio-export-dialog').evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
 assert.equal(await grid.evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),2);
 await page.setViewportSize({width:375,height:740});
 assert.equal(await grid.evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),1);
 assert(await grid.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
 const start=page.getByLabel('导出起点（秒）',{exact:true});
 assert(await start.evaluate(el=>getComputedStyle(el).color!=='rgba(0, 0, 0, 0)'&&el.value==='0'),'Unfocused export range values must remain visible');
 assert(await page.locator('.studio-export-dialog').evaluate(el=>el.style.getPropertyValue('--mh-dialog-from-x')!==''),'Opening from the toolbar retains the dialog origin and its caller ref');
 await page.waitForFunction(()=>{
  const box=document.querySelector('.studio-export-start')?.getBoundingClientRect();
  return box&&box.left>=0&&box.right<=innerWidth&&box.bottom<=innerHeight;
 },undefined,{timeout:4000});
 if(process.env.MH_EXPORT_ACCEPTANCE_DIR){
  await mkdir(process.env.MH_EXPORT_ACCEPTANCE_DIR,{recursive:true});
  await page.screenshot({path:join(process.env.MH_EXPORT_ACCEPTANCE_DIR,`${type}-narrow.png`),animations:'disabled'});
 }
 await page.setViewportSize({width:1440,height:1000});
 const blurModes=page.getByRole('group',{name:'运动模糊',exact:true});
 const help=page.getByRole('button',{name:'运动模糊说明',exact:true});
 await help.scrollIntoViewIfNeeded();
 await help.focus();
 await page.locator('[data-slot="tooltip-content"]').filter({hasText:'导出会明显变慢'}).waitFor();
 if(process.env.MH_EXPORT_ACCEPTANCE_DIR)await page.screenshot({path:join(process.env.MH_EXPORT_ACCEPTANCE_DIR,`${type}-blur-help.png`),animations:'disabled'});
 await blurModes.getByRole('button',{name:'标准',exact:true}).click();
 await page.getByRole('button',{name:'导出单帧 PNG',exact:true}).click();
 await page.getByLabel('画面时间（秒）',{exact:true}).fill('.25');await page.getByLabel('画面时间（秒）',{exact:true}).press('Tab');
 await page.getByRole('button',{name:'预览当前帧效果',exact:true}).click();
 await page.getByAltText('导出效果',{exact:true}).waitFor({timeout:45000});
 assert.equal(await page.getByRole('button',{name:'开始导出',exact:true}).isEnabled(),true);
 assert.equal(await page.getByRole('link',{name:'下载导出文件',exact:true}).count(),0,'Preview must not open the result/delivery screen');
 if(process.env.MH_EXPORT_ACCEPTANCE_DIR){await mkdir(process.env.MH_EXPORT_ACCEPTANCE_DIR,{recursive:true});await page.screenshot({path:join(process.env.MH_EXPORT_ACCEPTANCE_DIR,`${type}-blur-settings.png`)});}
 await blurModes.getByRole('button',{name:'高质量',exact:true}).click();assert.equal(await page.getByAltText('导出效果',{exact:true}).count(),0);
 await page.getByRole('button',{name:'导出 MP4',exact:true}).click();
 await page.getByLabel('导出起点（秒）',{exact:true}).fill('.2');await page.getByLabel('导出起点（秒）',{exact:true}).press('Tab');
 await page.getByLabel('导出终点（秒）',{exact:true}).fill('.4');await page.getByLabel('导出终点（秒）',{exact:true}).press('Tab');
 await page.getByRole('button',{name:'预览 1 秒片段',exact:true}).click();
 const video=page.getByLabel('导出效果片段',{exact:true});await video.waitFor({timeout:45000});
 await video.evaluate(async element=>{element.muted=true;await element.play();});
 await f.until(()=>video.evaluate(element=>element.currentTime>0),'real preview playback');
 await page.getByRole('button',{name:'预览 1 秒片段',exact:true}).click();
 const pendingPreview=await f.until(async()=>{const job=(await api(p,'state')).export;return job?.previewOnly&&job.locked&&job;},'preview owns the project lock');
 await page.getByRole('button',{name:'取消预览',exact:true}).click();
 await f.until(()=>page.getByRole('button',{name:'开始导出',exact:true}).isEnabled(),'preview cleanup unlocks controls',30000);
 const cancelled=await api(p,`exports/${pendingPreview.id}/state`);
 assert.equal(cancelled.locked,false);assert.equal(cancelled.phase,'cancelled');
 assert.equal((await api(p,'state')).export,null,'a cancelled preview is not a recent delivery');
 await page.getByRole('button',{name:'开始导出',exact:true}).click();
 const download=page.getByRole('link',{name:'下载导出文件',exact:true});await download.waitFor({timeout:45000});
 const state=await api(p,'state');assert.deepEqual(state.export.request.motionBlur,blur);assert.equal(state.export.previewOnly,undefined);
 const bytes=await (await fetch(new URL(await download.getAttribute('href'),p.url))).arrayBuffer();assert(bytes.byteLength>0);
 assert.deepEqual(errors,[]);
});
