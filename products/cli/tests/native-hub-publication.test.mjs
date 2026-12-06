import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {readFile,writeFile,access,cp,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {test} from 'node:test';
import {PNG} from 'pngjs';
import jpeg from 'jpeg-js';
import {unzipSync} from 'fflate';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture,execute} from './native-harness.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const templateId='qXD96Wq4',versionId='R9ipT3mn';
const idAlphabet='23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
const publicId=()=> 'R'+Array.from(randomBytes(7),value=>idAlphabet[value%idAlphabet.length]).join('');
const epoch='receipt-epoch';
const token = generation => 'mh_cli_'+generation.toString().padStart(43,'x');
const now = () => Math.floor(Date.now()/1000);
const request = async (home, action, value) => {
  const result=await fetch(new URL('api/'+action,home),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)});
  const data=await result.json();
  return {ok:result.ok,data};
};

async function hubFixture(t,f) {
  const state={generation:0,owner:'author-a',receipts:new Map(),calls:[],loseCreate:false,loseComplete:false,rejectMetadata:false,rejectTarget:null,uploaded:null,content:null,dropCounts:0,downloads:0,limit:300*1024*1024};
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
      if(req.method==='GET'){
        return reply({items:[...state.receipts].filter(([key])=>key.startsWith(state.owner+':')).map(([,item])=>item)});
      }
      const key=req.headers['idempotency-key'];
      const input=JSON.parse(body);
      state.calls.push({key,owner:state.owner,input});
      if(state.rejectMetadata){state.rejectMetadata=false;return reply({error:'invalid_metadata',hint:'Check license metadata'},400);}
      if(state.rejectTarget&&input.templateId){const {error,status}=state.rejectTarget;state.rejectTarget=null;return reply({error,hint:'Choose another target'},status);}
      const identity=state.owner+':'+key;
      if(!state.receipts.has(identity)){
        const id=publicId();
        state.receipts.set(identity,{id,templateId,state:'uploading',title:input.title,job:{phase:'queued'}});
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
  Object.assign(f.env,{MH_AUTH_DIR:join(f.root,'auth'),MH_SETTINGS_DIR:join(f.root,'settings'),MH_API_BASE_URL:origin,MH_HUB_SITE_URL:origin});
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

  const args=['hub','submit',pkg,'--title','Fixture','--no-wait'];
  hub.state.loseCreate=true;hub.state.loseComplete=true;
  await assert.rejects(f.run(...args),/network_error/);
  await assert.rejects(f.run(...args),/network_error/);
  const submitted=await f.run(...args);
  assert.equal(submitted.submission.state,'pending_review');
  assert.ok(hub.state.calls.every(call=>call.input.license==='MIT'));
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

const viewerSettings = { width: 96, height: 64, duration: 3, fps: 20 };
const viewerLabel = 'data-viewer-seconds';
const viewerPro = `import {defineAudioComponent,defineComponent,defineComposition,field,useTime} from '@motionharness/sdk';
import tone from '../tone.wav';
const Tone=defineAudioComponent({id:'viewer-tone',asset:tone});
const Scene=defineComponent({id:'viewer-scene',parameters:{tone:field.component({label:'Tone',component:Tone})},component(){
  const time=useTime();return <div ${viewerLabel}={time} style={{width:'100%',height:'100%',background:'rgb('+Math.round(time*60)+',0,0)'}}/>;
}});
export default defineComposition({id:'viewer',component:Scene,...${JSON.stringify(viewerSettings)}});`;
function viewerTone() {
  const rate=48000, samples=rate*viewerSettings.duration, bytes=samples*2, wav=Buffer.alloc(44+bytes);
  wav.write('RIFF');wav.writeUInt32LE(36+bytes,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(bytes,40);
  for(let i=0;i<samples;i++) wav.writeInt16LE(Math.round(1500*Math.sin(2*Math.PI*440*i/rate)),44+i*2);
  return wav;
}

for(const kind of ['standard','pro'])test(`${kind} publication viewer presents exact frames without loading an editor`,{timeout:120000},async t=>{
  const f=await nativeFixture(t,`viewer-${kind}`);
  await hubFixture(t,f);
  const directory=join(f.root,kind);
  await f.run('new',directory,'--type',kind);
  const config=join(directory,'mh.json');
  await writeFile(join(directory,'tone.wav'),viewerTone());
  if(kind==='pro') {
    await writeFile(config,JSON.stringify({...JSON.parse(await readFile(config,'utf8')),entry:'src/project.tsx'}));
    await writeFile(join(directory,'src/project.tsx'),viewerPro);
  } else {
    await writeFile(config,JSON.stringify({...JSON.parse(await readFile(config,'utf8')),...viewerSettings,audio:[{src:'tone.wav',loop:true,duration:3}]}));
    await writeFile(join(directory,'src/scene.js'),`export default ({root})=>({async prepareFrame(time){
      await new Promise(resolve=>setTimeout(resolve,10));root.setAttribute('${viewerLabel}',time);
      root.style.background='rgb('+Math.round(time*60)+',0,0)';},dispose(){}});`);
  }
  const home=await f.run('studio','home','--no-browser');
  const verified=await request(home.url,'publish/preview',ref(await draft(f,'create',{source:directory})));
  assert(verified.ok,JSON.stringify(verified.data));
  const parentOrigin=new URL(home.url).origin;
  const preview=new URL(verified.data.previewUrl);
  preview.searchParams.set('locale','en');preview.searchParams.set('time','0.3');
  const html=await fetch(preview);
  const markup=await html.text();
  assert(html.ok,markup);
  assert.match(markup,/\/view\.js/);
  assert.equal(html.headers.get('content-security-policy'),`frame-ancestors ${parentOrigin}`);
  const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:800,height:600}}), requests=[], scripts=[], errors=[], diagnostics=[];
  page.on('requestfailed',request=>diagnostics.push([request.url(),request.failure()?.errorText]));
  page.on('console',message=>{if(message.type()==='error')diagnostics.push(message.text());});
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>requests.push(request.url()));
  page.on('response',response=>{
    if(response.request().resourceType()==='script') scripts.push(response.text().then(source=>({url:response.url(),source})));
  });
  await page.addInitScript(()=>{
    window.viewerAudio=0;
    const create=AudioContext.prototype.createBufferSource;
    AudioContext.prototype.createBufferSource=function(){window.viewerAudio++;return create.call(this);};
    const createGain=AudioContext.prototype.createGain;
    AudioContext.prototype.createGain=function(){
      const node=createGain.call(this);window.viewerGain=node.gain;return node;
    };
  });
  // Navigate to the real loopback socket so Chromium classifies the embedder
  // as local (a fulfilled route has no peer address).
  await page.goto(parentOrigin+'/viewer-probe');
  await page.setContent(`<script>
    window.configureViewer = disabled => document.querySelector('iframe').contentWindow.postMessage({type:'publication-preview-controls',disabled},${JSON.stringify(preview.origin)});
    addEventListener('message',event=>{
      if(event.origin!==${JSON.stringify(preview.origin)}||event.source!==document.querySelector('iframe').contentWindow)return;
      if(event.data.type==='publication-preview-mounted')window.configureViewer(false);
      if(event.data.type==='publication-preview-position')window.position=event.data;
      if(event.data.type==='publication-preview-error')window.failure=event.data.message;
    });</script><iframe width="600" height="320" title="Viewer" sandbox="allow-scripts allow-same-origin" allow="autoplay" src="${preview.href.replaceAll('&','&amp;')}"></iframe>`);
  const viewer=page.frameLocator('iframe[title="Viewer"]');
  const play=viewer.getByRole('button',{name:'Play preview'}), pause=viewer.getByRole('button',{name:'Pause preview'});
  const seek=viewer.getByRole('slider',{name:'Preview position'});
  const receipt=time=>page.waitForFunction(time=>window.position?.time===time&&window.position?.completed===time&&!window.position.playing,time);
  await page.waitForFunction(()=>window.position?.completed===.3||window.failure,null,{timeout:8000}).catch(async error=>{
    const status=await page.evaluate(()=>({position:window.position,failure:window.failure}));
    throw new Error(JSON.stringify({status,errors,requests,diagnostics,frames:page.frames().map(frame=>frame.url())}),{cause:error});
  });
  assert.equal(await page.evaluate(()=>window.failure),undefined);
  await receipt(.3);
  const visual=async time=>{
    const root=kind==='standard'?viewer.frameLocator('iframe[style*="opacity: 1"]'):
      viewer.frameLocator('iframe[data-mh-composition-viewport]').locator('[data-mh-preview-buffer="visible"]');
    const shown=root.locator(`[${viewerLabel}]`);
    assert.equal(Number(await shown.getAttribute(viewerLabel)),time);
    assert.equal(await shown.evaluate(node=>getComputedStyle(node).backgroundColor),`rgb(${Math.round(time*60)}, 0, 0)`);
  };
  await visual(.3);
  const seekStyle=await seek.evaluate(element=>{
    const style=getComputedStyle(element);
    return {appearance:style.appearance,height:style.height};
  });
  assert.deepEqual(seekStyle,{appearance:'none',height:'16px'});
  const track=await seek.boundingBox();
  assert(track);
  const trackY=track.y+track.height/2;
  await page.mouse.move(track.x+track.width*.1,trackY);
  await page.mouse.down();
  await page.mouse.move(track.x+track.width*.6,trackY,{steps:6});
  await page.mouse.up();
  await page.waitForFunction(()=>window.position?.completed===window.position?.time&&window.position.time>1.5&&!window.position.playing);
  const viewerFrame=page.frames().find(frame=>frame.url()===preview.href);
  assert.equal(await viewerFrame.evaluate(()=>window.viewerGain),undefined,'paused preview does not open the audio device');
  if(kind==='standard') assert.equal(requests.some(url=>new URL(url).pathname.endsWith('.wav')),false,'idle Standard preview does not fetch audio');
  await viewer.getByRole('slider',{name:'Volume'}).fill('0.25');
  for(const time of [1.7,.45,1.7]){await seek.fill(String(time));await receipt(time);await visual(time);}
  await play.click();await page.waitForFunction(()=>window.position.playing&&window.position.completed>1.7);
  await viewerFrame.waitForFunction(()=>window.viewerAudio>0&&Math.abs(window.viewerGain.value-.25)<.001);
  await pause.click();await page.waitForFunction(()=>!window.position.playing);
  await seek.fill('0.9');await receipt(.9);await visual(.9);
  const frame=await request(home.url,'publish/frame',{...ref(verified.data),previewToken:verified.data.previewToken,time:.9});
  assert(frame.ok,JSON.stringify(frame.data));
  assert.equal(frame.data.cover.time,.9);
  const cover=PNG.sync.read(Buffer.from(await(await fetch(frame.data.coverUrl)).arrayBuffer()));
  const pixel=(Math.floor(cover.height/2)*cover.width+Math.floor(cover.width/2))*4;
  assert.deepEqual([...cover.data.subarray(pixel,pixel+4)],[54,0,0,255]);
  await page.evaluate(()=>window.configureViewer(true));
  await viewer.locator('button[aria-label="Play preview"]:disabled').waitFor();
  assert(await seek.isDisabled());
  assert.equal(await viewer.locator('meta[name="mh-api"]').count(),0);
  assert.equal(await page.evaluate(()=>window.failure),undefined);
  assert.deepEqual(errors,[]);
  assert(requests.some(url=>new URL(url).pathname.endsWith('/view.js')));
  assert.deepEqual(requests.filter(url=>/\/api\/|\/studio\.js$|community\/config|\.wasm$/.test(new URL(url).pathname)),[]);
  const editorCode=/toolbar\.export|topbar\.community|CompositionStudio|createExportTask|AgentHookManager|TimeMarkerEditor|captureCompositionSnapshot/;
  for(const {url,source} of await Promise.all(scripts)){
    const path=new URL(url).pathname;
    assert(!editorCode.test(source),`${path} contains editor code`);
    if(kind==='standard') assert(!/\bkernelBase64\b/.test(source),`${path} loads the Pro document kernel`);
  }
});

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

