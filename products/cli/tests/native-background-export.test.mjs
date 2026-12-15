import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {unzipSync} from 'fflate';
import {nativeFixture,openBrowserPage,readPng,sessionApi} from './native-harness.mjs';

const svg=color=>`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="48"><rect width="32" height="48" fill="${color}"/></svg>`;
const standard=`import picture from './picture.svg';export default ({root})=>{const img=new Image();img.src=picture;img.style.cssText='width:32px;height:48px;position:absolute;left:0;top:0';root.append(img);return {async prepareFrame(t){if(t>0)await new Promise(r=>setTimeout(r,1200));root.style.background='#ff0000';},dispose(){root.replaceChildren()}};};`;
const pro=`import {defineComponent,defineComposition,field,useFrame,useTime,Image} from '@motionharness/sdk';import picture from './picture.svg';
const Scene=defineComponent({id:'scene',parameters:{color:field.color({label:'Color',default:'#ff0000'})},component({color}){const time=useTime();useFrame(async()=>{if(time>0)await new Promise(r=>setTimeout(r,1200));},[time]);return <div style={{position:'relative',width:64,height:48,background:color}}><Image asset={picture} style={{position:'absolute',left:0,top:0,width:32,height:48}}/></div>;}});
export default defineComposition({id:'background',component:Scene,width:64,height:48,fps:8,duration:8});`;
for(const type of ['standard','pro'])test(`${type} keeps exporting its original pixels while editing, seeking and rebuilding`,{timeout:150000},async t=>{
 const f=await nativeFixture(t,`background-${type}`);
 const session=type==='standard'
  ? await f.standardProject(type,{config:{width:64,height:48,duration:8,fps:8},scene:standard,files:{'src/picture.svg':svg('red')}})
  : await f.project(type,pro,{'src/picture.svg':svg('red')});
 const client=sessionApi(session);
 const api=(path,input)=>input===undefined?client.get(`/${path}`):client.post(`/${path}`,input);
 const {browser,page,errors}=await openBrowserPage(null,{viewport:{width:1440,height:1000},locale:'zh-CN',formatError:e=>e.message});
 t.after(async()=>{try{if(process.env.MH_TEST_ARTIFACTS&&!page.isClosed()){await mkdir(process.env.MH_TEST_ARTIFACTS,{recursive:true});await page.screenshot({path:join(process.env.MH_TEST_ARTIFACTS,`${type}-last.png`)}).catch(()=>{});await writeFile(join(process.env.MH_TEST_ARTIFACTS,`${type}-errors.json`),JSON.stringify(errors));}}finally{await browser.close();}});
 await page.goto(session.url);await page.waitForSelector('main[data-preview-current="true"]');
 const before=await api('state');
 const kind=type==='standard'?'agent':'user';
 const job=await api('exports/start',{owner:'snapshot-test',initiator:{kind},expectedRevision:before.document.revision,expectedBuildId:before.buildId,request:{format:'png-sequence'}});
 assert.equal(job.initiator.kind,kind);assert(job.startedAt>0);
 await page.locator('.studio-topbar-export[data-active]').waitFor();
 if(kind==='user')await page.getByRole('button',{name:'继续编辑',exact:true}).click();
 else assert.equal(await page.locator('[role="dialog"]').count(),0,'Agent export never takes focus');
 await page.locator('[role="dialog"]').waitFor({state:'hidden'});
 assert.match(await page.locator('.studio-topbar-export').innerText(),kind==='agent'?/Agent 导出/:/用户导出/);
 await f.until(async()=>{const j=await api(`exports/${job.id}/state`);return j.progress?.completed>0;},'first exported frame');
 const time=page.getByLabel('Time (seconds)',{exact:true});await time.fill('1');await time.press('Enter');
 const pending=page.locator('main[data-preview-current="false"]');
 await pending.waitFor();
 if(process.env.MH_TEST_ARTIFACTS){await mkdir(process.env.MH_TEST_ARTIFACTS,{recursive:true});await page.screenshot({path:join(process.env.MH_TEST_ARTIFACTS,`${type}-preview-loading.png`)});}
 await page.mouse.click(500,230);
 assert(await pending.isVisible(),'clicking does not finish a pending frame');
 await page.waitForFunction(()=>document.querySelector('main').dataset.previewTime==='1'&&document.querySelector('main').dataset.previewCurrent==='true');
 await pending.waitFor({state:'hidden'});
 assert.equal((await api(`exports/${job.id}/state`)).locked,true,'editing is exercised during the actual export');
 await f.run('project','rename','Edited during export','--project',session.directory);
 if(type==='pro')await f.run('param','set',before.document.rootInstanceId,'color','--value','"#0000ff"','--project',session.directory);
 await writeFile(join(session.directory,'src/picture.svg'),svg('blue'));
 await writeFile(join(session.directory,type==='standard'?'src/scene.js':'src/project.tsx'),type==='standard'?standard.replace("background='#ff0000'","background='#00ff00'"):pro.replace('background:color',"background:'#00ff00'"));
 const updated=await f.until(async()=>{const s=await api('state');return s.sourceCurrent&&s.buildId!==before.buildId&&s;},'new source while exporting');
 await page.waitForFunction(build=>document.querySelector('main')?.dataset.previewBuildId===build&&document.querySelector('main')?.dataset.previewCurrent==='true',updated.buildId);
 assert.equal((await api(`exports/${job.id}/state`)).locked,true,'source activation must not cancel the old version');
 await api('checkpoints/collect',{expectedRevision:updated.document.revision,expectedBuildId:updated.buildId});
 const packed=join(f.root,`${type}.vmg`);await f.run('pack',packed,'--project',session.directory);
 if(process.env.MH_TEST_ARTIFACTS){await mkdir(process.env.MH_TEST_ARTIFACTS,{recursive:true});await page.screenshot({path:join(process.env.MH_TEST_ARTIFACTS,`${type}-background-export.png`)});}
 const finished=await f.until(async()=>{const s=await api(`exports/${job.id}/state`);return !s.locked&&s;},'snapshot export completes',60000);
 assert.equal(finished.phase,'completed',JSON.stringify(finished));assert.equal(finished.buildId,before.buildId);assert.equal(finished.revision,before.document.revision);
 const archive=unzipSync(new Uint8Array(await(await fetch(`${session.sessionUrl}/api/exports/${job.id}/artifact`)).arrayBuffer()));
 const frames=Object.entries(archive).filter(([name])=>name.endsWith('.png'));assert.equal(frames.length,64);
 for(const [name,bytes] of frames){const png=await readPng(bytes);for(const x of [16,48])assert.deepEqual(png.pixel(x,24),[255,0,0,255],`${name}, x=${x}: later source, asset or parameter edits leaked into the export`);}
 assert.equal((await api('state')).document.title,'Edited during export');assert.deepEqual(errors,[]);
});
