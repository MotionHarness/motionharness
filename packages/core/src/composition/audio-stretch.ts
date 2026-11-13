import { Stretch } from '@soundtouchjs/core';

// Bound a single synchronous DSP job before allocating PCM or filling its FIFOs.
// Cache eviction cannot protect transient processor memory.
const processingBudget=64*1024*1024,inputChunkFrames=4096;
function requireProcessingBudget(frames:number,channels:number,processor:Stretch){
  const fifoFrames=Math.ceil((inputChunkFrames+processor.sampleReq)/processor.tempo)+processor.outputChunkSize;
  const bytes=frames*channels*4+fifoFrames*2*4*2+processor.sampleReq*2*4;
  if(!Number.isSafeInteger(frames)||frames<1||!Number.isFinite(bytes)||bytes>processingBudget){
    throw new Error('Pitch preservation exceeds the processing memory budget; increase the speed or choose resample mode.');
  }
}

/** Offline PCM processing avoids worklet startup silence. The same output is
 * consumed by preview and export. This adapter owns draining and tail padding. */
export function stretchAudio(input: readonly Float32Array[], sampleRate: number, frames: number, window?:{start:number;length:number},output?:{start:number;length:number}): Float32Array[] {
  if(!Number.isSafeInteger(frames)||frames<1||!input.length)throw new Error('Invalid audio stretch size');
  const sourceLength=input[0].length,length=window?.length??sourceLength;
  const outputStart=output?.start??0,outputLength=output?.length??frames,outputEnd=outputStart+outputLength;
  if(!Number.isSafeInteger(outputStart)||!Number.isSafeInteger(outputLength)||outputStart<0||outputLength<1||outputEnd>frames)throw new Error('Invalid audio output window');
  if(input.some(channel=>channel.length!==sourceLength)||sourceLength<1||length<1)throw new Error('Invalid audio channel lengths');
  const sampleAt=(channel:Float32Array,index:number)=>{
    if(!window)return channel[index];
    if(sourceLength===1)return channel[0];
    const period=2*(sourceLength-1);let at=((index+window.start)%period+period)%period;if(at>=sourceLength)at=period-at;
    return channel[at];
  };
  const processor=new Stretch({sampleRate,createBuffers:true});
  const inputBuffer=processor.inputBuffer,outputBuffer=processor.outputBuffer;
  if(!inputBuffer||!outputBuffer)throw new Error('Audio stretch buffers unavailable');
  processor.tempo=length/frames;
  requireProcessingBudget(frames,input.length,processor);
  if(length===frames)return input.map(channel=>Float32Array.from({length:outputLength},(_,i)=>sampleAt(channel,outputStart+i)));
  const result=Array.from({length:input.length},()=>new Float32Array(outputLength));
  let written=0,read=0;
  const chunk=inputChunkFrames;
  // A bounded tail flush is sufficient for the processor's public overlap and
  // input window. Missing FIFO data is never emitted as output silence.
  const tail=Math.max(processor.sampleReq*4,Math.ceil(sampleRate));
  while(written<outputEnd && read<length+tail){
    const data=new Float32Array(chunk*2);
    for(let i=0;i<chunk&&read+i<length;i++){
      data[2*i]=sampleAt(input[0],read+i);data[2*i+1]=sampleAt(input[1]??input[0],read+i);
    }
    inputBuffer.putSamples(data);processor.process();read+=chunk;
    const skip=Math.min(outputBuffer.frameCount,Math.max(0,outputStart-written));
    if(skip){outputBuffer.receive(skip);written+=skip;}
    const count=Math.min(outputBuffer.frameCount,outputEnd-written);
    if(count){
      const output=new Float32Array(count*2);outputBuffer.extract(output,0,count);outputBuffer.receive(count);
      for(let i=0;i<count;i++){result[0][written-outputStart+i]=output[2*i];if(result[1])result[1][written-outputStart+i]=output[2*i+1];}
      written+=count;
    }
  }
  if(written!==outputEnd)throw new Error('Pitch preserving processor could not complete the requested interval');
  return input.length===1?[result[0]]:result;
}

export interface StretchSegment {start:number;end:number;sourceStart:number;sourceEnd:number}
export interface StretchedSegment {start:number;end:number;audibleStart?:number;contentStart:number;contentEnd:number;blendIn:boolean;blendOut:boolean;channels:Float32Array[]}
export function stretchSegment(channels:readonly Float32Array[],sampleRate:number,segment:StretchSegment,blendIn:boolean,blendOut:boolean):StretchedSegment {

    const rate=(segment.sourceEnd-segment.sourceStart)/(segment.end-segment.start);
    const probe=new Stretch({sampleRate,createBuffers:true});probe.tempo=rate;
    // A short slow segment still needs complete input analysis windows. Size
    // context in source samples, then convert it to output samples for trimming.
    const padding=Math.ceil(Math.max(sampleRate*.1*rate,probe.sampleReq*2)/rate),sourcePadding=Math.round(padding*rate);
    const from=Math.round(segment.sourceStart*sampleRate),to=Math.round(segment.sourceEnd*sampleRate);
    const count=to-from+2*sourcePadding;
    const countOut=Math.round((segment.end-segment.start)*sampleRate);
    const overlap=Math.round(sampleRate*.01);
    const before=blendIn?overlap:0,after=blendOut?overlap:0;
    const stretched=stretchAudio(channels,sampleRate,countOut+2*padding,
      {start:from-sourcePadding,length:count},
      {start:padding-before,length:countOut+before+after});
    return {start:segment.start-before/sampleRate,end:segment.end+after/sampleRate,contentStart:segment.start,contentEnd:segment.end,blendIn,blendOut,
      channels:stretched};
}

