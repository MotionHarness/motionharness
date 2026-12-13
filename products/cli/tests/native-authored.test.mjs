import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeFixture, sessionApi } from './native-harness.mjs';

test('native actions, scoped controls and bake use Chrome callbacks and preserve atomicity', {timeout:180000},async t=>{
  const f=await nativeFixture(t,'authored'),{root,run}=f;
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
  const session=await f.project('project',source),project=session.directory,sourcePath=join(project,'src/project.tsx');
  const url=session.url,api=sessionApi(session);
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
  const until=predicate=>f.until(async()=>{const value=await api.state();return predicate(value)&&value;},'native state');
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
