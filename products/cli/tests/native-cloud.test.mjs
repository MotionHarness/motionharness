import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {appendFile,readFile,access} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {nativeFixture} from './native-harness.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const projectId='R9ipT3mn',buildIds=['qXD96Wq4','qXD96Wq5','qXD96Wq6','qXD96Wq7'];
const now = () => Math.floor(Date.now()/1000);

/// The `/v1/hub/projects` contract as implemented by mh-backend, kept in memory.
async function cloudFixture(t,f) {
  const state={project:null,builds:[],comments:[],uploads:[],completions:[],keys:[],share:null};
  const view=()=>({...state.project,share:state.share?{active:true,createdAt:now()}:{active:false,createdAt:null},
    currentBuild:[...state.builds].reverse().find(build=>build.state==='succeeded')??null,latestBuild:state.builds.at(-1)??null,
    openComments:state.comments.filter(comment=>comment.state==='open').length,closedComments:state.comments.filter(comment=>comment.state==='closed').length});
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost'),path=url.pathname;
    const body=Buffer.concat(await Array.fromAsync(req));
    const reply=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
    const session=()=>({user:{id:'author',providerKey:'test:author',displayName:'Author'},credential:{id:'credential',deviceName:'Test CLI',createdAt:now(),expiresAt:now()+3600,scope:'hub'}});
    if(path==='/auth/device/code')return reply({device_code:'d'.repeat(43),user_code:'ABCD-EFGH',verification_uri:origin+'/device',expires_in:600,interval:1});
    if(path==='/auth/device/token')return reply({access_token:'mh_cli_'+'x'.repeat(43),token_type:'Bearer',expires_in:3600,scope:'hub',...session()});
    if(path==='/auth/cli/session')return reply(session());
    if(path==='/upload'){state.uploads.push(body);return reply({});}
    if(path==='/v1/hub/projects'&&req.method==='POST'){
      state.keys.push(req.headers['idempotency-key']);
      state.project??={id:projectId,...JSON.parse(body),ownerUserId:'author',ownerName:'Author',commentsEnabled:true,createdAt:now(),updatedAt:now()};
      return reply(view(),201);
    }
    if(path===`/v1/hub/projects/${projectId}`){
      if(req.method==='PATCH')Object.assign(state.project,JSON.parse(body));
      return reply(view());
    }
    if(path===`/v1/hub/projects/${projectId}/builds`){
      state.keys.push(req.headers['idempotency-key']);
      const input=JSON.parse(body);
      const build={id:buildIds[state.builds.length],projectId,number:state.builds.length+1,state:'uploading',projectType:state.project.projectType,sourceSha256:input.sourceSha256,uploadSha256:input.uploadSha256,closedComments:0,createdAt:now(),finishedAt:null,job:null};
      state.builds.push(build);
      return reply({build,upload:{method:'PUT',url:origin+'/upload',expiresAt:now()+900,maxBytes:input.uploadBytes,headers:{}}},201);
    }
    const build=/^\/v1\/hub\/projects\/builds\/([^/]+)(\/complete)?$/.exec(path);
    if(build){
      const item=state.builds.find(value=>value.id===build[1]);
      if(build[2]){
        state.completions.push(JSON.parse(body));
        assert.equal(sha(state.uploads.at(-1)),item.uploadSha256);
        item.state='processing';item.job={id:'job',state:'queued',phase:'queued',attempt:1,errorCode:null,retryable:false};
        return reply(item,202);
      }
      if(item.state==='processing'){
        item.state='succeeded';item.finishedAt=now();item.job={...item.job,state:'succeeded',phase:'validate'};
        for(const comment of state.comments.filter(value=>value.state==='open')){comment.state='closed';comment.closedByBuildNumber=item.number;item.closedComments++;}
      }
      return reply({...item,diagnostics:[]});
    }
    if(path===`/v1/hub/projects/${projectId}/comments`){
      const items=state.comments.filter(comment=>comment.state===(url.searchParams.get('state')??'open'));
      return reply({items,commentsEnabled:state.project.commentsEnabled,markerSequence:state.comments.length});
    }
    if(path===`/v1/hub/projects/${projectId}/share`){
      const {action}=JSON.parse(body);
      if(action==='create'&&state.share)return reply({error:'share_exists',hint:'The link is shown only once. Reset it to get a new link.'},409);
      state.share=action==='revoke'?null:'token-'+(state.builds.length+Math.random());
      return reply({share:{active:!!state.share,createdAt:state.share?now():null},token:state.share,url:state.share&&origin+'/s/'+state.share+'/'});
    }
    return reply({error:'not_found',hint:'Not found'},404);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://localhost:'+server.address().port;
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  Object.assign(f.env,{MH_AUTH_DIR:join(f.root,'auth'),MH_API_BASE_URL:origin,MH_HUB_SITE_URL:origin});
  await f.run('auth','login','--no-wait');
  await f.run('auth','wait');
  const comment=(id,marker,name='Client')=>{
    const number=state.comments.length+1;
    const item={id,number,marker:{id,timeSpace:'project',number,...marker},author:{name,avatar:null},state:'open',buildNumber:state.builds.length,closedByBuildNumber:null,agentComment:null,editable:false,deletable:true,createdAt:now(),updatedAt:now(),closedAt:null};
    state.comments.push(item);
    return item;
  };
  return {state,origin,comment};
}

