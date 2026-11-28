import assert from 'node:assert/strict';
import {test} from 'node:test';
import {chmod,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {nativeFixture,execute} from './native-harness.mjs';
import {PNG} from 'pngjs';
import {grayAv1} from './fixtures/gray-av1.mjs';

const ffmpeg=process.env.MH_BUNDLED_FFMPEG;
const ffprobe=process.env.MH_BUNDLED_FFPROBE;
const source=`import {defineComponent,defineComposition} from '@motionharness/sdk';
const Scene=defineComponent({id:'lgpl-color',parameters:{},component(){return <div style={{width:322,height:182,background:'#808080'}}/>;}});
export default defineComposition({id:'lgpl-color',component:Scene,width:322,height:182,fps:30,duration:1});`;

test('bundled media tools decode AV1 in software and inspect a saved file without a project',{
  timeout:30000,skip:!ffmpeg||!ffprobe?'Requires MH_BUNDLED_FFMPEG / MH_BUNDLED_FFPROBE':false,
},async t=>{
  const f=await nativeFixture(t,'av1-inspection'),input=join(f.root,'gray.ivf'),output=join(f.root,'frame.png');
  await writeFile(input,grayAv1);f.env.MH_FFMPEG=ffmpeg;f.env.MH_FFPROBE=ffprobe;
  const info=await f.run('preview','--file',input,'--time','0','--output',output);
  assert.equal(info.videoCodec,'av1');assert.equal(info.width,64);assert.equal(info.height,48);
  const frame=PNG.sync.read(await readFile(output));
  assert([...frame.data.subarray(0,3)].every(v=>Math.abs(v-128)<=3));
});

test('bundled GPL native MP4 retries hardware failures with libx264/libx265 and preserves even dimensions',{
  timeout:180000,
  skip:process.platform!=='darwin'||!ffmpeg||!ffprobe?'Requires the built macOS bundled tools in MH_BUNDLED_FFMPEG / MH_BUNDLED_FFPROBE':false,
},async t=>{
  const version=await execute(ffmpeg,['-version'],process.env);
  assert(version.includes('--enable-gpl'));assert(version.includes('--enable-libx264'));assert(version.includes('--enable-libx265'));
  const f=await nativeFixture(t,'gpl-fallback'),shim=join(f.root,'ffmpeg-shim'),calls=join(f.root,'calls.jsonl');
  await writeFile(shim,`#!/usr/bin/env node
import {spawnSync} from 'node:child_process';
import {appendFileSync} from 'node:fs';
const args=process.argv.slice(2),encoder=args[args.indexOf('-c:v')+1],software=args[args.indexOf('-require_sw')+1]==='1'||encoder==='libx264'||encoder==='libx265';
if(args.includes('-encoders')){console.log(' V..... h264_videotoolbox Apple\\n V..... hevc_videotoolbox Apple\\n V..... libx264 software\\n V..... libx265 software');process.exit(0);}
if(args.includes('color=size=640x360:rate=30'))process.exit(0);
if(args.includes('pipe:0')){appendFileSync(${JSON.stringify(calls)},JSON.stringify({encoder,software})+'\\n');if(!software){console.error('hardware session exhausted');process.exit(1);}}
const result=spawnSync(${JSON.stringify(ffmpeg)},args,{stdio:'inherit'});process.exit(result.status??1);
`);await chmod(shim,0o755);f.env.MH_FFMPEG=shim;f.env.MH_FFPROBE=ffprobe;
  const p=await f.project('project',source);
  for(const [codec,software] of [['h264','libx264'],['hevc','libx265']]){
    const output=join(f.root,`${codec}.mp4`);
    await f.run('render',output,'--project',p.directory,'--json',JSON.stringify({codec,duration:.1,motionBlur:{shutterAngle:180,samples:2}}));
    const info=JSON.parse(await execute(ffprobe,['-v','error','-show_streams','-of','json',output],f.env));
    const video=info.streams.find(s=>s.codec_type==='video');
    assert.equal(video.codec_name,codec);assert.equal(video.width,322);assert.equal(video.height,182);assert.equal(video.nb_frames,'3');
    assert.equal(video.color_space,'bt709');assert.equal(video.color_transfer,'iec61966-2-1');assert.equal(video.color_range,'tv');
    const pixels=join(f.root,`${codec}.rgb`);
    await execute(ffmpeg,['-v','error','-i',output,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo',pixels],f.env);
    assert((await readFile(pixels)).every(v=>Math.abs(v-128)<=3),'all decoded pixels, including padded right/bottom edges, retain gray');
    const recent=(await readFile(calls,'utf8')).trim().split('\n').map(JSON.parse).slice(-2);
    assert.deepEqual(recent,[{encoder:`${codec}_videotoolbox`,software:false},{encoder:software,software:true}]);
    assert.equal((await f.run('render','status','--project',p.directory)).locked,false);
    const preview=await f.run('preview','--file',output,'--times','[0,0.04]','--contact-sheet','--output-dir',join(f.root,`sheet-${codec}`));
    assert.equal(preview.frames.length,2);assert(preview.contactSheet);
  }
});

test('Windows bundled H.264 and HEVC software encoders work without a hardware device',{
  timeout:60000,skip:process.platform!=='win32'||!ffmpeg||!ffprobe?'Requires the built Windows bundled tools':false,
},async t=>{
  const f=await nativeFixture(t,'windows-software-media');
  for(const [codec,options] of [
    ['h264',['-c:v','libx264','-preset','fast','-crf','18','-pix_fmt','yuv420p']],
    ['hevc',['-c:v','libx265','-preset','fast','-crf','22','-pix_fmt','yuv420p']],
  ]){
    const output=join(f.root,`${codec}.mp4`),pixels=join(f.root,`${codec}.rgb`);
    await execute(ffmpeg,['-v','error','-f','lavfi','-i','color=c=0x808080:size=322x182:rate=30','-frames:v','3',...options,'-b:v','2400000',output],f.env);
    const info=JSON.parse(await execute(ffprobe,['-v','error','-show_streams','-of','json',output],f.env));
    assert.equal(info.streams[0].codec_name,codec);assert.equal(info.streams[0].width,322);assert.equal(info.streams[0].height,182);assert.equal(info.streams[0].nb_frames,'3');
    await execute(ffmpeg,['-v','error','-i',output,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo',pixels],f.env);
    assert((await readFile(pixels)).every(v=>Math.abs(v-128)<=3),'all decoded pixels, including padded right/bottom edges, retain gray');
  }
});
