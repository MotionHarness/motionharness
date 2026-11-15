import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execute,nativeFixture} from './native-harness.mjs';

function tone() {
  const rate=48000,count=rate/2,bytes=Buffer.alloc(44+count*2);
  bytes.write('RIFF');bytes.writeUInt32LE(bytes.length-8,4);bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(rate,24);bytes.writeUInt32LE(rate*2,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);
  bytes.write('data',36);bytes.writeUInt32LE(count*2,40);
  for(let i=0;i<count;i++)bytes.writeInt16LE(Math.round(6000*Math.sin(i*440*2*Math.PI/rate)),44+i*2);
  return bytes;
}

test('shared receipts and marker reuse work through Standard and Pro entry points', {timeout:180000}, async t=>{
  const f=await nativeFixture(t,'shared-receipts');
  for(const type of ['standard','pro']) {
    let project;
    if(type==='standard') {
      project=join(f.root,type);await f.run('new',project);
      await writeFile(join(project,'mh.json'),JSON.stringify({version:3,projectType:type,runtimeVersion:1,entry:'src/scene.js',width:64,height:48,duration:.5,fps:10,audio:[{src:'tone.wav'}]}));
      await writeFile(join(project,'src/scene.js'),`export default ({root})=>({prepareFrame(t){root.style.background=t<.2?'red':'blue'},dispose(){root.replaceChildren()}});`);
      await writeFile(join(project,'tone.wav'),tone());await f.run('open',project);
    } else {
      ({directory:project}=await f.project(type,`import {defineComponent,defineComposition} from '@motionharness/sdk';
        const Scene=defineComponent({id:'scene',parameters:{},component:()=> <div style={{width:'100%',height:'100%',background:'blue'}}/>});
        export default defineComposition({id:'receipts',component:Scene,width:64,height:48,duration:.5,fps:10});`,{'tone.wav':tone()}));
      const state=await f.run('inspect','--view','full','--project',project);
      const imported=await f.run('asset','import',join(project,'tone.wav'),'--project',project);
      await f.run('audio','edit','--json',JSON.stringify({operation:'add',ownerId:state.document.rootInstanceId,asset:imported.reference.$asset,duration:.5}),'--project',project);
    }
    const run=(...args)=>f.run(...args,'--project',project);
    await run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:'request',origin:'user',start:.2,label:'Review',notes:'Review this frame',onResolve:'keep'}]}));
    const markers=await run('marker','list'),request=markers.markers[0];
    assert.equal(markers.markerSnapshot.complete,true);assert.match(markers.readHint,/Reuse this complete project\/version/);
    const frames=await run('preview','--times','[0.1,0.3]');
    assert.equal(frames.complete,true);assert.deepEqual(frames.frames.map(frame=>Object.keys(frame)),[['time','file'],['time','file']]);
    assert.equal(frames.userMarkers.version,markers.markerSnapshot.version,'pending requests still ride on preview receipts');
    const disk=JSON.parse(await readFile(join(resolve(frames.directory),'manifest.json'),'utf8'));
    assert.equal(disk.width,64);assert.equal(disk.height,48);assert.equal(disk.audio,'not-applicable');
    assert.match(disk.studioUrl,/^http:\/\/127\.0\.0\.1:\d+\/projects\//);
    assert(disk.frames.every(frame=>frame.buildId===disk.buildId));
    await run('marker','edit','--json',JSON.stringify({operation:'upsert',markers:[{id:'request',notes:'Changed request'}]}));
    await assert.rejects(run('marker','complete','--json',JSON.stringify({completions:[{id:request.id,requestVersion:request.requestVersion}]})),/instruction changed/);
    const current=(await run('marker','list')).markers[0];
    const completed=await run('marker','complete','--json',JSON.stringify({completions:[{id:current.id,requestVersion:current.requestVersion}]}));
    assert.equal(completed.userMarkers.pendingCount,0,'completion receipt is sufficient; no follow-up list required');
    const output=join(f.root,`${type}.mp4`),receipt=await run('render',output);
    assert.equal(receipt.saved,true);assert.equal(receipt.audio,'included');assert.equal(receipt.buildId,completed.buildId);assert.equal(receipt.revision,completed.revision);
    assert.equal(receipt.width,64);assert.equal(receipt.height,48);assert.equal(receipt.fps,10);assert.equal(receipt.duration,.5);
    const status=await run('render','status');
    assert.equal(status.phase,'completed');assert.equal(status.saved,true);assert.equal(status.locked,false);
    assert.equal(status.id,receipt.id);assert.equal(status.audio,receipt.audio);
    assert.equal(status.preview?.base64,undefined,'CLI status keeps image bytes out of the text response');
    const probe=JSON.parse(await execute('ffprobe',['-v','error','-show_streams','-of','json',output],f.env));
    assert(probe.streams.some(stream=>stream.codec_type==='audio'),'receipt agrees with actual encoded audio');
    const video=probe.streams.find(stream=>stream.codec_type==='video');assert.equal(video.width,receipt.width);assert.equal(video.height,receipt.height);
    await f.run('close',project);
  }
});
