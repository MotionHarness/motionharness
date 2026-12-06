import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { PNG } from 'pngjs';
import { nativeFixture, execute } from './native-harness.mjs';

const ffmpeg=process.env.MH_FFMPEG || 'ffmpeg', ffprobe=process.env.MH_FFPROBE || 'ffprobe';
const ffmpegVersion=spawnSync(ffmpeg,['-version'],{encoding:'utf8'});
const ffmpegMajor=Number(ffmpegVersion.stdout?.match(/^ffmpeg version (\d+)/)?.[1]);
const available=ffmpegVersion.status===0&&ffmpegMajor>=7&&spawnSync(ffprobe,['-version'],{stdio:'ignore'}).status===0;
const source=`import {defineComponent,defineComposition} from '@motionharness/sdk';
const Scene=defineComponent({id:'scene',parameters:{},component(){return <div style={{position:'relative',width:64,height:48}}>
 <div style={{position:'absolute',left:8,top:8,width:16,height:16,background:'rgba(255,0,0,.5)'}}/>
 <div style={{position:'absolute',left:32,top:8,width:16,height:16,background:'#000'}}/>
 <div style={{position:'absolute',left:8,top:32,width:16,height:8,background:'#808080'}}/>
 </div>;}});
export default defineComposition({id:'alpha',component:Scene,width:64,height:48,fps:30,duration:2});`;
function wav(){
 const rate=48000,buffer=Buffer.alloc(44+rate*2);buffer.write('RIFF');buffer.writeUInt32LE(buffer.length-8,4);buffer.write('WAVEfmt ',8);buffer.writeUInt32LE(16,16);buffer.writeUInt16LE(1,20);buffer.writeUInt16LE(1,22);buffer.writeUInt32LE(rate,24);buffer.writeUInt32LE(rate*2,28);buffer.writeUInt16LE(2,32);buffer.writeUInt16LE(16,34);buffer.write('data',36);buffer.writeUInt32LE(rate*2,40);
 for(let i=0;i<rate;i++)buffer.writeInt16LE(Math.round(Math.sin(i*440*2*Math.PI/rate)*6000),44+i*2);return buffer;
}
const pixel=(image,x,y)=>[...image.data.subarray((y*image.width+x)*4,(y*image.width+x)*4+4)];

