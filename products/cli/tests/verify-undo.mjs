import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { createVerifier } from './verification-harness.mjs';
import { selectGlobal } from './native-verification-ui.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});const project=join(root,'project');
let browser,page,session;const report={capability:'D01',scope:'session undo and redo backend; new UI deferred',status:'running',steps:[],errors:[]};
const {command,run,prepareProject,until,launch: start,stop}=createVerifier();
async function launch(directory){session=await start(directory);}
try{
 await prepareProject(root,project);
 const source=`import {defineComponent,defineComposition,field} from '@motionharness/sdk';const Poster=defineComponent({id:'poster',parameters:{x:field.number({label:'X',default:5,min:0,animatable:true}),y:field.number({label:'Y',default:100,min:0})},component({x}){return <div style={{width:160,height:100,background:'#000'}}><div data-x={x} style={{width:x*10,height:20,background:'#00ff00'}}/></div>}});export default defineComposition({id:'undo',component:Poster,width:160,height:100,fps:30,duration:3});`;
 await writeFile(join(project,'src/project.tsx'),source);await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));await launch(project);
 browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});page=await browser.newPage({viewport:{width:1280,height:900}});page.on('pageerror',e=>report.errors.push(e.message));await page.goto(session.url);
 const live=async()=>{const response=await fetch(session.url+session.api+'/state');return response.json();};let state=await live();const id=state.document.rootInstanceId;
 async function settled(){await until(async()=>Number(await page.locator('main').getAttribute('data-document-revision'))===(await live()).document.revision,'latest Studio state');}
 async function userEdit(name,value){await settled();await selectGlobal(page);const input=page.getByTestId(`field-${id}-${name}`).getByRole('spinbutton');await input.fill(String(value));await input.press('Enter');await until(async()=>(await live()).document.instances[id].values[name]===value,'saved user value');await settled();}
 await userEdit('x',10);assert.equal((await live()).undoHistory.undo,1);await run(["param", "set", id, 'y', "--value", '70', "--project", project]);assert.equal((await live()).undoHistory.undo,1);
 await run(["history", "undo", "--project", project]);state=await live();assert.equal(state.document.instances[id].values.x,5);assert.equal(state.document.instances[id].values.y,70);assert.equal(state.undoHistory.redo,1);await run(["history", "redo", "--project", project]);await settled();assert.equal((await live()).document.instances[id].values.x,10);
 await page.getByTestId(`field-${id}-x`).locator('[data-telemetry-id="components.parameters.parameter-field.button.004"]').click();await until(async()=>Boolean((await live()).document.instances[id].tracks.x),'keyframe saved');const key=(await live()).document.instances[id].tracks.x.keyframes[0];await run(["history", "undo", "--project", project]);assert(!(await live()).document.instances[id].tracks.x);await run(["history", "redo", "--project", project]);assert.deepEqual((await live()).document.instances[id].tracks.x.keyframes[0],key);
 await run(["param", "set", id, 'x', "--value", '11', "--time", '0', "--project", project]);assert.deepEqual((await live()).undoHistory,{undo:0,redo:0});
 report.steps.push('real Studio parameter/keyframe edits enter session history; CLI Agent edits do not; undo/redo preserves disjoint Agent values and exact key IDs, and an Agent edit to the same parameter invalidates conflicting history');
 const reset=join(root,'reset.json');await writeFile(reset,JSON.stringify({parameters:[{instanceId:id,parameter:'x'}]}));await run(["param", "reset", "--file", reset, "--project", project]);await userEdit('x',1);await run(["param", "set", id, 'y', "--value", '3', "--project", project]);await run(["history", "undo", "--project", project]);assert.equal((await live()).document.instances[id].values.x,5);assert.equal((await live()).document.instances[id].values.y,3);await run(["history", "redo", "--project", project]);assert.equal((await live()).document.instances[id].values.x,1);
 await run(["param", "set", id, 'y', "--value", '70', "--project", project]);await run(["history", "undo", "--project", project]);assert.equal((await live()).document.instances[id].values.x,5);
 const checkpointResult=await run(["checkpoint", 'create', 'Before edits', "--project", project]);await userEdit('x',8);await run(["checkpoint", "restore", checkpointResult.checkpoint.id, "--project", project]);assert.deepEqual((await live()).undoHistory,{undo:0,redo:0});await settled();
 report.steps.push('undo/redo ignores legacy author constraints and preserves disjoint Agent values; Checkpoint restore clears ordinary history');
 await userEdit('x',9);await writeFile(join(project,'src/project.tsx'),source.replace(/\bx\b/g,'position'));await until(async()=>Boolean((await live()).migration),'rename migration pending');const migration=join(root,'migration.json');await writeFile(migration,JSON.stringify([{operation:'rename',componentId:'poster',from:'x',to:'position'}]));await run(["project", "migrate", 'file', "--file", migration, "--project", project]);await until(async()=>(await live()).schema.components.poster.parameters.position,'renamed source active');assert.deepEqual((await live()).undoHistory,{undo:0,redo:0});
 await userEdit('position',10);assert.equal((await live()).undoHistory.undo,1);await stop();await launch(project);await page.goto(session.url);assert.deepEqual((await live()).undoHistory,{undo:0,redo:0});assert.equal((await live()).document.instances[id].values.position,10);
 report.steps.push('parameter rename activation invalidates prior history; closing/reopening retains work but starts an empty ordinary undo session');
 await run(["render", join(root,'undo-result.png'), "--json", '{"start":0.5}', "--project", project]);assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}finally{await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
