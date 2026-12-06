import {attachedInstanceReferences,compositionInstanceOwners} from './instance-tree.js';
import type { CompositionSchema, InstanceReference, InstanceTiming } from '@motionharness/sdk';
import type {CompositionDocument} from './document.js';
import {projectTimeIntervals,projectTimeIntervalsBatch,instanceLocalTime,instanceTimeInputRange,type ProjectTimeInterval} from './time-projection.js';

export interface InstanceTimeRange {
  start: number;
  end: number;
  /** Project time corresponding to local animation time zero. */
  origin: number|null;
  ownerOrigin: number|null;
  intervals?:ProjectTimeInterval[];
  visibleStart: number;
  visibleEnd: number;
  editable: boolean;
}
/** Ranges follow declared component containment. Group clipping never rewrites member timing. */
export function compositionTimeRanges(document: CompositionDocument, schema: CompositionSchema): Map<string, InstanceTimeRange> {
  const ranges = new Map<string, InstanceTimeRange>();
  const projectedIds: string[] = [];
  function collect(id: string, mappedOwner = false) {
    const instance = document.instances[id];
    if (mappedOwner && !instance.linkedVideo) projectedIds.push(id);
    const mapped = mappedOwner || Boolean(instance.timeRemap);
    for (const reference of attachedInstanceReferences(instance)) collect(reference.$instance, mapped);
    for (const [name, field] of Object.entries(schema.components[instance.componentId].parameters)) {
      const refs = field.kind === 'component' ? [instance.values[name] as InstanceReference] : field.kind === 'component-list' ? instance.values[name] as InstanceReference[] : [];
      for (const ref of refs) collect(ref.$instance, mapped);
    }
  }
  collect(document.rootInstanceId);
  if (document.cameraInstanceId) collect(document.cameraInstanceId);
  const projected = projectedIds.length ? projectTimeIntervalsBatch(document, schema, projectedIds.map(instanceId => ({ instanceId, start: -Number.MAX_VALUE, end: Number.MAX_VALUE, inputSpace: true }))) : [];
  const intervalsById = new Map(projectedIds.map((id, index) => [id, projected[index]]));
  function visit(id: string, ownerRange?: InstanceTimeRange, editable = false) {
    const instance = document.instances[id], timing = instance.timing;
    const ownerOrigin = ownerRange ? ownerRange.origin : 0, start = (ownerOrigin??0) + timing.start;
    const end = timing.duration === undefined ? Math.max(start, ownerRange?.end ?? document.settings.duration) : start + timing.duration;
    const range:InstanceTimeRange = { start, end, origin: ownerOrigin===null||instance.timeRemap?null:start - (timing.offset ?? 0), ownerOrigin,
      visibleStart: Math.max(start, ownerRange?.visibleStart ?? 0), visibleEnd: Math.min(end, ownerRange?.visibleEnd ?? document.settings.duration), editable };
    if(instance.linkedVideo&&ownerRange){Object.assign(range,ownerRange,{editable:false});}
    else if(ownerOrigin===null){
      const intervals=intervalsById.get(id)!;
      range.intervals=intervals;range.start=intervals[0]?.start??0;range.end=intervals.at(-1)?.end??0;
      range.visibleStart=range.start;range.visibleEnd=range.end;
    }
    ranges.set(id, range);
    for(const reference of attachedInstanceReferences(instance))visit(reference.$instance,range,true);
    for (const [name, field] of Object.entries(schema.components[instance.componentId].parameters)) {
      const refs = field.kind === 'component' ? [instance.values[name] as InstanceReference] : field.kind === 'component-list' ? instance.values[name] as InstanceReference[] : [];
      for (const ref of refs) visit(ref.$instance, range, field.editableTiming !== false);
    }
  }
  visit(document.rootInstanceId);
  if (document.cameraInstanceId) visit(document.cameraInstanceId);
  return ranges;
}
/** Move the clock with the layer, or trim its window while preserving the clock.
 * A gesture may reuse a range prepared from this same immutable document/schema. */
export function changeCompositionTimeRange(document: CompositionDocument, schema: CompositionSchema, id: string,
  mode: 'move' | 'start' | 'end', projectTime: number, occurrence?:Pick<ProjectTimeInterval,'start'|'end'>, preparedRange?:InstanceTimeRange): InstanceTiming {
  const range = preparedRange ?? compositionTimeRanges(document, schema).get(id);
  if (!range?.editable || !Number.isFinite(projectTime)) throw new Error('Layer timing is not editable');
  const timing = document.instances[id].timing;
  if(range.ownerOrigin===null){
    const parent=compositionInstanceOwners(document,schema).get(id);if(!parent)throw new Error('Layer has no containing clock');
    const hit=occurrence??range.intervals?.[0];if(!hit)throw new Error('This clip has no visible occurrence to edit');
    const left=instanceLocalTime(document,schema,parent,hit.start),right=instanceLocalTime(document,schema,parent,hit.end),target=instanceLocalTime(document,schema,parent,projectTime);
    const length=timing.duration??((instanceTimeInputRange(document,schema,id)?.end??NaN)-(timing.offset??0));
    if(!Number.isFinite(length)||length<=0)throw new Error('This clip has no editable duration');
    if(mode==='move')return {...timing,start:timing.start+target-left,duration:length};
    if(Math.abs(projectTime-(mode==='start'?hit.start:hit.end))<1e-12)return {...timing};
    const epsilon=Math.min(1/document.settings.fps/1000,Math.max(1e-8,(hit.end-hit.start)/1000));
    const direction=instanceLocalTime(document,schema,parent,projectTime+epsilon)-instanceLocalTime(document,schema,parent,projectTime-epsilon);
    if(direction===0)throw new Error('父组在此定格或折返，请拖到时间连续变化的位置。');
    const reversed=direction<0,trimStart=(mode==='start')!==reversed,delta=target-(trimStart?timing.start:timing.start+length);
    const result={...timing,duration:length+(trimStart?-delta:delta)};
    if(!(result.duration>0))throw new Error('Layer end must be after its start');
    if(trimStart){result.start+=delta;result.offset=(timing.offset??0)+delta;}
    const candidate={...document,instances:{...document.instances,[id]:{...document.instances[id],timing:result}}};
    const projected=projectTimeIntervals(candidate,schema,id,-Number.MAX_VALUE,Number.MAX_VALUE,true);
    if(!projected.some(interval=>Math.abs((mode==='start'?interval.start:interval.end)-projectTime)<1e-8))throw new Error('父组时间变化使此处无法形成片段边界，请调整到相邻位置。');
    return result;
  }
  const start = mode === 'end' ? range.start : projectTime;
  const end = mode === 'move' ? projectTime + (range.end - range.start) : mode === 'end' ? projectTime : range.end;
  if (!(end > start)) throw new Error('Layer end must be after its start');
  const offset = (timing.offset ?? 0) + (mode === 'start' ? start - range.start : 0);
  const result: InstanceTiming = { ...timing, start: start - range.ownerOrigin, duration: end - start };
  if (Math.abs(offset) < 1e-10) delete result.offset; else result.offset = offset;
  return result;
}
