import {audioSourceWaveform,type MappedAudioWaveform} from '@motionharness/core/composition-audio';
import {computeAudioWaveform,type WaveformWork} from './audio-waveform-computation.js';

type Source={sampleRate:number;duration:number;mediaDuration:number;channels:Float32Array[];buffer?:AudioBuffer};
type Message={type:'source';key:string;source:Source}|{type:'compute';token:number;key:string;work:WaveformWork}|{type:'peaks';token:number;key:string}|{type:'cancel';token:number};
const scope=globalThis as unknown as {onmessage:((event:MessageEvent<Message>)=>void)|null;postMessage(message:unknown,transfer?:Transferable[]):void};
const sources=new Map<string,Source>(),jobs=new Map<number,AbortController>();
function send(token:number,type:'preview'|'ready',waveform:MappedAudioWaveform){scope.postMessage({type,token,waveform},waveform.levels.map(level=>level.peaks.buffer as ArrayBuffer));}
scope.onmessage=event=>{
 const message=event.data;
 if(message.type==='source'){
  sources.delete(message.key);sources.set(message.key,message.source);
  let bytes=[...sources.values()].reduce((sum,source)=>sum+source.channels.reduce((sum,channel)=>sum+channel.byteLength,0),0);
  for(const [key,source] of sources){if(bytes<=128*1024*1024||key===message.key)break;bytes-=source.channels.reduce((sum,channel)=>sum+channel.byteLength,0);sources.delete(key);scope.postMessage({type:'source-evicted',key});}
  return;
 }
 if(message.type==='cancel'){jobs.get(message.token)?.abort();jobs.delete(message.token);return;}
 const source=sources.get(message.key);
 if(!source){scope.postMessage({type:'error',token:message.token,error:'Waveform source is unavailable'});return;}
 sources.delete(message.key);sources.set(message.key,source);
 const controller=new AbortController();jobs.set(message.token,controller);
 // Keep the buffer identity with the original, so Core's source peak pyramid
 // survives gain/time-map jobs instead of being rebuilt for each request.
 const buffer=source.buffer??={sampleRate:source.sampleRate,duration:source.duration,length:source.channels[0].length,numberOfChannels:source.channels.length,getChannelData:(channel:number)=>source.channels[channel]} as AudioBuffer;
 if(message.type==='peaks'){
  void audioSourceWaveform(buffer,controller.signal)
   .then(waveform=>{if(!controller.signal.aborted)scope.postMessage({type:'ready',token:message.token,waveform});})
   .catch(error=>{if(!controller.signal.aborted)scope.postMessage({type:'error',token:message.token,error:String(error)});})
   .finally(()=>jobs.delete(message.token));
  return;
 }
 const resources={prepare:async()=>{},audio:async()=>buffer,mediaDuration:()=>source.mediaDuration};
 void computeAudioWaveform(message.work,resources,undefined,controller.signal,data=>{if(!controller.signal.aborted)send(message.token,'preview',data);})
  .then(data=>{if(!controller.signal.aborted)send(message.token,'ready',data);})
  .catch(error=>{if(!controller.signal.aborted)scope.postMessage({type:'error',token:message.token,error:String(error)});})
  .finally(()=>jobs.delete(message.token));
};
// Install the handler before accepting source uploads or compute requests.
scope.postMessage({type:'online'});
