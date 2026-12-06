import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir, readFile, writeFile, access} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {findBrowserExecutable} from '../../../scripts/browser-executable.mjs';
import {nativeFixture} from './native-harness.mjs';

function tone() {
  const rate=48000, samples=rate*4, wav=Buffer.alloc(44+samples*2);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
  wav.write('data',36);wav.writeUInt32LE(samples*2,40);
  for(let i=0;i<samples;i++)wav.writeInt16LE(Math.round(Math.sin(i*440*2*Math.PI/rate)*4096),44+i*2);
  return wav;
}

// The off-grid failure time is never reached by normal 10 FPS playback. The
// delay makes an owned export cancellable without changing the user's source.
// Leave time for two background commands before once-through playback ends;
// their wall time is independent of the short ranges they render.
const duration=30;
const prepare=`if(Math.abs(t-3.14159)<1e-8)throw Error('verification frame failure');if(t>.8)await new Promise(r=>setTimeout(r,80));`;
const standard=`export default({root})=>{root.style.background='#101010';const box=document.createElement('div');box.style.cssText='position:absolute;top:8px;width:16px;height:16px;background:red';root.append(box);return{async prepareFrame(t){${prepare}box.style.left=(4+Math.round(t*8))+'px';},dispose(){root.replaceChildren();}};};`;
const pro=`import{defineComponent,defineComposition,useFrame,useTime}from'@motionharness/sdk';const Scene=defineComponent({id:'scene',parameters:{},component(){const t=useTime();useFrame(async()=>{${prepare}},[t]);return <div style={{width:64,height:48,background:'#101010'}}><div style={{position:'absolute',left:4+Math.round(t*8),top:8,width:16,height:16,background:'red'}}/></div>;}});export default defineComposition({id:'verification',component:Scene,width:64,height:48,duration:${duration},fps:10});`;