test('native ProRes preserves alpha, sample timing and audio, and cancellation releases ownership', {timeout:240000,skip:available?false:'Requires FFmpeg 7+ and ffprobe (MH_FFMPEG / MH_FFPROBE)'}, async t=>{
 const f=await nativeFixture(t,'prores'),project=await f.project('project',source,{'tone.wav':wav()});
 const run=(...args)=>f.run(...args,'--project',project.directory);
 // Allow the same native decoder probe to be built separately when the test
 // environment's temporary-directory settings are incompatible with swiftc.
 let appleProbe=process.platform==='darwin'?process.env.MH_TEST_PRORES_APPLE_PROBE:undefined;
 if(!appleProbe&&process.platform==='darwin'&&spawnSync('xcrun',['--find','swiftc'],{stdio:'ignore'}).status===0){
  appleProbe=join(f.root,'prores-alpha');
  await execute('xcrun',['swiftc',fileURLToPath(new URL('./fixtures/prores-alpha.swift',import.meta.url)),'-o',appleProbe],f.env,f.root);
 }
 const capabilities=await(await fetch(project.url+project.api+'/exports/capabilities')).json();assert.equal(capabilities.proRes,true,JSON.stringify(capabilities));
 const capture=join(f.root,'transparent.png');
 await run('render',capture,'--json','{"alpha":"straight"}');
 const original=PNG.sync.read(await readFile(capture));
 assert.equal(pixel(original,0,0)[3],0,'unpainted canvas must stay transparent');
 assert.deepEqual(pixel(original,12,12),[255,0,0,128]);
 assert.deepEqual(pixel(original,40,12),[0,0,0,255],'authored opaque black is not removed');
 const silent=join(f.root,'silent.mov');
 await run('render',silent,'--json','{"duration":0.1}');
 const silentInfo=JSON.parse(await execute(ffprobe,['-v','error','-show_streams','-of','json',silent],f.env,f.root));
 assert.equal(silentInfo.streams.length,1);assert.equal(silentInfo.streams[0].codec_name,'prores');
 const opaque=join(f.root,'opaque.mov');await run('render',opaque,'--json','{"duration":0.1,"alpha":"none"}');
 const opaqueFrame=join(f.root,'opaque.png');await execute(ffmpeg,['-v','error','-i',opaque,'-frames:v','1','-pix_fmt','rgba',opaqueFrame],f.env,f.root);
 assert.equal(pixel(PNG.sync.read(await readFile(opaqueFrame)),0,0)[3],255);
 const reference=(await run('asset','import',join(project.directory,'tone.wav'))).reference;
 const root=(await run('inspect','--view','full')).document.rootInstanceId;
 await run('audio','edit','--json',JSON.stringify({operation:'add',ownerId:root,asset:reference.$asset,duration:1}));
 for(const [codec,motionBlur] of [['prores-4444',undefined],['prores-4444-xq',undefined],['prores-4444',{shutterAngle:180,samples:8}]]){
  const label=codec+(motionBlur?'-blur':'');
  const path=join(f.root,label+'.mov');
  const result=await run('render',path,'--json',JSON.stringify({codec,fps:30000/1001,duration:.1001,motionBlur}));
  assert.equal(result.saved,true);assert.equal((await run('render','status')).cleanup,'scene-complete');
  const info=JSON.parse(await execute(ffprobe,['-v','error','-show_streams','-of','json',path],f.env,f.root));
  const video=info.streams.find(stream=>stream.codec_type==='video'),audio=info.streams.find(stream=>stream.codec_type==='audio');
  assert.equal(video.codec_name,'prores');assert.equal(video.nb_frames,'3');assert.equal(video.r_frame_rate,'30000/1001');assert(video.pix_fmt.startsWith('yuva444'));
  assert.equal(video.color_primaries,'bt709',JSON.stringify(video));assert.equal(video.color_transfer,'bt709',JSON.stringify(video));assert.equal(video.color_space,'bt709',JSON.stringify(video));
  assert.equal(audio.codec_name,'pcm_s24le');assert.equal(audio.sample_rate,'48000');assert(Math.abs(Number(audio.duration)-.1001)<1/48000);
  const decoded=join(f.root,label+'.png');
  await execute(ffmpeg,['-v','error','-i',path,'-frames:v','1','-pix_fmt','rgba',decoded],f.env,f.root);
  const image=PNG.sync.read(await readFile(decoded));
  assert.equal(pixel(image,0,0)[3],0);
  assert(Math.abs(pixel(image,12,12)[3]-128)<=1,`half alpha: ${pixel(image,12,12)}`);
  assert.deepEqual(pixel(image,40,12),[0,0,0,255]);
  assert(Math.abs(pixel(image,12,36)[0]-115)<=3,`sRGB gray converts to Rec.709: ${pixel(image,12,36)}`);
  if(appleProbe){
   const native=JSON.parse(await execute(appleProbe,[path],f.env,f.root));
   assert.equal(native.minAlpha,0,JSON.stringify(native));assert.equal(native.maxAlpha,255,JSON.stringify(native));
   const at=(x,y)=>native.pixels.find(pixel=>pixel.x===x&&pixel.y===y).rgba;
   assert.equal(at(0,0)[3],0);assert(Math.abs(at(12,12)[3]-128)<=1);assert.equal(at(40,12)[3],255);
  }
 }
 await assert.rejects(run('render',join(f.root,'unsupported.mp4'),'--json','{"alpha":"straight"}'),/alpha/);
 const cancelled=join(f.root,'cancelled.mov');
 const pending=run('render',cancelled,'--json','{"fps":120}');pending.catch(()=>{});
 await f.until(async()=>{const state=await run('render','status');return state?.locked&&state;},'export ownership');
 await run('render','cancel');await assert.rejects(pending,/cancelled/i);
 const state=await run('render','status');assert.equal(state.locked,false);assert.equal(state.phase,'cancelled');
 await assert.rejects(access(cancelled));
 await run('project','rename','Editable after cancellation');
});

test('native ProRes keeps its admitted source snapshot while the live source changes', {timeout:90000,skip:available?false:'Requires FFmpeg 7+ and ffprobe (MH_FFMPEG / MH_FFPROBE)'}, async t=>{
 const f=await nativeFixture(t,'prores-source-conflict'),project=await f.project('project',source);
 const run=(...args)=>f.run(...args,'--project',project.directory);
 const output=join(f.root,'conflicted.mov');
 const pending=run('render',output,'--json','{"fps":120,"width":640,"height":480}');pending.catch(()=>{});
 await f.until(async()=>{
  const state=await run('render','status');return state?.locked&&state.phase==='rendering'&&state.progress?.completed>0&&state;
 },'first captured ProRes frame');
 await writeFile(join(project.directory,'src/project.tsx'),source.replace('rgba(255,0,0,.5)','rgba(0,0,255,.5)'));
 assert.equal((await pending).saved,true);
 const state=await run('render','status');assert.equal(state.locked,false);assert.equal(state.phase,'completed');
 const last=join(f.root,'snapshot-last.png');
 await execute(ffmpeg,['-v','error','-sseof','-0.1','-i',output,'-frames:v','1','-vf','scale=64:48','-pix_fmt','rgba',last],f.env,f.root);
 const red=pixel(PNG.sync.read(await readFile(last)),12,12);
 assert(red[0]>220&&red[2]<20,'the last exported frame must retain the admitted red source');
 await f.until(async()=>{const current=await run('inspect','--view','full');return current.sourceCurrent&&!current.preparing;},'edited source is ready');
 const next=join(f.root,'updated.mov'),nextFrame=join(f.root,'updated.png');
 await run('render',next,'--json','{"duration":0.1}');
 await execute(ffmpeg,['-v','error','-i',next,'-frames:v','1','-pix_fmt','rgba',nextFrame],f.env,f.root);
 const blue=pixel(PNG.sync.read(await readFile(nextFrame)),12,12);
 assert(blue[2]>220&&blue[0]<20,'the next export must use the updated blue source');
 await run('project','rename','Editable after snapshot export');
});
