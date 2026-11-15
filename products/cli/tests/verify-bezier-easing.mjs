import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { seekTime } from './native-verification-ui.mjs';
import { createVerifier } from './verification-harness.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});const project=join(root,'project');
let browser,page,session;const report={capability:'A01',scope:'backend; curve editing UI deferred by user',status:'running',steps:[],errors:[]};
const {command,run,prepareProject,until,launch: start,stop}=createVerifier();
async function launch(directory){session=await start(directory);}
async function position(expected){await seekTime(page,session,.5);await until(async()=>Math.abs(Number(await page.locator('[data-mh-preview-buffer="visible"]').getByTestId('curve-position').getAttribute('data-position'))-expected)<1e-5,'evaluated curve position');}
try{
 await prepareProject(root,project);
 const source=`import {defineComponent,defineComposition,field,cubicBezier} from '@motionharness/sdk';const Poster=defineComponent({id:'poster',parameters:{x:field.number({label:'Position',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0,easing:cubicBezier(1/3,0,2/3,0)},{time:1,value:100}]}})},component({x}){return <div style={{position:'relative',width:160,height:100,background:'#000'}}><div data-testid="curve-position" data-position={x} style={{position:'absolute',left:x,top:20,width:20,height:20,background:'#00ff00'}}/></div>}});export default defineComposition({id:'curve',component:Poster,width:160,height:100,fps:30,duration:2});`;
 await writeFile(join(project,'src/project.tsx'),source);await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));await launch(project);
 browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});page=await browser.newPage({viewport:{width:1280,height:900}});page.on('pageerror',e=>report.errors.push(e.message));await page.goto(session.url);await position(12.5);
 const initial=await run(["inspect", "--view", "full", "--project", project]),id=initial.document.rootInstanceId,key=initial.document.instances[id].tracks.x.keyframes[0].id;
 assert.equal(initial.schema.components.poster.parameters.x.defaultAnimation.keyframes[0].easing.type,'cubic-bezier');
 const curve={type:'cubic-bezier',x1:1/3,y1:1,x2:2/3,y2:1};await run(["keyframe", 'edit', id, 'x', key, "--time", '0', "--easing", JSON.stringify(curve), "--project", project]);await position(87.5);
 let state=await run(["inspect", "--view", "full", "--project", project]);assert.deepEqual(state.document.instances[id].tracks.x.keyframes[0].easing,curve);assert.equal(state.document.instances[id].tracks.x.keyframes[0].id,key);
 const before=await readFile(join(project,'document.json'),'utf8');await assert.rejects(run(["keyframe", 'edit', id, 'x', key, "--time", '0', "--easing", JSON.stringify({...curve,x1:2}), "--project", project]),/Invalid keyframe/);assert.equal(await readFile(join(project,'document.json'),'utf8'),before);
 const described=await run(["describe", 'keyframe.edit', id, 'x', "--project", project]);assert.equal(described.requestSchema.properties.easing.oneOf[1].properties.type.const,'cubic-bezier');
 report.steps.push('source default curves and CLI JSON control points share exact Runtime evaluation (12.5 then 87.5 at 0.5s); key identity persists and invalid controls cannot change saved bytes');
 await run(["project", "settings", "--json", '{"fps":60}', "--project", project]);await position(87.5);const rendered=await run(["render", join(root,'curve.png'), "--json", '{"start":0.5}', "--project", project]);assert.equal(rendered.saved,true);
 const bytes=await readFile(join(root,'curve.png'));const pixels=await page.evaluate(async data=>{const image=new Image();image.src='data:image/png;base64,'+data;await image.decode();const canvas=document.createElement('canvas');canvas.width=160;canvas.height=100;const context=canvas.getContext('2d');context.drawImage(image,0,0);return [[...context.getImageData(95,30,1,1).data],[...context.getImageData(20,30,1,1).data]];},bytes.toString('base64'));
 assert(pixels[0][1]>250&&pixels[0][0]<4&&pixels[0][2]<4&&pixels[0][3]===255);assert(pixels[1].slice(0,3).every(channel=>channel<4));report.steps.push('changing output FPS does not change the curve; real PNG pixels match the edited Bezier position rather than the old curve');
 await run(["checkpoint", 'create', 'Bezier curve', "--project", project]);await run(["pack", join(root,'curve.vmg'), "--project", project]);await stop();const opened=join(root,'opened');await run(["unpack", join(root,'curve.vmg'), opened]);await launch(opened);await page.goto(session.url);await position(87.5);state=await run(["inspect", "--view", "full", "--project", opened]);assert.deepEqual(state.document.instances[id].tracks.x.keyframes[0].easing,curve);assert.equal(state.history.entries.length,0);
 report.steps.push('Checkpoint validation and project package/open/recompile retain exact control points and evaluated results');assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}finally{await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
