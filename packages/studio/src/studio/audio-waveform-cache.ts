import type {CompositionSchema,AssetReference,AudioBinding,VideoBinding} from '@motionharness/sdk';
import type {AuthorComputed} from './work-runtime.js';
import {compositionInstanceOwners,isComputedParameter,type CompositionDocument} from '@motionharness/core/composition';
import {studioTimeRanges} from './time-range-cache.js';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {audioPlaybackIntervals,staticAudioPlaybackIntervals,type AudioPlaybackInterval,audioSourceWaveform,canReadAudioSourceWaveform,type AudioSourceWaveform,type MappedAudioWaveform} from '@motionharness/core/composition-audio';
import {computeAudioWaveform,type WaveformWork,type WaveformWindow} from './audio-waveform-computation.js';
import {createWaveformTaskQueue,type WaveformPriority,type WaveformTask} from './waveform-task-queue.js';

type Input={document:CompositionDocument;schema:CompositionSchema;instanceId:string;composition:AuthorComputed|undefined};
interface Dependency {key:string;neutralKey:string;
 /** The key without where the clip sits in project time, and that position. Equal
  * placement keys with shifted origins describe the same sound moved in time. */
 placementKey:string;origin:number|null;gain:number;worker:boolean;reference:AssetReference;stream:number;start:number;end:number}
type SourceData={waveform:AudioSourceWaveform;buffer:AudioBuffer;mediaDuration:number;backend:'worker'|'cooperative'};
export interface WaveformSnapshot {intervals?:AudioPlaybackInterval[];status:'pending'|'ready'|'error';source?:SourceData;range?:{start:number;end:number};waveform?:MappedAudioWaveform;preview?:MappedAudioWaveform;gain:number;error?:string;backend?:'worker'|'cooperative';
 /** Seconds to add to `waveform` times: a moved clip reuses its mapped result. */
 offset?:number}