test('publication preserves source media and survives policy rejection, reopening and ambiguous receipt', {timeout:180000},async t=>{
  const f=await nativeFixture(t,'hub-publish');
  const hub=await hubFixture(t,f);
  const auth=await hub.login();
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
  assert.equal(item.directory,source);
  assert.equal(item.inspection,undefined);
  await assert.rejects(access(join(f.env.MH_SETTINGS_DIR,'publication-drafts',item.id,'working')),{code:'ENOENT'});
  await assert.rejects(access(join(f.env.MH_SETTINGS_DIR,'publication-drafts',item.id,'packages')),{code:'ENOENT'});
  const inspected=await draft(f,'inspect',ref(item));
  assert.equal(inspected.inspection.limitConfirmed,true);
  assert.equal(inspected.inspection.limitBytes,300*1024*1024);
  assert.deepEqual(await readFile(join(inspected.directory,'photo.png')),original);
  assert.deepEqual(await readFile(join(inspected.directory,'oriented.jpg')),oriented);
  const metadata=await draft(f,'metadata',{...ref(inspected),metadata:{title:'Verified',license:'invalid example'}});
  await assert.rejects(draft(f,'metadata',{...ref(item),metadata:{title:'old'}}),/changed/);

  const verified=await draft(f,'preview',ref(metadata));
  assert.equal(verified.verification.packageBytes,verified.inspection.packageBytes);
  assert.equal(verified.inspection.key,inspected.inspection.key);
  assert.equal((await fetch(verified.evidenceUrl)).headers.get('content-type'),'image/png');
  const samePreview=await draft(f,'preview',ref(verified));
  assert.equal(samePreview.previewToken,verified.previewToken);
  const home=await f.run('studio','home','--no-browser');
  const frame=await request(home.url,'publish/frame',{...ref(verified),previewToken:verified.previewToken,time:0.2});
  assert.equal(frame.ok,true);
  assert.equal(frame.data.cover.key,verified.inspection.key);
  const scene=join(verified.directory,'src','scene.js');
  const edited=(await readFile(scene,'utf8'))+'\n// new publication content\n';
  await writeFile(scene,edited);
  const changed=await draft(f,'preview',ref(verified));
  assert.notEqual(changed.inspection.key,verified.inspection.key);
  assert.equal(changed.cover.key,changed.inspection.key);
  assert.equal(changed.cover.time,0.5);
  hub.state.limit=1;
  await assert.rejects(draft(f,'freeze',ref(changed)),/upload size limit/);
  hub.state.limit=null;
  const frozen=await draft(f,'freeze',ref(changed));
  assert.equal(frozen.inspection.limitConfirmed,false);
  assert.equal(frozen.frozen.sha256,changed.verification.sha256);
  await writeFile(scene,edited+'\n// newer content than the confirmed package\n');
  await assert.rejects(draft(f,'submit',ref(frozen)),/Project changed/);
  assert.equal(hub.state.receipts.size,0);
  await writeFile(scene,edited);
  hub.state.limit=300*1024*1024;
  hub.state.rejectMetadata=true;
  await assert.rejects(draft(f,'submit',ref(frozen)),/invalid_metadata|Check license metadata/);
  const corrected=await draft(f,'metadata',{...ref(frozen),metadata:{license:''}});
  const afterMetadata=await draft(f,'preview',ref(corrected));
  assert.equal(afterMetadata.previewToken,changed.previewToken);
  assert.equal(afterMetadata.inspection.key,changed.inspection.key);
  const frozenAgain=await draft(f,'freeze',ref(corrected));
  hub.state.loseComplete=true;
  await assert.rejects(draft(f,'submit',ref(frozenAgain)),/network_error/);
  await writeFile(scene,edited+'\n// changed after the request was pinned\n');
  const inspectedDuringRetry=await draft(f,'inspect',ref(frozenAgain));
  assert.equal(inspectedDuringRetry.frozen.sha256,frozenAgain.frozen.sha256);
  const received=await draft(f,'submit',ref(frozenAgain));
  assert.equal(received.submission.state,'pending_review');
  assert.equal(hub.state.calls.at(-1).input.license,'MIT');
  assert.equal(hub.state.receipts.size,1);
  assert.equal(hub.state.calls.at(-2).key,hub.state.calls.at(-1).key);
  assert.equal(sha(hub.state.uploaded),received.frozen.sha256);
  const contents=unzipSync(hub.state.uploaded);
  assert.deepEqual(Buffer.from(contents['work/photo.png']),original);
  assert.deepEqual(Buffer.from(contents['work/oriented.jpg']),oriented);
  assert.deepEqual(Buffer.from(contents['work/tone.wav']),await readFile(join(source,'tone.wav')));
  const reopened=join(f.root,'reopened'),snapshot=join(f.root,'submitted.vmg');
  await writeFile(snapshot,hub.state.uploaded);
  await f.run('unpack',snapshot,reopened);
  const video=join(f.root,'reopened.wav');
  await f.run('render',video,'--project',reopened);
  const rendered=await readFile(video);
  assert.equal(rendered.subarray(0,4).toString(),'RIFF');
  assert.ok(rendered.subarray(44).some(value=>value!==0),'exported audio has a non-silent mix');

  const serverReceipt=[...hub.state.receipts.values()][0];
  serverReceipt.state='rejected';
  serverReceipt.reviewReason='Add artwork credit.';
  const scope={accountId:auth.user.id,credentialId:auth.credential.id};
  const status=await request(home.url,'publish/status',{...ref(received),...scope});
  assert.equal(status.data.submission.state,'rejected');
  const resultsUrl=new URL('api/hub/submissions',home.url);
  resultsUrl.search=new URLSearchParams({...scope,includeReviewReceipts:'true'});
  const results=await (await fetch(resultsUrl)).json();
  assert.deepEqual(results.localDrafts,{[received.submission.id]:received.id});
  assert.deepEqual(results.readReviewIds,[]);
  const marked=await request(home.url,'hub/review-read',{...scope,id:received.submission.id});
  assert.equal(marked.ok,true,JSON.stringify(marked.data));
  assert.deepEqual((await (await fetch(resultsUrl)).json()).readReviewIds,[received.submission.id]);
  await f.run('auth','logout');
  hub.state.owner='author-b';
  const second=await hub.login();
  resultsUrl.search=new URLSearchParams({accountId:second.user.id,credentialId:second.credential.id,includeReviewReceipts:'true'});
  const secondResults=await (await fetch(resultsUrl)).json();
  assert.deepEqual(secondResults,{items:[],readReviewIds:[],localDrafts:{}});
  const stale=await request(home.url,'publish/next-version',{...ref(received),accountId:second.user.id,credentialId:second.credential.id});
  assert.equal(stale.ok,false);
  assert.match(JSON.stringify(stale.data),/another account/);
  await f.run('auth','logout');
  hub.state.owner='author-a';
  const renewed=await hub.login();
  const next=await request(home.url,'publish/next-version',{...ref(received),accountId:renewed.user.id,credentialId:renewed.credential.id});
  assert.equal(next.ok,true,JSON.stringify(next.data));
  assert.notEqual(next.data.id,received.id);
  assert.equal(next.data.source,received.directory);
  assert.equal(next.data.directory,source);
  assert.equal(next.data.metadata.templateId,received.submission.templateId);
  assert.deepEqual(await readFile(join(next.data.directory,'src/scene.js')),await readFile(scene));
  assert.equal((await draft(f,'get',{id:received.id})).frozen.sha256,sha(hub.state.uploaded));
});

