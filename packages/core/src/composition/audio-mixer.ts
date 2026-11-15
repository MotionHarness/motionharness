import type {AudioBinding} from '@motionharness/sdk';
import type {InstanceClock} from './audio-source.js';
import {stretchedAudioWindow, type StretchSegment, type StretchedSegment} from './audio-stretch.js';
export type PreparedAudioClip={id:string;binding:AudioBinding;buffer:AudioBuffer;sourceChannels:Float32Array[];sourceTime(time:number):number;motionTime(time:number):number;gain(clock:InstanceClock):number;clock:(time:number)=>InstanceClock;value:(field:string,time:number)=>unknown;preserved?:StretchSegment[]};
/** Shared PCM mixer. Clip clocks are supplied by Pro bindings or Standard tracks. */
export function mixAudioClips(clips:readonly PreparedAudioClip[], resources:object, start:number,duration:number,sampleRate:number,signal?:AbortSignal,solo?:ReadonlySet<string>) {
  const read=(samples:Float32Array,position:number)=>{
    const index=Math.floor(position);if(index<0||index>=samples.length)return 0;
    const fraction=position-index;return samples[index]*(1-fraction)+(samples[index+1]??0)*fraction;
  };
  const length=Math.round(duration*sampleRate),channels=[new Float32Array(length),new Float32Array(length)];
      for(const clip of clips){
        if(solo?.size&&!solo.has(clip.id))continue;

        let preservedUntil=-Infinity,preserved:StretchedSegment[]=[];
        for(let i=0;i<length;i++){
          if(i%4096===0)signal?.throwIfAborted();
          const time=start+i/sampleRate,clock=clip.clock(time);if(!clock.active)continue;
          const gain=clip.gain(clock);if(!Number.isFinite(gain))throw new Error('Audio gain exceeds numerical range');if(gain===0)continue;
          const position=clip.sourceTime(time);
          if(position<0||position>=clip.buffer.duration)continue;
          if(isAudioSourceHeld(clip.motionTime,time,sampleRate))continue;
          let left=0,right=0;
          if(clip.preserved){
            if(time>=preservedUntil){preservedUntil=(Math.floor(time*10)+1)/10;preserved=stretchedAudioWindow(resources,clip.buffer,clip.sourceChannels,clip.buffer.sampleRate,clip.preserved,time,preservedUntil);}
            let totalWeight=0;
            for(const segment of preserved){
              if(time<(segment.audibleStart??segment.start)||time>=segment.end)continue;
              let weight=1;
              if(segment.blendIn&&time<segment.contentStart+.01)weight=Math.min(weight,(time-segment.contentStart+.01)/.02);
              if(segment.blendOut&&time>segment.contentEnd-.01)weight=Math.min(weight,(segment.contentEnd+.01-time)/.02);
              const sample=(time-segment.start)*clip.buffer.sampleRate;
              left+=read(segment.channels[0],sample)*weight;right+=read(segment.channels[1]??segment.channels[0],sample)*weight;
              totalWeight+=weight;
            }
            if(totalWeight>0){left/=totalWeight;right/=totalWeight;}
          }else{const sample=position*clip.buffer.sampleRate;left=read(clip.sourceChannels[0],sample);right=read(clip.sourceChannels[1]??clip.sourceChannels[0],sample);}
          const pan=Math.max(-1,Math.min(1,readPan(clip,clock.time)));
          // Equal-power mono placement; stereo balance preserves the center.
          if(clip.buffer.numberOfChannels===1){const angle=(pan+1)*Math.PI/4;channels[0][i]+=left*gain*Math.cos(angle);channels[1][i]+=right*gain*Math.sin(angle);}
          else {channels[0][i]+=left*gain*Math.cos(Math.max(0,pan)*Math.PI/2);channels[1][i]+=right*gain*Math.cos(Math.min(0,pan)*Math.PI/2);}
        }
      }
      return {sampleRate,channels};
}
function readPan(clip:PreparedAudioClip,time:number) {
  const value=clip.binding.pan?clip.value(clip.binding.pan,time):0;
  if(typeof value!=='number'||!Number.isFinite(value))throw new Error('Audio parameter must be a finite number');
  return value;
}
/** A sample may straddle a reversal; equal endpoints alone do not mean silence. */
export function isAudioSourceHeld(sourceTime:(time:number)=>number,time:number,sampleRate:number):boolean {
 const current=sourceTime(time);
 return current===sourceTime(time+1/sampleRate)&&current===sourceTime(time+.5/sampleRate);
}
