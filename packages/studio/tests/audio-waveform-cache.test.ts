import {afterEach,expect,it,vi} from 'vitest';
import {defineAudioComponent,defineComposition,discoverComposition} from '@motionharness/sdk';
import {createCompositionDocument} from '@motionharness/core/composition';
import {audioSourceWaveform,audioWaveformLevels,type MappedAudioWaveform} from '@motionharness/core/composition-audio';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {createAudioWaveformCache} from '../src/studio/audio-waveform-cache.js';
import {computeAudioWaveform,type DisplayAudioWaveform} from '../src/studio/audio-waveform-computation.js';
const window={start:0,end:2,width:200};
afterEach(()=>vi.unstubAllGlobals());
function fixture(){
 const component=defineAudioComponent({id:'cached-sound',asset:{$asset:'a'.repeat(64),kind:'audio',name:'sound.wav'}}),composition=defineComposition({id:'cached-waveform',component,width:100,height:100,fps:30,duration:4});
 const schema=discoverComposition(composition),document=createCompositionDocument(schema);
 return {document,schema,composition,instanceId:document.rootInstanceId};
}
const settle=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
it('replaces obsolete compact ranges during edits and releases them on project close',()=>{
 const input=fixture(),cache=createAudioWaveformCache({} as CompositionResources),initial=cache.ranges(input);
 const document=structuredClone(input.document);document.instances[input.instanceId].timing.start=.5;
 expect(cache.ranges({...input,document})).not.toBe(initial);
 expect(cache.ranges(input)).not.toBe(initial);
 cache.dispose();expect(()=>cache.ranges(input)).toThrow('closed');
});
it.each([false,true])('keeps compact ranges after budget eviction without retaining waveform data (mapped=%s)',async mapped=>{
 const input=fixture();input.document.settings.duration=.002;
 if(mapped)input.document.instances[input.instanceId].values.fadeIn=.0005;
 const samples=new Float32Array(96).fill(.5),buffer={sampleRate:48000,duration:.002,length:96,numberOfChannels:1,getChannelData:()=>samples} as unknown as AudioBuffer;
 const audio=vi.fn(async()=>buffer),cache=createAudioWaveformCache({prepare:async()=>{},audio} as unknown as CompositionResources,{byteBudget:1});
 const range=cache.ranges(input),update=vi.fn(),off=range.subscribe(update);
 await vi.waitFor(()=>expect(range.read().status).toBe('ready'));
 expect(range.read()).toEqual({status:'ready',intervals:[{start:0,end:.002}],error:undefined});
 // The layout is still subscribed. Only heavy waveform ownership has ended.
 expect(cache.get(input,window).read().status).toBe('pending');
 expect(cache.ranges(input)).toBe(range);expect(update).toHaveBeenCalledOnce();
 off();cache.dispose();
});
it('normalizes mapped fades from the original source peak, independent of edited gain or visible window',async()=>{
 const input=fixture();input.document.settings.duration=.02;
 input.document.instances[input.instanceId].values.fadeIn=.01;input.document.instances[input.instanceId].values.volumeDb=-6;
 const samples=new Float32Array(960).fill(.25),buffer={sampleRate:48000,duration:.02,length:960,numberOfChannels:1,getChannelData:()=>samples} as unknown as AudioBuffer;
 const resources={prepare:async()=>{},audio:async()=>buffer},preview=vi.fn<(value:DisplayAudioWaveform)=>void>();
 const data=await computeAudioWaveform({...input,start:0,end:.02,view:{start:0,end:.01,width:50}},resources,input.composition,new AbortController().signal,preview);
 expect(data.sourcePeak).toBe(.25);expect(preview.mock.calls[0][0].sourcePeak).toBe(.25);
 expect(Math.max(...data.levels[0].peaks)).toBeCloseTo(.25*10**(-6/20));
});
it('does no new source processing for navigation or metadata, and scales static volume synchronously',async()=>{
 const input=fixture(),data=await audioWaveformLevels(new Float32Array([-.4,.6]),0,4),compute=vi.fn(async()=>data);
 const cache=createAudioWaveformCache({} as CompositionResources,{compute});
 const initial=cache.get(input,window);initial.subscribe(()=>{});await settle();expect(initial.read().status).toBe('ready');
 expect(cache.get(input,{start:2,end:4,width:800})).toBe(initial);
 const renamed=structuredClone(input.document);renamed.revision++;renamed.title='Rename';renamed.instances[input.instanceId].name='Narration';renamed.timeMarkers={};
 expect(cache.get({...input,document:renamed},window)).toBe(initial);
 const changed=structuredClone(renamed);changed.instances[input.instanceId].values.volumeDb=-6;
 const quieter=cache.get({...input,document:changed},window);
 expect(quieter.read().status).toBe('ready');expect(quieter.read().waveform).toBe(data);expect(quieter.read().gain).toBeCloseTo(10**(-6/20),10);expect(compute).toHaveBeenCalledTimes(1);
 cache.dispose();
});
it('starts retiming feedback immediately, cancels obsolete work and rejects late old results',async()=>{
 const input=fixture();let oldSignal:AbortSignal|undefined,oldResolve:((data:MappedAudioWaveform)=>void)|undefined;
 const data=await audioWaveformLevels(new Float32Array([-.1,.2]),0,4),latest=await audioWaveformLevels(new Float32Array([-.8,.9]),0,4);
 const compute=vi.fn().mockImplementationOnce((_work,_composition,signal)=>{oldSignal=signal;return new Promise(resolve=>{oldResolve=resolve;});}).mockResolvedValueOnce(latest);
 const cache=createAudioWaveformCache({} as CompositionResources,{compute});
 const old=cache.get(input,window),unsubscribe=old.subscribe(()=>{});await settle();const document=structuredClone(input.document);document.instances[input.instanceId].values.playbackRate=2;
 unsubscribe();
 const next=cache.get({...input,document},window);next.subscribe(()=>{});
 await settle();
 expect(compute).toHaveBeenCalledTimes(2);expect(oldSignal?.aborted).toBe(true);
 await settle();expect(next.read().waveform).toBe(latest);
 oldResolve!(data);await settle();expect(next.read().waveform).toBe(latest);expect(old.read().status).toBe('pending');
 cache.dispose();
});
it('shares pending feedback across subscribers and releases unfinished work on project close',async()=>{
 const input=fixture(),data=await audioWaveformLevels(new Float32Array([-.3,.3]),0,2);let signal:AbortSignal|undefined;
 const compute=vi.fn((_work,_composition,abort,preview)=>{signal=abort;preview(data);return new Promise<MappedAudioWaveform>(()=>{});});
 const cache=createAudioWaveformCache({} as CompositionResources,{compute}),entry=cache.get(input,window);entry.subscribe(()=>{});
 await settle();
 expect(entry.read().preview).toBe(data);expect(cache.get(input,{start:1,end:3,width:400})).toBe(entry);expect(compute).toHaveBeenCalledTimes(1);
 cache.dispose();expect(signal?.aborted).toBe(true);expect(()=>cache.get(input,window)).toThrow('closed');
});
it('invalidates audio automation and time maps, and evicts unused completed data by byte budget',async()=>{
 const input=fixture(),data=await audioWaveformLevels(new Float32Array(100),0,4),compute=vi.fn(async()=>data);
 const cache=createAudioWaveformCache({} as CompositionResources,{compute,byteBudget:1});
 const entry=cache.get(input,window),unsubscribe=entry.subscribe(()=>{});await settle();
 expect(cache.get(input,window)).toBe(entry);unsubscribe();
 cache.get(input,window).subscribe(()=>{});await settle();expect(compute).toHaveBeenCalledTimes(2);
 const document=structuredClone(input.document);document.instances[input.instanceId].tracks.volumeDb={keyframes:[{id:'quiet',time:0,value:-6,easing:'linear'}]};
 cache.get({...input,document},window).subscribe(()=>{});await settle();expect(compute).toHaveBeenCalledTimes(3);
 const retimed=structuredClone(document);retimed.instances[input.instanceId].timeRemap={keyframes:[{id:'hold',time:0,value:0,easing:'linear'}]};
 cache.get({...input,document:retimed},window).subscribe(()=>{});await settle();expect(compute).toHaveBeenCalledTimes(4);cache.dispose();
});
it('shares one worker source and peak result across immediate volume and speed edits',async()=>{
 const messages:any[]=[],instances:FakeWorker[]=[];
 class FakeWorker{
  onmessage:((event:MessageEvent)=>void)|null=null;onerror:((event:ErrorEvent)=>void)|null=null;
  terminate=vi.fn();constructor(){instances.push(this);queueMicrotask(()=>this.onmessage?.({data:{type:'online'}} as MessageEvent));}postMessage(message:any){messages.push(message);}
 }
 vi.stubGlobal('Worker',FakeWorker);
 const samples=new Float32Array(48000),audio=vi.fn(async()=>({sampleRate:48000,duration:1,length:samples.length,numberOfChannels:1,getChannelData:()=>samples} as unknown as AudioBuffer));
 const input=fixture(),resources={prepare:async()=>{},audio} as unknown as CompositionResources,cache=createAudioWaveformCache(resources),first=cache.get(input,window);
 first.subscribe(()=>{});await vi.waitFor(()=>expect(messages.some(message=>message.type==='peaks')).toBe(true));
 const request=messages.find(message=>message.type==='peaks');expect(()=>structuredClone(request)).not.toThrow();expect(request.work).toBeUndefined();
 const data=await audioSourceWaveform(await audio());audio.mockClear();
 instances[0].onmessage!({data:{type:'ready',token:request.token,waveform:data}} as MessageEvent);await settle();expect(first.read().status).toBe('ready');
 const document=structuredClone(input.document);document.instances[input.instanceId].values.playbackRate=2;
 const next=cache.get({...input,document},window);next.subscribe(()=>{});
 expect(next.read().status).toBe('ready');expect(next.read().source).toBe(first.read().source);
 const quiet=structuredClone(document);quiet.instances[input.instanceId].values.volumeDb=-6;
 expect(cache.get({...input,document:quiet},window).read().status).toBe('ready');
 expect(messages.filter(message=>message.type==='peaks')).toHaveLength(1);expect(audio).not.toHaveBeenCalled();expect(messages.filter(message=>message.type==='source')).toHaveLength(1);
 cache.dispose();expect(instances[0].terminate).toHaveBeenCalledTimes(1);
});
it('recovers an evicted worker source instead of leaving a valid track in an error state',async()=>{
 class EvictingWorker {
  onmessage:((event:MessageEvent)=>void)|null=null;
  onerror:((event:ErrorEvent)=>void)|null=null;
  terminate=vi.fn();
  constructor(){queueMicrotask(()=>this.onmessage?.({data:{type:'online'}} as MessageEvent));}
  postMessage(message:any){
   if(message.type==='compute')queueMicrotask(()=>{
    this.onmessage?.({data:{type:'source-evicted',key:message.key}} as MessageEvent);
    this.onmessage?.({data:{type:'error',token:message.token,error:'Waveform source is unavailable'}} as MessageEvent);
   });
  }
 }
 vi.stubGlobal('Worker',EvictingWorker);
 const input=fixture();input.document.settings.duration=.001;
 input.document.instances[input.instanceId].values.fadeIn=.0005;
 const samples=new Float32Array(48).fill(.5);
 const buffer={sampleRate:48000,duration:.001,length:48,numberOfChannels:1,getChannelData:()=>samples} as unknown as AudioBuffer;
 const resources={prepare:async()=>{},audio:async()=>buffer} as unknown as CompositionResources;
 const cache=createAudioWaveformCache(resources),entry=cache.get(input,{start:0,end:.001,width:48});
 entry.subscribe(()=>{});
 await vi.waitFor(()=>expect(entry.read().status).toBe('ready'));
 expect(entry.read().backend).toBe('cooperative');
 expect(Math.max(...entry.read().waveform!.levels[0].peaks)).toBe(.5);
 expect(cache.get(input,window)).toBe(entry);
 cache.dispose();
});

