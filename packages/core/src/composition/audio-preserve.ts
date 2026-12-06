import type {CompositionSchema} from '@motionharness/sdk';
import {isComputedParameter,projectTimeIntervals,type CompositionDocument} from './document.js';
import type {createAudioSourceClock} from './audio-source.js';
import {canonicalStretchSegments,type StretchSegment} from './audio-stretch.js';

/** Validate and plan deterministic, forward piecewise-constant pitch preservation. */
export function planPreservedAudio(
  document:CompositionDocument,
  schema:CompositionSchema,
  id:string,
  owners:ReadonlyMap<string,string>,
  source:ReturnType<typeof createAudioSourceClock>,
  buffer:Pick<AudioBuffer,'duration'|'sampleRate'>,
  sourceTime:(time:number)=>number,
):StretchSegment[] {
  const instance=document.instances[id],binding=source.binding;
  if(binding.startFrom&&isComputedParameter(instance,schema,binding.startFrom))throw new Error('保持音高需要可确定的线性素材时间；请先烘焙素材起点或使用随速度改变模式。');

  const ranges=projectTimeIntervals(document,schema,id,-Number.MAX_VALUE,Number.MAX_VALUE);
  const active=(a:number,b:number,pad=0)=>ranges.some(range=>b>range.start-pad&&a<range.end+pad);
  const breaks=new Set<number>([0,document.settings.duration]);
  for(let at:string|undefined=id;at;at=owners.get(at))for(const key of document.instances[at].timeRemap?.keyframes??[]){
    for(const hit of projectTimeIntervals(document,schema,at,key.time,key.time,true,true)){breaks.add(hit.start);breaks.add(hit.end);}
  }
  if(binding.startFrom)for(const key of instance.tracks[binding.startFrom]?.keyframes??[])for(const hit of projectTimeIntervals(document,schema,id,key.time,key.time,false,true)){breaks.add(hit.start);breaks.add(hit.end);}
  for(let at:string|undefined=id;at;at=owners.get(at)){
    const tracks=[document.instances[at].timeRemap,...(at===id&&binding.startFrom?[instance.tracks[binding.startFrom]]:[])];
    for(const track of tracks){const keys=track?.keyframes??[];for(let i=1;i<keys.length;i++)if(keys[i-1].value!==keys[i].value&&keys[i-1].easing!=='linear')throw new Error('保持音高目前支持线性时间锚点；连续曲线请使用随速度改变模式。');}
  }
  for(const [role,field] of Object.entries(source.mediaBinding)){
    if(!['startFrom','playbackRate','holdAt','hold','loop'].includes(role))continue;
    if(source.mediaInstance.tracks[field]?.loop){
      throw new Error('保持音高目前不支持循环的素材时间参数轨道；请使用随速度改变模式。');
    }
    if(isComputedParameter(source.mediaInstance,schema,field)){
      throw new Error('保持音高需要可确定的素材时间；请先烘焙素材时间参数。');
    }
    for(const key of source.mediaInstance.tracks[field]?.keyframes??[]){
      for(const hit of projectTimeIntervals(document,schema,source.mediaId,key.time,key.time,false,true)){
        breaks.add(hit.start);
        breaks.add(hit.end);
      }
    }
  }
  const points=[...breaks].sort((a,b)=>a-b);const segments:StretchSegment[]=[];
  for(let i=1;i<points.length;i++){
    const a=points[i-1],b=points[i];if(b<=a||!active(a,b,.01))continue;
    if([a,a+(b-a)*.25,a+(b-a)*.5,a+(b-a)*.75].some(time=>source.parametersAt(time).loop))throw new Error('保持音高目前不支持循环素材；请使用随速度改变模式。');
    // Endpoints can belong to the next media-control segment (hold/rate/offset).
    // Fit the interior line, then keep exact endpoints only when continuous.
    const first=sourceTime(a+(b-a)*.25),last=sourceTime(a+(b-a)*.75);
    const fittedFrom=first-(last-first)/2,fittedTo=last+(last-first)/2;
    const left=sourceTime(a),right=sourceTime(b);
    const from=Math.abs(left-fittedFrom)<=1e-7?left:fittedFrom;
    const to=Math.abs(right-fittedTo)<=1e-7?right:fittedTo,rate=(to-from)/(b-a);
    for(const fraction of [.125,.25,.5,.75,.875])if(Math.abs(sourceTime(a+(b-a)*fraction)-(from+(to-from)*fraction))>1e-7)throw new Error('保持音高目前支持线性时间锚点；连续曲线请使用随速度改变模式。');
    if(rate===0)continue;
    if(rate<0){if(!active(a,b))continue;throw new Error('保持音高目前支持正向分段恒速；倒放请使用随速度改变模式。');}
    const validStart=Math.max(a,a-from/rate),validEnd=Math.min(b,a+(buffer.duration-from)/rate);
    if(Math.round((validEnd-validStart)*buffer.sampleRate)<1)continue;
    segments.push({start:validStart,end:validEnd,sourceStart:from+(validStart-a)*rate,sourceEnd:from+(validEnd-a)*rate});
  }
  return canonicalStretchSegments(segments);
}
