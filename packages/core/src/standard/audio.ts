import {decodeAudioOriginal} from '../composition/audio-media.js';
import {mixAudioClips,type PreparedAudioClip} from '../composition/audio-mixer.js';
import type {CompositionAudio} from '../composition/audio.js';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';
export {createCompositionAudioPlayer} from '../composition/audio-player.js';

/** Build output owns immutable source URLs; each saved/exported document owns
 * its timing and gain. Source-list changes always require a new host build. */
export function resolveStandardAudioTracks(tracks:readonly StandardAudioTrack[],sources:readonly StandardAudioTrack[]):readonly StandardAudioTrack[] {
  if(tracks.length!==sources.length||tracks.some((track,index)=>(track.stream??0)!==(sources[index].stream??0)))throw new Error('Audio sources changed; rebuild the Standard project');
  return tracks.map((track,index)=>({...track,src:sources[index].src}));
}

/** Configured tails survive editing even when a non-looping original ends earlier. */
export function standardAudioTiming(track:StandardAudioTrack,mediaDuration:number) {
  const start=track.start??0,offset=track.offset??0,remaining=Math.max(0,mediaDuration-offset);
  const duration=track.duration??remaining;
  return {start,offset,remaining,duration,playable:track.loop?duration:Math.min(duration,remaining)};
}

/** The mixer and waveform read the same source clock and gain envelope.
 * Mute affects playback only; it must not hide the original waveform in Studio. */
export function standardAudioPlayback(track:StandardAudioTrack,mediaDuration:number) {
  const timing=standardAudioTiming(track,mediaDuration);
  const unloopedSourceTime=(time:number)=>timing.offset+time-timing.start;
  const sourceTime=track.loop&&mediaDuration>0?(time:number)=>((unloopedSourceTime(time)%mediaDuration)+mediaDuration)%mediaDuration:unloopedSourceTime;
  const level=10**((track.volume??0)/20),fadeIn=track.fadeIn??0,fadeOut=track.fadeOut??0;
  const ramp=(elapsed:number,length:number)=>length?Math.min(1,Math.max(0,elapsed/length)):1;
  const gain=(elapsed:number)=>level*ramp(elapsed,fadeIn)*ramp(timing.duration-elapsed,fadeOut);
  return {...timing,unloopedSourceTime,sourceTime,gain};
}

/** Standard supplies ordinary project-second tracks to the existing PCM mixer. */
export function createStandardAudio(tracks:readonly StandardAudioTrack[],signal:AbortSignal):CompositionAudio {
  const sampleRate=48000,cache=new Map<string,Promise<AudioBuffer>>(),resources={};
  let clips:PreparedAudioClip[]=[],preparing:Promise<void>|undefined;
  const prepare=()=>preparing??=(async()=>{
    clips=await Promise.all(tracks.map(async(track,index)=>{
      const key=`${track.src}:${track.stream??0}`;
      if(!cache.has(key))cache.set(key,(async()=>{const response=await fetch(track.src,{signal});if(!response.ok)throw new Error(`Audio unavailable: ${track.src}`);return decodeAudioOriginal(await response.arrayBuffer(),track.stream??0,signal);})());
      const buffer=await cache.get(key)!,clip=standardAudioPlayback(track,buffer.duration);
      return {id:String(index),binding:{asset:'src',pan:'pan'},buffer,sourceChannels:Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i)),
        clock:(time:number)=>({time,input:time,elapsed:time-clip.start,active:!track.muted&&time>=clip.start&&time<clip.start+clip.duration}),
        sourceTime:clip.sourceTime,motionTime:clip.unloopedSourceTime,
        value:()=>track.pan??0,gain:clock=>clip.gain(clock.elapsed),
      } satisfies PreparedAudioClip;
    }));
  })();
  return {sampleRate,numberOfChannels:2,instanceIds:tracks.map((_,index)=>String(index)),prepare,
    async render(start,duration,abort){signal.throwIfAborted();abort?.throwIfAborted();await prepare();return mixAudioClips(clips,resources,start,duration,sampleRate,abort??signal);},
  };
}
