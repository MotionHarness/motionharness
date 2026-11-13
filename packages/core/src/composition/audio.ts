import {createAudioFadeReader} from './audio-fades.js';
import {createAudioGainReader} from './audio-gain.js';
import {planPreservedAudio} from './audio-preserve.js';
import {compileInstanceClock,createAudioSourceClock} from './audio-source.js';
import { type CompositionSchema, type Composition } from '@motionharness/sdk';
import { compositionInstanceOwners, isComputedParameter, type CompositionDocument } from './document.js';
import type { CompositionResources } from './resources.js';
import {mixAudioClips,type PreparedAudioClip} from './audio-mixer.js';
import {compositionTimeRanges} from './timing.js';

export interface AudioChunk { sampleRate:number; channels:Float32Array[] }
export interface CompositionAudio {
  readonly sampleRate:number;
  readonly numberOfChannels:number;
  readonly instanceIds:readonly string[];
  prepare(signal?:AbortSignal):Promise<void>;
  render(start:number,duration:number,signal?:AbortSignal):Promise<AudioChunk>;
}

/** Saved visibility applies to the complete owned subtree, including sounds. */
function visibleAudioInstanceIds(document:CompositionDocument,schema:CompositionSchema,owners=compositionInstanceOwners(document,schema)):string[]{
  return Object.entries(document.instances).filter(([id,instance])=>{
    if(!schema.components[instance.componentId].audio)return false;
    for(let at:string|undefined=id;at;at=owners.get(at))if(document.instances[at].visible===false)return false;
    return true;
  }).map(([id])=>id);
}
export function hasCompositionAudio(document:CompositionDocument,schema:CompositionSchema):boolean {
  return visibleAudioInstanceIds(document,schema).length>0;
}

/** Immutable data snapshot; collecting clips does not depend on mounted JSX. */
export function createCompositionAudio(document:CompositionDocument,schema:CompositionSchema,resources:Pick<CompositionResources,'audio'>&Partial<Pick<CompositionResources,'mediaDuration'>>,options:{sampleRate?:number;solo?:ReadonlySet<string>;composition?:Composition<any>;range?:{start:number;duration:number;blockSamples?:number}}={}):CompositionAudio {
  document=structuredClone(document);schema=structuredClone(schema);
  const fadeWindowFor=createAudioFadeReader(document,schema);
  const solo=options.solo?new Set(options.solo):undefined;
  const sampleRate=options.sampleRate??48000;
  if(!Number.isSafeInteger(sampleRate)||sampleRate<=0)throw new Error('Audio sample rate must be a positive integer');
  const owners=compositionInstanceOwners(document,schema);
  let ids=visibleAudioInstanceIds(document,schema,owners);
  const range=options.range;
  if(range && (range.start>0 || range.duration<document.settings.duration) && ids.length) {
    const lastIndex=Math.max(0,Math.round(range.duration*sampleRate)-1),step=1/sampleRate;
    const blockSamples=range.blockSamples??lastIndex+1;
    if(!Number.isSafeInteger(blockSamples)||blockSamples<=0)throw new Error('Audio block size must be a positive integer');
    // Match render(blockStart, duration): regrouping these additions can move
    // the last sample across a clip edge when the selection starts between ticks.
    const sampleTime=(n:number)=>{const offset=n-n%blockSamples;return (range.start+offset/sampleRate)+(n-offset)/sampleRate;};
    const lastSample=sampleTime(lastIndex);
    const ranges=compositionTimeRanges(document,schema);
    ids=ids.filter(id=>{
      const clip=ranges.get(id)!;
      const clock=compileInstanceClock(document,schema,document.instances[id].linkedVideo?owners.get(id)!:id,owners);
      const spans=clip.intervals??[{start:clip.visibleStart,end:clip.visibleEnd}];
      return spans.some(({start,end})=>{
        if(end<range.start-step || start>lastSample+step) return false;
        // Each span is contiguous. Test the nearest actual samples at its
        // entrance: the mixer's clock decides the open edge, even in reverse.
        // Adding a duration and subtracting a start need not round identically.
        const first=Math.min(lastIndex,Math.max(0,Math.ceil((start-range.start)*sampleRate)));
        for(let n=Math.max(0,first-1);n<=Math.min(lastIndex,first+1);n++){
          if(clock(sampleTime(n)).active) return true;
        }
        return false;
      });
    });
  }
  let clips:PreparedAudioClip[]=[];let preparing:Promise<void>|undefined;
  async function prepare(signal?:AbortSignal){
    signal?.throwIfAborted();
    if(!preparing)preparing=(async()=>{
      const audible=ids.filter(id=>{
        const instance=document.instances[id],binding=schema.components[instance.componentId].audio!;
        return (!solo?.size||solo.has(id))&&!(binding.muted&&!instance.tracks[binding.muted]&&!isComputedParameter(instance,schema,binding.muted)&&instance.values[binding.muted]===true);
      });
      clips=await Promise.all(audible.map(async id=>{
        const instance=document.instances[id],binding=schema.components[instance.componentId].audio!;
        const source=createAudioSourceClock(document,schema,id,options.composition);const value=source.value;
        const reference=source.reference;
        const buffer=await resources.audio(reference,binding.stream?instance.values[binding.stream] as number:0);
        const mediaDuration=reference.kind==='video'?resources.mediaDuration?.(reference)??buffer.duration:buffer.duration;
        const clip:PreparedAudioClip={id,binding,buffer,sourceTime:time=>source.sourceTime(time,mediaDuration),motionTime:source.unloopedSourceTime,gain:createAudioGainReader(binding,value,fadeWindowFor(id,source.mediaId)),sourceChannels:Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i)),clock:source.clock,value};
        signal?.throwIfAborted();
        if(binding.pitchMode&&instance.values[binding.pitchMode]==='preserve'){
          clip.preserved=planPreservedAudio(document,schema,id,owners,source,buffer,clip.sourceTime);
        }
        return clip;
      }));
    })().catch(error=>{preparing=undefined;throw error;});
    await preparing;signal?.throwIfAborted();
  }

  return {sampleRate,numberOfChannels:2,instanceIds:ids,prepare,
    async render(start,duration,signal){
      if(![start,duration].every(Number.isFinite)||duration<0)throw new Error('Invalid audio interval');
      await prepare(signal);
      return mixAudioClips(clips,resources,start,duration,sampleRate,signal,solo);
    },
  };
}

export {createCompositionAudioPlayer} from './audio-player.js';

export {createAudioSourceClock,compileInstanceClock} from './audio-source.js';
export {nextPreviewFrameTime} from './audio-preview-player.js';
export {mappedAudioPeaks,audioWaveformLevels,readAudioWaveform,audioSourceWaveform,canReadAudioSourceWaveform,createAudioWaveformReader,type AudioSourceWaveform,type MappedAudioWaveform} from './audio-waveform.js';

export {createAudioFadeReader,audioFadeGain} from './audio-fades.js';

export {audioPlaybackIntervals,staticAudioPlaybackIntervals,type AudioPlaybackInterval} from './audio-ranges.js';