export interface WaveformEntry {read():WaveformSnapshot;subscribe(listener:()=>void,priority?:WaveformPriority,view?:WaveformWindow):()=>void}
export type AudioRangeSnapshot=Pick<WaveformSnapshot,'intervals'|'status'|'error'>;
export interface AudioRangeEntry {read():AudioRangeSnapshot;subscribe(listener:()=>void):()=>void}
type RangeEntry=AudioRangeEntry&{instanceId:string;dependency:string;composition:AuthorComputed|undefined;listeners:Set<()=>void>;stop?():void};
type Entry=WaveformEntry&{key:string;neutralKey:string;sourceGain:number;input:Input;dep:Dependency;view:WaveformWindow;snapshot:WaveformSnapshot;abort:AbortController;listeners:Map<()=>void,WaveformPriority>;bytes:number;started:boolean;task?:WaveformTask<unknown>;backend?:WaveformSnapshot['backend']};
type SourceEntry={task:WaveformTask<SourceData>;promise:Promise<SourceData>;abort:AbortController;data?:SourceData;bytes:number};
const scopes=new WeakMap<CompositionResources,ReturnType<typeof createAudioWaveformCache>>();
const contexts=new WeakMap<CompositionDocument,{schema:CompositionSchema;owners:Map<string,string>;ranges:ReturnType<typeof studioTimeRanges>;items:Map<string,Dependency>}>();
function dependency({document,schema,instanceId}:Input):Dependency{
 let context=contexts.get(document);
 if(!context||context.schema!==schema){context={schema,owners:compositionInstanceOwners(document,schema),ranges:studioTimeRanges(document,schema),items:new Map()};contexts.set(document,context);}
 const hit=context.items.get(instanceId);if(hit)return hit;
 const instance=document.instances[instanceId],definition=schema.components[instance.componentId],binding=definition.audio;
 if(!binding)throw new Error('Expected an audio instance');
 const mediaId=instance.linkedVideo?context.owners.get(instanceId)!:instanceId,media=document.instances[mediaId],mediaDefinition=schema.components[media.componentId],mediaBinding=instance.linkedVideo?mediaDefinition.video!:binding;
 const fields=(instanceId:string,roles:AudioBinding|VideoBinding,omitVolume=false)=>{
  const instance=document.instances[instanceId],computed=Object.values(roles).some(field=>field&&isComputedParameter(instance,schema,field));
  if(computed)return {values:instance.values,tracks:instance.tracks,drivers:instance.drivers};
  const names=Object.entries(roles).filter(([role,field])=>field&&(!omitVolume||role!=='volume')&&!['pan','pitchMode'].includes(role)).map(([,field])=>field!);
  return Object.fromEntries(names.map(field=>[field,[instance.values[field],instance.tracks[field],instance.drivers?.[field]]]));
 };
 const chain=[],placement=[];
 for(let id:string|undefined=instanceId;id;id=context.owners.get(id)){const item=document.instances[id];chain.push([id,item.timing,item.timeRemap,item.fadeWindow,item.linkedVideo]);placement.push([id,{...item.timing,start:null},item.timeRemap,item.fadeWindow,item.linkedVideo]);}
 const computed=[...Object.values(binding).map(field=>[instanceId,field]),...Object.values(mediaBinding).map(field=>[mediaId,field])].some(([id,field])=>field&&isComputedParameter(document.instances[id!],schema,field));
 const neutral=Boolean(binding.volume&&!instance.tracks[binding.volume]&&!isComputedParameter(instance,schema,binding.volume)&&!computed);
 const content={duration:document.settings.duration,chain,definition,mediaDefinition};
 const key=JSON.stringify({...content,audio:fields(instanceId,binding),media:fields(mediaId,mediaBinding)});
 // A constant dB edit is exactly a scalar gain. It can reuse completed sample
 // data immediately, even when fades or the source clock are animated.
 const neutralKey=neutral?JSON.stringify({...content,audio:fields(instanceId,binding,true),media:fields(mediaId,mediaBinding,mediaId===instanceId)}):key;
 const placementKey=JSON.stringify({...content,chain:placement,audio:fields(instanceId,binding),media:fields(mediaId,mediaBinding)}),origin=context.ranges.get(instanceId)?.origin??null;
 const range=context.ranges.get(mediaId)!,result={key,neutralKey,placementKey,origin,gain:neutral?10**(Number(instance.values[binding.volume!])/20):1,worker:!computed,reference:media.values[mediaBinding.asset] as AssetReference,stream:binding.stream?Number(instance.values[binding.stream]):0,start:Math.max(0,range.visibleStart),end:Math.min(document.settings.duration,range.visibleEnd)};
 context.items.set(instanceId,result);return result;
}

type Compute=(work:WaveformWork,composition:AuthorComputed|undefined,signal:AbortSignal,preview:(data:MappedAudioWaveform)=>void)=>Promise<MappedAudioWaveform>;
/** One project owns source peaks, complex mapped results and their bounded
 * queue. Original-media work survives row unmounts and constant gain/rate edits. */
