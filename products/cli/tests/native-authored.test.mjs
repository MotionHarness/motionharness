import { nativeEnvironment } from './fixtures/native-environment.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from './verification-process.mjs';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const binary=fileURLToPath(new URL('../target/debug/MotionHarness',import.meta.url)),sdk=fileURLToPath(new URL('../../sdk',import.meta.url));
function execute(program,args,env,cwd){return new Promise((resolve,reject)=>{
  const child=spawn(program,args,{env,cwd,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
  child.stdout.on('data',bytes=>stdout+=bytes);child.stderr.on('data',bytes=>stderr+=bytes);
  child.once('error',reject);child.once('exit',code=>code===0?resolve(stdout):reject(new Error(stderr||stdout)));
});}
test('native actions, scoped controls and bake use Chrome callbacks and preserve atomicity', {timeout:180000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'mh-native-authored-')),project=join(root,'project');
  const dependencies=await nativeEnvironment(root);
  const env={...dependencies.env,MH_DAEMON_DIR:join(root,'daemon'),MH_TELEMETRY_DATA_DIR:join(root,'telemetry'),MH_TELEMETRY_ENDPOINT:''};
  const run=async(...args)=>JSON.parse(await execute(binary,args,env));
  t.after(async()=>{try{await run('daemon','stop');}finally{try{await dependencies.close();}finally{await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});}}});
  await run("new", project, '--type', 'pro', '--sdk', `file:${sdk}`, "--no-install");
  const source=`import {defineComponent,defineComposition,field} from '@motionharness/sdk';
const Poster=defineComponent({id:'poster',parameters:{
lower:field.number({label:'Lower',default:0}),upper:field.number({label:'Upper',default:100}),
fail:field.boolean({label:'Fail',default:false}),busy:field.boolean({label:'Busy',default:false}),
x:field.number({label:'X',default:0,animatable:true})},
// Spread models legacy options without declaring a removed TypeScript API.
...{validate(){throw new Error('Legacy validate executed');}},
computed:{motion:{parameter:'x',evaluate({fail,busy},{time}){if(Math.abs(time-.3)<1e-8){if(fail)throw new Error('Sample fault');if(busy){const end=performance.now()+500;while(performance.now()<end){}}}return 100*time*time;}}},
actions:{arrange:{label:'Arrange',run:()=>[{type:'edit',parameter:'lower',value:20},{type:'edit',parameter:'upper',value:30}]},invalid:{label:'Invalid',run:()=>[{type:'edit',parameter:'lower',value:200}]}},
controls:{range:{label:'Range',parameters:['lower','upper'],component(){return null;}}},
component({x}){return <div data-testid="sample" data-x={x} style={{width:200,height:100,background:'#000'}}/>;}});
export default defineComposition({id:'authored',component:Poster,width:200,height:100,fps:30,duration:2});`;
  const sourcePath=join(project,'src/project.tsx');await writeFile(sourcePath,source);
  await writeFile(join(project,'mh.json'),JSON.stringify({version:2,entry:'src/project.tsx'}));
  await execute('pnpm',['install','--ignore-workspace','--ignore-scripts'],env,project);
  const session=await run("open", project, "--local-only");
  const url=session.urls[0];
  const state=()=>run("inspect", "--view", "full", "--project", project);const id=(await state()).document.rootInstanceId;
  await run("component", "action", id, 'arrange', "--time", '.5', "--project", project);assert.equal((await state()).document.instances[id].values.lower,20);
  await run("component", "action", id, 'invalid', "--time", '.5', "--project", project);assert.equal((await state()).document.instances[id].values.lower,200);
  let before=await readFile(join(project,'document.json'),'utf8');
  const current=await state(), preconditions={expectedRevision:current.document.revision,expectedBuildId:current.buildId};
  const failedBatch = await fetch(url+session.api+'/batch', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...preconditions,operations:[{type:'edit',instanceId:id,parameter:'lower',value:5},{type:'unknown'}]})});
  assert.equal(failedBatch.status,409); assert.equal((await failedBatch.json()).operationIndex,2);
  assert.equal(await readFile(join(project,'document.json'),'utf8'),before);
  const accepted=await fetch(url+session.api+'/edit', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...preconditions,instanceId:id,parameter:'lower',value:300})});
  assert.equal(accepted.status,200);assert.equal((await state()).document.instances[id].values.lower,300);
  const control=join(root,'control.json');
  await writeFile(control,JSON.stringify({instanceId:id,control:'range',time:.5,operations:[{type:'edit',parameter:'lower',value:10}]}));
  await run("component", "control", "--file", control, "--project", project);assert.equal((await state()).document.instances[id].values.lower,10);
  await writeFile(control,JSON.stringify({instanceId:id,control:'range',time:.5,operations:[{type:'edit',parameter:'x',value:10}]}));
  before=await readFile(join(project,'document.json'),'utf8');await assert.rejects(run("component", "control", "--file", control, "--project", project),/unbound/);assert.equal(await readFile(join(project,'document.json'),'utf8'),before);
  await assert.rejects(run("param", "set", id, 'x', "--value", '10', "--project", project),/read-only/);
  const bake=join(root,'bake.json');await writeFile(bake,JSON.stringify({targets:[{instanceId:id,output:'motion'}],start:0,end:1,sampleRate:10}));
  await run("param", "set", id, 'fail', "--value", 'true', "--project", project);before=await readFile(join(project,'document.json'),'utf8');
  await assert.rejects(run("keyframe", "bake", "--file", bake, "--project", project),/Sample fault/);assert.equal(await readFile(join(project,'document.json'),'utf8'),before);
  await run("param", "set", id, 'fail', "--value", 'false', "--project", project);await run("param", "set", id, 'busy', "--value", 'true', "--project", project);
  const oldBuild=(await state()).buildId;before=await readFile(join(project,'document.json'),'utf8');
  const changing=run("keyframe", "bake", "--file", bake, "--project", project);changing.catch(()=>{});
  // Observe the already running host directly: spawning `mh inspect` may spend
  // the entire short sampling interval in CLI startup/preparation before return.
  async function until(predicate){const deadline=Date.now()+30000;while(Date.now()<deadline){const response=await fetch(url+session.api+'/state');assert(response.ok);const value=await response.json();if(predicate(value))return value;await new Promise(resolve=>setTimeout(resolve,30));}throw new Error('Timed out waiting for native state');}
  await until(state=>Boolean(state.bakeOperation));await writeFile(sourcePath,source+'\n// changed during sampling\n');
  await assert.rejects(changing,/changed during baking/);assert.equal(await readFile(join(project,'document.json'),'utf8'),before);
  await until(state=>state.sourceCurrent&&state.buildId!==oldBuild);
  await run("param", "set", id, 'busy', "--value", 'false', "--project", project);await run("keyframe", "bake", "--file", bake, "--project", project);
  const baked=await state();assert.equal(baked.document.instances[id].drivers.x,'keyframes');
  assert.equal(baked.document.instances[id].tracks.x.keyframes.length,11);
  assert.equal(baked.document.instances[id].tracks.x.keyframes.find(key=>key.time===.5).value,25);
  assert.equal(baked.bakeOperation,undefined);assert.equal(baked.undoHistory.undo,0);
  await assert.rejects(run("keyframe", "bake", "--file", bake, "--project", project),/active named outputs/);
});
