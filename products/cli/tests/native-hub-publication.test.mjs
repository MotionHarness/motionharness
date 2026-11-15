import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {readFile,writeFile,access} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {PNG} from 'pngjs';
import jpeg from 'jpeg-js';
import {unzipSync} from 'fflate';
import {nativeFixture,execute} from './native-harness.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const submissionId='existing-receipt';
const templateId='template-one',versionId='pinned-one';
const epoch='receipt-epoch';
const token = generation => 'mh_cli_'+generation.toString().padStart(43,'x');
const now = () => Math.floor(Date.now()/1000);
const request = async (home, action, value) => {
  const result=await fetch(new URL('api/'+action,home),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)});
  const data=await result.json();
  return {ok:result.ok,data};
};

async function hubFixture(t,f) {
  const state={generation:0,owner:'author-a',receipts:new Map(),calls:[],loseCreate:false,loseComplete:false,rejectMetadata:false,uploaded:null,content:null,dropCounts:0,downloads:0,limit:300*1024*1024};
  const server=createServer(async(req,res)=>{
    const path=new URL(req.url,'http://localhost').pathname;
    const body=Buffer.concat(await Array.fromAsync(req));
    const reply=(value,status=200)=>{
      res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));
    };
    const session=()=>({user:{id:state.owner,providerKey:'test:creator',displayName:'Creator'},credential:{id:epoch+state.generation,deviceName:'Test CLI',createdAt:now(),expiresAt:now()+3600,scope:'hub'}});
    if(path==='/v1/hub/capabilities') return state.limit===null ? reply({error:'network_error'},503) : reply({maxUploadBytes:state.limit});
    if(path==='/auth/device/code'){
      state.generation++;
      return reply({device_code:'d'.repeat(43),user_code:'ABCD-EFGH',verification_uri:origin+'/device',expires_in:600,interval:1});
    }
    if(path==='/auth/device/token') return reply({access_token:token(state.generation),token_type:'Bearer',expires_in:3600,scope:'hub',...session()});
    if(path==='/auth/cli/session') return reply(session());
    if(path==='/auth/cli/logout') return reply({status:'signed_out'});
    if(path==='/object') {res.writeHead(200);res.end(state.content);return;}
    if(path==='/upload'){state.uploaded=body;return reply({uploaded:true});}
    if(path==='/v1/hub/templates/'+templateId+'/versions/'+versionId+'/download'){
      state.downloads++;
      return reply({url:origin+'/object',sourceBytes:state.content.length,sourceSha256:sha(state.content),expiresAt:now()+600});
    }
    if(path==='/v1/hub/templates/'+templateId+'/favorite') return reply({saved:true});
    if(path==='/v1/hub/submissions'){
      const key=req.headers['idempotency-key'];
      const input=JSON.parse(body);
      state.calls.push({key,owner:state.owner,input});
      if(state.rejectMetadata){state.rejectMetadata=false;return reply({error:'invalid_metadata',hint:'Check license metadata'},400);}
      const identity=state.owner+':'+key;
      if(!state.receipts.has(identity)){
        const id=submissionId+'-'+(state.receipts.size+1);
        state.receipts.set(identity,{id,state:'uploading',title:input.title,job:{phase:'queued'}});
      }
      if(state.loseCreate){state.loseCreate=false;state.dropCounts++;req.socket.destroy();return;}
      return reply(state.receipts.get(identity));
    }
    const match=/^\/v1\/hub\/submissions\/([^/]+)(?:\/(upload|complete|retry|cancel))?$/.exec(path);
    if(match){
      const item=[...state.receipts.values()].find(value=>value.id===match[1]);
      if(!item)return reply({error:'not_found'},404);
      if(match[2]==='upload')return reply({url:origin+'/upload',method:'PUT',headers:{},expiresAt:now()+300,maxBytes:200*1024*1024});
      if(match[2]==='complete'){
        item.state='pending_review';
        if(state.loseComplete){state.loseComplete=false;state.dropCounts++;req.socket.destroy();return;}
      }
      if(match[2]==='cancel')item.state='cancelled';
      return reply(item);
    }
    return reply({error:'not_found'},404);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://localhost:'+server.address().port;
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  Object.assign(f.env,{MH_AUTH_DIR:join(f.root,'auth'),MH_API_BASE_URL:origin,MH_HUB_SITE_URL:origin});
  const login=async()=>{
    await f.run('auth','login','--no-wait');
    return await f.run('auth','wait');
  };
  return {state,origin,login};
}

