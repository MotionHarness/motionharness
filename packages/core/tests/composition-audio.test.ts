import {afterEach,describe,expect,it,vi} from 'vitest';
import {createElement} from 'react';
import {defineAudioComponent,defineComponent,defineComposition,discoverComposition,field,Instance,type InstanceReference} from '@motionharness/sdk';
import {createCompositionDocument,editCompositionTimeRemap,editCompositionAudio,editCompositionTiming,editCompositionParameter} from '../src/composition/document.js';
import {editCompositionAssetLibrary} from '../src/composition/asset-library.js';
import {createCompositionAudio,createCompositionAudioPlayer} from '../src/composition/audio.js';
function duplicateAndTrim(doc:import('../src/composition/document.js').CompositionDocument,schema:import('@motionharness/sdk').CompositionSchema,id:string,cut:number){
 const timing=doc.instances[id].timing;
 let next=editCompositionAudio(doc,schema,{operation:'duplicate',instanceId:id,expectedRevision:doc.revision});
 const right=next.instances[next.rootInstanceId].sounds!.at(-1)!.$instance;
 next=editCompositionTiming(next,schema,{instanceId:id,timing:{...timing,duration:cut-timing.start},expectedRevision:next.revision});
 return editCompositionTiming(next,schema,{instanceId:right,timing:{start:cut,offset:(timing.offset??0)+cut-timing.start,duration:timing.duration!-(cut-timing.start)},expectedRevision:next.revision});
}
function fixture(){
  const asset={$asset:'a'.repeat(64),kind:'audio' as const,name:'speech.wav'};
  const Sound=defineAudioComponent({id:'sound',asset});
  const Group=defineComponent({id:'group',parameters:{sound:field.component({label:'Voice',component:Sound})},component:({sound})=>createElement(Instance,{value:sound})});
  const composition=defineComposition({id:'audio',component:Group,width:100,height:100,fps:30,duration:3});
  const schema=discoverComposition(composition),document=createCompositionDocument(schema);
  const id=(document.instances[document.rootInstanceId].values.sound as InstanceReference).$instance;
  const samples=Float32Array.from({length:144000},(_,i)=>Math.sin(i*2*Math.PI*220/48000)*.5);
  const buffer={sampleRate:48000,numberOfChannels:1,length:samples.length,duration:3,getChannelData:()=>samples} as unknown as AudioBuffer;
  return {schema,document,id,composition,Sound,resources:{audio:async()=>buffer},buffer};
}
it.each(['parameter','library'] as const)('resets source track on %s replacement but preserves it when selecting the same original',route=>{
 const {schema,document,id}=fixture(),original=document.instances[id].values.asset as import('@motionharness/sdk').AssetReference;
 document.instances[id].values.stream=2;
 const replace=(value:typeof original)=>route==='parameter'
  ?editCompositionParameter(document,schema,{instanceId:id,parameter:'asset',value,expectedRevision:document.revision})
  :editCompositionAssetLibrary(document,schema,{operation:'replace',assetId:original.$asset,replacement:value,expectedRevision:document.revision});
 expect(replace(original).instances[id].values.stream).toBe(2);
 const changed=replace({...original,$asset:'b'.repeat(64)});
 expect(changed.instances[id].values.stream).toBe(0);
 expect(changed.instances[id].values.asset).toMatchObject({$asset:'b'.repeat(64)});
 expect(document.instances[id].values.stream).toBe(2);
});
describe('shared audio execution',()=>{
  it('preserves output under arbitrary chunking, maps group and sound once, and freezes to silence',async()=>{
    const {schema,document,id,resources}=fixture();
    const doc=editCompositionTimeRemap(document,schema,{instanceId:document.rootInstanceId,remap:{keyframes:[{time:0,value:0},{time:1,value:2},{time:2,value:2},{time:3,value:0}]},expectedRevision:0});
    const audio=createCompositionAudio(doc,schema,resources);
    const a=await audio.render(.2,.04),b=await audio.render(.2,.02),c=await audio.render(.22,.02);
    expect(a.channels[0]).toHaveLength(1920);
    for(let i=0;i<1920;i++)expect(Math.abs(a.channels[0][i]-(i<960?b.channels[0][i]:c.channels[0][i-960]))).toBeLessThan(1e-6);
    expect((await audio.render(1.2,.02)).channels[0].every(value=>value===0)).toBe(true);
    for(const start of [.2,1.2,2.7]){
      const ranged=createCompositionAudio(doc,schema,resources,{range:{start,duration:.02}});
      expect((await ranged.render(start,.02)).channels).toEqual((await audio.render(start,.02)).channels);
    }
    expect(doc.instances[id].timeRemap).toBeUndefined();
  });
  it('returns exact sample length for offline pitch preservation and retains audible data',async()=>{
    const {schema,document,id,resources}=fixture();document.instances[id].values.pitchMode='preserve';
    document.settings.duration=2.8;
    const doc=editCompositionTimeRemap(document,schema,{instanceId:document.rootInstanceId,remap:{keyframes:[{time:0,value:0},{time:2.8,value:3}]},expectedRevision:0});
    const audio=createCompositionAudio(doc,schema,resources),chunk=await audio.render(0,2.8);
    expect(chunk.channels[0]).toHaveLength(134400);
    expect(chunk.channels[0].every(Number.isFinite)).toBe(true);
    expect(chunk.channels[0].some(value=>value!==0)).toBe(true);
  });
  it('keeps identical PCM when a linear interval gets a redundant anchor',async()=>{
    const {schema,document,id,resources}=fixture();document.instances[id].values.pitchMode='preserve';document.settings.duration=2.8;
    const render=async(points:{time:number;value:number}[])=>createCompositionAudio(editCompositionTimeRemap(document,schema,{instanceId:id,remap:{keyframes:points},expectedRevision:0}),schema,resources).render(0,2.8);
    const a=await render([{time:0,value:0},{time:2.8,value:3}]),b=await render([{time:0,value:0},{time:1.4,value:1.5},{time:2.8,value:3}]);
    expect(b.channels).toEqual(a.channels);
  });
  it('does not prepare unsupported DSP for a persistently muted or non-solo clip',async()=>{
    const {schema,document,id,resources}=fixture();document.instances[id].values.pitchMode='preserve';
    const doc=editCompositionTimeRemap(document,schema,{instanceId:id,remap:{keyframes:[{time:0,value:3},{time:3,value:0}]},expectedRevision:0});
    const spy=vi.spyOn(resources,'audio');doc.instances[id].values.muted=true;
    expect((await createCompositionAudio(doc,schema,resources).render(0,.01)).channels[0].every(x=>x===0)).toBe(true);
    doc.instances[id].values.muted=false;
    await createCompositionAudio(doc,schema,resources,{solo:new Set(['another'])}).prepare();expect(spy).not.toHaveBeenCalled();
  });
  it('uses computed volume at content time and keeps preserved source bounds silent',async()=>{
    const f=fixture();
    const Quiet=defineComponent({id:'quiet',parameters:f.Sound.definition.parameters,audio:f.Sound.definition.audio,
      computed:{gain:{parameter:'volumeDb',evaluate:()=>-40}},component:()=>null});
    const composition=defineComposition({id:'quiet-scene',component:Quiet,width:100,height:100,fps:30,duration:3});
    const schema=discoverComposition(composition),document=createCompositionDocument(schema);
    const quiet=await createCompositionAudio(document,schema,f.resources,{composition}).render(.5,.01);
    const normal=await createCompositionAudio(f.document,f.schema,f.resources).render(.5,.01);
    expect(Math.max(...quiet.channels[0])).toBeCloseTo(Math.max(...normal.channels[0])/100,6);
    f.document.instances[f.id].values.pitchMode='preserve';f.document.instances[f.id].values.startFrom=2.5;
    const beyond=await createCompositionAudio(f.document,f.schema,f.resources).render(.5,.02);
    expect(beyond.channels[0].every(x=>x===0)).toBe(true);
  });
  it('evaluates looping boolean controls through the ordinary parameter rules',async()=>{
    const {schema,document,id,resources}=fixture();schema.components.sound.parameters.muted.animatable=true;
    document.instances[id].tracks.muted={loop:{start:0,end:1,mode:'repeat'},keyframes:[{id:'m0',time:0,value:false,easing:'step-start'},{id:'m1',time:.5,value:true,easing:'linear'}]};
    const audio=createCompositionAudio(document,schema,resources);
    expect((await audio.render(.7,.01)).channels[0].every(x=>x===0)).toBe(true);
    expect((await audio.render(1.2,.01)).channels[0].some(x=>x!==0)).toBe(true);
  });
  it('keeps constant PCM level across short anchors including slow segments',async()=>{
    const {schema,document,id,resources,buffer}=fixture();buffer.getChannelData(0).fill(.5);document.settings.duration=1;document.instances[id].values.pitchMode='preserve';
    for(const rate of [.5,3]){
      const doc=editCompositionTimeRemap(document,schema,{instanceId:id,expectedRevision:0,remap:{keyframes:[{time:0,value:0},{time:.015,value:.03},{time:.025,value:.03+.01*rate},{time:1,value:1}]}});
      const out=await createCompositionAudio(doc,schema,resources).render(.018,.004);
      for(const value of out.channels[0])expect(value).toBeCloseTo(.5/Math.sqrt(2),4);
    }
  });
  it('rejects unsupported pitch preservation instead of silently changing pitch',async()=>{
    const {schema,document,id,resources}=fixture();document.instances[id].values.pitchMode='preserve';
    const doc=editCompositionTimeRemap(document,schema,{instanceId:id,remap:{keyframes:[{time:0,value:3},{time:3,value:0}]},expectedRevision:0});
    await expect(createCompositionAudio(doc,schema,resources).prepare()).rejects.toThrow('保持音高');
  });
});
describe('audio playback lifecycle',()=>{
  afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
  it.each([[.415,.925],[.41501,1.234567],[.41502,1.234576]])('plays %s–%s once with exact transport boundaries and bounded PCM samples',async(from,end)=>{
    vi.useFakeTimers();let context:any;const stopped=vi.fn(),starts:number[]=[];
    class Context {
      currentTime=0;destination={};constructor(){context=this;}async resume(){}async close(){}
      createGain(){return {gain:{value:1,setTargetAtTime(){}},connect(){},disconnect(){}};}
      createChannelSplitter(){return {connect(){},disconnect(){}};}
      createAnalyser(){return {fftSize:2048,getFloatTimeDomainData(){},disconnect(){}};}
      createBuffer(_:number,length:number){return {getChannelData:()=>new Float32Array(length)};}
      createBufferSource(){return {buffer:null,playbackRate:{value:1},onended:null,connect(){},disconnect(){},start(time:number){starts.push(time);},stop:stopped};}
    }
    vi.stubGlobal('AudioContext',Context);
    const render=vi.fn(async(_:number,duration:number)=>({sampleRate:48000,channels:[new Float32Array(Math.round(duration*48000)),new Float32Array(Math.round(duration*48000))]}));
    const player=createCompositionAudioPlayer(),failed=vi.fn();
    await player.play({sampleRate:48000,numberOfChannels:2,instanceIds:['a'],prepare:async()=>{},render},from,end,failed,{once:true});
    expect(player.time).toBe(from);
    for(let i=0;i<40;i++){context.currentTime+=.04;await vi.advanceTimersByTimeAsync(40);}
    const firstSample=Math.round(from*48000)/48000,lastSample=Math.round(end*48000)/48000;
    expect(render.mock.calls[0][0]).toBe(firstSample);
    expect(render.mock.calls.every(([at,length])=>at>=firstSample&&at+length<=lastSample+1e-9)).toBe(true);
    expect(render.mock.calls.reduce((sum,[,length])=>sum+length,0)).toBeCloseTo(lastSample-firstSample);
    expect(player.time).toBe(end);expect(failed).not.toHaveBeenCalled();
    player.stop();expect(player.time).toBe(end);expect(stopped).toHaveBeenCalledTimes(starts.length);
    await player.dispose();
  });
  it('ignores a rejected old render after a seek has started a new playback',async()=>{
    vi.useFakeTimers();let calls=0,rejectOld!:(error:Error)=>void;const failed=vi.fn();
    class Context {
      createGain(){return {gain:{value:1,setTargetAtTime(){}},connect(){},disconnect(){}};}
      createChannelSplitter(){return {connect(){},disconnect(){}};}
      createAnalyser(){return {fftSize:2048,getFloatTimeDomainData(data:Float32Array){data.fill(0);},disconnect(){}};}
currentTime=0;destination={};async resume(){}async close(){}createBuffer(_:number,length:number){return {getChannelData:()=>new Float32Array(length)};}createBufferSource(){return {buffer:null,playbackRate:{value:1},onended:null,connect(){},disconnect(){},start(){},stop(){}};}}
    vi.stubGlobal('AudioContext',Context);
    const chunk=(duration:number)=>({sampleRate:48000,channels:[new Float32Array(Math.round(duration*48000)),new Float32Array(Math.round(duration*48000))]});
    const audio={sampleRate:48000,numberOfChannels:2,instanceIds:['a'],prepare:async()=>{},render:async(_:number,duration:number)=>++calls===2?await new Promise<ReturnType<typeof chunk>>((_,reject)=>{rejectOld=reject;}):chunk(duration)};
    const player=createCompositionAudioPlayer(),old=player.play(audio,0,1,failed);
    for(let i=0;i<10&&!rejectOld;i++)await Promise.resolve();
    expect(rejectOld).toBeDefined();await player.play(audio,.5,1,failed);expect(player.running).toBe(true);
    rejectOld(new Error('superseded'));await old;expect(player.running).toBe(true);expect(failed).not.toHaveBeenCalled();await player.dispose();
  });
  it('prebuffers before starting its clock and never starts expired chunks in a burst',async()=>{
    vi.useFakeTimers();let context:any;const starts:{time:number;now:number;length:number}[]=[];
    class Context {
      createGain(){return {gain:{value:1,setTargetAtTime(){}},connect(){},disconnect(){}};}
      createChannelSplitter(){return {connect(){},disconnect(){}};}
      createAnalyser(){return {fftSize:2048,getFloatTimeDomainData(data:Float32Array){data.fill(0);},disconnect(){}};}

      currentTime=0;destination={};constructor(){context=this;}async resume(){}async close(){}
      createBuffer(_:number,length:number){return {length,getChannelData:()=>new Float32Array(length)};}
      createBufferSource(){return {buffer:null as any,playbackRate:{value:1},onended:null,connect(){},disconnect(){},start(time:number){starts.push({time,now:context.currentTime,length:this.buffer.length});},stop(){}};}
    }
    vi.stubGlobal('AudioContext',Context);let calls=0;
    const render=async(_:number,duration:number)=>{context.currentTime+=calls++===0?2:.08;return {sampleRate:48000,channels:[new Float32Array(Math.round(duration*48000)),new Float32Array(Math.round(duration*48000))]};};
    const player=createCompositionAudioPlayer(),failed=vi.fn();
    await player.play({sampleRate:48000,numberOfChannels:2,instanceIds:['a'],prepare:async()=>{},render},0,1,failed);
    expect(starts[0].time).toBeCloseTo(2.04);expect(starts.every(s=>s.time>=s.now)).toBe(true);
    for(let i=1;i<starts.length;i++)expect(starts[i].time+1e-8).toBeGreaterThanOrEqual(starts[i-1].time+starts[i-1].length/48000);
    expect(failed).not.toHaveBeenCalled();await player.dispose();
  });
  it('keeps scheduling through multiple loops after a non-grid seek and releases all sources',async()=>{
    vi.useFakeTimers();const started:number[]=[],stopped:number[]=[];let context:any;
    class Context {
      createGain(){return {gain:{value:1,setTargetAtTime(){}},connect(){},disconnect(){}};}
      createChannelSplitter(){return {connect(){},disconnect(){}};}
      createAnalyser(){return {fftSize:2048,getFloatTimeDomainData(data:Float32Array){data.fill(0);},disconnect(){}};}

      currentTime=0;destination={};
      constructor(){context=this;}
      async resume(){} async close(){}
      createBuffer(_:number,length:number){return {getChannelData:()=>new Float32Array(length)};}
      createBufferSource(){const index=started.length;return {buffer:null,playbackRate:{value:1},onended:null,connect(){},disconnect(){},start(time:number){started.push(time);},stop(){stopped.push(index);}};}
    }
    vi.stubGlobal('AudioContext',Context);
    const render=vi.fn(async(_:number,duration:number)=>({sampleRate:48000,channels:[new Float32Array(Math.round(duration*48000)),new Float32Array(Math.round(duration*48000))]}));
    const player=createCompositionAudioPlayer(),failed=vi.fn();
    await player.play({sampleRate:48000,numberOfChannels:2,instanceIds:['a'],prepare:async()=>{},render},.123456,1,failed);
    for(let i=0;i<80;i++){context.currentTime+=.04;await vi.advanceTimersByTimeAsync(40);}
    expect(started.at(-1)).toBeGreaterThan(3);expect(failed).not.toHaveBeenCalled();
    expect(render.mock.calls.every(([,duration])=>duration*48000>=.999)).toBe(true);
    const count=started.length;player.stop();await vi.advanceTimersByTimeAsync(400);
    expect(started).toHaveLength(count);expect(stopped).toHaveLength(count);await player.dispose();
  });
});

