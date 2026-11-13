import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { seekTime } from './native-verification-ui.mjs';
import { createVerifier } from './verification-harness.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});const project=join(root,'project');
let browser,page,session;const report={capability:'G03',scope:'actual Studio semantic control; new UI deferred',status:'running',steps:[],errors:[]};
const {command,run,prepareProject,until,launch: start,stop}=createVerifier();
async function launch(directory){session=await start(directory);}
try{
 await prepareProject(root,project);const fixture=await readFile('products/cli/tests/fixtures/managed-gpu-project.tsx','utf8');await writeFile(join(project,'src/project.tsx'),fixture.replace('field,useTime,GpuCanvas','field,useTime,GpuCanvas,Instance').replace('export default defineComposition',"const Root=defineComponent({id:'root',parameters:{scene:field.component({label:'Scene',component:Demo})},component({scene}){return <Instance value={scene}/>}});export default defineComposition").replace('component:Demo,width:256','component:Root,width:256'));await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));await launch(project);
 browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});page=await browser.newPage({viewport:{width:1280,height:900}});page.on('pageerror',e=>report.errors.push(e.message));await page.goto(session.url);await seekTime(page,session,'.5');await until(async()=>await page.locator('[data-mh-preview-buffer="visible"] canvas[data-mh-gpu-device]').count()===2,'GPU output ready');const devices=await page.locator('[data-mh-preview-buffer="visible"] canvas[data-mh-gpu-device]').evaluateAll(canvases=>canvases.map(canvas=>canvas.dataset.mhGpuDevice));assert.equal(devices[0],devices[1]);

 const original=await readFile(join(project,'document.json'),'utf8');
 const list=async()=> (await run(["studio", "sessions", "--project", project])).sessions;
 await until(async()=> (await list()).length===1,'Studio report');
 const state=await run(["inspect", "--view", "full", "--project", project]),id=state.document.instances[state.document.rootInstanceId].values.scene.$instance,key=state.document.instances[id].tracks.gain.keyframes[0].id;
 const control=async(operation,extra={})=>{const file=join(root,'control.json');await writeFile(file,JSON.stringify({operation,...extra}));return run(["studio", "control", "--file", file, "--project", project]);};
 const initialView=(await list())[0],one=initialView.clientId;
 let result=await control({type:'playback',operation:{type:'seek',time:.7}});assert.equal(result.state.playback.time,.7);assert.equal(await page.getByLabel('Time (seconds)',{exact:true}).inputValue(),'0.7');
 await assert.rejects(control({type:'playback',operation:{type:'range',range:{start:.5,end:1}}}),/Unsupported Studio playback/);await assert.rejects(control({type:'playback',operation:{type:'loop',enabled:true}}),/Unsupported Studio playback/);await control({type:'playback',operation:{type:'play'}});
 await until(async()=>await page.getByRole('button',{name:'暂停播放',exact:true}).count()===1,'actual playback');result=await control({type:'playback',operation:{type:'pause'}});assert(result.state.playback.time>=0&&result.state.playback.time<=state.document.settings.duration);
 await control({type:'playback',operation:{type:'seek',time:.7}});result=await control({type:'timeline',operation:{type:'step',direction:1}});assert(Math.abs(result.state.playback.time-22/30)<1e-9);
 result=await control({type:'viewport',operation:{type:'zoom',scale:2,anchor:{x:0,y:0}}});assert.equal(result.state.viewport.scale,2);assert.match(await page.locator('[data-mh-viewport]').getAttribute('style'),/scale\(2\)/);
 result=await control({type:'timeline',operation:{type:'zoom',pixelsPerSecond:512,anchorPixel:0}});assert.equal(result.state.timeline.pixelsPerSecond,512);
 result=await control({type:'select',instances:[id],keyframes:{keys:[{instanceId:id,parameter:'gain',keyframeId:key}]}});assert.equal(result.state.selection.keys[0].keyframeId,key);assert(await page.getByLabel(`Timeline keyframe ${key}`,{exact:true}).evaluateAll(elements=>elements.length>0&&elements.every(element=>element.getAttribute('aria-pressed')==='true')));
 await assert.rejects(control({type:'select',instances:['missing']}),/Unknown selected/);
 await assert.rejects(control({type:'playback',operation:{type:'seek',time:1}},{expectedRevision:0}),/changed/);
 const two=await browser.newPage();await two.goto(session.url);await until(async()=> (await list()).length===2,'second Studio');await assert.rejects(control({type:'playback',operation:{type:'pause'}}),/Multiple/);
 await control({type:'playback',operation:{type:'seek',time:.9}},{clientId:one});assert.equal(await page.getByLabel('Time (seconds)',{exact:true}).inputValue(),'0.9');assert.equal(await two.getByLabel('Time (seconds)',{exact:true}).inputValue(),'0');
 await two.close();await until(async()=> (await list()).length===1,'closed Studio released');
 // The independent preview renderer must not move or join the current Studio.
 await run(["preview", "--time", '1.2', "--output", join(root,'independent.png'), "--project", project]);assert.equal((await list()).length,1);assert.equal(await page.getByLabel('Time (seconds)',{exact:true}).inputValue(),'0.9');
 assert.equal(await readFile(join(project,'document.json'),'utf8'),original);
 assert((await run(["capabilities", "--project", project])).actions.some(action=>action.id==='studio.control'));assert.equal((await run(["describe", 'studio.control', "--project", project])).route,'studio/control');

 const taskResponse=await fetch(session.url+session.api+'/exports/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({expectedRevision:state.document.revision,expectedBuildId:state.buildId,request:{format:'mp4',duration:2,fps:120}})});assert.equal(taskResponse.ok,true);const task=await taskResponse.json();
 await assert.rejects(control({type:'playback',operation:{type:'play'}}),/Export is running/);
 assert.equal((await run(["capabilities", "--project", project])).actions.find(action=>action.id==='studio.control').available,false);
 await run(["render", "cancel", "--project", project]);await until(async()=>!(await run(["inspect", "--view", "full", "--project", project])).export?.locked,'export cleanup');await control({type:'playback',operation:{type:'seek',time:.3}});assert.equal(await page.getByLabel('Time (seconds)',{exact:true}).inputValue(),'0.3');
 report.steps.push('actual export lock rejects control; cancellation cleanup restores command availability');
 report.steps.push('real Studio acknowledges CLI seek/play/pause/frame-step, rejects retired range/loop commands, viewport/timeline transforms and stable keyframe selection; invalid targets and stale view revisions rejected');
 report.steps.push('two tabs require explicit target and remain isolated; closing releases session; independent preview does not join or move Studio; document bytes unchanged');

 const native=JSON.parse(await command(resolve('products/cli/target/debug/MotionHarness'),["studio", "sessions", "--project", project]));assert.equal(native.sessions[0].clientId,one);
 await page.reload();await until(async()=>{const sessions=await list();return sessions.length===1&&sessions[0].clientId!==one;},'fresh session after reload');const fresh=(await list())[0];assert.deepEqual(fresh.state.viewport,initialView.state.viewport);assert.equal(fresh.state.playback.time,0);assert.deepEqual(fresh.state.selection,{instances:[],keys:[],markers:[]});
 await until(async()=>Boolean((await list())[0].state.preview.displayed),'prepared frame receipt');
 report.steps.push('native CLI dispatch works; reload starts fresh transient state and reports actual prepared-frame receipt');
 await page.screenshot({path:join(root,'studio.png')});assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}finally{await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
