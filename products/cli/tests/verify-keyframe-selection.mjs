import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { createVerifier } from './verification-harness.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});const project=join(root,'project');
let browser,page,session;const report={scope:'explicit keyframe selection, curve visibility, native editing and package reopening',status:'running',steps:[],errors:[]};
const {run,prepareProject,until,launch:start,stop}=createVerifier();
async function launch(directory){session=await start(directory);}
try{
 await prepareProject(root,project);
 await writeFile(join(project,'src/project.tsx'),`import {defineComponent,defineComposition,field,Instance} from '@motionharness/sdk';const axis=(label:string)=>field.number({label,default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:100}]}});const Point=defineComponent({id:'point',parameters:{x:axis('X'),y:axis('Y')},component({x,y}){return <div data-testid="selection-point" style={{position:'absolute',left:x,top:y,width:12,height:12,background:'#00ff00'}}/>}});const Poster=defineComponent({id:'poster',parameters:{points:field.componentList({label:'Points',component:Point,initialItems:[{}],timing:{start:1},editableTiming:true})},component({points}){return <div style={{position:'relative',width:200,height:200,background:'#000'}}>{points.map(point=><Instance key={point.$instance} value={point}/>)}</div>}});export default defineComposition({id:'selections',component:Poster,width:200,height:200,fps:30,duration:4});`);
 await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));await launch(project);
 const initial=await run(['inspect','--view','full','--project',project]),owner=initial.document.rootInstanceId,id=initial.document.instances[owner].values.points[0].$instance;
 const keys=['x','y'].map(parameter=>({instanceId:id,parameter,keyframeId:initial.document.instances[id].tracks[parameter].keyframes[1].id}));
 const selection=async request=>{const file=join(root,'selection.json');await writeFile(file,JSON.stringify(request));return run(['keyframe','apply','--file',file,'--project',project]);};
 const control=async operation=>{const file=join(root,'control.json');await writeFile(file,JSON.stringify({operation}));return run(['studio','control','--file',file,'--project',project]);};
 const descriptor=await run(['describe','keyframe apply']);assert(!JSON.stringify(descriptor).includes('groupId'));assert(!JSON.stringify(descriptor).includes('ungroup'));
 let query=await run(['keyframe','list','--instance',id,'--project',project]);assert(!Object.hasOwn(query,'groups'));assert(!Object.hasOwn(query,'groupSelection'));
 const saved=await readFile(join(project,'document.json'),'utf8');
 for(const request of [{operation:'group',keys},{operation:'ungroup',keys},{operation:'move',groupIds:['old'],delta:1},{operation:'paste',time:2,keyframes:[{instanceId:id,parameter:'x',offset:0,value:1,easing:'linear',groupId:'old'}]}]){
  await assert.rejects(selection(request));assert.equal(await readFile(join(project,'document.json'),'utf8'),saved);
 }
 await selection({operation:'move',keys:[keys[0]],delta:.25});let current=await run(['inspect','--view','full','--project',project]);
 assert.equal(current.document.instances[id].tracks.x.keyframes[1].time,1.25);assert.equal(current.document.instances[id].tracks.y.keyframes[1].time,1);
 await selection({operation:'move',keys,delta:.25});current=await run(['inspect','--view','full','--project',project]);assert.equal(current.document.instances[id].tracks.x.keyframes[1].time,1.5);assert.equal(current.document.instances[id].tracks.y.keyframes[1].time,1.25);
 const before=await readFile(join(project,'document.json'),'utf8');await assert.rejects(selection({operation:'move',keys,delta:-1.5}),/collide/);assert.equal(await readFile(join(project,'document.json'),'utf8'),before);
 report.steps.push('native CLI rejects grouping commands and metadata, moves one key independently, and moves explicit multi-selection atomically');
 browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});page=await browser.newPage({viewport:{width:1600,height:1000}});page.on('pageerror',error=>report.errors.push(error.message));await page.goto(session.url);
 await page.locator('[data-telemetry-id="mode.pro"]').click();
 await until(async()=> (await run(['studio','sessions','--project',project])).sessions[0]?.state.documentRevision===current.document.revision,'Studio current data');
 await control({type:'select',instances:[id]});await page.locator('.studio-transport-curves').click();
 for(const keyframes of [{groupIds:['old']},{}])await assert.rejects(control({type:'select',keyframes}));
 assert.deepEqual((await run(['studio','sessions','--project',project])).sessions[0].state.selection.instances,[id]);
 const row=page.locator(`.studio-timeline-row[data-timeline-row-id="${id}"]`);await row.locator('.studio-timeline-expand').click();
 const yrow=page.locator('.studio-timeline-row[data-property-row]').filter({has:page.locator('b',{hasText:/^Y$/})});
 // Heading text is authored; the checkbox may be localized.
 const ycheck=yrow.locator('.studio-graph-checkbox');await ycheck.uncheck();
 const xkey=page.locator(`[data-graph-key="${keys[0].keyframeId}"]`);await xkey.click();
 await until(async()=>{const view=(await run(['studio','sessions','--project',project])).sessions[0];return view?.state.selection.keys.length===1&&view.state.selection.keys[0].keyframeId===keys[0].keyframeId;},'one key selected');
 assert.equal(await ycheck.isChecked(),false);assert.equal(await page.locator(`[data-graph-key="${keys[1].keyframeId}"]`).count(),0);
 await xkey.press('Enter');assert.equal(await ycheck.isChecked(),false);
 await xkey.click({button:'right'});assert.equal(await page.locator('[data-telemetry-id="components.timeline.keyframe-context-menu.dropdownmenuitem.003"]').count(),0);assert.equal(await page.locator('[data-telemetry-id="components.timeline.keyframe-context-menu.dropdownmenuitem.004"]').count(),0);await page.keyboard.press('Escape');
 await control({type:'select',keyframes:{keys}});await until(async()=> (await run(['studio','sessions','--project',project])).sessions[0]?.state.selection.keys.length===2,'explicit multi-selection');
 assert.equal((await run(['inspect','--view','full','--project',project])).document.revision,current.document.revision);
 report.steps.push('real Studio pointer and keyboard selection keep Y hidden, expose no grouping actions, and retain explicit multi-selection without document edits');
 await run(['render',join(root,'selection.png'),'--json','{"start":2}','--project',project]);
 const final=(await run(['keyframe','list','--project',project])).keys;
 await run(['checkpoint','create','Explicit keyframe selection','--project',project]);await run(['pack',join(root,'selection.vmg'),'--project',project]);await stop();
 const opened=join(root,'opened');await run(['unpack',join(root,'selection.vmg'),opened]);await launch(opened);assert.deepEqual((await run(['keyframe','list','--project',opened])).keys,final);
 await run(['render',join(root,'reopened.png'),'--json','{"start":2}','--project',opened]);assert.deepEqual(await readFile(join(root,'selection.png')),await readFile(join(root,'reopened.png')));
 report.steps.push('PNG export, checkpoint, pack and reopen preserve independent key identities, timing and exact exported pixels');assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}finally{await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
