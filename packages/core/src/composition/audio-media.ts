import {appleAudioWindow} from './audio-gapless.js';
import {ALL_FORMATS,AudioSampleSink,EncodedPacketSink,BufferSource,Input} from 'mediabunny';

export interface AudioStreamInfo {index:number;id:number;codec:string|null;sampleRate:number;channels:number;duration:number;durationExact:boolean;name:string|null}
/** Container metadata is read before decoding, so source rate is never confused
 * with the monitor's resampling rate. Index addresses a stream of this original. */
export async function inspectAudioOriginal(bytes:ArrayBuffer):Promise<AudioStreamInfo[]>{
  const input=new Input({formats:ALL_FORMATS,source:new BufferSource(bytes)});
  try{return await Promise.all((await input.getAudioTracks()).map(async(track,index)=>{
    const sampleRate=await track.getSampleRate(),duration=await track.computeDuration(),metadata=appleAudioWindow(bytes);
    const gapless=metadata&&Math.abs(metadata.total-duration*sampleRate)<1?metadata:undefined;
    return {index,id:track.id,codec:await track.getCodec(),sampleRate,channels:await track.getNumberOfChannels(),duration:gapless?gapless.length/sampleRate:duration,durationExact:Boolean(gapless)||((await new EncodedPacketSink(track).getPacket(Infinity,{metadataOnly:true}))?.duration??0)>0,name:await track.getName()};
  }));}
  finally{input.dispose();}
}
export async function decodeAudioOriginal(bytes:ArrayBuffer,stream=0,signal?:AbortSignal):Promise<AudioBuffer>{
  signal?.throwIfAborted();
  const input=new Input({formats:ALL_FORMATS,source:new BufferSource(bytes)});
  const abort=()=>input.dispose();signal?.addEventListener('abort',abort,{once:true});
  try{
    const track=(await input.getAudioTracks())[stream];if(!track)throw new Error(`Audio stream ${stream} is unavailable`);
    const sampleRate=await track.getSampleRate(),numberOfChannels=await track.getNumberOfChannels(),duration=await track.computeDuration();
    if(numberOfChannels<1||numberOfChannels>2)throw new Error('Audio currently supports mono or stereo originals');
    if(!await track.canDecode())throw new Error(`This environment cannot decode ${await track.getCodec()??'the audio codec'}`);
    const exact=((await new EncodedPacketSink(track).getPacket(Infinity,{metadataOnly:true}))?.duration??0)>0;
    const metadata=appleAudioWindow(bytes),gapless=metadata&&Math.abs(metadata.total-duration*sampleRate)<1?metadata:undefined;
    const length=Math.max(1,gapless?.length??Math.round(duration*sampleRate)),resolution=await track.getTimeResolution();
    const buffer=exact?new AudioBuffer({sampleRate,numberOfChannels,length}):undefined;
    let planes=Array.from({length:numberOfChannels},(_,i)=>buffer?buffer.getChannelData(i):new Float32Array(length)),written=0,next:number|undefined;

    for await(const sample of new AudioSampleSink(track).samples()){
      try{
        signal?.throwIfAborted();if(sample.sampleRate!==sampleRate)throw new Error('Changing audio sample rates within one stream is unsupported');
        const timestamp=sample.timestamp-(gapless?.start??0)/sampleRate;let from=Math.round(timestamp*sampleRate);
        // Coarse container clocks can round adjacent packet timestamps. Preserve
        // contiguous PCM within that documented precision, but keep real gaps.
        if(next!==undefined&&resolution<sampleRate&&Math.round(timestamp*resolution)===Math.round(next/sampleRate*resolution)&&Math.abs(from-next)*2*resolution<sampleRate)from=next;
        next=from+sample.numberOfFrames;
        const skip=Math.max(0,-from),count=Math.min(sample.numberOfFrames-skip,exact?length-Math.max(0,from):Infinity);
        if(!exact&&next>planes[0].length){const size=Math.max(next,planes[0].length*2);planes=planes.map(previous=>{const grown=new Float32Array(size);grown.set(previous);return grown;});}
        written=Math.max(written,Math.max(0,from)+Math.max(0,count));
        if(count<=0)continue;
        for(let channel=0;channel<numberOfChannels;channel++){
          const decoded=new Float32Array(sample.numberOfFrames);sample.copyTo(decoded,{format:'f32-planar',planeIndex:channel});
          planes[channel].set(decoded.subarray(skip,skip+count),Math.max(0,from));
        }
      }finally{sample.close();}
    }
    if(buffer)return buffer;
    const decoded=new AudioBuffer({sampleRate,numberOfChannels,length:Math.max(1,written)});planes.forEach((plane,i)=>decoded.getChannelData(i).set(plane.subarray(0,written)));return decoded;
  }finally{signal?.removeEventListener('abort',abort);input.dispose();}
}
