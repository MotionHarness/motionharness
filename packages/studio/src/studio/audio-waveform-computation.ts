import type {CompositionSchema} from '@motionharness/sdk';
import type {AuthorComputed} from './work-runtime.js';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {mappedAudioPeaks,audioWaveformLevels,audioSourceWaveform,createAudioSourceClock,type AudioSourceWaveform,type MappedAudioWaveform} from '@motionharness/core/composition-audio';

export interface DisplayAudioWaveform extends MappedAudioWaveform {sourcePeak?:number}
export function sourceWaveformPeak(waveform:AudioSourceWaveform){
 const level=waveform.levels.at(-1)!;
 return Math.max(0,-(level.min[0]??0),level.max[0]??0);
}

export interface WaveformWindow {start:number;end:number;width:number}
export interface WaveformWork {
 document:CompositionDocument;schema:CompositionSchema;instanceId:string;
 start:number;end:number;view:WaveformWindow;
}
export type WaveformResources=Pick<CompositionResources,'prepare'|'audio'>&Partial<Pick<CompositionResources,'mediaDuration'>>;
/** Visible feedback starts immediately, before completing the view-independent
 * track. Neither pass waits for pointer release or an editor idle period. */
export async function computeAudioWaveform(work:WaveformWork,resources:WaveformResources,composition:AuthorComputed|undefined,signal:AbortSignal,preview:(data:DisplayAudioWaveform)=>void):Promise<DisplayAudioWaveform>{
 const {document,schema,instanceId,start,end,view}=work;
 if(end<=start)return audioWaveformLevels(new Float32Array(2),start,end);
 const source=createAudioSourceClock(document,schema,instanceId,composition);
 await resources.prepare([source.reference]);
 const buffer=await resources.audio(source.reference,source.stream);
 const sourcePeak=sourceWaveformPeak(await audioSourceWaveform(buffer,signal));
 if(view.end>start&&view.start<end){
  const peaks=await mappedAudioPeaks(document,schema,instanceId,resources,view.start,view.end,view.width,composition,signal,{feedback:true});
  signal.throwIfAborted();preview({...await audioWaveformLevels(peaks,view.start,view.end),sourcePeak});
 }
 // Sample resolution for normal tracks; cap one very long track at 64 MiB.
 // The peak pyramid, rather than a fixed image, supports every editor zoom.
 const count=Math.max(1,Math.min(8*1024*1024,Math.ceil((end-start)*48000)));
 const peaks=await mappedAudioPeaks(document,schema,instanceId,resources,start,end,count,composition,signal);
 signal.throwIfAborted();return {...await audioWaveformLevels(peaks,start,end),sourcePeak};
}