test('fixed link import and interrupted CLI submission share the original account and request', {timeout:120000},async t=>{
  const f=await nativeFixture(t,'hub-fixed');
  const hub=await hubFixture(t,f);
  const auth=await hub.login();
  const source=join(f.root,'source'),pkg=join(f.root,'source.vmg');
  await f.run('new',source);
  await f.run('pack',pkg,'--project',source);
  hub.state.content=await readFile(pkg);
  const link=hub.origin+'/templates/t/'+templateId+'/?version='+versionId;
  const destination=join(f.root,'new project');
  const result=await f.run('hub','import',link,'--directory',destination);
  assert.equal(result.directory,destination);
  assert.equal(result.template.versionId,versionId);
  assert.match(result.studioUrl,/\/projects\//);
  assert.deepEqual(await readFile(join(destination,'src/scene.js')),await readFile(join(source,'src/scene.js')));
  await assert.rejects(f.run('hub','import',link,'--directory',destination),/must not be overwritten|will not be overwritten/);
  await assert.rejects(f.run('hub','import',link.split('?')[0],'--directory',join(f.root,'unpinned')),/fixed version/);

  const home=(await f.run('studio','home','--no-browser')).url;
  await f.run('auth','logout');
  const fresh=await hub.login();
  assert.equal(auth.user.id,fresh.user.id);
  assert.notEqual(auth.credential.id,fresh.credential.id);
  const stale=await request(home,'hub/import',{link,directory:join(f.root,'stale'),accountId:auth.user.id,credentialId:auth.credential.id});
  assert.equal(stale.ok,false);
  assert.match(JSON.stringify(stale.data),/authorization changed/);
  assert.equal(hub.state.downloads,1);
  await assert.rejects(access(join(f.root,'stale')),{code:'ENOENT'});

  const args=['hub','submit',pkg,'--title','Fixture','--license','MIT','--no-wait'];
  hub.state.loseCreate=true;hub.state.loseComplete=true;
  await assert.rejects(f.run(...args),/network_error/);
  await assert.rejects(f.run(...args),/network_error/);
  const submitted=await f.run(...args);
  assert.equal(submitted.submission.state,'pending_review');
  assert.equal(hub.state.dropCounts,2);
  assert.equal(hub.state.receipts.size,1);
  assert.equal(new Set(hub.state.calls.map(call=>call.key)).size,1);
  await f.run('hub','cancel',submitted.submission.id);
  assert.equal((await f.run(...args)).submission.state,'cancelled');
  const again=await f.run(...args,'--new-attempt');
  assert.notEqual(again.submission.id,submitted.submission.id);
  await f.run('auth','logout');hub.state.owner='author-b';await hub.login();
  await assert.rejects(f.run(...args),/bound to a different account/);
  await f.run(...args,'--new-attempt');
  assert.equal(hub.state.receipts.size,3);
});

const draft = (f,action,input={}) => f.run('hub','draft',action,'--json',JSON.stringify(input));
const ref = item => ({id:item.id,revision:item.revision});
const photo = (w,h) => {
  const png=new PNG({width:w,height:h});
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const i=(y*w+x)*4;png.data[i]=x%251;png.data[i+1]=y%253;png.data[i+2]=121;png.data[i+3]=128;
  }
  return PNG.sync.write(png,{deflateLevel:0});
};

// A real JPEG with TIFF orientation=6 (the displayed image is rotated 90°).
const orientedPhoto = () => {
  const decoded=PNG.sync.read(photo(170,88));
  const encoded=Buffer.from(jpeg.encode(decoded,95).data);
  const metadata=Buffer.from('45786966000049492a0008000000010012010300010000000600000000000000','hex');
  const header=Buffer.alloc(4);header.writeUInt16BE(0xffe1);header.writeUInt16BE(metadata.length+2,2);
  return Buffer.concat([encoded.subarray(0,2),header,metadata,encoded.subarray(2)]);
};

