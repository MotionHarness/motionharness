import { findBrowserExecutable } from '../../../scripts/browser-executable.mjs';
import { createVerifier } from './verification-harness.mjs';
import { seekTime } from './native-verification-ui.mjs';
import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { PNG } from 'pngjs';
import { chromium } from 'playwright-core';
const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});const project=join(root,'project');
let browser,page,session;const report={capability:'A07-B05-G03 integration',scope:'ordinary/effect explicit selection, Studio, PNG export and package reopening',status:'running',steps:[],errors:[]};
const {command,run,prepareProject,until,launch: start,stop}=createVerifier();
async function launch(directory){session=await start(directory);}
try{
 await prepareProject(root,project);await cp('products/cli/tests/fixtures/effect-selection.tsx',join(project,'src/project.tsx'));await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));await launch(project);

 browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});page=await browser.newPage();page.on('pageerror',e=>report.errors.push(e.message));await page.goto(session.url);
 let state=await run(["inspect", "--view", "full", "--project", project]);const id=state.document.rootInstanceId,effectId=state.document.instances[id].values.fx[0].id;
 const file=join(root,'operation.json'),apply=async(cmd,payload)=>{await writeFile(file,JSON.stringify(payload));return run([...({effects:['effect','apply'],keyframes:['keyframe','apply'],studio:['studio','control']}[cmd]),'--file',file,'--project',project]);};
 for(const time of [0,1])await apply('effects',{instanceId:id,parameter:'fx',effectId,operation:'keyframe-set',name:'radius',time,value:time*10});
 let query=await run(["keyframe", "list", "--project", project]);assert.equal(query.keys.length,4);assert.equal(query.keys.filter(key=>key.effectId===effectId).length,2);
 const keys=query.keys.filter(key=>key.localTime===0).map(({instanceId,parameter,keyframeId,effectId,name})=>({instanceId,parameter,keyframeId,effectId,name}));assert(!Object.hasOwn(query,'groups'));
 await until(async()=> (await run(["studio", "sessions", "--project", project])).sessions[0]?.state.documentRevision===(await run(["inspect", "--view", "full", "--project", project])).document.revision,'current Studio data');
 await apply('studio',{operation:{type:'select',keyframes:{keys:[keys.find(key=>key.effectId)]}}});let viewer=(await run(["studio", "sessions", "--project", project])).sessions[0];assert.equal(viewer.state.selection.keys.length,1);
 await apply('keyframes',{operation:'move',keys,delta:.25});query=await run(["keyframe", "list", "--project", project]);assert(query.keys.filter(key=>keys.some(ref=>ref.keyframeId===key.keyframeId)).every(key=>key.time===.25));
 const before=await readFile(join(project,'document.json'),'utf8');await assert.rejects(apply('keyframes',{operation:'move',keys,delta:.75}),/collide/);assert.equal(await readFile(join(project,'document.json'),'utf8'),before);
 await seekTime(page,session,.5);await page.waitForFunction(()=>document.querySelector('main')?.getAttribute('data-preview-current')==='true');
 await run(["render", join(root,'mixed.png'), "--json", '{"start":0.5}', "--project", project]);
 const pixels=PNG.sync.read(await readFile(join(root,'mixed.png'))),at=(x,y)=>pixels.data[(y*pixels.width+x)*4];assert(Math.abs(at(64,64)-85)<4);assert(at(30,64)>0);
 await run(["checkpoint", 'create', 'Mixed tracks', "--project", project]);await run(["pack", join(root,'mixed.vmg'), "--project", project]);await stop();const opened=join(root,'opened');await run(["unpack", join(root,'mixed.vmg'), opened]);await launch(opened);await page.goto(session.url);query=await run(["keyframe", "list", "--project", opened]);assert(query.keys.some(key=>key.effectId===effectId));assert(!Object.hasOwn(query,'groups'));
 await run(["render", join(root,'reopened.png'), "--json", '{"start":0.5}', "--project", opened]);assert.deepEqual(await readFile(join(root,'mixed.png')),await readFile(join(root,'reopened.png')));
 report.steps.push('CLI lists ordinary and effect tracks, moves explicit mixed keys, selects one effect key independently in actual Studio, and rejects collisions without saved changes');report.steps.push('real animated blur and PNG export reflect the shared timeline; Checkpoint/package/reopen retain effect/key identities and identical exported pixels');report.status='passed';assert.deepEqual(report.errors,[]);
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}finally{await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