test('a withdrawn or missing target releases the submission so another target can be chosen', {timeout:120000},async t=>{
  const f=await nativeFixture(t,'hub-target');
  const hub=await hubFixture(t,f);
  await hub.login();
  const source=join(f.root,'source');
  await f.run('new',source);
  const item=await draft(f,'create',{source});
  const verified=await draft(f,'preview',ref(await draft(f,'inspect',ref(item))));
  let current=await draft(f,'freeze',ref(verified));
  for(const [error,status,code] of [['template_withdrawn',409,/template_withdrawn/],['not_found',404,/template_not_found/]]){
    const targeted=await draft(f,'freeze',ref(await draft(f,'metadata',{...ref(current),metadata:{title:'Target',templateId:'Target'+status}})));
    hub.state.rejectTarget={error,status};
    await assert.rejects(draft(f,'submit',ref(targeted)),code);
    assert.equal((await draft(f,'get',{id:item.id})).submissionAttempt.state,'invalid');
    current=await draft(f,'metadata',{...ref(targeted),metadata:{templateId:null}});
    assert.equal(current.submissionAttempt,undefined);
    assert.equal(current.metadata.templateId,null);
  }
  assert.equal(hub.state.receipts.size,0);
  // A draft without a classification sends neither field; the service decides what that means.
  assert.equal('purpose' in hub.state.calls[0].input||'styles' in hub.state.calls[0].input,false);
  // The author's purpose and styles are saved in the draft and travel with the submission; bad lists never reach the draft.
  const classified=await draft(f,'metadata',{...ref(current),metadata:{purpose:'data',styles:['dark','tech']}});
  assert.deepEqual([classified.metadata.purpose,classified.metadata.styles],['data',['dark','tech']]);
  await assert.rejects(draft(f,'metadata',{...ref(classified),metadata:{styles:['a','b','c','d']}}),/Invalid publication styles/);
  const submitted=await draft(f,'submit',ref(await draft(f,'freeze',ref(classified))));
  assert.equal(submitted.submission.state,'pending_review');
  assert.equal(hub.state.calls.at(-1).input.templateId,null);
  assert.deepEqual([hub.state.calls.at(-1).input.purpose,hub.state.calls.at(-1).input.styles],['data',['dark','tech']]);
});