export function createAudioWaveformCache(resources:CompositionResources,options:{compute?:Compute;byteBudget?:number;concurrency?:number;timeoutMs?:number}={}){
 const entries=new Map<string,Entry>(),latest=new Map<string,Entry>(),sources=new Map<string,SourceEntry>(),workerSources=new Set<string>(),sourceWork=new Map<string,Promise<AudioBuffer>>();
 // Decoded lengths outlive evicted samples, so a fixed source clock can place
 // an edited clip synchronously instead of waiting for decoding again.
 const lengths=new Map<string,{mediaDuration:number;audioDuration:number}>();
 const ranges=new Map<string,RangeEntry>();
 const jobs=new Map<number,{preview?:(data:MappedAudioWaveform)=>void;resolve(data:MappedAudioWaveform|AudioSourceWaveform):void;reject(error:unknown):void}>();
 const budget=options.byteBudget??128*1024*1024,queue=createWaveformTaskQueue(options);
 let worker:Worker|undefined,workerFailed=false,disposed=false,serial=0;
 let workerReady:{worker:Worker;promise:Promise<void>;reject(error:unknown):void}|undefined;
 const sourceKey=(dep:Dependency)=>`${dep.reference.$asset}:${dep.stream}`;
 const publish=(entry:Entry,snapshot:WaveformSnapshot)=>{if(disposed||entry.abort.signal.aborted)return;entry.snapshot=snapshot;for(const listener of entry.listeners.keys())listener();};
 const refreshPriority=(task:WaveformTask<unknown>|undefined)=>{
  if(!task)return;let priority:WaveformPriority='background';
  for(const entry of entries.values())if(entry.task===task)for(const value of entry.listeners.values()){
   if(value==='interaction'){task.setPriority(value);return;}if(value==='visible')priority='visible';
  }
  task.setPriority(priority);
 };
 const remove=(entry:Entry)=>{entries.delete(entry.key);if(latest.get(entry.input.instanceId)===entry)latest.delete(entry.input.instanceId);};
 const trim=()=>{
  let bytes=[...entries.values()].reduce((sum,entry)=>sum+entry.bytes,0)+[...sources.values()].reduce((sum,source)=>sum+source.bytes,0);
  for(const entry of entries.values()){
   if(bytes<=budget&&entries.size<=512)break;
   if(entry.listeners.size||entry.snapshot.status==='pending')continue;remove(entry);bytes-=entry.bytes;
  }
  for(const [key,source] of sources){
   if(bytes<=budget)break;if(!source.data||[...entries.values()].some(entry=>entry.listeners.size&&entry.snapshot.source===source.data))continue;
   for(const entry of entries.values())if(entry.snapshot.source===source.data&&!entry.listeners.size)remove(entry);
   sources.delete(key);bytes-=source.bytes;
  }
 };
 const stop=(entry:Entry)=>{entry.abort.abort(new DOMException('Waveform replaced','AbortError'));remove(entry);refreshPriority(entry.task);};
 const failWorker=(error:unknown)=>{workerFailed=true;workerReady?.reject(error);workerReady=undefined;worker?.terminate();worker=undefined;workerSources.clear();sourceWork.clear();for(const job of [...jobs.values()])job.reject(error);jobs.clear();};
 const getWorker=()=>{
  if(workerFailed||typeof Worker==='undefined')return undefined;
  if(!worker){
   try{worker=new Worker(new URL('./audio-waveform-worker.js',import.meta.url),{type:'module',name:'mh-waveforms'});}
   catch{workerFailed=true;return undefined;}
   const created=worker;let online!:()=>void,reject!:(error:unknown)=>void;
   const promise=new Promise<void>((resolve,fail)=>{online=resolve;reject=fail;});
   // Module imports include asynchronous WASM initialization. Messages sent
   // before the handler is installed can be lost during that startup await.
   void promise.catch(()=>{});workerReady={worker:created,promise,reject};
   worker.onmessage=event=>{
    const message=event.data as {type:string;token:number;key?:string;waveform:MappedAudioWaveform|AudioSourceWaveform;error?:string};
    if(message.type==='online'){if(worker===created)online();return;}
    if(message.type==='source-evicted'){workerSources.delete(message.key!);return;}
    const job=jobs.get(message.token);if(!job)return;
    if(message.type==='preview')job.preview?.(message.waveform as MappedAudioWaveform);
    else{jobs.delete(message.token);message.type==='ready'?job.resolve(message.waveform):job.reject(new Error(message.error));}
   };
   worker.onerror=event=>{event.preventDefault();failWorker(new Error(event.message||'Waveform worker unavailable'));};
   worker.onmessageerror=()=>failWorker(new Error('Waveform worker returned unreadable data'));
  }
  return worker;
 };
 function waitForWorker(active:Worker,signal:AbortSignal):Promise<void>{
  const ready=workerReady;if(ready?.worker!==active)return Promise.reject(new Error('Waveform worker replaced'));
  return new Promise((resolve,reject)=>{
   const abort=()=>{signal.removeEventListener('abort',abort);reject(signal.reason);};
   signal.addEventListener('abort',abort,{once:true});if(signal.aborted){abort();return;}
   void ready.promise.then(()=>{signal.removeEventListener('abort',abort);resolve();},error=>{signal.removeEventListener('abort',abort);reject(error);});
  });
 }
 async function original(dep:Dependency,signal:AbortSignal,active?:Worker){
  const key=sourceKey(dep);
  let pending=active&&!workerSources.has(key)?sourceWork.get(key):undefined;
  if(!pending){pending=(async()=>{
   await resources.prepare([dep.reference]);signal.throwIfAborted();const buffer=await resources.audio(dep.reference,dep.stream);signal.throwIfAborted();
   if(active&&!workerSources.has(key)){
    await waitForWorker(active,signal);signal.throwIfAborted();
    if(disposed||worker!==active)throw new Error('Waveform worker replaced');
    const channels=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i).slice());
    active.postMessage({type:'source',key,source:{channels,sampleRate:buffer.sampleRate,duration:buffer.duration,mediaDuration:dep.reference.kind==='video'?resources.mediaDuration(dep.reference)??buffer.duration:buffer.duration}},channels.map(channel=>channel.buffer));workerSources.add(key);
   }
   return buffer;
  })().finally(()=>{if(sourceWork.get(key)===pending)sourceWork.delete(key);});if(active)sourceWork.set(key,pending);}
  const buffer=await pending;
  lengths.set(key,{mediaDuration:resources.mediaDuration?.(dep.reference)??buffer.duration,audioDuration:buffer.duration});
  signal.throwIfAborted();return buffer;
 }
 function workerRequest<T extends MappedAudioWaveform|AudioSourceWaveform>(active:Worker,dep:Dependency,signal:AbortSignal,work?:WaveformWork,preview?:(data:MappedAudioWaveform)=>void):Promise<T>{
  return new Promise((resolve,reject)=>{
   const token=++serial;
   const clean=()=>{jobs.delete(token);signal.removeEventListener('abort',abort);};
   const abort=()=>{active.postMessage({type:'cancel',token});clean();reject(signal.reason??new DOMException('Waveform cancelled','AbortError'));};
   jobs.set(token,{preview,resolve(data){clean();resolve(data as T);},reject(error){clean();reject(error);}});
   signal.addEventListener('abort',abort,{once:true});
   if(signal.aborted){abort();return;}
   try{active.postMessage({type:work?'compute':'peaks',token,key:sourceKey(dep),...(work?{work}:{})});}catch(error){clean();reject(error);}
  });
 }
 async function computeSource(dep:Dependency,signal:AbortSignal):Promise<SourceData>{
  const active=getWorker();let buffer:AudioBuffer;
  if(active){
   try{buffer=await original(dep,signal,active);const waveform=await workerRequest<AudioSourceWaveform>(active,dep,signal);return {waveform,buffer,mediaDuration:resources.mediaDuration?.(dep.reference)??buffer.duration,backend:'worker'};}
   catch{signal.throwIfAborted();}
  }
  buffer=await original(dep,signal);return {waveform:await audioSourceWaveform(buffer,signal),buffer,mediaDuration:resources.mediaDuration?.(dep.reference)??buffer.duration,backend:'cooperative'};
 }
 function getSource(dep:Dependency,priority:WaveformPriority):SourceEntry{
  const key=sourceKey(dep),hit=sources.get(key);if(hit){sources.delete(key);sources.set(key,hit);return hit;}
  const abort=new AbortController(),task=queue.schedule(signal=>computeSource(dep,signal),abort.signal,priority);
  const source:SourceEntry={abort,task,bytes:0,promise:task.promise};sources.set(key,source);
  source.promise=task.promise.then(data=>{source.data=data;source.bytes=data.buffer.length*data.buffer.numberOfChannels*4+data.waveform.levels.reduce((sum,level)=>sum+level.min.byteLength+level.max.byteLength,0);return data;},error=>{if(sources.get(key)===source)sources.delete(key);throw error;});
  return source;
 }
 async function compute(entry:Entry,signal:AbortSignal,owner:AbortSignal){
  const {dep,input}=entry,work={document:input.document,schema:input.schema,instanceId:input.instanceId,start:dep.start,end:dep.end,view:entry.view};
  const preview=(data:MappedAudioWaveform)=>{if(signal.aborted||owner!==entry.abort.signal)return;publish(entry,{status:'pending',preview:data,intervals:entry.snapshot.intervals,gain:1,backend:entry.backend});};
  if(options.compute)return options.compute(work,input.composition,signal,preview);
  const buffer=await original(dep,signal),mediaDuration=resources.mediaDuration?.(dep.reference)??buffer.duration;
  const intervals=await audioPlaybackIntervals(input.document,input.schema,input.instanceId,{mediaDuration,audioDuration:buffer.duration},input.composition,signal);
  work.start=intervals[0]?.start??dep.start;work.end=intervals.at(-1)?.end??work.start;
  publish(entry,{...entry.snapshot,intervals});
  const active=dep.worker?getWorker():undefined;
  if(active){
   try{
    await original(dep,signal,active);entry.backend='worker';return await workerRequest<MappedAudioWaveform>(active,dep,signal,work,preview);
   }catch{
    signal.throwIfAborted();
   }
  }
  entry.backend='cooperative';return computeAudioWaveform(work,resources,input.composition,signal,preview);
 }
 function start(entry:Entry,priority:WaveformPriority){
  const previous=latest.get(entry.input.instanceId);
  if(previous&&previous!==entry&&previous.snapshot.status==='pending'&&!previous.listeners.size)stop(previous);
  if(priority!=='background'||!previous?.listeners.size)latest.set(entry.input.instanceId,entry);
  if(entry.abort.signal.aborted){entry.abort=new AbortController();entry.started=false;entry.snapshot={status:'pending',gain:1};entries.set(entry.key,entry);}
  if(entry.snapshot.status==='ready')return;
  if(entry.started){refreshPriority(entry.task);return;}
  entry.started=true;const signal=entry.abort.signal;
  if(!options.compute&&canReadAudioSourceWaveform(entry.input.document,entry.input.schema,entry.input.instanceId)){
   const source=getSource(entry.dep,priority);entry.task=source.task;
   void source.promise.then(async data=>{const intervals=await audioPlaybackIntervals(entry.input.document,entry.input.schema,entry.input.instanceId,{mediaDuration:data.mediaDuration,audioDuration:data.buffer.duration},entry.input.composition,signal);if(signal.aborted||signal!==entry.abort.signal)return;publish(entry,{status:'ready',source:data,intervals,range:{start:entry.dep.start,end:entry.dep.end},gain:1,backend:data.backend});trim();},error=>{if(!signal.aborted&&signal===entry.abort.signal)publish(entry,{status:'error',error:String(error),gain:1});}).catch(error=>{if(!signal.aborted)publish(entry,{status:'error',error:String(error),gain:1});});
  }else{
   entry.task=queue.schedule(taskSignal=>compute(entry,taskSignal,signal),signal,priority);
   void entry.task.promise.then(data=>{if(signal.aborted||signal!==entry.abort.signal)return;const waveform=data as MappedAudioWaveform;entry.bytes=waveform.levels.reduce((sum,level)=>sum+level.peaks.byteLength,0);publish(entry,{status:'ready',waveform,intervals:entry.snapshot.intervals,gain:1,backend:entry.backend});trim();},error=>{if(!signal.aborted&&signal===entry.abort.signal)publish(entry,{status:'error',error:String(error),gain:1});});
  }
  refreshPriority(entry.task);
 }
 const cache={
  /** Group layout observes only compact intervals. Its temporary background
   * subscription ends as soon as ranges arrive, so collapsed/offscreen groups
   * cannot pin decoded audio, peak arrays or mapped waveform results. */
  ranges(input:Input):AudioRangeEntry{
   if(disposed)throw new Error('Waveform cache is closed');
   const dep=dependency(input),hit=ranges.get(input.instanceId);if(hit?.dependency===dep.key&&hit.composition===input.composition)return hit;
   // Timing edits and gesture previews create a new key on every frame. A fixed
   // source clock is placed synchronously; otherwise the previous placement stays
   // on screen until the new one is ready, so a clip never drops out mid-edit.
   const length=lengths.get(sourceKey(dep));let fixed:AudioPlaybackInterval[]|undefined;
   if(length)try{fixed=staticAudioPlaybackIntervals(input.document,input.schema,input.instanceId,length,input.composition);}catch{fixed=undefined;}
   const previous=hit?.read().intervals;
   let snapshot:AudioRangeSnapshot=fixed?{status:'ready',intervals:fixed}:{status:'pending',intervals:previous};
   const listeners=new Set<()=>void>();
   const range:RangeEntry={instanceId:input.instanceId,dependency:dep.key,composition:input.composition,listeners,read:()=>snapshot,subscribe(listener){
    listeners.add(listener);
    if(snapshot.status==='pending'&&!range.stop){
     const entry=cache.get(input,{start:0,end:0,width:1});let release:(()=>void)|undefined;
     const update=()=>{
      const next=entry.read();if(!next.intervals&&next.status!=='error')return;
      snapshot={status:next.intervals?'ready':'error',intervals:next.intervals,error:next.error};
      range.stop=undefined;release?.();release=undefined;
      for(const listener of listeners)listener();
     };
     update();
     if(snapshot.status==='pending'){
      release=entry.subscribe(update,'background');
      if(snapshot.status==='pending')range.stop=()=>{release?.();release=undefined;};else{release();release=undefined;}
     }
    }
    return()=>{listeners.delete(listener);if(!listeners.size){range.stop?.();range.stop=undefined;}};
   }};
   // Keep one compact result per instance, including during timing previews.
   ranges.set(input.instanceId,range);return range;
  },
  get(input:Input,view:WaveformWindow):WaveformEntry{
   if(disposed)throw new Error('Waveform cache is closed');
   const dep=dependency(input),cacheKey=`${input.instanceId}:${dep.key}`;
   let entry=entries.get(cacheKey);
   if(entry&&entry.input.composition!==input.composition){stop(entry);entries.delete(cacheKey);entry=undefined;}
   const previous=latest.get(input.instanceId);
   if(entry){entries.delete(cacheKey);entries.set(cacheKey,entry);return entry;}
   const listeners=new Map<()=>void,WaveformPriority>();
   entry={key:cacheKey,neutralKey:dep.neutralKey,sourceGain:dep.gain,input,dep,view,abort:new AbortController(),listeners,bytes:0,started:false,snapshot:{status:'pending',gain:1},read(){return this.snapshot;},subscribe(listener,priority='visible',window){
    if(window)this.view=window;
    const activePriority=priority==='visible'&&(this.view.end<=this.dep.start||this.view.start>=this.dep.end)?'background':priority;
    listeners.set(listener,activePriority);
    start(this,activePriority);
    return()=>{listeners.delete(listener);refreshPriority(this.task);if(latest.get(this.input.instanceId)!==this&&this.snapshot.status==='pending'&&!listeners.size)stop(this);trim();};
   }};
   // An audio rename, markers, or other layers do not invalidate this key.
   // Reuse constant volume edits without waiting for either computation pass.
   const source=sources.get(sourceKey(dep))?.data;
   const direct=!options.compute&&canReadAudioSourceWaveform(input.document,input.schema,input.instanceId);
   const reusable=!direct&&previous!==undefined&&previous.input.composition===input.composition&&previous.neutralKey===dep.neutralKey&&previous.snapshot.status==='ready'&&previous.snapshot.waveform&&previous.sourceGain>0&&Number.isFinite(previous.sourceGain)&&Number.isFinite(dep.gain);
   // Moving a clip only translates its mapped result: reuse it, shifted, instead
   // of computing the same envelope again. The visible window must move with it.
   const shift=!direct&&previous&&previous.input.composition===input.composition&&previous.snapshot.status==='ready'&&previous.snapshot.waveform&&previous.dep.placementKey===dep.placementKey&&previous.dep.origin!==null&&dep.origin!==null?dep.origin-previous.dep.origin:undefined;
   const translated=shift!==undefined&&shift!==0&&Math.abs(previous!.dep.start+shift-dep.start)<1e-9&&Math.abs(previous!.dep.end+shift-dep.end)<1e-9;
   if(direct&&source){const intervals=staticAudioPlaybackIntervals(input.document,input.schema,input.instanceId,{mediaDuration:source.mediaDuration,audioDuration:source.buffer.duration},input.composition);if(intervals)entry.snapshot={status:'ready',source,intervals,range:{start:dep.start,end:dep.end},gain:1,backend:source.backend};}
   else if(translated){const before=previous!.snapshot;entry.snapshot={status:'ready',waveform:before.waveform,offset:(before.offset??0)+shift!,range:{start:dep.start,end:dep.end},intervals:before.intervals?.map(item=>({...item,start:item.start+shift!,end:item.end+shift!})),gain:before.gain,backend:before.backend};entry.bytes=previous!.bytes;}
   else if(reusable){entry.snapshot={status:'ready',waveform:previous.snapshot.waveform,offset:previous.snapshot.offset,range:previous.snapshot.range,intervals:previous.snapshot.intervals,gain:previous.snapshot.gain*dep.gain/previous.sourceGain,backend:previous.snapshot.backend};entries.delete(previous!.key);entry.bytes=previous!.bytes;}
   entries.set(cacheKey,entry);
   trim();return entry;
  },
  prepare(input:Omit<Input,'instanceId'>){
   if(disposed)return;
   for(const [instanceId,instance] of Object.entries(input.document.instances))if(input.schema.components[instance.componentId]?.audio){
    const entry=cache.get({...input,instanceId},{start:0,end:0,width:1}) as Entry;start(entry,'background');
   }
   for(const entry of entries.values())if(!input.document.instances[entry.input.instanceId]&&!entry.listeners.size)stop(entry);
   for(const [key,range] of ranges)if(!range.listeners.size&&(!input.schema.components[input.document.instances[range.instanceId]?.componentId]?.audio||range.composition!==input.composition||dependency({...input,instanceId:range.instanceId}).key!==range.dependency)){
    range.stop?.();ranges.delete(key);
   }
  },
  dispose(){if(disposed)return;disposed=true;for(const range of ranges.values())range.stop?.();ranges.clear();for(const entry of entries.values())entry.abort.abort();for(const source of sources.values())source.abort.abort();queue.dispose();workerReady?.reject(new DOMException('Waveform cache closed','AbortError'));workerReady=undefined;worker?.terminate();worker=undefined;entries.clear();latest.clear();sources.clear();lengths.clear();jobs.clear();sourceWork.clear();workerSources.clear();},
 };
 return cache;
}
export function audioWaveformCache(resources:CompositionResources){let cache=scopes.get(resources);if(!cache){cache=createAudioWaveformCache(resources);scopes.set(resources,cache);}return cache;}
export function disposeAudioWaveforms(resources:CompositionResources){scopes.get(resources)?.dispose();scopes.delete(resources);}