describe('native sound ownership and edits',()=>{
  it('adds a sound to an existing visual component without changing its source',async()=>{
    const {editCompositionAudio,compositionInstanceOwners,instanceLocalTime}=await import('../src/composition/document.js');
    const {compositionAssetUsages}=await import('../src/composition/asset-library.js');
    const Visual=defineComponent({id:'visual',parameters:{},component:()=>null});
    const schema=discoverComposition(defineComposition({id:'native-audio',component:Visual,width:100,height:100,fps:30,duration:3}));
    const empty=createCompositionDocument(schema),asset={$asset:'a'.repeat(64),kind:'audio' as const,name:'voice.wav'};
    expect(compositionAssetUsages(empty,schema)).toHaveLength(0);
    const added=editCompositionAudio(empty,schema,{operation:'add',ownerId:empty.rootInstanceId,asset,duration:3,expectedRevision:0});
    const id=added.instances[added.rootInstanceId].sounds![0].$instance;
    expect(added.version).toBe(2);expect(compositionInstanceOwners(added,schema).get(id)).toBe(empty.rootInstanceId);
    const mapped=editCompositionTimeRemap(added,schema,{instanceId:added.rootInstanceId,expectedRevision:added.revision,remap:{keyframes:[{time:0,value:0},{time:3,value:1.5}]}});
    expect(instanceLocalTime(mapped,schema,id,2)).toBe(1);expect(compositionAssetUsages(mapped,schema)).toHaveLength(1);
    const removed=editCompositionAudio(mapped,schema,{operation:'remove',instanceId:id,expectedRevision:mapped.revision});
    expect(compositionAssetUsages(removed,schema)).toHaveLength(0);expect(removed.instances[removed.rootInstanceId].sounds).toBeUndefined();
  });
  it('duplicates and trims remapped sounds without changing their source playback',async()=>{
    const {editCompositionAudio}=await import('../src/composition/document.js');
    const {buffer}=fixture();buffer.getChannelData(0).fill(.5);
    const Visual=defineComponent({id:'split-scene',parameters:{},component:()=>null});
    const schema=discoverComposition(defineComposition({id:'split-audio',component:Visual,width:100,height:100,fps:30,duration:3}));let doc=createCompositionDocument(schema);
    doc=editCompositionAudio(doc,schema,{operation:'add',ownerId:doc.rootInstanceId,asset:{$asset:'a'.repeat(64),kind:'audio',name:'voice.wav'},duration:3,expectedRevision:0});
    const id=doc.instances[doc.rootInstanceId].sounds![0].$instance;
    doc=editCompositionTimeRemap(doc,schema,{instanceId:id,expectedRevision:doc.revision,remap:{keyframes:[{time:0,value:0},{time:1,value:1.2},{time:3,value:2.8}]}});
    const before=await createCompositionAudio(doc,schema,{audio:async()=>buffer}).render(0,3);
    const split=duplicateAndTrim(doc,schema,id,1.4);
    const after=await createCompositionAudio(split,schema,{audio:async()=>buffer}).render(0,3);
    expect(after.channels).toEqual(before.channels);
    const other=split.instances[split.instances[split.rootInstanceId].sounds![1].$instance];
    expect(other.timeRemap?.keyframes.map(k=>k.id)).not.toEqual(doc.instances[id].timeRemap?.keyframes.map(k=>k.id));
  });
});

