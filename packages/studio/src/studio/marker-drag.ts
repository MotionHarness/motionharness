import type {CompositionSchema,MarkerUpdate} from '@motionharness/sdk';
import type {AuthorComputed} from './work-runtime.js';
import type {CompositionDocument} from '@motionharness/core/composition';
import {createAudioSourceClock} from '@motionharness/core/composition-audio';
import {listCompositionMarkers,type ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {MarkerSelection} from './session.js';
import {containsProjectTime,representativeTime} from './project-time-interval.js';
export type MarkerDragMode='move'|'end';

/** A gesture changes authored markers once, even when one source has many occurrences. */
export function createMarkerDragModel(document:CompositionDocument,schema:CompositionSchema,selection:readonly MarkerSelection[],composition?:AuthorComputed,mode:MarkerDragMode='move'){
 return createProjectedMarkerDrag(document.settings.duration,listCompositionMarkers(document,schema),selection,marker=>{
  if(marker.timeSpace!=='source')return;
  if(!composition)throw new Error('Source marker movement requires the composition');
  return createAudioSourceClock(document,schema,marker.source.instanceId,composition);
 },mode);
}
export function createProjectedMarkerDrag(duration:number,available:readonly ListedTimeMarker[],selection:readonly MarkerSelection[],sourceClock?:(marker:ListedTimeMarker)=>ReturnType<typeof createAudioSourceClock>|undefined,mode:MarkerDragMode='move'){
 const items=[...new Map(selection.map(ref=>[ref.id,ref])).values()].map(ref=>{
  const marker=available.find(item=>item.id===ref.id);
  if(!marker)throw new Error('Unknown selected marker');
  if(marker.timeSpace==='object')throw new Error('Object annotations have no timeline time; choose only timed markers to drag');
  const hit=marker.occurrences.find(hit=>ref.occurrenceTime!==undefined&&containsProjectTime(hit,ref.occurrenceTime))??marker.occurrences[0];
  if(!hit)throw new Error('This marker has no visible occurrence');
  const at=ref.occurrenceTime??representativeTime(hit);
  const clock=marker.timeSpace==='source'?sourceClock?.(marker):undefined;
  if(marker.timeSpace==='source'&&!clock)throw new Error('Source marker movement requires the composition');
  return {marker,hit,at,clock};
 });
 const min=Math.min(0,Math.max(...items.map(item=>mode==='end'?item.hit.start-item.hit.end:-item.hit.start))),max=Math.max(0,Math.min(...items.map(item=>duration-item.hit.end)));
 const updatesAt=(delta:number):MarkerUpdate[]|undefined=>{
  const updates:MarkerUpdate[]=[];
  for(const {marker,hit,at,clock} of items){
   if(mode==='end'){
    let start=marker.start,end=marker.end??marker.start;
    if(clock&&marker.timeSpace==='source'){
     const shift=clock.unloopedSourceTime(hit.end+delta)-clock.unloopedSourceTime(hit.end);
     const reverse=clock.unloopedSourceTime(hit.end)<clock.unloopedSourceTime(hit.start);
     if(reverse)start+=shift;else end+=shift;
     if(!clock.clock(hit.end+delta-1e-7).active||start<0||end>marker.source.duration||end<start)return;
    }else end+=delta;
    const changed=Math.abs(start-marker.start)>1e-9||Math.abs(end-(marker.end??marker.start))>1e-9;
    updates.push({id:marker.id,...(start===marker.start?{}:{start}),end:Math.abs(end-start)<1e-9?null:end,...(marker.origin==='agent'&&changed?{origin:'user'}:{})});
    continue;
   }
   const shift=clock&&marker.timeSpace==='source'?clock.sourceTime(at+delta,marker.source.duration)-clock.sourceTime(at,marker.source.duration):delta;
   const start=marker.start+shift,end=marker.end===undefined?undefined:marker.end+shift;
   if(!Number.isFinite(start)||marker.timeSpace==='source'&&(!clock!.clock(at+delta).active||start<0||(end??start)>marker.source.duration))return;
   updates.push({id:marker.id,start,...(end===undefined?{}:{end}),...(marker.origin==='agent'&&Math.abs(shift)>1e-9?{origin:'user'}:{})});
  }
  return updates;
 };
 return {selection,move(requested:number){
  let delta=Math.max(min,Math.min(max,requested)),updates=updatesAt(delta);
  // Keep the whole selection together at a source/clip boundary.
  if(!updates){let valid=0,invalid=delta;for(let i=0;i<40;i++){const next=(valid+invalid)/2;if(updatesAt(next))valid=next;else invalid=next;}delta=valid;updates=updatesAt(delta);}
  if(!updates)throw new Error('The selected markers cannot move at this position');
  return {delta,updates};
 }};
}

export function movedMarkerSelection(markers:readonly ListedTimeMarker[],selection:readonly MarkerSelection[],delta:number):MarkerSelection[]{
 return selection.flatMap(ref=>{
  const marker=markers.find(item=>item.id===ref.id);if(!marker)return [];
  const at=(ref.occurrenceTime??marker.occurrences[0]?.start??marker.start)+delta;
  const hit=marker.occurrences.find(hit=>containsProjectTime(hit,at,1e-7))??marker.occurrences.reduce<typeof marker.occurrences[number]|undefined>((best,hit)=>!best||Math.abs(representativeTime(hit)-at)<Math.abs(representativeTime(best)-at)?hit:best,undefined);
  return [{id:ref.id,...(hit?{occurrenceTime:containsProjectTime(hit,at)?at:representativeTime(hit)}:{})}];
 });
}