test('original MP4 supports frame seeking and export on the reopened publishing package', {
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
  const verified=await draft(f,'preview',ref(initial));
  assert.equal(verified.verification.packageBytes,verified.inspection.packageBytes);
  assert.deepEqual(await readFile(join(initial.directory,'clip.mp4')),await readFile(clip));
  const frames=PNG.sync.read(Buffer.from(await (await fetch(verified.evidenceUrl)).arrayBuffer()));
  assert.ok(frames.data.some((value,index)=>index%4!==3&&value<40),'reopened frames were actually rendered');
  const out=join(f.root,'video-export.mp4');
  await f.run('render',out,'--project',initial.directory);
  const result=await execute(f.env.MH_FFPROBE??'ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=nb_frames,duration','-of','json',out],f.env,f.root);
  const [stream]=JSON.parse(result).streams;
  assert.equal(Number(stream.nb_frames),10);
  assert.equal(Number(stream.duration),1);
});

test('publishing preserves managed and source references and omits author markers from the upload package', {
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
  const inspected=await draft(f,'inspect',ref(item));
  const contents=unzipSync(await readFile(join(f.env.MH_SETTINGS_DIR,'publication-drafts',item.id,'packages',inspected.inspection.key,'project.vmg')));
  const json=JSON.parse(Buffer.from(contents['work/asset-defaults.json']).toString());
  assert.deepEqual(json,{primary:asset,aliases:[asset]});
  assert.deepEqual(Buffer.from(contents['originals/'+asset.$asset]),await readFile(original));
  assert.deepEqual(Buffer.from(contents['originals/'+opaque.$asset]),await readFile(replacement));
  assert.match(Buffer.from(contents['work/src/asset-logic.js']).toString(),new RegExp(opaque.$asset));
  const originalDoc=JSON.parse(await readFile(join(source,'document.json'),'utf8'));
  const draftDoc=JSON.parse(Buffer.from(contents['work/document.json']).toString());
  assert.equal(originalDoc.timeMarkers['author-practice'].label,'Private author note');
  assert.deepEqual(draftDoc.timeMarkers,{});
});

