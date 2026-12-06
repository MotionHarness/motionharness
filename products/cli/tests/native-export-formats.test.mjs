import { testImage, testTone, testVideoWithSound } from './synthetic-media.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile,writeFile,rename,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {crc32} from 'node:zlib';
import {PNG} from 'pngjs';
import {unzipSync} from 'fflate';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture,execute,selectExportFormat} from './native-harness.mjs';

async function standard(f,name,audio=false) {
 const dir=join(f.root,name);await f.run('new',dir);
 const config=JSON.parse(await readFile(join(dir,'mh.json'),'utf8'));
 if(audio){
  const wav=Buffer.alloc(44+48000*2);wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(48000,24);
  wav.writeUInt32LE(96000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
  for(let i=0;i<48000;i++)wav.writeInt16LE(i<24000?4096:-8192,44+i*2);
  await writeFile(join(dir,'tone.wav'),wav);config.audio=[{src:'tone.wav',volume:0}];
 }
 await writeFile(join(dir,'mh.json'),JSON.stringify({...config,width:96,height:64,fps:10,duration:1}));
 await writeFile(join(dir,'src/scene.js'),"export default ({root})=>{const d=document.createElement('div'),e=document.createElement('div');d.style.cssText='position:absolute;top:8px;width:16px;height:16px;background:#ff0000';e.style.cssText='position:absolute;left:8px;top:36px;width:16px;height:16px;background:rgba(30,70,215,0.5)';root.append(d,e);return{prepareFrame(t){d.style.left=(8+Math.round(100*Math.min(t,.3)))+'px';},dispose(){root.replaceChildren();}}}");
 return {dir,...await f.run('open',dir)};
}
const render=(f,p,file,o={})=>f.run('render',join(f.root,file),'--json',JSON.stringify(o),'--project',p.dir);
function chunk(type,bytes){const data=Buffer.concat([Buffer.from(type),bytes]);const h=Buffer.alloc(4),crc=Buffer.alloc(4);h.writeUInt32BE(bytes.length);crc.writeUInt32BE(crc32(data));return Buffer.concat([h,data,crc]);}
function readAnimation(bytes){
 let ihdr,actl,control,current=[],frames=[],seq=0;
 const endFrame=()=>{if(!control)return;const png=Buffer.concat([bytes.subarray(0,8),chunk('IHDR',ihdr),...current.map(data=>chunk('IDAT',data)),chunk('IEND',Buffer.alloc(0))]);frames.push({pixels:PNG.sync.read(png),delay:[control.readUInt16BE(20),control.readUInt16BE(22)],blend:control[25]});};
 for(let off=8;off<bytes.length;){const len=bytes.readUInt32BE(off),type=bytes.toString('ascii',off+4,off+8),data=bytes.subarray(off+8,off+8+len);assert.equal(crc32(bytes.subarray(off+4,off+8+len)),bytes.readUInt32BE(off+8+len));
  if(type==='IHDR')ihdr=data;else if(type==='acTL')actl=[data.readUInt32BE(0),data.readUInt32BE(4)];else if(type==='fcTL'){endFrame();assert.equal(data.readUInt32BE(0),seq++);control=data;current=[];}else if(type==='IDAT')current.push(data);else if(type==='fdAT'){assert.equal(data.readUInt32BE(0),seq++);current.push(data.subarray(4));}else if(type==='IEND')endFrame();off+=12+len;
 }return {actl,frames};
}
const alphaAt=(img,x,y)=>img.data[(y*img.width+x)*4+3];

test('without FFmpeg the native host preserves PNG sequence frames, APNG timing/alpha, and a sample-accurate WAV mix', {timeout:150000},async t=>{
 const f=await nativeFixture(t,'image-audio-formats');f.env.MH_FFMPEG=join(f.root,'no-ffmpeg');const p=await standard(f,'source',true);
 const caps=await (await fetch(p.url+p.api+'/exports/capabilities')).json();assert.deepEqual(caps.formats.sort(),['apng','png','png-sequence','wav']);assert.equal(caps.hevc,false);
 for(const blur of [false,true]){
  const suffix=blur?'blur':'plain',o={start:0,duration:.3,fps:10,...(blur?{motionBlur:{shutterAngle:180,samples:4}}:{})};
  await render(f,p,suffix+'.zip',o);await render(f,p,suffix+'.apng',o);
  const zip=unzipSync(await readFile(join(f.root,suffix+'.zip'))),manifest=JSON.parse(new TextDecoder().decode(zip['manifest.json']));
  assert.deepEqual([manifest.frameCount,manifest.fps,manifest.firstFrame], [3,10,1]);
  const apng=readAnimation(await readFile(join(f.root,suffix+'.apng')));assert.deepEqual(apng.actl,[3,0]);assert.equal(apng.frames.length,3);
  for(let i=0;i<3;i++){const frame=PNG.sync.read(Buffer.from(zip['frame-'+String(i+1).padStart(6,'0')+'.png']));
   assert.deepEqual(frame.data,apng.frames[i].pixels.data);assert.deepEqual(apng.frames[i].delay,[1,10]);assert.equal(apng.frames[i].blend,0);assert.equal(alphaAt(frame,15,42),128);
   if(!blur)assert.equal(alphaAt(frame,12,14),i===0?255:0);
  }
 }
 const params={start:.5,duration:.12345,fps:3};
 await render(f,p,'mix.wav',params);const wav=await readFile(join(f.root,'mix.wav'));
 assert.equal(wav.toString('ascii',0,4),'RIFF');assert.equal(wav.readUInt32LE(24),48000);assert.equal(wav.readUInt16LE(22),2);assert.equal(wav.readUInt16LE(34),24);
 assert.equal(wav.length,44+Math.round(.12345*48000)*6);const at=44+6*150;
 assert(wav.readIntLE(at,3)<-10000);assert.equal(wav.readIntLE(at,3),wav.readIntLE(at+3,3));
 const plan=await f.run('render','plan','--json',JSON.stringify({...params,format:'wav'}),'--project',p.dir);assert.equal(plan.frameCount,0);assert.equal(plan.sampleCount,Math.round(.12345*48000));
 // No audio tracks produces a correctly timed silent mix; no image is requested.
 const silent=await standard(f,'silent');
 await writeFile(join(silent.dir,'src/scene.js'),"export default ()=>({prepareFrame(t){if(t>0.1 && window.parent.document.querySelector('meta[name=mh-export-worker]'))throw Error('unexpected video frame');},dispose(){}})");
 await render(f,silent,'silent.wav',params);
 const zero=await readFile(join(f.root,'silent.wav'));assert(zero.subarray(44).every(x=>x===0));
 await assert.rejects(render(f,p,'invalid.wav',{motionBlur:{shutterAngle:180,samples:8}}),/audio only/i);
 // Cancel while the writer has a partial archive. A pre-existing destination
 // remains unchanged and the next export must acquire a clean session.
 const dst=join(f.root,'reserved.zip');
 const interrupted=assert.rejects(render(f,p,'reserved.zip',{fps:60,duration:1,motionBlur:{shutterAngle:180,samples:8}}),/cancelled/i);
 const job=await f.until(async()=>{const s=await(await fetch(p.url+p.api+'/state')).json();return s.export?.locked&&s.export.progress?.completed>0?s.export:null;},'a frame is written to the archive');
 await writeFile(dst,'keep this file',{flag:'wx'});
 await fetch(p.url+p.api+'/exports/'+job.id+'/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});await interrupted;
 assert.equal(await readFile(dst,'utf8'),'keep this file');
 const after=await(await fetch(p.url+p.api+'/exports/'+job.id+'/state')).json();assert.equal(after.phase,'cancelled');assert.equal(after.saved,false);
 await render(f,p,'after-cancel.apng',{duration:.1,fps:10});

});

test('the actual native GIF/WebP, HEVC and 422/HQ artifacts decode with their requested timing, codec and alpha', {timeout:300000},async t=>{
 const f=await nativeFixture(t,'encoded-formats'),p=await standard(f,'source',true);
 const caps=await(await fetch(p.url+p.api+'/exports/capabilities')).json();
 const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
 // ImageDecoder needs only a secure origin. An idle Studio page would compete with the exports.
 const page=await browser.newPage();await page.goto(p.url+p.api+'/state');
 for(const format of ['gif','webp']){
  if(!caps.formats.includes(format)){t.diagnostic(format+' encoder unavailable');continue;}
  await render(f,p,'animation.'+format,{duration:.3,fps:10,motionBlur:{shutterAngle:180,samples:4}});
  const result=await page.evaluate(async({type,data})=>{
   const d=new ImageDecoder({type,data:Uint8Array.from(atob(data),c=>c.charCodeAt(0)),preferAnimation:true});await d.tracks.ready;
   const t=d.tracks.selectedTrack,out=[];for(let i=0;i<t.frameCount;i++){const {image}=await d.decode({frameIndex:i});const canvas=document.createElement('canvas');canvas.width=image.displayWidth;canvas.height=image.displayHeight;const c=canvas.getContext('2d');c.drawImage(image,0,0);out.push([image.duration,c.getImageData(0,0,1,1).data[3],c.getImageData(15,42,1,1).data[3],c.getImageData(12,14,1,1).data[3]]);image.close();}
   const loop=t.repetitionCount===Infinity;d.close();return {out,loop};
  },{type:'image/'+format,data:(await readFile(join(f.root,'animation.'+format))).toString('base64')});
  assert.equal(result.loop,true);assert.equal(result.out.length,3);assert(result.out.every(row=>row[0]===100000&&row[1]===0));assert.equal(result.out[0][3],255);assert.equal(result.out[2][3],0);
  assert(result.out.every(row=>row[2]===(format==='webp'?128:255)),JSON.stringify(result));
 }
 if(caps.formats.includes('webp')){
  // libwebp_anim coalesces a stationary selection into a still. The delivered
  // file must nevertheless contain its requested loop and display duration.
  await render(f,p,'hold.webp',{start:.5,duration:.3,fps:10});
  const data=await readFile(join(f.root,'hold.webp'));const frame=data.indexOf('ANMF');
  assert(frame>0);assert.equal(data.readUIntLE(frame+8+12,3),300);assert(data.indexOf('ANIM')>0);
  await render(f,p,'fractional.webp',{duration:1,fps:12});
  const clip=await readFile(join(f.root,'fractional.webp'));let total=0;
  for(let at=12;at+8<=clip.length;){const n=clip.readUInt32LE(at+4);if(clip.toString('ascii',at,at+4)==='ANMF')total+=clip.readUIntLE(at+20,3);at+=8+n+(n%2);}
  assert.equal(total,1000);

 }
 for(const [codec,ext,available,profile] of [['hevc','mp4',caps.hevc,'Main'],['prores-422','mov',caps.proRes422,'Standard'],['prores-422-hq','mov',caps.proRes422,'HQ']]){
  if(!available){t.diagnostic(codec+' encoder unavailable');continue;}
  const file=codec+'.'+ext;await render(f,p,file,{codec,duration:.3,fps:10});
  const info=JSON.parse(await execute(process.env.MH_FFPROBE||'ffprobe',['-v','error','-show_streams','-of','json',join(f.root,file)],f.env));
  const [v,a]=info.streams;assert.equal(v.nb_frames,'3');assert.equal(v.profile,profile);assert.equal(v.codec_name,codec==='hevc'?'hevc':'prores');assert.equal(v.pix_fmt,codec==='hevc'?'yuv420p':'yuv422p10le');
  assert.equal(v.color_transfer,codec==='hevc'?'iec61966-2-1':'bt709');assert.equal(a.codec_name,codec==='hevc'?'aac':'pcm_s24le');
 }
});

test('Pro WAV reads only audible originals in the selected range and still requires linked video sound', {timeout:120000},async t=>{
 const f=await nativeFixture(t,'wav-dependencies');f.env.MH_FFMPEG=join(f.root,'no-ffmpeg');
 const score=testTone(),video=await testVideoWithSound(),image=testImage();
 const source=`import {defineComponent,defineComposition,defineMediaComponent,field,Instance} from '@motionharness/sdk';
import score from './assets/score.wav';import motion from './assets/motion.mp4';import art from './assets/unused.png';
export const originals={score,art};
const Clip=defineMediaComponent({id:'test.clip',asset:motion});
const Root=defineComponent({id:'test.audio-range',parameters:{clip:field.component({label:'Clip',component:Clip,editableTiming:true,timing:{start:2.5,duration:2.4}})},component({clip}){return <Instance value={clip}/>;}});
export default defineComposition({id:'audio-range',component:Root,width:96,height:64,duration:6,fps:10});`;
 const project=await f.project('source',source,{'src/assets/unused.png':image,'src/assets/score.wav':score,'src/assets/motion.mp4':video});
 const p={...project,dir:project.directory};
 const state=await f.run('inspect','--view','full','--project',p.dir);
 const asset=await f.run('asset','import',join(p.dir,'src/assets/score.wav'),'--project',p.dir);
 await f.run('audio','edit','--json',JSON.stringify({operation:'add',ownerId:state.document.rootInstanceId,asset:asset.reference.$asset,duration:5}),'--project',p.dir);
 const clip=state.document.instances[state.document.rootInstanceId].values.clip.$instance;
 await f.run('audio','edit','--json',JSON.stringify({operation:'link-video',instanceId:clip}),'--project',p.dir);
 const linkedState=await f.run('inspect','--view','full','--project',p.dir);
 assert(linkedState.document.instances[clip].sounds.some(ref=>linkedState.document.instances[ref.$instance].linkedVideo===true));
 const file=buf=>join(p.dir,'.mh','objects',createHash('sha256').update(buf).digest('hex'));
 const early={start:0,duration:.25},adjacent={start:2.25,duration:.25},linked={start:2.75,duration:.25};
 await render(f,p,'reference.wav',early);await render(f,p,'edge.wav',adjacent);await render(f,p,'linked.wav',linked);
 await rename(file(image),join(f.root,'held-image'));await rename(file(video),join(f.root,'held-video'));
 await render(f,p,'early.wav',early);await render(f,p,'edge-skipped.wav',adjacent);
 assert.deepEqual(await readFile(join(f.root,'edge-skipped.wav')),await readFile(join(f.root,'edge.wav')));
 const expected=await readFile(join(f.root,'reference.wav'));
 assert(expected.subarray(44).some(x=>x!==0));assert.deepEqual(await readFile(join(f.root,'early.wav')),expected);
 await assert.rejects(render(f,p,'missing-link.wav',linked),/motion.mp4|original|not found/i);
 await rename(join(f.root,'held-video'),file(video));
 await render(f,p,'linked-restored.wav',linked);
 assert.deepEqual(await readFile(join(f.root,'linked-restored.wav')),await readFile(join(f.root,'linked.wav')));
 await assert.rejects(render(f,p,'missing-image.png',{start:0}),/original|asset/i);
 await rename(file(score),join(f.root,'held-score'));
 await assert.rejects(render(f,p,'missing-score.wav',early),/score.wav|original|not found/i);
 const silence=await render(f,p,'no-sounds-in-range.wav',{start:5.5,duration:.25});
 assert.equal(silence.audio,'silent');assert((await readFile(join(f.root,'no-sounds-in-range.wav'))).subarray(44).every(x=>x===0));
});

// Hosted Windows runners can slow every step several-fold; each wait below keeps its own deadline.
for(const [mode,label] of [['standard','Standard'],['pro','Pro']]) test(`${label} Studio exposes the format picker and generates real animation and audio previews`, {timeout:480000},async t=>{
 const f=await nativeFixture(t,'format-picker-'+mode);
 const proSource="import {defineComponent,defineComposition,useTime} from '@motionharness/sdk';const Scene=defineComponent({id:'moving',parameters:{},component(){const t=useTime();return <div style={{width:32,height:24,transform:'translateX('+Math.round(t*30)+'px)',background:'rgba(210,70,40,.5)'}}/>;}});export default defineComposition({id:'pro-output',component:Scene,width:96,height:64,duration:1,fps:20});";
 const p=mode==='standard'?await standard(f,mode,true):await f.project(mode,proSource);
 const directory=p.dir??p.directory;
 const delivery=await f.run('render',join(f.root,'kept.png'),'--project',directory);
 const media=join(directory,'.mh','exports');const before=await readdir(media);
 const browser=await chromium.launch({headless:true,executablePath:findBrowserExecutable()});t.after(()=>browser.close());
 const context=await browser.newContext({locale:'zh-CN',viewport:{width:1350,height:850}}),page=await context.newPage();const errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 const network=[],failures=[],slow=[],started=new WeakMap();
 let capabilities;
 const record=event=>{network.push(event);if(event.ms>1000)slow.push(event);if(event.failed||event.status>=400||event.error||event.phase==='failed')failures.push(event);while(network.length>30)network.shift();};
 page.on('request',request=>started.set(request,Date.now()));
 page.on('requestfailed',request=>{if(request.url().includes('/api/'))record({path:new URL(request.url()).pathname,failed:request.failure()?.errorText,ms:Date.now()-(started.get(request)??Date.now())});});
 page.on('response',async response=>{const {pathname:path}=new URL(response.url());if(!path.includes('/api/'))return;const request=response.request();let body;try{body=await response.json();}catch{}if(response.ok()&&path.endsWith('/api/exports/capabilities'))capabilities=body;record({path,status:response.status(),ms:Date.now()-(started.get(request)??Date.now()),phase:body?.phase,error:body?.error});});
 try {
  await page.goto(p.url);const action=id=>page.locator('[data-telemetry-id="'+id+'"]');await action('toolbar.export').first().click();await f.until(async()=>await action('studio.export-panel.result').getAttribute('aria-pressed')==='true','initial saved export is presented');
  await action('studio.export-panel.settings').click();
  await action('export.format').click();
  await action('export.format.png-sequence').waitFor();
  // Compare the picker to the response the Studio received, without starting another probe.
  const caps=await f.until(()=>capabilities,'Studio received native export capabilities',90_000).catch(async error=>{throw Error([error.message,mode,await page.locator('[role=alert]').allTextContents(),errors,JSON.stringify({failures,slow,network})].join(' | '));});
  for(const fmt of ['mp4','mov','gif','webp','apng','png-sequence','wav','png'])await action('export.format.'+fmt).waitFor({state:caps.formats.includes(fmt)?'visible':'hidden'});
  await page.keyboard.press('Escape');
  if(caps.proRes422){await selectExportFormat(page,'mov');await action('export.prores.codec').click();await action('export.prores.422-hq').click();
   assert(await action('export.alpha').isDisabled(),'422 must not offer alpha');}
  if(caps.hevc){await selectExportFormat(page,'mp4');await action('export.mp4.codec').click();await action('export.mp4.hevc').click();assert.match(await action('export.mp4.codec').innerText(),/H.265/);}
  await selectExportFormat(page,'png-sequence');const imageStarted=Date.now();await action('export.preview.clip').click();
  const image=page.locator('.studio-export-rendered-preview img');await image.waitFor({timeout:60000}).catch(async e=>{const task=await(await fetch(p.url+p.api+'/state')).json();throw Error([e.message,await page.locator('[role=alert]').allTextContents(),await page.locator('.studio-export-effect-preview').innerText(),mode,task.export?.phase,task.export?.error,errors,JSON.stringify({failures,slow,network})].join(' | '));});
  t.diagnostic(`${label} animation preview: ${Date.now()-imageStarted} ms`);
  const imageResult=await image.evaluate(async el=>{await el.decode();const b=await(await fetch(el.src)).blob();const data=new Uint8Array(await b.arrayBuffer());return {type:b.type,animated:new TextDecoder('latin1').decode(data).includes('acTL'),width:el.naturalWidth};});
  assert.equal(imageResult.type,'image/apng');assert.equal(imageResult.animated,true);assert.equal(imageResult.width,96);
  await selectExportFormat(page,'wav');assert.equal(await page.getByRole('combobox',{name:'运动模糊',exact:true}).count(),0);assert.equal(await action('export.preview.frame').count(),0);
  const audioStarted=Date.now();await action('export.preview.clip').click();const audio=page.locator('.studio-export-rendered-preview audio');await audio.waitFor({timeout:60000}).catch(async error=>{throw Error([error.message,await page.locator('[role=alert]').allTextContents(),await page.locator('.studio-export-effect-preview').innerText(),mode,errors,JSON.stringify({failures,slow,network})].join(' | '));});
  t.diagnostic(`${label} audio preview: ${Date.now()-audioStarted} ms`);
  const meta=await audio.evaluate(async el=>{const blob=await(await fetch(el.src)).blob();const v=new DataView(await blob.arrayBuffer());return [blob.type,v.getUint32(24,true),v.getUint16(34,true)];});
  t.diagnostic(JSON.stringify({mode,slow}));
  assert.deepEqual(meta,['audio/wav',48000,24]);assert.deepEqual(errors,[]);
  // The artifact can arrive before Studio's next state poll restores the previous result.
  await action('studio.export-panel.result').click();
  await action('studio.export-panel.result').and(page.locator('[aria-pressed="true"]')).waitFor();
  t.diagnostic(`${label} previous result tab is available`);
  assert.equal((await(await fetch(p.url+p.api+'/state')).json()).export.id,delivery.id);
  assert.deepEqual((await readdir(media)).sort(),before.sort(),'effect previews do not create permanent project files');
 } finally {await context.close();}
 // Stop UI polling before checking persistence across an explicit close/open.
 t.diagnostic(`${label} preview checks finished; reopening saved output`);
 await f.run('close',directory);const reopened=await f.run('open',directory);
 assert.equal((await(await fetch(reopened.url+reopened.api+'/state')).json()).export.id,delivery.id);
 assert.equal((await fetch(reopened.url+reopened.api+'/exports/'+delivery.id+'/artifact')).status,200);
});