test('publication snapshot restores media and survives policy rejection, reopening and ambiguous receipt', {timeout:180000},async t=>{
  const f=await nativeFixture(t,'hub-publish');
  const hub=await hubFixture(t,f);
  await hub.login();
  const source=join(f.root,'source');
  await f.run('new',source);
  const original=photo(450,380);
  await writeFile(join(source,'photo.png'),original);
  const oriented=orientedPhoto();
  await writeFile(join(source,'oriented.jpg'),oriented);
  const ff=f.env.MH_FFMPEG??'ffmpeg';
  await execute(ff,['-v','error','-f','lavfi','-i','sine=sample_rate=48000:duration=1','-c:a','pcm_s24le',join(source,'tone.wav')],f.env,f.root);
  const config=JSON.parse(await readFile(join(source,'mh.json'),'utf8'));
  await writeFile(join(source,'mh.json'),JSON.stringify({...config,width:96,height:64,duration:1,fps:10,audio:[{src:'tone.wav',volume:1}]}));
  await writeFile(join(source,'src/scene.js'),"import photo from '../photo.png'; export default ({root})=>{const img=document.createElement('img');img.src=photo;img.style.cssText='width:100%;height:100%;object-fit:contain';root.append(img);return {async prepareFrame(){await img.decode()},dispose(){img.remove()}}}");
  const item=await draft(f,'create',{source});
  const byPath=(item,path)=>item.inspection.items.find(x=>x.path===path);
  assert.equal(item.inspection.limitConfirmed,true);
  assert.equal(item.inspection.limitBytes,300*1024*1024);
  assert.ok(byPath(item,'photo.png').optimizable);
  assert.ok(byPath(item,'tone.wav').optimizable);
  await draft(f,'process',{...ref(item),items:[{path:'photo.png',action:'optimize',maxEdge:256},{path:'tone.wav',action:'optimize'},{path:'oriented.jpg',action:'optimize',maxEdge:128}]});
  const ready=()=>f.until(async()=>{
    const value=await draft(f,'get',{id:item.id});
    return value.task?.status==='running'?null:value;
  },'media preparation completed',60_000);
  const optimized=await ready();
  assert.equal(optimized.task.status,'completed',JSON.stringify(optimized.task));
  assert.ok(optimized.inspection.packageBytes<item.inspection.packageBytes);
  assert.match(optimized.task.results.find(entry=>entry.path==='oriented.jpg').reason,/EXIF/);
  assert.deepEqual(await readFile(join(optimized.directory,'oriented.jpg')),oriented);
  assert.equal(byPath(optimized,'photo.png').modified,true);
  assert.ok(Math.abs(PNG.sync.read(await readFile(join(optimized.directory,'photo.png'))).data[3]-128)<=1);
  assert.deepEqual(await readFile(join(source,'photo.png')),original);
  await draft(f,'restore',{...ref(optimized),path:'photo.png'});
  const restored=await ready();
  assert.equal(restored.task.status,'completed',JSON.stringify(restored.task));
  assert.equal(byPath(restored,'photo.png').modified,false);
  assert.deepEqual(await readFile(join(restored.directory,'photo.png')),original);
  await assert.rejects(draft(f,'metadata',{...ref(optimized),metadata:{title:'old'}}),/changed/);

  const metadata=await draft(f,'metadata',{...ref(restored),metadata:{title:'Verified',license:'invalid example'}});
  const verified=await draft(f,'preview',ref(metadata));
  assert.equal(verified.verification.packageBytes,verified.inspection.packageBytes);
  assert.match(verified.studioUrl,/\/s\//);
  assert.equal((await fetch(verified.evidenceUrl)).headers.get('content-type'),'image/png');
  hub.state.limit=1;
  await assert.rejects(draft(f,'freeze',ref(verified)),/upload size limit/);
  hub.state.limit=null;
  const frozen=await draft(f,'freeze',ref(verified));
  assert.equal(frozen.inspection.limitConfirmed,false);
  assert.equal(frozen.frozen.sha256,verified.verification.sha256);
  hub.state.rejectMetadata=true;
  await assert.rejects(draft(f,'submit',ref(frozen)),/invalid_metadata|Check license metadata/);
  const corrected=await draft(f,'metadata',{...ref(frozen),metadata:{license:'MIT'}});
  const frozenAgain=await draft(f,'freeze',ref(corrected));
  hub.state.loseComplete=true;
  await assert.rejects(draft(f,'submit',ref(frozenAgain)),/network_error/);
  const received=await draft(f,'submit',ref(frozenAgain));
  assert.equal(received.submission.state,'pending_review');
  assert.equal(hub.state.receipts.size,1);
  assert.equal(hub.state.calls.at(-2).key,hub.state.calls.at(-1).key);
  assert.equal(sha(hub.state.uploaded),received.frozen.sha256);
  const contents=unzipSync(hub.state.uploaded);
  assert.deepEqual(Buffer.from(contents['work/photo.png']),original);
  assert.ok(contents['work/tone.wav'].length<(await readFile(join(source,'tone.wav'))).length);
  const reopened=join(f.root,'reopened'),snapshot=join(f.root,'submitted.vmg');
  await writeFile(snapshot,hub.state.uploaded);
  await f.run('unpack',snapshot,reopened);
  const video=join(f.root,'reopened.wav');
  await f.run('render',video,'--project',reopened);
  const rendered=await readFile(video);
  assert.equal(rendered.subarray(0,4).toString(),'RIFF');
  assert.ok(rendered.subarray(44).some(value=>value!==0),'exported audio has a non-silent mix');
});

test('supported MP4 compression keeps browser frame seeking and export on the reopened package', {
  skip:process.platform!=='darwin',timeout:120000,
},async t=>{
  const f=await nativeFixture(t,'hub-video');
  const hub=await hubFixture(t,f);
  const source=join(f.root,'video-project');
  await f.run('new',source);
  const ff=f.env.MH_FFMPEG??'ffmpeg';
  const clip=join(source,'clip.mp4');
  await execute(ff,['-v','error','-f','lavfi','-i','testsrc2=s=1280x720:d=1:r=30,noise=alls=25:allf=t',
    '-pix_fmt','yuv420p','-c:v','h264_videotoolbox','-b:v','22M',clip],f.env,f.root);
  const config=JSON.parse(await readFile(join(source,'mh.json'),'utf8'));
  await writeFile(join(source,'mh.json'),JSON.stringify({...config,width:160,height:90,duration:1,fps:10}));
  await writeFile(join(source,'src/scene.js'),`
import clip from '../clip.mp4';
export default ({root})=>{
  const video=document.createElement('video');video.src=clip;video.muted=true;
  video.style.cssText='width:100%;height:100%';root.append(video);
  const ready=new Promise((resolve,reject)=>{video.addEventListener('loadeddata',resolve,{once:true});video.addEventListener('error',reject,{once:true})});
  return {async prepareFrame(time){await ready;if(Math.abs(video.currentTime-time)>.001) await new Promise(resolve=>{
    video.addEventListener('seeked',resolve,{once:true});video.currentTime=Math.min(.999,time);
  })},dispose(){video.remove()}};
}`);
  const initial=await draft(f,'create',{source});
  const request=await draft(f,'process',{...ref(initial),items:[{path:'clip.mp4',action:'optimize'}]});
  assert.equal(request.task.status,'running');
  const ready=await f.until(async()=>{
    const value=await draft(f,'get',{id:initial.id});return value.task?.status==='running'?null:value;
  },'native H.264 compression',60_000);
  assert.equal(ready.task.status,'completed',JSON.stringify(ready.task));
  assert.equal(ready.task.results[0].status,'changed',JSON.stringify(ready.task));
  assert.ok(ready.task.results[0].beforeBytes > ready.task.results[0].afterBytes);
  const verified=await draft(f,'preview',ref(ready));
  assert.equal(verified.verification.packageBytes,ready.inspection.packageBytes);
  const frames=PNG.sync.read(Buffer.from(await (await fetch(verified.evidenceUrl)).arrayBuffer()));
  assert.ok(frames.data.some((value,index)=>index%4!==3&&value<40),'reopened frames were actually rendered');
  const out=join(f.root,'video-export.mp4');
  await f.run('render',out,'--project',ready.directory);
  const result=await execute(f.env.MH_FFPROBE??'ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=nb_frames,duration','-of','json',out],f.env,f.root);
  const [stream]=JSON.parse(result).streams;
  assert.equal(Number(stream.nb_frames),10);
  assert.equal(Number(stream.duration),1);
});

