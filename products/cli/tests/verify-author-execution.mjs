import {selectGlobal} from './native-verification-ui.mjs';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {createVerifier} from './verification-harness.mjs';
import assert from 'node:assert/strict';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {PNG} from 'pngjs';
import {decodeVideo} from './fixtures/decode-render.mjs';

const root=resolve(process.argv[2]);await mkdir(root,{recursive:true});
const project=join(root,'project'),report={capability:'author-execution',status:'running',steps:[],errors:[],edits:[]};
const {run,prepareProject,until,launch,stop}=createVerifier();
let browser,daemonBrowser,cdp,page,session;
const source=`import {defineComponent,defineComposition,field,Instance,useTime} from '@motionharness/sdk';
import type {ComponentProps} from 'react';
const Leaf=defineComponent({id:'leaf',parameters:{
 y:field.number({label:'Y',default:0,animatable:true,defaultAnimation:{keyframes:[{time:0,value:0},{time:1,value:20}]}}),
 x:field.number({label:'X',default:0,min:0,max:64,animatable:true})},
 ...{validate(){throw new Error('Legacy validate executed');}},
 computed:{position:{parameter:'x',dependencies:['y'],evaluate:(_,{time,sampleNumber})=>2+sampleNumber('y',Math.max(0,time-.25))}},
 component({x}){return <div data-x={x} data-local={useTime()} style={{position:'absolute',left:x,top:8,width:8,height:8,background:'#0000ff'}}/>;}});
const Scene=defineComponent({id:'scene',parameters:{
 lower:field.number({label:'Lower',default:1,min:0,max:100,animatable:true}),upper:field.number({label:'Upper',default:10}),
 mismatch:field.boolean({label:'Mismatched output',default:false}),fail:field.boolean({label:'Execution fault',default:false}),
 result:field.number({label:'Result',default:0,min:0,max:1}),range:field.number({label:'Range',default:0,min:0,max:1}),
 child:field.component({label:'Child',component:Leaf,editableTiming:true,timing:{start:.25,offset:.25}})},
 ...{validate(){throw new Error('Legacy validate executed');}},
 computed:{result:{parameter:'result',evaluate:({mismatch,fail},{time})=>{if(fail&&Math.abs(time-.3)<1e-8)throw new Error('Actual frame fault');return mismatch?'12':0;}},range:{parameter:'range',evaluate:({mismatch})=>mismatch?12:0}},
 actions:{cross:{label:'Cross old range',run:()=>[{type:'edit',parameter:'lower',value:99}]},fault:{label:'Actual action fault',run(){throw new Error('Actual action fault');}}},
 controls:{range:{label:'Range',parameters:['lower','upper'],component:()=>null}},
 component({child,result,range}){return <div data-result={result} data-range={range} style={{position:'relative',width:64,height:48,background:'#00ff00'}}><Instance value={child}/></div>;}});
// Simulate a component definition from an old bundle as well as old options.
const Legacy=Object.assign((props:ComponentProps<typeof Scene>)=><Scene {...props}/>,{definition:{...Scene.definition,validate(){throw new Error('Legacy definition executed');}}});
export default defineComposition({id:'author-execution',component:Legacy,width:64,height:48,fps:10,duration:2});`;
const migrated=source.replaceAll(" ...{validate(){throw new Error('Legacy validate executed');}},\n",'').replace(",validate(){throw new Error('Legacy definition executed');}",'');
async function inspect(){return run(['inspect','--view','full','--project',project]);}
async function post(route,body,expected){const state=expected??await inspect();const response=await fetch(session.url+session.api+'/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,expectedRevision:state.document.revision,expectedBuildId:state.buildId})});return {status:response.status,body:await response.json()};}
async function compare(a,b){
 const x=PNG.sync.read(await readFile(a)),y=PNG.sync.read(await readFile(b));
 if(x.width===y.width&&x.height===y.height){assert([...x.data].every((v,i)=>Math.abs(v-y.data[i])<=1),'preview/migration pixels differ');return;}
 // CLI preview captures Studio fit zoom; compare every logical pixel center
 // with the native-sized export, allowing screenshot rounding by one channel.
 assert(Math.abs(x.width*48/64-x.height)<=1);assert(Math.abs(y.width*48/64-y.height)<=1);
 for(let row=0;row<48;row++)for(let column=0;column<64;column++){
  const at=png=>(Math.floor((row+.5)*png.height/48)*png.width+Math.floor((column+.5)*png.width/64))*4;
  const i=at(x),j=at(y);for(let channel=0;channel<4;channel++)assert(Math.abs(x.data[i+channel]-y.data[j+channel])<=1,`pixel (${column},${row}) differs`);
 }
}
async function daemonEndpoint(){
 for(const item of await readdir(tmpdir(),{withFileTypes:true})){
  if(!item.isDirectory()||!item.name.startsWith('mh-composition-'))continue;
  const directory=join(tmpdir(),item.name),owner=JSON.parse(await readFile(join(directory,'owner.json'),'utf8').catch(()=>'{}'));
  const normalize=path=>resolve(path.replace(/^\\\\\?\\/,'' )).toLowerCase();
  if(normalize(owner.root??'.')!==normalize(project))continue;
  for(const child of await readdir(directory,{withFileTypes:true}))if(child.isDirectory()&&child.name.startsWith('chrome-')){
   const text=await readFile(join(directory,child.name,'DevToolsActivePort'),'utf8').catch(()=>'');
   if(text)return 'http://127.0.0.1:'+text.split('\n')[0].trim();
  }
 }
 throw new Error('Session Chrome endpoint not found');
}
try{
 await prepareProject(root,project);await writeFile(join(project,'src/project.tsx'),source);await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));session=await launch(project);
 let initial=await inspect(),id=initial.document.rootInstanceId,child=initial.document.instances[id].values.child.$instance;
 assert.equal(initial.schema.components.scene.validation,undefined);assert.equal(initial.schema.components.leaf.validation,undefined);
 browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});page=await browser.newPage({viewport:{width:1280,height:900}});page.on('pageerror',e=>report.errors.push(e.message));await page.goto(session.url);await selectGlobal(page);
 daemonBrowser=await chromium.connectOverCDP(await daemonEndpoint());cdp=await daemonBrowser.newBrowserCDPSession();
 let targets=[],executionTargets=[];
 cdp.on('Target.targetCreated',event=>{if(event.targetInfo.type==='page')targets.push(event.targetInfo);});
 cdp.on('Target.targetInfoChanged',event=>{if(/\/(execute|validate)\//.test(event.targetInfo.url))executionTargets.push(event.targetInfo);});
 await cdp.send('Target.setDiscoverTargets',{discover:true});targets=[];executionTargets=[];
 async function edit(label,route,body){
  const expected=await inspect(),count=targets.length,start=performance.now(),result=await post(route,body,expected),saved=performance.now();assert.equal(result.status,200,JSON.stringify(result.body));
  const revision=result.body.document.revision;
  await until(async()=>Number(await page.locator('main').getAttribute('data-document-revision'))===revision,'front end document sync');
  assert.equal(targets.length,count,`${label} created a browser execution page`);
  report.edits.push({label,commitMs:saved-start,frontendSyncMs:performance.now()-saved});return result.body;
 }
 const input=page.getByTestId(`field-${id}-lower`).getByRole('spinbutton');const response=page.waitForResponse(r=>r.url().endsWith('/batch')&&r.request().method()==='POST');await input.fill('20');await input.press('Enter');assert.equal((await response).status(),200);await until(async()=>(await inspect()).document.instances[id].values.lower===20,'Studio save');
 await edit('parameter','edit',{instanceId:id,parameter:'upper',value:2});
 await edit('batch','batch',{operations:[{type:'edit',instanceId:id,parameter:'lower',value:30},{type:'edit',instanceId:id,parameter:'upper',value:3}]});
 await edit('marker','markers',{operation:'upsert',markers:[{id:'note',timeSpace:'object',label:'AI request',target:{kind:'parameter',instanceId:id,parameter:'upper'}}]});
 await edit('keyframe','keyframe/set',{instanceId:id,parameter:'lower',time:1,value:40});
 // Studio-origin transactions exercise ordinary history, followed by CLI history.
 await edit('Studio history edit','batch',{origin:'studio',operations:[{type:'edit',instanceId:id,parameter:'upper',value:4}]});
 await edit('undo','undo',{});await edit('redo','redo',{});
 await run(['param','set',id,'upper','--value','5','--project',project]);
 await edit('nested time remap','time-remap',{instanceId:child,remap:{keyframes:[{time:0,value:0},{time:1,value:2}]}});
 assert.equal(targets.length,0);assert.equal(executionTargets.length,0);
 const state=await inspect(),bytes=await readFile(join(project,'document.json'),'utf8');
 assert.equal((await post('edit',{instanceId:id,parameter:'upper',value:'bad'})).status,409);assert.equal(await readFile(join(project,'document.json'),'utf8'),bytes);
 const stale=await fetch(session.url+session.api+'/edit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({instanceId:id,parameter:'upper',value:5,expectedRevision:state.document.revision-1,expectedBuildId:state.buildId})});assert.equal(stale.status,409);
 report.commitBrowser={createdPages:targets.length,executionNavigations:executionTargets.length};
 report.steps.push('Studio/HTTP edits, markers, keys, batch and undo/redo save without any daemon page; document and version errors still reject');
 targets=[];executionTargets=[];await run(['component','action',id,'cross','--time','.5','--project',project]);assert.equal((await inspect()).document.instances[id].tracks.lower.keyframes.find(key=>key.time===.5).value,99);assert.equal(targets.length,1);assert(executionTargets.length>0);
 const actionBytes=await readFile(join(project,'document.json'),'utf8');await assert.rejects(run(['component','action',id,'fault','--time','.5','--project',project]),/Actual action fault/);assert.equal(await readFile(join(project,'document.json'),'utf8'),actionBytes);
 report.actionBrowser={createdPages:targets.length,executionNavigations:executionTargets.length};
 await edit('component control','component/control',{instanceId:id,control:'range',time:.5,operations:[{type:'edit',parameter:'upper',value:6}]});
 const request=join(root,'bake.json');await writeFile(request,JSON.stringify({targets:[{instanceId:child,output:'position'}],start:.25,end:1.25,sampleRate:10}));
 const normal=await run(['preview','--times','[0.5,1,0.5]','--output-dir',join(root,'normal'),'--project',project]);await compare(normal.frames[0].output,normal.frames[2].output);
 const png=join(root,'normal.png');await run(['render',png,'--json','{"start":0.5}','--project',project]);await compare(normal.frames[0].output,png);
 targets=[];executionTargets=[];await run(['keyframe','bake','--file',request,'--project',project]);assert.equal(targets.length,1);
 report.bakeBrowser={createdPages:targets.length,executionNavigations:executionTargets.length};
 const afterBake=await run(['preview','--time','.5','--output',join(root,'after-bake.png'),'--project',project]);await compare(png,afterBake.output);
 await edit('mismatched output','edit',{instanceId:id,parameter:'mismatch',value:true});
 const mismatch=join(root,'mismatch.png');await run(['render',mismatch,'--json','{"start":0.5}','--project',project]);await compare(png,mismatch);
 report.steps.push('legacy callbacks are ignored; real action faults fail; bake uses one execution page; nested keyed/cross-time motion and mismatched outputs retain actual pixels');
 const oldBuild=(await inspect()).buildId;await writeFile(join(project,'src/project.tsx'),migrated);await until(async()=>{const s=await inspect();return s.sourceCurrent&&s.buildId!==oldBuild;},'migrated source activation');
 const migration=await run(['preview','--time','.5','--output',join(root,'migrated.png'),'--project',project]);await compare(png,migration.output);
 await run(['checkpoint','create','Migrated visual','--project',project]);const packed=join(root,'author-execution.vmg');await run(['pack',packed,'--project',project]);await cdp.detach();await daemonBrowser.close();daemonBrowser=undefined;await stop();
 const opened=join(root,'reopened');await run(['unpack',packed,opened]);session=await launch(opened);await page.goto(session.url);
 const reopened=await run(['preview','--time','.5','--output',join(root,'reopened.png'),'--project',opened]);await compare(png,reopened.output);
 const video=join(root,'normal.mp4');await run(['render',video,'--json','{"start":0.5,"duration":0.2,"fps":10}','--project',opened]);const decoded=await decodeVideo(page,await readFile(video),{preview:true});assert.equal(decoded.length,2);await writeFile(join(root,'decoded.png'),Buffer.from(decoded[0].png.split(',')[1],'base64'));
 const decodedPixels=PNG.sync.read(await readFile(join(root,'decoded.png')));const green=[...decodedPixels.data.subarray(0,4)];assert(green[1]>230&&green[0]<40&&green[2]<40);
 const live=await run(['inspect','--view','full','--project',opened]);const faulty=await fetch(session.url+session.api+'/edit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({instanceId:id,parameter:'fail',value:true,expectedRevision:live.document.revision,expectedBuildId:live.buildId})});assert.equal(faulty.status,200);
 await assert.rejects(run(['preview','--time','.3','--output',join(root,'failed-preview.png'),'--project',opened]),/Actual frame fault/);
 await assert.rejects(run(['render',join(root,'failed.mp4'),'--json','{"start":0.2,"duration":0.3,"fps":10}','--project',opened]),/Actual frame fault/);
 await assert.rejects(readFile(join(root,'failed.mp4')),{code:'ENOENT'});const failed=await run(['inspect','--view','full','--project',opened]);assert.equal(failed.export.phase,'failed');assert.equal(failed.export.locked,false);
 report.steps.push('source migration, Checkpoint, package reopen and PNG/MP4 preserve pixels; a real unsampled frame fault fails preview/export, publishes no MP4 and releases the lock');
 assert.deepEqual(report.errors,[]);report.status='passed';
}catch(error){report.status='failed';report.failure=error.stack;process.exitCode=1;}
finally{await cdp?.detach().catch(()=>{});await daemonBrowser?.close().catch(()=>{});await browser?.close();await stop();await writeFile(join(root,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}