it('waits for asynchronous module-worker startup before uploading any source or dispatching a job',async()=>{
 const messages:any[]=[],instances:StartingWorker[]=[];
 class StartingWorker{
  onmessage:((event:MessageEvent)=>void)|null=null;onerror:((event:ErrorEvent)=>void)|null=null;
  terminate=vi.fn();constructor(){instances.push(this);}postMessage(message:any){messages.push(message);}
 }
 vi.stubGlobal('Worker',StartingWorker);
 const samples=new Float32Array(48).fill(.5),buffer={sampleRate:48000,duration:.001,length:48,numberOfChannels:1,getChannelData:()=>samples} as unknown as AudioBuffer,audio=vi.fn(async()=>buffer);
 const input=fixture(),cache=createAudioWaveformCache({prepare:async()=>{},audio} as unknown as CompositionResources),entry=cache.get(input,window);
 entry.subscribe(()=>{});await vi.waitFor(()=>expect(audio).toHaveBeenCalledTimes(1));expect(messages).toEqual([]);
 instances[0].onmessage!({data:{type:'online'}} as MessageEvent);
 await vi.waitFor(()=>expect(messages.map(message=>message.type)).toEqual(['source','peaks']));
 const request=messages.find(message=>message.type==='peaks');instances[0].onmessage!({data:{type:'ready',token:request.token,waveform:await audioSourceWaveform(buffer)}} as MessageEvent);
 await settle();expect(entry.read().status).toBe('ready');cache.dispose();
});

