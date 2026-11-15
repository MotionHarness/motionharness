import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {access,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {PNG} from 'pngjs';
import {nativeFixture} from './native-harness.mjs';

const standardSource=(color,gate='')=>`export default async ({root})=>{${gate}return {prepareFrame(){root.style.background='${color}';},dispose(){root.replaceChildren();}};};`;
const proSource=(color,gate='')=>`import {defineComponent,defineComposition,Canvas} from '@motionharness/sdk';
const Scene=defineComponent({id:'scene',parameters:{},component(){return <Canvas width={64} height={48} draw={async({context:ctx,pixelWidth,pixelHeight})=>{${gate}ctx.fillStyle='${color}';ctx.fillRect(0,0,pixelWidth,pixelHeight);}}/>;}});
export default defineComposition({id:'composition',component:Scene,width:64,height:48,fps:4,duration:2});`;

async function standard(f,source) {
  const directory=join(f.root,'project');await f.run('new',directory);
  await writeFile(join(directory,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:64,height:48,duration:2,fps:4}));
  await writeFile(join(directory,'src/scene.js'),source);
  return {directory,...await f.run('open',directory)};
}
async function request(project,path,input) {
  const response=await fetch(`${project.sessionUrl}/api/${path}`,input===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)});
  return {ok:response.ok,status:response.status,body:await response.json()};
}
async function pixel(path) {
  const image=PNG.sync.read(await readFile(path));
  return [...image.data.subarray((Math.floor(image.height/2)*image.width+Math.floor(image.width/2))*4,(Math.floor(image.height/2)*image.width+Math.floor(image.width/2))*4+4)];
}
async function barrier(t) {
  let released=false,arrive,release;
  const arrived=new Promise(resolve=>{arrive=resolve;}), pending=new Set();
  const server=createServer((_req,res)=>{res.setHeader('Access-Control-Allow-Origin','*');if(released){res.end('ok');return;}pending.add(res);arrive();});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  release=()=>{released=true;for(const response of pending)response.end('ok');pending.clear();};
  t.after(()=>{release();server.closeAllConnections();server.close();});
  return {arrived,release,url:`http://127.0.0.1:${server.address().port}/hold`};
}

for(const kind of ['standard','pro'])test(`${kind} checkpoint prepares a changed source and restores its actual frame`,{timeout:150000},async t=>{
  const f=await nativeFixture(t,`checkpoint-prepare-${kind}`),hold=await barrier(t);
  const make=kind==='standard'?standardSource:proSource;
  const project=kind==='standard'?await standard(f,make('red')):await f.project('project',make('red'));
  const path=join(project.directory,kind==='standard'?'src/scene.js':'src/project.tsx');
  const blue=make('blue',`await fetch('${hold.url}');`);
  await writeFile(path,blue);
  const running=f.run('checkpoint','create','Prepared blue','--project',project.directory);
  running.catch(()=>{});
  await Promise.race([hold.arrived,running.then(()=>{throw Error('Checkpoint completed before the changed source was prepared');})]);
  const discovery=await f.run('capabilities','--project',project.directory);
  const action=discovery.actions.find(item=>item.id==='checkpoint.create');
  assert.equal(action.available,true);assert.match(action.warning,/waits for current source/);
  const direct=await request(project,'describe?action=checkpoint.create');
  assert.equal(direct.body.available,false,'direct clients retain their explicit-version precondition');
  // The preparation's browser is held at a real network barrier, so neither a
  // stale successful checkpoint nor an early failure is an acceptable result.
  const result=await Promise.race([running.then(()=> 'completed',()=> 'failed'),new Promise(resolve=>setTimeout(()=>resolve('waiting'),500))]);
  assert.equal(result,'waiting','create must wait for the current source, rather than failing or saving the old build');
  hold.release();
  const created=await running;assert(created.checkpoint.id);
  assert.equal((await f.run('checkpoint','list','--project',project.directory)).entries.length,1);
  await writeFile(path,make('red'));
  const red=join(f.root,'red.png');await f.run('preview','--time','0','--output',red,'--project',project.directory);
  assert.deepEqual(await pixel(red),[255,0,0,255]);
  await f.run('checkpoint','restore',created.checkpoint.id,'--project',project.directory);
  assert.equal(await readFile(path,'utf8'),blue);
  const restored=join(f.root,'restored.png');await f.run('preview','--time','0','--output',restored,'--project',project.directory);
  assert.deepEqual(await pixel(restored),[0,0,255,255]);
});