test('cloud push, pull and share keep comments and local markers in step',{timeout:240000},async t=>{
  const f=await nativeFixture(t,'cloud');
  const cloud=await cloudFixture(t,f);
  const directory=join(f.root,'review');
  await f.run('new',directory);
  const run=(...args)=>f.run(...args,'--project',directory);
  // The first session writes document.json; start it before the first push, as Studio would.
  await run('marker','list');

  assert.equal((await run('cloud','status')).status,'not_linked');
  await assert.rejects(run('cloud','pull'),/mh cloud push first/);
  const first=await run('cloud','push');
  assert.equal(first.status,'succeeded');
  assert.equal(first.buildNumber,1);
  assert.equal(first.project.url,`${cloud.origin}/projects/${projectId}/`);
  assert.equal(cloud.state.project.title,'review');
  assert.equal(cloud.state.project.projectType,'standard');
  const link=JSON.parse(await readFile(join(directory,'.mh/cloud.json'),'utf8'));
  assert.deepEqual(link,{server:cloud.origin,projectId,lastBuildNumber:1,lastSourceSha256:cloud.state.builds[0].sourceSha256});
  const unchanged=await run('cloud','push');
  assert.equal(unchanged.status,'unchanged');
  assert.equal(cloud.state.builds.length,1);

  cloud.comment('6f1c2a4e-0d7b-4c11-9a9e-1b2c3d4e5f60',{start:.5,anchor:{x:40,y:30,width:100,height:60},notes:'Make the title bigger',color:'#FF0000'});
  cloud.comment('7a2d3b5f-1e8c-4d22-8b0f-2c3d4e5f6071',{start:1,end:2,notes:'Too slow here'},'Colleague');
  const pulled=await run('cloud','pull');
  assert.deepEqual([pulled.added,pulled.updated,pulled.removed,pulled.unchanged],[2,0,0,0]);
  assert.equal(pulled.screenshots.captured,2,JSON.stringify(pulled.screenshots));
  assert.match(pulled.next,/mh cloud push/);
  const commentText = result => result.markers.map(({label, notes}) => [label, notes]);
  assert.deepEqual(commentText(pulled), [['Client', 'Make the title bigger'], ['Colleague', 'Too slow here']]);
  const listed=(await run('marker','list')).markers;
  assert.equal(listed.length,2);
  const title=listed.find(marker=>marker.cloud.commentId.startsWith('6f1c'));
  assert.equal(title.id,'6f1c2a4e-0d7b-4c11-9a9e-1b2c3d4e5f60');
  assert.deepEqual([title.label,title.notes,title.origin,title.onResolve,title.color],['Client','Make the title bigger','user','keep','#ff0000']);
  assert.deepEqual(title.anchor,{x:40,y:30,width:100,height:60});
  assert.deepEqual(title.cloud,{commentId:'6f1c2a4e-0d7b-4c11-9a9e-1b2c3d4e5f60',buildNumber:1});
  assert.equal(title.screenshot.kind,'image');
  await access(join(directory,'.mh/objects',title.screenshot.$asset));
  assert.equal(listed.find(marker=>marker!==title).end,2);

  const again=await run('cloud','pull');
  assert.deepEqual([again.added,again.updated,again.removed,again.unchanged],[0,0,0,2]);
  assert.deepEqual(commentText(again), commentText(pulled));
  cloud.state.comments[0].marker.notes='Make the title much bigger';
  cloud.state.comments[1].state='deleted';
  const changed=await run('cloud','pull');
  assert.deepEqual([changed.added,changed.updated,changed.removed,changed.unchanged],[0,1,1,0]);
  assert.deepEqual(commentText(changed), [['Client', 'Make the title much bigger']]);
  const [updated]=(await run('marker','list')).markers;
  assert.equal(updated.notes,'Make the title much bigger');
  assert.ok(updated.requestVersion>title.requestVersion,'an edited comment is a new request');
  assert.equal(updated.screenshot.$asset,title.screenshot.$asset,'an unmoved comment keeps its frame');

  await run('marker','complete','--json',JSON.stringify({completions:[{id:updated.id,requestVersion:updated.requestVersion,summary:'Doubled the title size'}]}));
  assert.equal((await run('cloud','push')).status,'unchanged','markers are not part of the uploaded source');
  await appendFile(join(directory,'src/scene.js'),'\n// revised\n');
  assert.equal((await run('cloud','status')).local.changed,true);
  const pushed=await run('cloud','push');
  assert.equal(pushed.status,'succeeded');
  assert.equal(pushed.closedComments,1);
  assert.deepEqual(cloud.state.completions.at(-1),{notes:{[updated.cloud.commentId]:'Doubled the title size'}});
  assert.deepEqual(pushed.localMarkers,{removed:1});
  assert.equal((await run('marker','list')).markers.length,0);
  assert.equal(new Set(cloud.state.keys).size,cloud.state.keys.length);

  const shared=await run('cloud','share');
  assert.equal(shared.status,'created');
  assert.match(shared.url,/\/s\/token-/);
  const exists=await run('cloud','share');
  assert.equal(exists.status,'exists');
  assert.match(exists.next,/--reset/);
  const reset=await run('cloud','share','--reset');
  assert.notEqual(reset.url,shared.url);
  assert.equal((await run('cloud','share','--comments','off')).commentsEnabled,false);
  await assert.rejects(run('cloud','share','--reset','--revoke'),/cannot be used with/);
  const status=await run('cloud','status');
  assert.deepEqual([status.status,status.local.changed,status.currentBuild.number,status.openComments,status.share.active],['linked',false,2,0,true]);
  await assert.rejects(run('cloud','push','--server','https://elsewhere.example'),/linked to the cloud/);
});