test('legacy drafts resume with their saved project and discard obsolete media state', {timeout:90000},async t=>{
  const f=await nativeFixture(t,'hub-legacy-draft');
  await hubFixture(t,f);
  const source=join(f.root,'source');
  await f.run('new',source);
  const first=await draft(f,'create',{source});
  const base=join(f.env.MH_SETTINGS_DIR,'publication-drafts',first.id);
  const record=join(base,'draft.json');
  const legacy=JSON.parse(await readFile(record,'utf8'));
  assert.equal('baseline' in legacy,false);
  legacy.generation=randomUUID();
  const saved=join(base,'working',legacy.generation);
  await mkdir(join(base,'working'));
  await cp(source,saved,{recursive:true});
  const savedScene=join(saved,'src','scene.js');
  const prepared=(await readFile(savedScene,'utf8'))+'\n// Previously prepared content.\n';
  await writeFile(savedScene,prepared);
  legacy.baseline='baseline.vmg';
  legacy.inspection={packageBytes:100,limitBytes:200};
  legacy.task={status:'running'};
  legacy.assetAliases={'current.png':'old.png'};
  legacy.inspection.items=[{path:'current.png'}];
  legacy.inspection.originalPackageBytes=100;
  legacy.preferences={useOldSource:true,resize:{'current.png':true},replacements:{}};
  legacy.sourceStamp='old';
  legacy.removedAuthorMarkers=1;
  await writeFile(record,JSON.stringify(legacy));

  const scene=join(source,'src','scene.js');
  await writeFile(scene,(await readFile(scene,'utf8'))+'\n// Original has changed.\n');
  const reopened=await draft(f,'get',{id:first.id});
  assert.equal(reopened.directory,saved);
  assert.equal(reopened.source,source);
  for(const field of ['task','assetAliases','baseline','preferences','sourceStamp','useOldSource','removedAuthorMarkers'])assert.equal(field in reopened,false);
  for(const field of ['items','originalPackageBytes'])assert.equal(field in reopened.inspection,false);
  const verified=await draft(f,'preview',ref(reopened));
  const frozen=await draft(f,'freeze',ref(verified));
  assert.equal(frozen.frozen.sha256,verified.verification.sha256);
  const contents=unzipSync(await readFile(join(base,frozen.frozen.path)));
  assert.equal(Buffer.from(contents['work/src/scene.js']).toString(),prepared);
  assert.equal(await readFile(savedScene,'utf8'),prepared);
  assert.match(await readFile(scene,'utf8'),/Original has changed/);
});

