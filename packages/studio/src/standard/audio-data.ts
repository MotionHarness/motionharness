import {decodeAudioOriginal} from '@motionharness/core/composition-audio-media';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import {createWaveformTaskQueue} from '../studio/waveform-task-queue.js';

export type StandardAudioPeaks={bins:Float32Array;duration:number;peak:number};
export const standardPeakRate=200;

function mediaDuration(src:string,signal:AbortSignal):Promise<number>{
 return new Promise((resolve,reject)=>{
  const media=document.createElement('audio');media.preload='metadata';
  const cleanup=()=>{media.onloadedmetadata=null;media.onerror=null;signal.removeEventListener('abort',abort);media.removeAttribute('src');media.load();};
  const abort=()=>{cleanup();reject(signal.reason??new DOMException('Audio cancelled','AbortError'));};
  media.onloadedmetadata=()=>{const duration=media.duration;cleanup();Number.isFinite(duration)&&duration>0?resolve(duration):reject(new Error('Audio duration unavailable'));};
  media.onerror=()=>{cleanup();reject(new Error('Audio metadata unavailable'));};
  signal.addEventListener('abort',abort,{once:true});
  if(signal.aborted){abort();return;}media.src=src;
 });
}

/** Vite media names contain a content fingerprint. A configuration-only rebuild
 * changes its generation URL but must reuse the same original-media peaks. */
export function standardAudioSourceKey(track:StandardAudioTrack){
 const src=track.src.replace(/\/build\/[^/]+\/(?=assets\/[^/?#]+-[\w-]{8,}\.[^/?#]+(?:[?#]|$))/,'/build/media/');
 return `${src}:${track.stream??0}`;
}
/** Project-owned metadata and a bounded peak cache; offscreen clips never request peaks. */
export function createStandardAudioCache({maxBytes=32*1024*1024,decode=decodeAudioOriginal,metadata=mediaDuration}:{maxBytes?:number;decode?:typeof decodeAudioOriginal;metadata?:typeof mediaDuration}={}){
 const controller=new AbortController(),waveQueue=createWaveformTaskQueue({concurrency:2}),metadataQueue=createWaveformTaskQueue({concurrency:4,timeoutMs:10000});
 const durations=new Map<string,Promise<number>>(),peaks=new Map<string,{promise:Promise<StandardAudioPeaks>;bytes:number}>();
 let bytes=0;
 const getPeaks=(track:StandardAudioTrack):Promise<StandardAudioPeaks>=>{
  const key=standardAudioSourceKey(track),cached=peaks.get(key);
  if(cached){peaks.delete(key);peaks.set(key,cached);return cached.promise;}
  const item={promise:undefined as unknown as Promise<StandardAudioPeaks>,bytes:0};
  const task=waveQueue.schedule(async signal=>{
   const response=await fetch(track.src,{signal});if(!response.ok)throw new Error(`Audio unavailable: ${track.src}`);
   const buffer=await decode(await response.arrayBuffer(),track.stream??0,signal),count=Math.max(1,Math.ceil(buffer.duration*standardPeakRate)),bins=new Float32Array(count*2),step=buffer.sampleRate/standardPeakRate;
   let slice=performance.now();
   for(let channel=0;channel<buffer.numberOfChannels;channel++){
    const data=buffer.getChannelData(channel);
    for(let bin=0;bin<count;bin++){
     let low=bins[bin*2],high=bins[bin*2+1];
     for(let i=Math.floor(bin*step),end=Math.min(data.length,Math.floor((bin+1)*step));i<end;i++){const value=data[i];if(value<low)low=value;else if(value>high)high=value;}
     bins[bin*2]=low;bins[bin*2+1]=high;
     if(bin%128===127&&performance.now()-slice>8){await new Promise(resolve=>setTimeout(resolve,0));signal.throwIfAborted();slice=performance.now();}
    }
   }
   let peak=0;for(const value of bins)peak=Math.max(peak,Math.abs(value));
   return {bins,duration:buffer.duration,peak};
  },controller.signal,'visible');
  item.promise=task.promise.then(data=>{
   if(controller.signal.aborted)return data;
   item.bytes=data.bins.byteLength;bytes+=item.bytes;
   for(const [id,entry] of peaks){if(bytes<=maxBytes)break;if(entry.bytes){peaks.delete(id);bytes-=entry.bytes;}}
   return data;
  },error=>{peaks.delete(key);throw error;});
  peaks.set(key,item);return item.promise;
 };
 return {peaks:getPeaks,duration(track:StandardAudioTrack){
  const key=standardAudioSourceKey(track);
  if(!durations.has(key)){
   const task=metadataQueue.schedule(async signal=>{
    if(track.stream||/\.(?:mp4|mov|mkv|webm)(?:[?#]|$)/i.test(track.src))return (await getPeaks(track)).duration;
    try{return await metadata(track.src,signal);}catch(error){if(signal.aborted)throw error;return (await getPeaks(track)).duration;}
   },controller.signal,'background');
   durations.set(key,task.promise.catch(error=>{durations.delete(key);throw error;}));
  }
  return durations.get(key)!;
 },dispose(){controller.abort();metadataQueue.dispose();waveQueue.dispose();durations.clear();peaks.clear();bytes=0;}};
}
export type StandardAudioCache=ReturnType<typeof createStandardAudioCache>;