it('preserves pitch-processing context across copying, trimming and random render blocks',async()=>{
 const {editCompositionAudio,editCompositionTiming}=await import('../src/composition/document.js');
 const Visual=defineComponent({id:'pitch-cuts',parameters:{},component:()=>null});const schema=discoverComposition(defineComposition({id:'pitch-cut-audio',component:Visual,width:100,height:100,fps:30,duration:9}));
 let doc=createCompositionDocument(schema);doc=editCompositionAudio(doc,schema,{operation:'add',ownerId:doc.rootInstanceId,asset:{$asset:'a'.repeat(64),kind:'audio',name:'voice.wav'},duration:9,expectedRevision:doc.revision});
 const id=doc.instances[doc.rootInstanceId].sounds![0].$instance;doc.instances[id].values.pitchMode='preserve';
 doc=editCompositionTimeRemap(doc,schema,{instanceId:id,expectedRevision:doc.revision,remap:{keyframes:[{time:0,value:0},{time:4,value:5},{time:9,value:8}]}});
 const samples=Float32Array.from({length:48000*10},(_,i)=>Math.sin(i*2*Math.PI*(i<200000?220:330)/48000)*.5);
 const buffer={sampleRate:48000,numberOfChannels:1,length:samples.length,duration:10,getChannelData:()=>samples} as unknown as AudioBuffer,resources={audio:async()=>buffer};
 const before=createCompositionAudio(doc,schema,resources),split=duplicateAndTrim(doc,schema,id,4.005);
 const after=createCompositionAudio(split,schema,resources);
 const trimmed=editCompositionTiming(doc,schema,{instanceId:id,timing:{start:4.005,offset:4.005,duration:4.495},expectedRevision:doc.revision});
 const trimAudio=createCompositionAudio(trimmed,schema,resources);
 for(const start of [7.94,4.005,3.96,1.25]){
  const a=await before.render(start,.08),b=await after.render(start,.08);
  for(let i=0;i<a.channels[0].length;i++)expect(b.channels[0][i]).toBeCloseTo(a.channels[0][i],6);
  if(start>=4.005){const c=await trimAudio.render(start,.08);for(let i=0;i<a.channels[0].length;i++)expect(c.channels[0][i]).toBeCloseTo(a.channels[0][i],6);}
 }
});

