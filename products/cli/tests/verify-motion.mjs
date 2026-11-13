import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { seekTime } from './native-verification-ui.mjs';
import { createVerifier } from './verification-harness.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});const project=join(root,'project');
let browser,page,session;const report={capability:'A04',scope:'standard motion backend; new UI deferred',status:'running',steps:[],errors:[]};
const {command,run,prepareProject,until,launch: start,stop}=createVerifier();
async function launch(directory){session=await start(directory);}
async function position(expected,time=1.25){await seekTime(page,session,String(time));await until(async()=>Math.abs(Number(await page.locator('[data-mh-preview-buffer="visible"]').getByTestId('curve-position').getAttribute('data-position'))-expected)<1e-5,'evaluated curve position');}
try{
 await prepareProject(root,project);
 const source=`import {defineComponent,defineComposition,field,useTime,spring,inertia,oscillate,noise,Layer} from '@motionharness/sdk';const Poster=defineComponent({id:'poster',parameters:{stiffness:field.number({label:'Stiffness',default:100,min:1,max:500}),damping:field.number({label:'Damping',default:20,min:0,max:100}),mass:field.number({label:'Mass',default:1,min:.01,max:10}),placement:field.transform({label:'Placement',default:{x:20,y:20}})},component({stiffness,damping,mass,placement}){const t=useTime();const x=spring(t,{from:0,to:100,stiffness,damping,mass});return <div style={{position:'relative',width:160,height:100,background:'#000'}}><Layer value={{...placement,x:placement.x+x}} editable={false}><div data-testid="curve-position" data-position={x} data-inertia={inertia(t)} data-oscillation={oscillate(t)} data-noise={noise(t,{seed:'fixed'})} style={{width:20,height:20,background:'#00ff00'}}/></Layer></div>}});export default defineComposition({id:'physics',component:Poster,width:160,height:100,fps:30,duration:4});`;
 await writeFile(join(project,'src/project.tsx'),source);await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));await launch(project);
 browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});page=await browser.newPage({viewport:{width:1280,height:900}});page.on('pageerror',e=>report.errors.push(e.message));await page.goto(session.url);
 const critical=t=>100*(1-(1+10*t)*Math.exp(-10*t));
 await position(critical(.8),.8);
 const outputs=()=>page.locator('[data-mh-preview-buffer="visible"]').getByTestId('curve-position').evaluate(e=>[e.dataset.position,e.dataset.inertia,e.dataset.oscillation,e.dataset.noise]);
 const first=await outputs();await position(critical(.2),.2);await position(critical(.8),.8);assert.deepEqual(await outputs(),first);
 await page.waitForTimeout(250);assert.deepEqual(await outputs(),first);
 const initial=await run(["inspect", "--view", "full", "--project", project]),id=initial.document.rootInstanceId;
 await run(["project", "settings", "--json", '{"fps":60}', "--project", project]);await position(critical(.8),.8);assert.deepEqual(await outputs(),first);
 const before=await readFile(join(project,'document.json'),'utf8');await assert.rejects(run(["param", "set", id, 'mass', "--value", '0', "--project", project]));assert.equal(await readFile(join(project,'document.json'),'utf8'),before);
 const readonly=page.locator('[data-mh-preview-buffer="visible"] [data-mh-readonly]');assert.equal(await readonly.count(),1);assert.equal(await readonly.getAttribute('data-mh-parameter'),null);
 const box=await page.locator('[data-mh-preview-buffer="visible"]').getByTestId('curve-position').boundingBox();assert(box);await page.mouse.move(box.x+10,box.y+10);await page.mouse.down();await page.mouse.move(box.x+40,box.y+20);await page.mouse.up();assert.equal(await readFile(join(project,'document.json'),'utf8'),before);
 report.steps.push('spring matches independent critical-damping equation; all four outputs survive reverse seek, idle wall time and FPS changes; invalid mass and computed-layer drag leave saved bytes unchanged');
 await run(["batch", "--file", await (async()=>{const file=join(root,'physical-parameters.json');await writeFile(file,JSON.stringify([{type:'edit',instanceId:id,parameter:'stiffness',value:25},{type:'edit',instanceId:id,parameter:'damping',value:10}]));return file;})(), "--project", project]);
 const expected=100*(1-2*Math.exp(-1));await position(expected,.2);
 await run(["render", join(root,'spring.png'), "--json", '{"start":0.2}', "--project", project]);const bytes=await readFile(join(root,'spring.png'));const pixel=await page.evaluate(async data=>{const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();const canvas=document.createElement('canvas');canvas.width=160;canvas.height=100;const c=canvas.getContext('2d');c.drawImage(image,0,0);return [...c.getImageData(55,30,1,1).data];},bytes.toString('base64'));assert(pixel[1]>250&&pixel[0]<4&&pixel[2]<4&&pixel[3]===255);
 report.steps.push('CLI changes shared physical input parameters; real PNG pixel verifies the recomputed spring position');
 await run(["checkpoint", 'create', 'Physics', "--project", project]);await run(["pack", join(root,'physics.vmg'), "--project", project]);await stop();const opened=join(root,'opened');await run(["unpack", join(root,'physics.vmg'), opened]);await launch(opened);await page.goto(session.url);await position(expected,.2);
 report.steps.push('Checkpoint validation and package/open/recompile preserve motion source and input parameters');assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}finally{await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
