import assert from 'node:assert/strict';
import {test} from 'node:test';
import {access,chmod,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {nativeFixture,execute} from './native-harness.mjs';

const source=`import {defineComponent,defineComposition} from '@motionharness/sdk';
const Scene=defineComponent({id:'native-color',parameters:{},component(){return <div style={{width:320,height:180,background:'#808080'}}/>;}});
export default defineComposition({id:'native-color',component:Scene,width:320,height:180,fps:30,duration:1});`;

test('native MP4 retains sRGB signaling and falls back after an actual hardware failure', {timeout:120000,skip:process.platform==='win32'?'Executable test shim uses a Unix shebang':false}, async t=>{
 const f=await nativeFixture(t,'ffmpeg-fallback'),shim=join(f.root,'ffmpeg-shim'),calls=join(f.root,'calls.jsonl');
 const encoder=process.platform==='darwin'?'h264_videotoolbox':'h264_nvenc',hevc=encoder.replace('h264','hevc');
 const real=process.env.MH_FFMPEG||'ffmpeg';
 await writeFile(shim,`#!/usr/bin/env node
import {spawnSync} from 'node:child_process';
import {appendFileSync} from 'node:fs';
const args=process.argv.slice(2),encoder=${JSON.stringify(encoder)},hevc=${JSON.stringify(hevc)};
if(args.includes('-encoders')){console.log(' V..... '+encoder+' hardware\\n V..... libx264 software\\n V..... '+hevc+' hardware\\n V..... libx265 software');process.exit(0);}
if(args.includes('color=size=640x360:rate=30'))process.exit(0);
if(args.includes('image2pipe')||args.includes('rawvideo')){const chosen=args[args.indexOf('-c:v')+1];appendFileSync(${JSON.stringify(calls)},JSON.stringify(chosen)+'\\n');if(chosen===encoder||chosen===hevc){console.error('hardware encoder exhausted');process.exit(1);}}
const result=spawnSync(${JSON.stringify(real)},args,{stdio:'inherit'});process.exit(result.status??1);
`);await chmod(shim,0o755);f.env.MH_FFMPEG=shim;
 const slowSource=source.replace('defineComponent,defineComposition','defineComponent,defineComposition,useFrame,useTime')
  .replace('component(){return','component(){const time=useTime();useFrame(async()=>{await new Promise(resolve=>setTimeout(resolve,150));},[time]);return');
 const p=await f.project('project',slowSource),output=join(f.root,'fallback.mp4');
 await f.run('render',output,'--json','{"duration":0.1}', '--project',p.directory);
 assert.deepEqual((await readFile(calls,'utf8')).trim().split('\n').map(JSON.parse),[encoder,'libx264']);
 const info=JSON.parse(await execute(process.env.MH_FFPROBE||'ffprobe',['-v','error','-show_streams','-of','json',output],f.env));
 const video=info.streams.find(stream=>stream.codec_type==='video');
 assert.equal(video.nb_frames,'3');assert.equal(video.color_space,'bt709');assert.equal(video.color_primaries,'bt709');assert.equal(video.color_transfer,'iec61966-2-1');assert.equal(video.color_range,'tv');
 const pixels=join(f.root,'decoded.rgb');await execute(real,['-v','error','-i',output,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo',pixels],f.env);
 const rgb=await readFile(pixels);assert([...rgb.subarray(0,3)].every(value=>Math.abs(value-128)<=3),'sRGB gray must not receive ProRes transfer conversion');
 assert.equal((await f.run('render','status','--project',p.directory)).locked,false);
 const blurred=join(f.root,'blurred-fallback.mp4');
 await f.run('render',blurred,'--json',JSON.stringify({duration:.1,motionBlur:{shutterAngle:180,samples:8}}),'--project',p.directory);
 assert.deepEqual((await readFile(calls,'utf8')).trim().split('\n').map(JSON.parse),[encoder,'libx264',encoder,'libx264']);
 const blurPixels=join(f.root,'blurred.rgb');await execute(real,['-v','error','-i',blurred,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo',blurPixels],f.env);
 assert([...(await readFile(blurPixels)).subarray(0,3)].every(value=>Math.abs(value-128)<=3));
 const realEncoders=await execute(real,['-hide_banner','-encoders'],process.env);
 if(/\blibx265\b/.test(realEncoders)){
  const hevcFile=join(f.root,'fallback-hevc.mp4');await f.run('render',hevcFile,'--json','{"codec":"hevc","duration":0.1}', '--project',p.directory);
  assert.deepEqual((await readFile(calls,'utf8')).trim().split('\n').map(JSON.parse).slice(-2),[hevc,'libx265']);
  const probe=JSON.parse(await execute(process.env.MH_FFPROBE||'ffprobe',['-v','error','-show_streams','-of','json',hevcFile],f.env));
  assert.equal(probe.streams[0].codec_name,'hevc');assert.equal(probe.streams[0].codec_tag_string,'hvc1');assert.equal(probe.streams[0].color_transfer,'iec61966-2-1');
 }

});

test('missing FFmpeg fails video explicitly while PNG and project editing remain available', {timeout:90000}, async t=>{
 const f=await nativeFixture(t,'missing-ffmpeg');f.env.MH_FFMPEG=join(f.root,'missing-ffmpeg');
 const p=await f.project('project',source),output=join(f.root,'missing.mp4');
 await assert.rejects(f.run('render',output,'--json','{"duration":0.1}', '--project',p.directory),/MP4 export requires FFmpeg/);
 await assert.rejects(access(output));
 assert.equal((await f.run('render','status','--project',p.directory)).locked,false);
 await f.run('project','rename','Still editable','--project',p.directory);
 assert.equal((await f.run('render',join(f.root,'frame.png'),'--project',p.directory)).saved,true);
});