// Canonical processing blocks are independent of clip cuts, playback chunks and
// export frame boundaries. Only PCM is cached; source buffers are weakly keyed.
const sourceIds=new WeakMap<object,number>();let nextSourceId=0;
const processingCaches=new WeakMap<object,{bytes:number;entries:Map<string,{channels:Float32Array[];bytes:number}>}>();
export function clearAudioProcessingCache(owner:object){processingCaches.delete(owner);}
const cacheBudget=32*1024*1024,blockSeconds=4,overlap=.01;
export function canonicalStretchSegments(segments:readonly StretchSegment[]):StretchSegment[]{
 const result:StretchSegment[]=[];
 for(const item of segments){const previous=result.at(-1);
  if(previous&&Math.abs(previous.end-item.start)<1e-10&&Math.abs(previous.sourceEnd-item.sourceStart)<1e-10&&Math.abs((previous.sourceEnd-previous.sourceStart)*(item.end-item.start)-(item.sourceEnd-item.sourceStart)*(previous.end-previous.start))<1e-12){previous.end=item.end;previous.sourceEnd=item.sourceEnd;}else result.push({...item});
 }
 return result;
}
export function stretchedAudioWindow(owner:object,source:object,channels:readonly Float32Array[],sampleRate:number,plan:readonly StretchSegment[],start:number,end:number):StretchedSegment[]{
 let cache=processingCaches.get(owner);if(!cache){cache={bytes:0,entries:new Map()};processingCaches.set(owner,cache);}const processed=cache.entries;
 let sourceId=sourceIds.get(source);if(sourceId===undefined){sourceId=++nextSourceId;sourceIds.set(source,sourceId);}
 const result:StretchedSegment[]=[];
 for(let index=0;index<plan.length;index++){
  const segment=plan[index];if(segment.end+overlap<start||segment.start-overlap>end)continue;
  const rate=(segment.sourceEnd-segment.sourceStart)/(segment.end-segment.start);
  const origin=segment.start-segment.sourceStart/rate;
  const first=Math.max(Math.floor((segment.start-origin)/blockSeconds),Math.floor((start-overlap-origin)/blockSeconds)),last=Math.min(Math.ceil((segment.end-origin)/blockSeconds)-1,Math.floor((end+overlap-origin)/blockSeconds));
  for(let block=first;block<=last;block++){
   const from=origin+block*blockSeconds,to=Math.min(segment.end,from+blockSeconds),contentStart=Math.max(from,segment.start);
   const sourceStart=segment.sourceStart+(from-segment.start)*rate,sourceEnd=sourceStart+blockSeconds*rate;
   const probe=new Stretch({sampleRate,createBuffers:true});probe.tempo=rate;
   const padding=Math.ceil(Math.max(sampleRate*.1*rate,probe.sampleReq*2)/rate),sourcePadding=Math.round(padding*rate);
   // These are exactly the integer inputs consumed by the DSP. Split-window
   // reconstruction may differ by one floating-point ULP, but not by a sample.
   const key=JSON.stringify([sourceId,sampleRate,Math.round(sourceStart*sampleRate),Math.round(sourceEnd*sampleRate),padding,sourcePadding]);
   let entry=processed.get(key);
   if(entry){processed.delete(key);processed.set(key,entry);}else{
    const data=stretchSegment(channels,sampleRate,{start:from,end:from+blockSeconds,sourceStart,sourceEnd},true,true).channels;
    const bytes=data.reduce((sum,channel)=>sum+channel.buffer.byteLength,0);entry={channels:data,bytes};
    if(bytes<=cacheBudget){while(cache.bytes+bytes>cacheBudget&&processed.size){const oldest=processed.keys().next().value!;cache.bytes-=processed.get(oldest)!.bytes;processed.delete(oldest);}processed.set(key,entry);cache.bytes+=bytes;}
   }
   const blendIn=from>segment.start||index>0&&Math.abs(plan[index-1].end-segment.start)<1e-9;
   const blendOut=to<segment.end||index+1<plan.length&&Math.abs(segment.end-plan[index+1].start)<1e-9;
   result.push({start:from-overlap,audibleStart:contentStart-(blendIn?overlap:0),end:to+(blendOut?overlap:0),contentStart,contentEnd:to,blendIn,blendOut,channels:entry.channels});
  }
 }
 return result;
}