it('links video media time once and keeps identical audio when unlinked',async()=>{
 const {defineMediaComponent}=await import('@motionharness/sdk');const {editCompositionAudio,editCompositionParameter}=await import('../src/composition/document.js');
 const asset={$asset:'b'.repeat(64),kind:'video' as const,name:'clip.mp4'};
 const Video=defineMediaComponent({id:'video-clock',asset});const Scene=defineComponent({id:'video-scene',parameters:{clip:field.component({label:'Clip',component:Video,timing:{start:.4,duration:2.4}})},component:()=>null});
 const composition=defineComposition({id:'video-audio',component:Scene,width:100,height:100,fps:30,duration:4}),schema=discoverComposition(composition);let doc=createCompositionDocument(schema);
 const video=(doc.instances[doc.rootInstanceId].values.clip as InstanceReference).$instance;doc.instances[video].values.startFrom=.5;doc.instances[video].values.playbackRate=2;doc.instances[video].values.loop=true;
 doc=editCompositionTimeRemap(doc,schema,{instanceId:doc.rootInstanceId,expectedRevision:doc.revision,remap:{keyframes:[{time:0,value:0},{time:4,value:3}]}});
 doc=editCompositionTimeRemap(doc,schema,{instanceId:video,expectedRevision:doc.revision,remap:{keyframes:[{time:0,value:0},{time:2.4,value:1.8}]}});
 doc=editCompositionAudio(doc,schema,{operation:'link-video',instanceId:video,stream:1,expectedRevision:doc.revision});
 const again=editCompositionAudio(doc,schema,{operation:'link-video',instanceId:video,stream:1,expectedRevision:doc.revision});expect(again.instances[video].sounds).toHaveLength(1);
 const id=doc.instances[video].sounds![0].$instance;doc.instances[id].values.fadeIn=1;doc.instances[id].values.fadeOut=.5;const {buffer}=fixture();const audio=vi.fn(async()=>buffer),resources={audio,mediaDuration:()=>3};
 const {createAudioSourceClock}=await import('../src/composition/audio-source.js');const source=createAudioSourceClock(doc,schema,id,composition);
 expect(source.sourceTime(2,3)).toBeCloseTo(.5+((2*.75-.4)*.75)*2);
 const before=await createCompositionAudio(doc,schema,resources,{composition}).render(.2,3);
 expect(audio).toHaveBeenCalledWith(asset,1);
 const detached=editCompositionAudio(doc,schema,{operation:'unlink-video',instanceId:id,expectedRevision:doc.revision});expect(detached.instances[id].linkedVideo).toBeUndefined();
 expect((await createCompositionAudio(detached,schema,resources,{composition}).render(.2,3)).channels).toEqual(before.channels);
 const held=editCompositionParameter(doc,schema,{instanceId:video,parameter:'hold',value:true,expectedRevision:doc.revision});expect((await createCompositionAudio(held,schema,resources,{composition}).render(.2,3)).channels[0].every(x=>x===0)).toBe(true);
 const replaced=editCompositionParameter(doc,schema,{instanceId:video,parameter:'asset',value:{...asset,$asset:'c'.repeat(64)},expectedRevision:doc.revision});expect(replaced.instances[id].values.asset).toEqual(replaced.instances[video].values.asset);
});

