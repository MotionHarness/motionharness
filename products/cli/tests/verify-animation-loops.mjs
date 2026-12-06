import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { createVerifier } from './verification-harness.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});const project=join(root,'project');
let browser,page,session;const report={capability:'A03',scope:'parameter loop backend; new UI deferred',status:'running',steps:[],errors:[]};
const {command,run,prepareProject,until,launch: start,stop}=createVerifier();
async function launch(directory){session=await start(directory);}
async function position(expected,time=1.25){await page.getByLabel('Time (seconds)',{exact:true}).fill(String(time));await page.getByLabel('Time (seconds)',{exact:true}).press('Enter');await until(async()=>Math.abs(Number(await page.locator('[data-mh-preview-buffer="visible"]').getByTestId('curve-position').getAttribute('data-position'))-expected)<1e-5,'evaluated curve position');}
try{
 await prepareProject(root,project);
 const source=`import {defineComponent,defineComposition,field} from '@motionharness/sdk';const Poster=defineComponent({id:'poster',parameters:{x:field.number({label:'Position',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:100}],loop:{start:0,end:1,mode:'repeat'}}})},component({x}){return <div style={{position:'relative',width:160,height:100,background:'#000'}}><div data-testid="curve-position" data-position={x} style={{position:'absolute',left:x,top:20,width:20,height:20,background:'#00ff00'}}/></div>}});export default defineComposition({id:'loop',component:Poster,width:160,height:100,fps:30,duration:4});`;
 await writeFile(join(project,'src/project.tsx'),source);await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));await launch(project);
 browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});page=await browser.newPage({viewport:{width:1280,height:900}});page.on('pageerror',e=>report.errors.push(e.message));await page.goto(session.url);await position(25);await position(75,.75);await position(25);
 const initial=await run(["inspect", "--view", "full", "--project", project]),id=initial.document.rootInstanceId,loop={start:0,end:1,mode:'ping-pong'};
 await run(["keyframe", 'loop', id, 'x', "--json", JSON.stringify(loop), "--project", project]);await position(75);await position(25,2.25);await position(75,3.25);
 const before=await readFile(join(project,'document.json'),'utf8');await assert.rejects(run(["keyframe", 'loop', id, 'x', "--json", '{"start":1,"end":0,"mode":"repeat"}', "--project", project]),/Invalid loop/);assert.equal(await readFile(join(project,'document.json'),'utf8'),before);
 const description=await run(["describe", 'keyframe.loop', id, 'x', "--project", project]);assert.equal(description.available,true);assert.deepEqual(description.target.loop,loop);
 report.steps.push('source repeat loops and CLI ping-pong ranges evaluate correctly through forward/backward seeks and multiple cycles; invalid ranges preserve saved bytes');
 await run(["render", join(root,'ping-pong.png'), "--json", '{"start":1.25}', "--project", project]);const bytes=await readFile(join(root,'ping-pong.png'));const pixel=await page.evaluate(async data=>{const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();const canvas=document.createElement('canvas');canvas.width=160;canvas.height=100;const c=canvas.getContext('2d');c.drawImage(image,0,0);return [...c.getImageData(85,30,1,1).data];},bytes.toString('base64'));assert(pixel[1]>250&&pixel[0]<4&&pixel[2]<4&&pixel[3]===255);
 await run(["param", "set", id, 'x', "--value", '60', "--time", '1.25', "--project", project]);let state=await run(["inspect", "--view", "full", "--project", project]);assert.deepEqual(state.document.instances[id].tracks.x.keyframes.map(key=>key.time),[0,.75,1]);await position(60);await position(60,3.25);
 await run(["project", "settings", "--json", '{"fps":60}', "--project", project]);await position(60);await run(["keyframe", 'loop', id, 'x', "--json", 'null', "--project", project]);await position(100);await run(["keyframe", 'loop', id, 'x', "--json", JSON.stringify(loop), "--project", project]);await position(60);
 report.steps.push('real PNG matches reverse-cycle position; editing the playhead updates base time 0.75 rather than an unreachable key; FPS change is invariant and null disables looping');
 await run(["checkpoint", 'create', 'Loop', "--project", project]);await run(["pack", join(root,'loop.vmg'), "--project", project]);await stop();const opened=join(root,'opened');await run(["unpack", join(root,'loop.vmg'), opened]);await launch(opened);await page.goto(session.url);await position(60);state=await run(["inspect", "--view", "full", "--project", opened]);assert.deepEqual(state.document.instances[id].tracks.x.loop,loop);
 report.steps.push('Checkpoint validation and package/open/recompile preserve loop metadata and edited base keys');assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}finally{await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