it('prepares offscreen and unmounted instances and shares a pending source across cuts',async()=>{
 const input=fixture(),cut='second-cut';input.document.instances[cut]={...structuredClone(input.document.instances[input.instanceId]),timing:{start:2,offset:1,duration:1}};
 input.document.instances[input.instanceId].sounds=[{$instance:cut}];
 const samples=new Float32Array(4000).fill(.4),audio=vi.fn(async()=>({sampleRate:1000,duration:4,length:samples.length,numberOfChannels:1,getChannelData:()=>samples} as unknown as AudioBuffer));
 const resources={prepare:async()=>{},audio} as unknown as CompositionResources,cache=createAudioWaveformCache(resources);
 cache.prepare(input); // No row subscribes, and there is no timeline viewport.
 const first=cache.get(input,{start:10,end:12,width:200}),second=cache.get({...input,instanceId:cut},window);
 await vi.waitFor(()=>{expect(first.read().status).toBe('ready');expect(second.read().status).toBe('ready');});
 expect(audio).toHaveBeenCalledTimes(1);expect(first.read().source).toBe(second.read().source);
 const document=structuredClone(input.document);document.instances[input.instanceId].values.playbackRate=1.5;document.instances[input.instanceId].values.volumeDb=-3;
 expect(cache.get({...input,document},{start:0,end:1,width:1000}).read().source).toBe(first.read().source);
 expect(audio).toHaveBeenCalledTimes(1);cache.dispose();
});