it('rejects pitch-preserving loops enabled later and looping source parameter tracks',async()=>{
 const f=fixture();f.document.instances[f.id].values.pitchMode='preserve';f.document.settings.duration=4.5;
 f.document.instances[f.id].tracks.loop={keyframes:[{id:'l0',time:0,value:false,easing:'step-end'},{id:'l1',time:.5,value:true,easing:'linear'}]};
 await expect(createCompositionAudio(f.document,f.schema,f.resources).prepare()).rejects.toThrow('循环素材');
 delete f.document.instances[f.id].tracks.loop;
 f.document.instances[f.id].tracks.playbackRate={loop:{start:0,end:1,mode:'repeat'},keyframes:[{id:'r0',time:0,value:1,easing:'linear'},{id:'r1',time:1,value:2,easing:'linear'}]};
 await expect(createCompositionAudio(f.document,f.schema,f.resources).prepare()).rejects.toThrow('循环的素材时间参数');
});
it('stretches nonlinear windows while preserving all content keys and anchor values',async()=>{
 const {stretchCompositionTime,instanceLocalTime}=await import('../src/composition/document.js');const f=fixture();
 let doc=editCompositionTimeRemap(f.document,f.schema,{instanceId:f.id,remap:{keyframes:[{time:0,value:0},{time:1,value:2},{time:3,value:1}]},expectedRevision:0});doc.instances[f.id].timing={start:.5,offset:.25,duration:2};
 doc.instances[f.id].tracks.volumeDb={keyframes:[{id:'gain',time:1,value:-10,easing:'linear'}]};
 const next=stretchCompositionTime(doc,f.schema,{instanceId:f.id,factor:1.2,expectedRevision:doc.revision});
 expect(next.instances[f.id].timing.duration).toBe(2.4);expect(next.instances[f.id].tracks).toEqual(doc.instances[f.id].tracks);
 for(const elapsed of [0,.2,.8,1.8])expect(instanceLocalTime(next,f.schema,f.id,.5+elapsed*1.2)).toBeCloseTo(instanceLocalTime(doc,f.schema,f.id,.5+elapsed),12);
 const root=stretchCompositionTime(next,f.schema,{instanceId:doc.rootInstanceId,factor:2,expectedRevision:next.revision});expect(root.settings.duration).toBe(6);expect(instanceLocalTime(root,f.schema,doc.rootInstanceId,2)).toBe(1);
});
it('preserves position across device/render failures and ignores obsolete lifecycle callbacks',async()=>{
 vi.useFakeTimers();let current:any,stops=0,failRender=false;
 class Context extends EventTarget {
  state='suspended';currentTime=0;destination={};onstatechange:(()=>void)|null=null;
  constructor(){super();current=this;}async resume(){this.state='running';this.onstatechange?.();}async close(){if(this.state==='closed')throw new Error('InvalidStateError');this.state='closed';this.onstatechange?.();}
  createGain(){return {gain:{value:1,setTargetAtTime(){}},connect(){},disconnect(){}};}createChannelSplitter(){return {connect(){},disconnect(){}};}
  createAnalyser(){return {fftSize:2048,getFloatTimeDomainData(data:Float32Array){data.fill(0);},disconnect(){}};}
  createBuffer(_:number,length:number){return {getChannelData:()=>new Float32Array(length)};}createBufferSource(){return {buffer:null,playbackRate:{value:1},onended:null,connect(){},disconnect(){},start(){},stop(){stops++;}};}
 }
 vi.stubGlobal('AudioContext',Context);
 const failed=vi.fn(),audio={sampleRate:48000,numberOfChannels:2,instanceIds:['a'],prepare:async()=>{},render:async(_:number,duration:number)=>{if(failRender)throw new Error('decode failed');return {sampleRate:48000,channels:[new Float32Array(Math.round(duration*48000)),new Float32Array(Math.round(duration*48000))]};}},player=createCompositionAudioPlayer();
 try{
  await player.play(audio,.7,2,failed);current.currentTime=.44;const obsolete=current.onstatechange;current.state='interrupted';current.onstatechange();expect(player.time).toBeCloseTo(1.1);expect(player.running).toBe(false);expect(stops).toBeGreaterThan(0);expect(failed).toHaveBeenCalledTimes(1);
  await player.play(audio,player.time,2,failed);obsolete();expect(player.running).toBe(true);
  current.currentTime=.88;failRender=true;await vi.advanceTimersByTimeAsync(80);expect(player.time).toBeCloseTo(1.5);expect(failed).toHaveBeenCalledTimes(2);
  current.state='closed';await player.dispose();expect(vi.getTimerCount()).toBe(0);
 }finally{await player.dispose();vi.useRealTimers();vi.unstubAllGlobals();}
});
it('does not mute a sample spanning a reversal halfway through its interval',async()=>{
 const {schema,document,id,buffer}=fixture();buffer.getChannelData(0).fill(1);document.instances[id].values.pitchMode='resample';
 const turn=12000.5/48000,doc=editCompositionTimeRemap(document,schema,{instanceId:id,expectedRevision:0,remap:{keyframes:[{time:0,value:0},{time:turn,value:turn},{time:2*turn,value:0}]}});
 const audio=createCompositionAudio(doc,schema,{audio:async()=>buffer});const chunk=await audio.render(.25,3/48000);
 expect([...chunk.channels[0]]).toEqual([expect.closeTo(Math.SQRT1_2,6),expect.closeTo(Math.SQRT1_2,6),expect.closeTo(Math.SQRT1_2,6)]);
 const single=await audio.render(.25,1/48000);expect(single.channels[0][0]).toBe(chunk.channels[0][0]);
});

