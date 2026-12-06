import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { seekTime } from './native-verification-ui.mjs';
import { createVerifier } from './verification-harness.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});const project=join(root,'project');
let browser,page,session;const report={capability:'A02',scope:'named easing backend; new UI deferred',status:'running',steps:[],errors:[]};
const {command,run,prepareProject,until,launch: start,stop}=createVerifier();
async function launch(directory){session=await start(directory);}
async function position(expected){await seekTime(page,session,.25);await until(async()=>Math.abs(Number(await page.locator('[data-mh-preview-buffer="visible"]').getByTestId('curve-position').getAttribute('data-position'))-expected)<1e-5,'evaluated curve position');}
try{
 await prepareProject(root,project);
 const source=`import {defineComponent,defineComposition,field} from '@motionharness/sdk';const Poster=defineComponent({id:'poster',parameters:{x:field.number({label:'Position',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0,easing:'sine-in-out'},{time:1,value:100}]}})},component({x}){return <div style={{position:'relative',width:160,height:100,background:'#000'}}><div data-testid="curve-position" data-position={x} style={{position:'absolute',left:x,top:20,width:20,height:20,background:'#00ff00'}}/></div>}});export default defineComposition({id:'named-curves',component:Poster,width:160,height:100,fps:30,duration:2});`;
 await writeFile(join(project,'src/project.tsx'),source);await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));await launch(project);
 browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});page=await browser.newPage({viewport:{width:1280,height:900}});page.on('pageerror',e=>report.errors.push(e.message));await page.goto(session.url);
 const initial=await run(["inspect", "--view", "full", "--project", project]),id=initial.document.rootInstanceId,key=initial.document.instances[id].tracks.x.keyframes[0].id;
 const reference=JSON.parse(await readFile('products/sdk/tests/fixtures/named-easings.json','utf8'));const cssEase=(x,x1=.25,y1=.1,x2=.25,y2=1)=>{if(x<=0)return 0;if(x>=1)return 1;const cubic=(t,a,b)=>3*(1-t)**2*t*a+3*(1-t)*t*t*b+t**3;let low=0,high=1;for(let i=0;i<60;i++){const middle=(low+high)/2;if(cubic(middle,x1,x2)<x)low=middle;else high=middle;}return cubic((low+high)/2,y1,y2);};reference.values={...reference.values,'ease-in':reference.times.map(x=>cssEase(x,.42,0,1,1)),'ease-out':reference.times.map(x=>cssEase(x,0,0,.58,1)),'ease-in-out':reference.times.map(x=>cssEase(x,.42,0,.58,1)),ease:reference.times.map(x=>cssEase(x)),'quad-in':reference.times.map(x=>Math.min(1,Math.max(0,x))**2),'quad-out':reference.times.map(x=>1-(1-Math.min(1,Math.max(0,x)))**2)};const index=reference.times.indexOf(.25);report.samples=[];
 const descriptor=await run(["describe", 'keyframe.edit', id, 'x', "--project", project]);assert.deepEqual(descriptor.requestSchema.properties.easing.oneOf[0].enum.toSorted(),Object.keys(reference.values).toSorted());
 for(const [name,values] of Object.entries(reference.values)){
   const receipt=await run(["keyframe", 'edit', id, 'x', key, "--time", '0', "--easing", name, "--project", project]);await until(async()=>Number(await page.locator('main').getAttribute('data-document-revision'))===receipt.revision,'latest curve data displayed');await position(values[index]*100);
   report.samples.push({name,time:.25,value:Number(await page.locator('[data-mh-preview-buffer="visible"]').getByTestId('curve-position').getAttribute('data-position'))});
 }
 const before=await readFile(join(project,'document.json'),'utf8');await assert.rejects(run(["keyframe", 'edit', id, 'x', key, "--time", '0', "--easing", 'invented-curve', "--project", project]),/Invalid keyframe/);assert.equal(await readFile(join(project,'document.json'),'utf8'),before);
 report.steps.push('all 15 named easings execute through CLI and actual Runtime at 0.25s with independent CSS/analytic reference values; capability enumeration matches and unknown names cannot change saved bytes');
 for(const [name,x] of [['step-start',100],['step-end',0]]){
   await run(["keyframe", 'edit', id, 'x', key, "--time", '0', "--easing", name, "--project", project]);await run(["render", join(root,name+'.png'), "--json", '{"start":0.25}', "--project", project]);const bytes=await readFile(join(root,name+'.png'));
   const pixel=await page.evaluate(async({data,x})=>{const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();const canvas=document.createElement('canvas');canvas.width=160;canvas.height=100;const context=canvas.getContext('2d');context.drawImage(image,0,0);return [...context.getImageData(x+10,30,1,1).data];},{data:bytes.toString('base64'),x});assert(pixel[1]>250&&pixel[0]<4&&pixel[2]<4&&pixel[3]===255);
 }
 report.steps.push('real PNG output distinguishes start-step and end-step positions');
 await run(["keyframe", 'edit', id, 'x', key, "--time", '0', "--easing", 'expo-in-out', "--project", project]);await run(["project", "settings", "--json", '{"fps":60}', "--project", project]);await position(reference.values['expo-in-out'][index]*100);await run(["pack", join(root,'easings.vmg'), "--project", project]);await stop();const opened=join(root,'opened');await run(["unpack", join(root,'easings.vmg'), opened]);await launch(opened);await page.goto(session.url);await position(reference.values['expo-in-out'][index]*100);assert.equal((await run(["inspect", "--view", "full", "--project", opened])).document.instances[id].tracks.x.keyframes[0].easing,'expo-in-out');
 report.steps.push('FPS change and package/open/recompile retain the saved easing and second-based evaluation');assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}finally{await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