test('invalid checkpoint label fails before opening or preparing the project',{timeout:30000},async t=>{
  const f=await nativeFixture(t,'checkpoint-invalid-label'),directory=join(f.root,'project');
  await f.run('new',directory);
  await writeFile(join(directory,'src/scene.js'),'export default ( => invalid syntax');
  await assert.rejects(f.run('checkpoint','create','  ','--project',directory),/Checkpoint needs a label/);
  await assert.rejects(access(join(directory,'.mh/session.json')),{code:'ENOENT'});
  await assert.rejects(access(f.env.MH_DAEMON_DIR),{code:'ENOENT'});
});

test('checkpoint preparation preserves errors and explicit version conflicts',{timeout:120000},async t=>{
  const f=await nativeFixture(t,'checkpoint-conflicts'),project=await standard(f,standardSource('red'));
  const args=['--project',project.directory],path=join(project.directory,'src/scene.js');
  const before=(await request(project,'state')).body;
  await writeFile(path,'export default ( => invalid syntax');
  await assert.rejects(f.run('checkpoint','create','  ',...args),/Checkpoint needs a label/);
  await assert.rejects(f.run('checkpoint','create','broken',...args),/(?:Expected|Unexpected|syntax|Transform failed|Build failed)/i);
  assert.deepEqual((await f.run('checkpoint','list',...args)).entries,[]);
  await writeFile(path,standardSource('blue'));
  const prepared=await request(project,'exports/prepare',{});assert(prepared.ok,JSON.stringify(prepared.body));
  const staleBuild=await request(project,'checkpoints/create',{label:'stale build',expectedBuildId:before.buildId,expectedRevision:prepared.body.document.revision});
  assert.equal(staleBuild.ok,false);assert.match(staleBuild.body.error,/Work changed before Checkpoint/);
  await f.run('project','rename','Changed',...args);
  const staleRevision=await request(project,'checkpoints/create',{label:'stale data',expectedBuildId:prepared.body.buildId,expectedRevision:prepared.body.document.revision});
  assert.equal(staleRevision.ok,false);assert.match(staleRevision.body.error,/Work changed before Checkpoint/);
  const current=await request(project,'exports/prepare',{});assert(current.ok);
  await writeFile(join(project.directory,'after-prepare.txt'),'external source change');
  const raced=await request(project,'checkpoints/create',{label:'source changed',expectedBuildId:current.body.buildId,expectedRevision:current.body.document.revision});
  assert.equal(raced.ok,false);assert.match(raced.body.error,/changed|not runnable/i);
  assert.deepEqual((await f.run('checkpoint','list',...args)).entries,[]);
});

test('checkpoint preparation keeps an already admitted export on its original snapshot',{timeout:150000},async t=>{
  const f=await nativeFixture(t,'checkpoint-with-export'),hold=await barrier(t);
  const gate=`if(Math.abs(time-.25)<1e-9)await fetch('${hold.url}');`;
  const red=`export default ({root})=>({async prepareFrame(time){${gate}root.style.background='red';},dispose(){root.replaceChildren();}});`;
  const project=await standard(f,red),args=['--project',project.directory];
  const prepared=await request(project,'exports/prepare',{});assert(prepared.ok);
  const started=await request(project,'exports/start',{owner:'checkpoint-snapshot-test',expectedBuildId:prepared.body.buildId,expectedRevision:prepared.body.document.revision,request:{format:'png',start:.25}});
  assert(started.ok,JSON.stringify(started.body));await hold.arrived;
  const running=(await request(project,`exports/${started.body.id}/state`)).body;
  assert.equal(running.locked,true);
  await writeFile(join(project.directory,'src/scene.js'),standardSource('blue'));
  const created=await f.run('checkpoint','create','Blue during export',...args);assert(created.checkpoint.id);
  assert.notEqual((await request(project,`exports/${started.body.id}/state`)).body.cancelRequested,true);
  hold.release();
  const finished=await f.until(async()=>{const job=(await request(project,`exports/${started.body.id}/state`)).body;return !job.locked&&job;},'original export completes',60000);
  assert.equal(finished.phase,'completed');
  const artifact=await fetch(`${project.sessionUrl}/api/exports/${started.body.id}/artifact`);assert(artifact.ok);
  const exported=join(f.root,'old.png');await writeFile(exported,Buffer.from(await artifact.arrayBuffer()));
  assert.deepEqual(await pixel(exported),[255,0,0,255]);
  const current=join(f.root,'new.png');await f.run('preview','--time','0','--output',current,...args);
  assert.deepEqual(await pixel(current),[0,0,255,255]);
});
