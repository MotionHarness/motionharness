import {containsProjectTime,representativeTime} from './project-time-interval.js';
import {keyframeIdentity,sameKeyframe as same,studioKeyframeIndex} from './keyframe-index.js';
import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {KeyframeReference,ListedKeyframe} from '@motionharness/core/composition-keyframes';
export type AcceptedEdit={route:string;body:Record<string,unknown>;keyframeOccurrences?:readonly KeyframeReference[]};
const ranges=(key:ListedKeyframe)=>key.occurrences??(key.time===null?[]:[{start:key.time,end:key.time}]);
const cacheKey=(key:ListedKeyframe)=>`${keyframeIdentity(key)}:${JSON.stringify(ranges(key))}`;
/** Keep the explicitly selected occurrence through commits and undo. No guessed
 * inverse is passed back to the kernel when the occurrence topology changes. */
export function reconcileSelectedOccurrences(before:CompositionDocument,after:CompositionDocument,schema:CompositionSchema,selection:readonly KeyframeReference[],memory:Map<string,number>,edit?:AcceptedEdit):KeyframeReference[]{
 if(selection.length===0)return [];
 const old=studioKeyframeIndex(before,schema).sourceKeys,next=studioKeyframeIndex(after,schema).sourceKeys;
 for(const ref of selection){const key=old.find(key=>same(key,ref));if(key&&ref.occurrenceTime!==undefined&&ranges(key).some(range=>containsProjectTime(range,ref.occurrenceTime!,1e-9)))memory.set(cacheKey(key),ref.occurrenceTime);}
 const applied=new Map((edit?.keyframeOccurrences??[]).map(ref=>[keyframeIdentity(ref),ref.occurrenceTime]));
 return selection.flatMap(ref=>{
  const previous=old.find(key=>same(key,ref)),key=next.find(key=>same(key,ref));if(!key)return [];
  const hits=ranges(key),oldHits=previous?ranges(previous):[];
  const explicit=applied.has(keyframeIdentity(ref));
  const wanted=explicit?applied.get(keyframeIdentity(ref)):ref.occurrenceTime;
  let at=explicit?wanted:memory.get(cacheKey(key))??wanted;
  if(at===undefined||!hits.some(hit=>containsProjectTime(hit,at!,1e-9))){
   const index=oldHits.findIndex(hit=>ref.occurrenceTime!==undefined&&containsProjectTime(hit,ref.occurrenceTime,1e-9));
   at=!explicit&&index>=0&&oldHits.length===hits.length?representativeTime(hits[index]):hits.length===1&&hits[0].start===hits[0].end?hits[0].start:undefined;
  }
  const {occurrenceTime,...source}=ref;
  if(at!==undefined){memory.set(cacheKey(key),at);while(memory.size>512)memory.delete(memory.keys().next().value!);return [{...source,occurrenceTime:at}];}
  return [source];
 });
}
