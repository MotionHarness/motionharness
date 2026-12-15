import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir, readFile, writeFile, access} from 'node:fs/promises';
import {join} from 'node:path';
import {nativeFixture, openBrowserPage} from './native-harness.mjs';
import {testTone} from './synthetic-media.mjs';

const duration=30;
const prepare=`if(Math.abs(t-3.14159)<1e-8)throw Error('verification frame failure');if(t>.8)await new Promise(r=>setTimeout(r,80));`;
const standard=`export default({root})=>{root.style.background='#101010';const box=document.createElement('div');box.style.cssText='position:absolute;top:8px;width:16px;height:16px;background:red';root.append(box);return{async prepareFrame(t){${prepare}box.style.left=(4+Math.round(t*8))+'px';},dispose(){root.replaceChildren();}};};`;
const pro=`import{defineComponent,defineComposition,useFrame,useTime}from'@motionharness/sdk';const Scene=defineComponent({id:'scene',parameters:{},component(){const t=useTime();useFrame(async()=>{${prepare}},[t]);return <div style={{width:64,height:48,background:'#101010'}}><div style={{position:'absolute',left:4+Math.round(t*8),top:8,width:16,height:16,background:'red'}}/></div>;}});export default defineComposition({id:'verification',component:Scene,width:64,height:48,duration:${duration},fps:10});`;

for(const type of ['standard','pro'])test(`${type} background frames, clips and mixes preserve paused, frozen and playing Studio through failure/cancellation`,{timeout:180000},async t=>{
  const f=await nativeFixture(t,`background-verification-${type}`);
  f.env.MH_RENDER_ENGINE='chromium';
  let directory;
  if(type==='standard'){
    ({directory}=await f.standardProject('project',{scene:standard,config:{width:64,height:48,duration,fps:10,audio:[{src:'tone.wav',duration:4}]},files:{'tone.wav':testTone(4)},open:false}));
  }else{
    directory=(await f.project('project',pro,{'tone.wav':testTone(4)})).directory;
    const state=await f.run('inspect','--view','full','--project',directory);
    const imported=await f.run('asset','import',join(directory,'tone.wav'),'--project',directory);
    await f.run('audio','edit','--json',JSON.stringify({operation:'add',ownerId:state.document.rootInstanceId,asset:imported.reference.$asset,duration:4}),'--project',directory);
  }
  const session=await f.run('open',directory);
  const run=(...args)=>f.run(...args,'--project',directory);
  const clients=()=>run('studio','sessions');
  const {page}=await openBrowserPage(t,{viewport:{width:1440,height:1000},url:session.url});
  await page.waitForSelector('main[data-preview-current="true"]');
  const user=await f.until(async()=>(await clients()).sessions.find(view=>view.purpose==='interactive'&&view.state?.preview?.displayed),'user Studio');
  const userView=async()=>(await clients()).sessions.find(view=>view.clientId===user.clientId).state;
  assert.equal(user.state.playback.playing,false);
  await run('studio','seek','.6','--client',user.clientId);
  const before=await userView();
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Page.setWebLifecycleState',{state:'frozen'});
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