test('managed media replacement updates JSON references, excludes old bytes and preserves opaque source references', {
  timeout:120000,
},async t=>{
  const f=await nativeFixture(t,'hub-managed-refs');
  await hubFixture(t,f);
  const {directory:source}=await f.project('project');
  const original=join(f.root,'original.png'),replacement=join(f.root,'replacement.png');
  await writeFile(original,photo(120,100));await writeFile(replacement,photo(90,70));
  const {reference:asset}=await f.run('asset','import',original,'--project',source);
  const {reference:opaque}=await f.run('asset','import',replacement,'--project',source);
  await writeFile(join(source,'asset-defaults.json'),JSON.stringify({primary:asset,aliases:[asset]}));
  const opaqueFile=join(source,'src','asset-logic.js');
  await writeFile(opaqueFile,`export const originalHash='${opaque.$asset}'`);
  const marker=await f.run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{
    id:'author-practice',start:0.4,label:'Private author note',timeSpace:'project',onResolve:'delete',
  }]}),'--project',source);
  assert.ok(marker);
  const item=await draft(f,'create',{source});
  assert.equal(item.removedAuthorMarkers,1);
  const key='originals/'+asset.$asset,opaquePath='originals/'+opaque.$asset;
  assert.match(item.inspection.items.find(item=>item.path===opaquePath).issue,/asset-logic\.js/);
  assert.equal(item.inspection.items.find(item=>item.path===key).name,'original.png');
  const alternate=join(f.root,'third-image.png');
  await writeFile(alternate,photo(80,60));
  await draft(f,'process',{...ref(item),items:[{path:key,action:'replace',source:alternate}]});
  const result=await f.until(async()=>{
    const value=await draft(f,'get',{id:item.id});return value.task?.status==='running'?null:value;
  },'managed replacement');
  assert.equal(result.task.status,'completed',JSON.stringify(result.task));
  assert.equal(result.inspection.items.some(item=>item.path===key),false);
  const json=JSON.parse(await readFile(join(result.directory,'asset-defaults.json'),'utf8'));
  assert.notEqual(json.primary.$asset,asset.$asset);
  assert.equal(json.aliases[0].$asset,json.primary.$asset);
  assert.equal((await access(join(result.directory,'.mh','objects',asset.$asset)).then(()=>true,()=>false)),false);
  assert.match(await readFile(opaqueFile,'utf8'),new RegExp(opaque.$asset));
  const originalDoc=JSON.parse(await readFile(join(source,'document.json'),'utf8'));
  const draftDoc=JSON.parse(await readFile(join(result.directory,'document.json'),'utf8'));
  assert.equal(originalDoc.timeMarkers['author-practice'].label,'Private author note');
  assert.deepEqual(draftDoc.timeMarkers,{});
});