test('guided preparation edits the original project and ships its verified contents without local markers', {timeout:120000}, async t=>{
  const f=await nativeFixture(t,'hub-guided-preparation');
  await hubFixture(t,f);
  const source=join(f.root,'source');
  await f.run('new',source);
  const home=await f.run('studio','home','--no-browser');
  const initial=await draft(f,'create',{source,guided:true});
  const created=await draft(f,'metadata',{...ref(initial),metadata:{title:'Original project',description:'Keep the draft details.'}});
  assert.equal(created.directory,source);
  assert.equal(created.preparationStatus.state,'idle');
  await assert.rejects(draft(f,'preview',ref(created)),/Finish preparing/);

  const startInput={...ref(created),label:'Prepare your template',prompt:'Check the original project for personal information.'};
  const first=await request(home.url,'publish/start-preparation',startInput);
  assert.equal(first.ok,true,JSON.stringify(first.data));
  const {markerId: abandonedId,requestVersion: abandonedVersion}=first.data.preparationStatus;
  const retry=await request(home.url,'publish/start-preparation',startInput);
  assert.equal(retry.data.preparationStatus.markerId,abandonedId);
  await f.run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:'keep-this-note',label:'Editor note',timeSpace:'none',color:'#178abc'}]}),'--project',source);
  await f.run('marker','edit','--json',JSON.stringify({operation:'progress',id:abandonedId,requestVersion:abandonedVersion,summary:'Checking files'}),'--project',source);
  const working=await request(home.url,'publish/preparation-status',{id:created.id});
  assert.equal(working.data.state,'working');
  assert.equal(working.data.summary,'Checking files');
  const scene=join(source,'src/scene.js');
  const prepared=(await readFile(scene,'utf8'))+'\n// Keep this preparation edit.\n';
  await writeFile(scene,prepared);
  const abandonInput={...ref(created),markerId:abandonedId,requestVersion:abandonedVersion};
  const abandoned=await request(home.url,'publish/abandon-preparation',abandonInput);
  assert.equal(abandoned.ok,true,JSON.stringify(abandoned.data));
  assert.equal(abandoned.data.preparationStatus.state,'idle');
  assert.deepEqual(abandoned.data.metadata,created.metadata);
  assert.equal(await readFile(scene,'utf8'),prepared);
  assert.deepEqual((await f.run('marker','list','--project',source)).markers.map(item=>item.id),['keep-this-note']);
  const repeated=await request(home.url,'publish/abandon-preparation',abandonInput);
  assert.equal(repeated.ok,true,JSON.stringify(repeated.data));
  assert.equal(repeated.data.preparationStatus.state,'idle');

  const restarted=await request(home.url,'publish/start-preparation',startInput);
  assert.equal(restarted.ok,true,JSON.stringify(restarted.data));
  const markerId=restarted.data.preparationStatus.markerId;
  assert.notEqual(markerId,abandonedId);
  const stale=await request(home.url,'publish/abandon-preparation',abandonInput);
  assert.equal(stale.ok,true,JSON.stringify(stale.data));
  assert.equal(stale.data.preparationStatus.markerId,markerId);
  assert.equal(stale.data.preparationStatus.state,'waiting');
  const listed=await f.run('marker','list','--project',source);
  const marker=listed.markers.find(item=>item.id===markerId);
  assert.equal(marker.notes,startInput.prompt);
  assert.equal(marker.timeSpace,'none');
  const staleCompletion=JSON.stringify({completions:[{id:abandonedId,requestVersion:abandonedVersion}]});
  await assert.rejects(f.run('marker','complete','--json',staleCompletion,'--project',source),/Unknown marker completion ID/);
  await f.run('marker','edit','--json',JSON.stringify({operation:'progress',id:markerId,requestVersion:marker.requestVersion,summary:'Checking again'}),'--project',source);
  const completion=JSON.stringify({completions:[{id:markerId,requestVersion:marker.requestVersion}]});
  const other=join(f.root,'other');
  await f.run('new',other);
  await cp(join(source,'document.json'),join(other,'document.json'));
  await f.run('marker','complete','--json',completion,'--project',other);
  assert.equal((await request(home.url,'publish/preparation-status',{id:created.id})).data.state,'working');
  await f.run('marker','complete','--json',completion,'--project',source);
  const ready=await request(home.url,'publish/preparation-status',{id:created.id});
  assert.equal(ready.data.state,'ready');
  const finished=await request(home.url,'publish/abandon-preparation',{...ref(created),markerId,requestVersion:marker.requestVersion});
  assert.equal(finished.ok,true,JSON.stringify(finished.data));
  assert.equal(finished.data.preparationStatus.state,'ready');
  const verified=await draft(f,'preview',ref(created));
  const frozen=await draft(f,'freeze',ref(verified));
  const localRecord=join(f.env.MH_SETTINGS_DIR,'publication-drafts',created.id,frozen.frozen.path);
  const contents=unzipSync(await readFile(localRecord));
  const document=JSON.parse(Buffer.from(contents['work/document.json']).toString());
  assert.deepEqual(document.timeMarkers,{});
  assert.equal(Buffer.from(contents['work/src/scene.js']).toString(),prepared);
  assert.equal(await readFile(scene,'utf8'),prepared);
  assert.equal((await f.run('marker','list','--project',source)).markers.find(item=>item.id===markerId).completion.requestVersion,marker.requestVersion);

  await writeFile(scene,prepared+'\n// Editing after preparation requires a new confirmation.\n');
  assert.equal((await request(home.url,'publish/preparation-status',{id:created.id})).data.state,'changed');
  await assert.rejects(draft(f,'freeze',ref(verified)),/Finish preparing/);
  const confirmed=await request(home.url,'publish/preparation-ready',ref(created));
  assert.equal(confirmed.data.preparationStatus.state,'ready');
  const updated=await draft(f,'preview',ref(confirmed.data));
  assert.notEqual(updated.verification.sha256,frozen.frozen.sha256);
});