it('preserves pitch across hold/resume boundaries and remains silent inside the hold',async()=>{
 const f=fixture();f.document.instances[f.id].values.pitchMode='preserve';f.document.instances[f.id].values.holdAt=1;
 f.document.instances[f.id].tracks.hold={keyframes:[{id:'a',time:0,value:false,easing:'linear'},{id:'b',time:1,value:true,easing:'linear'},{id:'c',time:2,value:false,easing:'linear'}]};
 const audio=createCompositionAudio(f.document,f.schema,f.resources);
 const whole=await audio.render(0,3);
 expect(whole.channels[0].subarray(48000,96000).every(value=>value===0)).toBe(true);
 for(const at of [.5,2,2.5]){
  const part=await audio.render(at,.02);
  expect(part.channels[0]).toEqual(whole.channels[0].slice(Math.round(at*48000),Math.round((at+.02)*48000)));
  expect(part.channels[0].some(value=>Math.abs(value)>.1)).toBe(true);
 }
});
it('rejects excessive pitch-preserving work before processing an extreme slow block',async()=>{
 const f=fixture();f.document.instances[f.id].values.pitchMode='preserve';
 f.document.instances[f.id].values.playbackRate=.0001;
 await expect(createCompositionAudio(f.document,f.schema,f.resources).render(0,.01)).rejects.toThrow(/processing memory budget/);
});

