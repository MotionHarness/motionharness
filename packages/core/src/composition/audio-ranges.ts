import type {Composition,CompositionSchema} from '@motionharness/sdk';
import {projectTimeIntervals,instanceTimeBreakpoints,isComputedParameter,type CompositionDocument} from './document.js';
import {createAudioSourceClock,isAudioSourceHeld} from './audio-source.js';
export type AudioPlaybackInterval={start:number;end:number};
// Linked sound loops with its video, but the decoded audio stream can end sooner.
type SourceDuration=number|{mediaDuration:number;audioDuration:number};
function durations(source:SourceDuration){return typeof source==='number'?{mediaDuration:source,audioDuration:source}:source;}
/** Media availability projected through the same local clock used by the mixer.
 * Visibility/mute/gain do not erase a clip from the editor. No author data changes. */
export function staticAudioPlaybackIntervals(document:CompositionDocument,schema:CompositionSchema,id:string,duration:SourceDuration,composition?:Composition<any>,signal?:AbortSignal):AudioPlaybackInterval[]|undefined {
 signal?.throwIfAborted();
 const {mediaDuration,audioDuration}=durations(duration);
 if(audioDuration<=0||mediaDuration<=0)return [];
 const source=createAudioSourceClock(document,schema,id,composition),media=source.mediaInstance;
 const dynamic=Object.entries(source.mediaBinding).some(([role,field])=>['startFrom','playbackRate','holdAt','hold','loop'].includes(role)&&field&&(media.tracks[field]||isComputedParameter(media,schema,field)));
 if(!dynamic){
  const params=source.parametersAt(0);if(params.holdAt!==undefined||params.playbackRate===0)return [];
  if(params.loop&&audioDuration<mediaDuration)return undefined; // The recurring silent tail needs the actual loop clock.
  const a=(0-params.startFrom)/params.playbackRate,b=(audioDuration-params.startFrom)/params.playbackRate;
  let from=Math.min(a,b),to=Math.max(a,b);
  if(params.loop){
   // Unlike an audio file, the video clock clamps negative source seconds to a held frame.
   from=source.reference.kind==='video'&&params.playbackRate>0?a:-Number.MAX_VALUE;
   to=source.reference.kind==='video'&&params.playbackRate<0?a:Number.MAX_VALUE;
  }
  const ranges=projectTimeIntervals(document,schema,source.mediaId,from,to);
  const breaks=instanceTimeBreakpoints(document,schema,source.mediaId),result:AudioPlaybackInterval[]=[];
  for(const range of ranges){const points=[range.start,...breaks.filter(time=>time>range.start&&time<range.end),range.end].sort((a,b)=>a-b);
   for(let i=1;i<points.length;i++){const start=points[i-1],end=points[i];if(end<=start||isAudioSourceHeld(source.unloopedSourceTime,(start+end)/2,48000))continue;
    const previous=result.at(-1);if(previous&&Math.abs(previous.end-start)<1e-10)previous.end=end;else result.push({start,end});
   }
  }
  return result;
 }
 return undefined;
}
export async function audioPlaybackIntervals(document:CompositionDocument,schema:CompositionSchema,id:string,duration:SourceDuration,composition?:Composition<any>,signal?:AbortSignal):Promise<AudioPlaybackInterval[]> {
 const fixed=staticAudioPlaybackIntervals(document,schema,id,duration,composition,signal);if(fixed)return fixed;
 const {mediaDuration,audioDuration}=durations(duration);
 const source=createAudioSourceClock(document,schema,id,composition);
 // Arbitrary authored media clocks are evaluated at playback sample resolution,
 // cooperatively and once per clock dependency, never on playhead updates.
 const rate=48000,last=Math.ceil(document.settings.duration*rate),result:AudioPlaybackInterval[]=[];
 let first:number|undefined,slice=performance.now();
 for(let frame=0;frame<last;frame++){
  if(frame%256===0){signal?.throwIfAborted();if(performance.now()-slice>=4){await new Promise<void>(resolve=>setTimeout(resolve,0));slice=performance.now();}}
  const time=frame/rate,clock=source.clock(time),position=source.sourceTime(time,mediaDuration);
  const active=clock.active&&position>=0&&position<audioDuration&&!isAudioSourceHeld(source.unloopedSourceTime,time,rate);
  if(active&&first===undefined)first=frame;
  else if(!active&&first!==undefined){result.push({start:first/rate,end:frame/rate});first=undefined;}
 }
 if(first!==undefined)result.push({start:first/rate,end:document.settings.duration});
 return result;
}