for(const type of ['standard','pro'])test(`${type} background frames, clips and mixes preserve paused, frozen and playing Studio through failure/cancellation`,{timeout:180000},async t=>{
  const f=await nativeFixture(t,`background-verification-${type}`);
  let directory;
  if(type==='standard'){
    directory=join(f.root,'project');await f.run('new',directory);
    await writeFile(join(directory,'tone.wav'),tone());
    await writeFile(join(directory,'mh.json'),JSON.stringify({version:3,projectType:'standard',runtimeVersion:1,entry:'src/scene.js',width:64,height:48,duration,fps:10,audio:[{src:'tone.wav',duration:4}]}));
    await writeFile(join(directory,'src/scene.js'),standard);
  }else{
    directory=(await f.project('project',pro,{'tone.wav':tone()})).directory;
    const state=await f.run('inspect','--view','full','--project',directory);
    const imported=await f.run('asset','import',join(directory,'tone.wav'),'--project',directory);
    await f.run('audio','edit','--json',JSON.stringify({operation:'add',ownerId:state.document.rootInstanceId,asset:imported.reference.$asset,duration:4}),'--project',directory);
  }
  const session=await f.run('open',directory);
  const run=(...args)=>f.run(...args,'--project',directory);
  const clients=()=>run('studio','sessions');
  const browser=await chromium.launch({executablePath:findBrowserExecutable(),headless:true});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  await page.goto(session.url);await page.waitForSelector('main[data-preview-current="true"]');
  const user=await f.until(async()=>(await clients()).sessions.find(view=>view.purpose==='interactive'&&view.state?.preview?.displayed),'user Studio');
  const userView=async()=>(await clients()).sessions.find(view=>view.clientId===user.clientId).state;
  assert.equal(user.state.playback.playing,false);
  await run('studio','seek','.6','--client',user.clientId);
  const before=await userView();
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Page.setWebLifecycleState',{state:'frozen'});
  // Removing the fixture opt-out proves the commands remain headless on their
  // own. A platform opener failure makes unexpected desktop opening observable.
  delete f.env.MH_NO_BROWSER;
  if(process.platform!=='win32'){
    const bin=join(f.root,'bin');await mkdir(bin);
    await writeFile(join(bin,process.platform==='darwin'?'open':'xdg-open'),'#!/bin/sh\nexit 99\n',{mode:0o755});
    f.env.PATH=`${bin}:${f.env.PATH}`;
  }
  const preview=join(f.root,'poses');
  assert.equal((await run('preview','--times','[0.6,0.2,0.6]','--output-dir',preview,'--contact-sheet')).complete,true);
  const manifest=JSON.parse(await readFile(join(preview,'manifest.json'),'utf8'));
  assert.deepEqual(manifest.frames.map(frame=>frame.time),[.6,.2,.6]);
  assert.deepEqual(await readFile(join(preview,'frame-0000.png')),await readFile(join(preview,'frame-0002.png')));
  assert.notDeepEqual(await readFile(join(preview,'frame-0000.png')),await readFile(join(preview,'frame-0001.png')));
  const clip=join(f.root,'clip.mp4');
  assert.equal((await run('render',clip,'--json','{"start":0.2,"duration":0.4}')).saved,true);
  const info=await run('preview','--file',clip,'--check-playback');
  assert.equal(info.playback.completed,true);assert.equal(info.playback.audioOutput,'suppressed');
  assert.deepEqual([info.width,info.height,info.fps,info.frameCount,info.audio],[64,48,10,4,'included']);
  assert.equal(typeof info.audioLevel?.peakDb,'number');
  assert(info.audioLevel.peakDb>-40,'the clip includes the project mix');
  const mix=join(f.root,'mix.wav');
  await run('render',mix,'--json','{"start":0.2,"duration":0.4}');
  const wav=await readFile(mix);
  assert.equal(wav.readUInt32LE(24),48000);assert.equal(wav.readUInt16LE(22),2);assert.equal(wav.readUInt16LE(34),24);
  assert.equal(wav.length,44+19200*6);assert(wav.subarray(44).some(byte=>byte!==0));
  const mixInfo=await run('preview','--file',mix);assert.equal(mixInfo.duration,.4);
  for(const key of ['playback','viewport','timeline','selection'])assert.deepEqual((await userView())[key],before[key],`background work changed user ${key}`);
  await cdp.send('Page.setWebLifecycleState',{state:'active'});
  await f.until(async()=>(await clients()).sessions.find(view=>view.clientId===user.clientId)?.state?.preview?.displayed,'resumed user Studio');

  await assert.rejects(run('preview','--time','3.14159','--output',join(f.root,'failed.png')),/verification frame failure/);
  await assert.rejects(run('render',join(f.root,'failed.apng'),'--json','{"start":3.14159,"duration":0.01}'),/verification frame failure/);
  assert.equal((await run('render','status')).locked,false,'a failed export retires its workers before releasing the slot');
  await assert.rejects(access(join(f.root,'failed.apng')),{code:'ENOENT'});
  const cancelled=join(f.root,'cancelled.zip');
  const rendering=run('render',cancelled,'--owner','background-verification','--json','{"start":0.9,"duration":2,"fps":30}');
  const stopped=assert.rejects(rendering,/cancelled/i);
  const own=await f.until(async()=>{const job=await run('render','status');return job.locked&&job.progress?.completed>0&&job;},'owned export has written a frame');
  assert.equal(own.owner,'background-verification');
  await run('render','cancel');await stopped;
  assert.equal((await run('render','status')).locked,false);await assert.rejects(access(cancelled),{code:'ENOENT'});
  assert.equal((await run('render',join(f.root,'recovered.png'),'--json','{"start":0.2}')).saved,true);
  for(const key of ['playback','viewport','timeline','selection'])assert.deepEqual((await userView())[key],before[key],`failure/cancellation changed user ${key}`);

  await page.locator('.studio-transport-play').click();
  await f.until(async()=>{const view=await userView();return view.playback.playing&&!view.playback.starting&&view.playback.time>.6;},'user-started audio playback');
  await run('preview','--time','.2','--output',join(f.root,'while-playing.png'));
  await run('render',join(f.root,'while-playing.apng'),'--json','{"duration":0.2}');
  const afterBackground=(await userView()).playback;
  assert.equal(afterBackground.playing,true,`background checks do not stop user-started playback: ${JSON.stringify(afterBackground)}`);
  await page.locator('.studio-transport-play').click();
  await page.close();
  await f.until(async()=>!(await clients()).sessions.some(view=>view.purpose==='interactive'),'user closes Studio');
  assert.equal((await run('preview','--times','[0.2]')).complete,true);
  assert.equal((await clients()).sessions.some(view=>view.purpose==='interactive'),false,'background checks leave a closed Studio closed');
});