it('reparents a sound with its project position intact and then follows its new owner',()=>{
 const Child=defineComponent({id:'owner',parameters:{},component:()=>null});
 const Root=defineComponent({id:'owners',parameters:{scene:field.component({label:'Scene',component:Child,timing:{start:1,duration:4},editableTiming:true})},component:()=>null});
 const schema=discoverComposition(defineComposition({id:'owners',component:Root,width:100,height:100,fps:30,duration:6}));
 let doc=createCompositionDocument(schema);const root=doc.rootInstanceId,scene=(doc.instances[root].values.scene as InstanceReference).$instance;
 doc=editCompositionAudio(doc,schema,{operation:'add',ownerId:root,asset:{$asset:'a'.repeat(64),kind:'audio',name:'sound.wav'},start:2,duration:1,expectedRevision:doc.revision});
 const id=doc.instances[root].sounds![0].$instance;
 doc=editCompositionAudio(doc,schema,{operation:'reparent',instanceId:id,ownerId:scene,preserve:'project',expectedRevision:doc.revision});
 expect(doc.instances[id].timing.start).toBe(1);
 doc=editCompositionTiming(doc,schema,{instanceId:scene,timing:{start:2,duration:4},expectedRevision:doc.revision});
 doc=editCompositionAudio(doc,schema,{operation:'reparent',instanceId:id,ownerId:root,preserve:'project',expectedRevision:doc.revision});
 expect(doc.instances[id].timing.start).toBe(3);
 expect(()=>editCompositionAudio(doc,schema,{operation:'split',instanceId:id,time:3.5,expectedRevision:doc.revision} as never)).toThrow(/Unknown sound operation/);
});