test('cancelling a running media preparation prevents late results replacing the newer draft', {
  timeout:60000,skip:process.platform==='win32',
},async t=>{
  const f=await nativeFixture(t,'hub-cancel-processing');
  await hubFixture(t,f);
  const shim=join(f.root,'slow-ffmpeg'),entered=join(f.root,'ffmpeg-entered');
  await writeFile(shim,'#!/bin/sh\nprintf started > "$MH_TEST_OPTIMIZE_ENTERED"\nsleep 30\n',{mode:0o755});
  Object.assign(f.env,{MH_FFMPEG:shim,MH_TEST_OPTIMIZE_ENTERED:entered});
  const source=join(f.root,'cancellable-source');
  await f.run('new',source);
  const image=photo(300,220);
  await writeFile(join(source,'scene.png'),image);
  const first=await draft(f,'create',{source});
  const running=await draft(f,'process',{...ref(first),items:[{path:'scene.png',action:'optimize'}]});
  await f.until(()=>access(entered).then(()=>true,()=>false),'encoder entered');
  const canceled=await draft(f,'cancel',{id:first.id,taskId:running.task.id});
  assert.equal(canceled.task.status,'cancelled');
  const next=await draft(f,'metadata',{...ref(canceled),metadata:{title:'New work while old encoder closes'}});
  assert.equal(next.revision,first.revision+1);
  // Daemon-visible build state and draft bytes remain at the newer revision.
  const active=await draft(f,'get',{id:first.id});
  assert.equal(active.metadata.title,'New work while old encoder closes');
  assert.equal(active.revision,next.revision);
  assert.deepEqual(await readFile(join(active.directory,'scene.png')),image);
});