it('restarts a replaced pending entry if an existing consumer subscribes to it again',async()=>{
 const input=fixture(),data=await audioWaveformLevels(new Float32Array([-.2,.2]),0,4);
 const compute=vi.fn().mockImplementationOnce(()=>new Promise(()=>{})).mockResolvedValue(data),cache=createAudioWaveformCache({} as CompositionResources,{compute});
 const first=cache.get(input,window),release=first.subscribe(()=>{});await settle();release();
 const document=structuredClone(input.document);document.instances[input.instanceId].values.playbackRate=2;
 const next=cache.get({...input,document},window),releaseNext=next.subscribe(()=>{});await settle();releaseNext();
 first.subscribe(()=>{});await settle();expect(first.read().status).toBe('ready');expect(compute).toHaveBeenCalledTimes(3);cache.dispose();
});

it('leaves the loading state when original decoding stalls',async()=>{
 vi.useFakeTimers();
 try{
  const input=fixture(),cache=createAudioWaveformCache({prepare:()=>new Promise(()=>{})} as unknown as CompositionResources,{timeoutMs:50});
  const entry=cache.get(input,window);entry.subscribe(()=>{});
  await vi.advanceTimersByTimeAsync(50);expect(entry.read().status).toBe('error');expect(entry.read().error).toContain('timed out');cache.dispose();
 }finally{vi.useRealTimers();}
});
it('places an edited clip synchronously once its source length is known, and keeps the last placement while a dynamic clock recomputes',async()=>{
 const input=fixture(),samples=new Float32Array(2000).fill(.5),buffer={sampleRate:1000,duration:2,length:2000,numberOfChannels:1,getChannelData:()=>samples} as unknown as AudioBuffer;
 const cache=createAudioWaveformCache({prepare:async()=>{},audio:async()=>buffer} as unknown as CompositionResources);
 const initial=cache.ranges(input),off=initial.subscribe(()=>{});
 await vi.waitFor(()=>expect(initial.read().status).toBe('ready'));off();
 // A trim gesture creates a new document every frame. Its placement must be
 // readable during that render, before any subscription runs.
 const trimmed=structuredClone(input.document);trimmed.instances[input.instanceId].timing.start=.5;
 const placed=cache.ranges({...input,document:trimmed}).read();
 expect(placed.status).toBe('ready');expect(placed.intervals?.[0].start).toBeCloseTo(.5);
 const dynamic=structuredClone(trimmed);dynamic.instances[input.instanceId].tracks.playbackRate={keyframes:[{id:'a',time:0,value:1,easing:'linear'},{id:'b',time:1,value:.5,easing:'linear'}]};
 const pending=cache.ranges({...input,document:dynamic}).read();
 expect(pending.status).toBe('pending');expect(pending.intervals).toEqual(placed.intervals);
 cache.dispose();
});
it('moves a mapped waveform with its clip instead of computing it again',async()=>{
 const input=fixture();input.document.instances[input.instanceId].values.fadeIn=.2;input.document.instances[input.instanceId].timing.duration=2;
 const data=await audioWaveformLevels(new Float32Array([-.3,.4,-.5,.6]),0,2),compute=vi.fn(async()=>data);
 const cache=createAudioWaveformCache({} as CompositionResources,{compute});
 const initial=cache.get(input,window);initial.subscribe(()=>{});await settle();
 expect(initial.read()).toMatchObject({status:'ready',waveform:data});
 // Pure translation: the visible window moves with the clip, so the envelope is reused, shifted.
 const moved=structuredClone(input.document);moved.instances[input.instanceId].timing.start=1;
 const entry=cache.get({...input,document:moved},window);
 expect(entry.read()).toMatchObject({status:'ready',waveform:data,offset:1,range:{start:1,end:3}});
 // A trim changes the window, so it is computed again.
 const trimmed=structuredClone(moved);trimmed.instances[input.instanceId].timing.duration=1;
 const recomputed=cache.get({...input,document:trimmed},window);recomputed.subscribe(()=>{});
 expect(recomputed.read().status).toBe('pending');await settle();
 expect(compute).toHaveBeenCalledTimes(2);
 cache.dispose();
});