test('Pro comments keep layer targets that exist locally',{timeout:240000},async t=>{
  const f=await nativeFixture(t,'cloud-pro');
  const cloud=await cloudFixture(t,f);
  const project=await f.project('pro');
  const run=(...args)=>f.run(...args,'--project',project.directory);
  const instanceId=(await run('inspect','--view','full')).document.rootInstanceId;
  assert.equal((await run('cloud','push')).status,'succeeded');
  assert.equal(cloud.state.project.projectType,'pro');
  cloud.comment('layer-comment',{start:.25,anchor:{x:10,y:10},target:{kind:'instance',instanceId},notes:'Warmer colour'});
  cloud.comment('deleted-layer',{start:.25,target:{kind:'instance',instanceId:'gone'},notes:'Remove this'});
  const pulled=await run('cloud','pull');
  assert.equal(pulled.added,2);
  assert.equal(pulled.screenshots.captured,2,JSON.stringify(pulled.screenshots));
  const markers=(await run('marker','list')).markers;
  const layer=markers.find(marker=>marker.id==='layer-comment'),gone=markers.find(marker=>marker.id==='deleted-layer');
  assert.deepEqual(layer.target,{kind:'instance',instanceId});
  assert.equal(layer.context.componentId!==undefined,true);
  assert.equal(gone.target,undefined);
  assert.equal(gone.notes,'Remove this');
});
