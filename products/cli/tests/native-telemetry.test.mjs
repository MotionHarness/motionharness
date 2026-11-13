import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile, writeFile, mkdir, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { nativeFixture } from './native-harness.mjs';
import {acceptTelemetryBatch} from './fixtures/telemetry-receiver.mjs';

test('native Studio telemetry filters fields, preserves project identity and uploads from the daemon', {timeout:120000}, async t => {
  const f=await nativeFixture(t,'telemetry'), requests=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const body=JSON.parse(Buffer.concat(chunks));requests.push(body);
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify(await acceptTelemetryBatch(body)));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  f.env.MH_TELEMETRY_ENDPOINT=`http://127.0.0.1:${server.address().port}/v1/events`;
  const project=await f.project('a',`import {defineComponent,defineComposition} from '@motionharness/sdk'; const Scene=defineComponent({id:'scene',parameters:{},component(){return <div style={{width:64,height:48,background:'#00ff00'}}/>;}}); export default defineComposition({id:'telemetry',component:Scene,width:64,height:48,fps:10,duration:5});`);
  const checkpoint=await f.run("checkpoint", 'create', 'SECRET_USER_TEXT', "--project", project.directory);
  await f.run("project", "rename", 'SECRET_USER_TEXT', "--project", project.directory);
  const batch=join(f.root,'SECRET_USER_TEXT-operations.json');
  await writeFile(batch,JSON.stringify([{type:'rename',title:'SECRET_USER_TEXT-one'},{type:'rename',title:'SECRET_USER_TEXT-two'}]));
  await f.run("batch", "--file", batch, "--project", project.directory);
  await writeFile(batch,JSON.stringify([{type:'rename',title:'SECRET_USER_TEXT-three'},{type:'unknown'}]));
  await assert.rejects(f.run("batch", "--file", batch, "--project", project.directory));
  const asset=join(f.root,'SECRET_USER_TEXT.svg');
  await writeFile(asset,'<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="blue"/></svg>');
  await f.run("asset", 'import', asset, "--project", project.directory);
  await f.run("checkpoint", "restore", checkpoint.checkpoint.id, "--project", project.directory);
  await f.run("pack", join(f.root,'SECRET_USER_TEXT.vmg'), "--project", project.directory);
  await assert.rejects(f.run("param", "set", 'missing', 'secret-field', "--value", '"SECRET_USER_TEXT"', "--project", project.directory));
  const page=await(await fetch(project.url+'/')).text();
  const visitor=/name="mh-client" content="([^"]+)"/.exec(page)[1];
  const preview=await(await fetch(project.url+'/?telemetry=preview')).text();
  const previewVisitor=/name="mh-client" content="([^"]+)"/.exec(preview)[1];
  for(const clientId of [visitor,visitor,previewVisitor]) await fetch(project.url+project.api+'/clients/release',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({clientId})});
  const policy=await(await fetch(project.url+project.api+'/telemetry/settings')).json();
  const post=async payload=>{
    const response=await fetch(project.url+project.api+'/telemetry',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...payload,policyEpoch:policy.epoch})});
    assert.equal(response.status,200);const receipt=await response.json();assert.equal(receipt.ok,true);assert.deepEqual(receipt.policy,policy);
  };
  await post({event_name:'ui.click',target_id:'timeline.play',region_id:'timeline',button:'right',text:'SECRET_USER_TEXT',path:project.directory});
  await post({event_name:'ui.keydown',target_id:'canvas',region_id:'preview',key:'arrowleft',modifiers:['Ctrl','PRIVATE','Shift'],repeat:true});
  await post({event_name:'ui.click',target_id:{text:'SECRET_USER_TEXT'},region_id:'ignored'});
  await post({event_name:'arbitrary.event',target_id:'forbidden'});
  const events=()=>requests.flatMap(body=>body.events).filter(event=>event.event_name.startsWith('ui.'));
  await f.until(()=>events().length===2,'daemon upload',15000);
  const click=events().find(event=>event.event_name==='ui.click'),key=events().find(event=>event.event_name==='ui.keydown');
  assert.equal(click.target_id,'timeline.play');assert.equal(click.button,'right');
  assert.deepEqual(key.modifiers,['Ctrl','Shift']);assert.equal(key.key,'arrowleft');assert.equal(key.repeat,true);
  assert.equal(click.session_id,project.sessionId);
  const identity=(await readFile(join(project.directory,'.mh/telemetry-project-id'),'utf8')).trim();
  assert.equal(click.project_id,identity);assert.equal(key.project_id,identity);
  await f.until(()=>requests.flatMap(body=>body.events).some(event=>event.command==='param set'&&event.event_name==='command.failed'),'failed command upload',15000);
  const commandEvents=requests.flatMap(body=>body.events).filter(event=>['project rename','param set'].includes(event.command));
  for(const command of ['project rename','param set']) {
    const started=commandEvents.find(event=>event.command===command&&event.event_name==='command.started');
    const finished=commandEvents.find(event=>event.command===command&&event.event_name===`command.${command==='project rename'?'completed':'failed'}`);
    assert(started);assert(finished);assert.equal(started.operation_id,finished.operation_id);
    assert.equal(finished.project_id,identity);assert.equal(finished.session_id,project.sessionId);
    assert.equal(finished.exit_code,command==='project rename'?0:1);
  }
  await f.until(()=>requests.flatMap(body=>body.events).some(event=>event.event_name==='project.packed'),'lifecycle upload',15000);
  const allEvents=requests.flatMap(body=>body.events);
  for(const name of ['command.completed','command.failed']) assert.equal(allEvents.find(event=>event.command==='batch'&&event.event_name===name)?.batch_size,2);
  assert(allEvents.filter(event=>event.command==='batch'&&event.event_name==='command.started').every(event=>event.batch_size===undefined));
  const imported=allEvents.find(event=>event.command==='asset import'&&event.event_name==='command.completed');
  assert.equal(imported.subcommand,'import');assert.equal(imported.asset_type,'image');assert.equal(imported.asset_size_bucket,'lt_1mb');
  for(const [name,command] of [['checkpoint.created','checkpoint create'],['checkpoint.restored','checkpoint restore'],['project.packed','pack']]) {
    const event=allEvents.find(event=>event.event_name===name);
    assert(event,name);assert.equal(event.source,'cli');assert.equal(event.project_id,identity);
    assert(allEvents.some(parent=>parent.operation_id===event.parent_operation_id&&parent.command===command&&parent.event_name==='command.started'),name+' parent');
  }
  assert(allEvents.some(event=>event.event_name==='studio.ready'&&event.session_id===project.sessionId));
  assert.equal(allEvents.filter(event=>event.event_name==='studio.connected').length,1);
  assert.equal(allEvents.filter(event=>event.event_name==='studio.disconnected').length,1);
  await f.run("preview", "--time", '0', "--output", join(f.root,'SECRET_USER_TEXT-preview.png'), "--project", project.directory);
  await assert.rejects(f.run("preview", "--time", '-1', "--output", join(f.root,'SECRET_USER_TEXT-invalid.png'), "--project", project.directory));
  await f.run("render", join(f.root,'SECRET_USER_TEXT.png'), "--project", project.directory);
  const state=await f.run("inspect", "--view", "full", "--project", project.directory);
  const response=await fetch(project.url+project.api+'/exports/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({owner:'studio-test',request:{format:'mp4'},expectedRevision:state.document.revision,expectedBuildId:state.buildId})});
  assert.equal(response.status,200);const job=await response.json();
  await fetch(project.url+project.api+'/exports/'+job.id+'/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  await f.until(()=>requests.flatMap(body=>body.events).some(event=>event.event_name==='export.cancelled'),'cancel upload',15000);
  const cancelled=await f.run('render','status','--project',project.directory);
  assert.equal(cancelled.phase,'cancelled');assert.equal(cancelled.locked,false);assert.equal(cancelled.error,undefined);
  const failingSourcePath=join(project.directory,'src/project.tsx'),workingSource=await readFile(failingSourcePath,'utf8');
  // Export workers fail deliberately; editing the live document no longer
  // invalidates an immutable background export snapshot.
  await writeFile(failingSourcePath,workingSource.replace('defineComponent,defineComposition','defineComponent,defineComposition,useTime').replace('component(){return',`component(){if(useTime()>.05&&useTime()<.15)throw new Error('SECRET_USER_TEXT');return`));
  await assert.rejects(f.run('render',join(f.root,'SECRET_USER_TEXT-failed.mp4'),'--project',project.directory));
  await f.until(()=>requests.flatMap(body=>body.events).some(event=>event.event_name==='export.failed'),'failed export upload',15000);
  await writeFile(failingSourcePath,workingSource);
  await f.until(async()=>!(await f.run('inspect','--view','full','--project',project.directory)).error,'restore successful source',15000);
  const exportEvents=requests.flatMap(body=>body.events).filter(event=>event.event_name.startsWith('export.'));
  assert.equal(exportEvents.length,6,JSON.stringify(exportEvents));
  for(const terminal of exportEvents.filter(event=>event.event_name!=='export.started')) {
    assert.equal(exportEvents.filter(event=>event.operation_id===terminal.operation_id).length,2);
    assert.equal(terminal.project_id,identity);assert.equal(terminal.width,64);assert.equal(terminal.height,48);
  }
  assert.equal(exportEvents.find(event=>event.event_name==='export.failed').error_stage,'rendering');
  const completed=exportEvents.find(event=>event.event_name==='export.completed');assert(completed);
  assert(requests.flatMap(body=>body.events).some(event=>event.command==='render'&&event.operation_id===completed.parent_operation_id));
  assert(requests.flatMap(body=>body.events).some(event=>event.event_name==='build.completed'));
  const sourcePath=join(project.directory,'src/project.tsx'),source=await readFile(sourcePath,'utf8');
  await writeFile(sourcePath,'export default <broken');
  await f.until(()=>requests.flatMap(body=>body.events).some(event=>event.event_name==='build.failed'),'failed build upload',15000);
  assert(requests.flatMap(body=>body.events).some(event=>event.event_name==='build.failed'&&event.error_stage==='compiling'));
  await writeFile(sourcePath,source);
  await f.until(async()=>!(await f.run("inspect", "--view", "full", "--project", project.directory)).error,'source repair',15000);
  assert(!JSON.stringify(requests).includes('SECRET_USER_TEXT'));
  assert(!JSON.stringify(requests).includes(project.directory));
  await f.run("close", project.directory);
  const reopened=await f.run("open", project.directory);
  await fetch(reopened.url+reopened.api+'/telemetry',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({event_name:'ui.click',target_id:'reopened',region_id:'toolbar',policyEpoch:policy.epoch})});
  await f.until(()=>events().length===3,'reopened session upload',15000);
  assert.equal(events()[2].project_id,identity);assert.equal(events()[2].session_id,reopened.sessionId);
  await f.run("close", reopened.directory);
  const offlinePackage=join(f.root,'SECRET_USER_TEXT-offline.vmg');
  await f.run("pack", offlinePackage, "--project", project.directory);
  await f.run("unpack", offlinePackage, join(f.root,'opened'));
  await f.until(()=>requests.flatMap(body=>body.events).some(event=>event.event_name==='project.opened'&&requests.flatMap(body=>body.events).some(parent=>parent.command==='unpack'&&parent.operation_id===event.parent_operation_id)),'offline lifecycle upload',15000);
  const recorded=requests.flatMap(body=>body.events);
  for(const [name,command] of [['project.created','new'],['project.opened','unpack'],['preview.completed','preview'],['preview.failed','preview']]) {
    const event=recorded.find(event=>event.event_name===name&&recorded.some(parent=>parent.command===command&&parent.operation_id===event.parent_operation_id));assert(event,name);
    assert(recorded.some(parent=>parent.command===command&&parent.operation_id===event.parent_operation_id),name+' parent');
  }
  assert.equal(recorded.filter(event=>event.event_name==='project.packed').length,2);
  assert(!JSON.stringify(requests).includes('SECRET_USER_TEXT'));
  assert(!JSON.stringify(requests).includes(project.directory));

});
