import {TimelinePlayhead} from '@motionharness/ui/timeline';
import { timelineRowCurves, type CurveSelection } from '../../studio/timeline-curves.js';
import { TimelineCurveLegend } from './TimelineCurveLegend.js';
import { useSyncExternalStore } from 'react';
import { PointerMenu } from '../common/PointerMenu.js';
import {Button} from '@motionharness/ui/button';
import { DropdownMenuItem } from '@motionharness/ui/dropdown-menu';
import { TimelineMenuTime } from './TimelineMenuTime.js';
import { keyframeClipboard } from '../../studio/keyframe-clipboard.js';
import { keyframeSnapTargets, snapKeyframeDelta } from '../../studio/keyframe-interaction.js';
import { studioKeyframes } from '../../studio/keyframe-index.js';
import { studioTimeRanges } from '../../studio/time-range-cache.js';
import {containsProjectTime} from '../../studio/project-time-interval.js';
import {useTimelinePointerDrag, useTimelineDragCommit, type TimelineCommitResult} from '../../studio/timeline-drag.js';
import {CurvePresetPanel,type CurvePresetScope} from './CurvePresetPanel.js';
import { KeyframeContextMenu,type KeyframeMenuTarget } from './KeyframeContextMenu.js';
import { resolveCompositionKeyframeSelection } from '@motionharness/core/composition-keyframes';
import type { TimelineRow } from '../../studio/timeline-rows.js';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {type CompositionSchema,type ParameterEasing} from '@motionharness/sdk';
import { cubicBezier } from '@motionharness/sdk/easing';
import {compositionInstanceOwners,type CompositionDocument} from '@motionharness/core/composition';
import { applyCompositionBatch, type CompositionOperation } from '@motionharness/core/composition-commands';
import type { KeyframeReference } from '@motionharness/core/composition-keyframes';
import { useStudioI18n } from '../../lib/i18n.js';
import { TimelineScrollbar } from '../../studio/TimelineScrollbar.js';
import {occurrenceContains,sameKeyframe,selectedKeyframeOccurrence} from '../../studio/keyframe-index.js';
import { createTimelineState, timelineTicks, type TimelineOperation, type TimelineState } from '../../studio/timeline.js';
import { graphBezierSegment, graphEasingOperation, graphGroupOperations, graphKeyOperations, graphRange, graphReference, graphSegment,graphSourceSegment, graphValue, valueCurves, type GraphBezierSegment, type GraphKey, type ValueCurve } from '../../studio/value-graph.js';
import {graphValueTickLabel,panGraphValueRange,zoomGraphValueRange,type GraphValueRange} from '../../studio/value-graph-viewport.js';
import {useTimelinePositionKeys} from '../../studio/useTimelineNavigation.js';

import {graphPath, graphSamples, rateHandle, rateScale, sampleRange} from '../../studio/graph-rate.js';

type Range=GraphValueRange;
type PresetTarget={context:string;curveId:string;startKeyId?:string;time:number};
type GraphHandle={rate?:ReturnType<typeof rateHandle>;segment:GraphBezierSegment;control:1|2;anchor:GraphKey;index:number;time:number;value:number;cx:number;cy:number;anchorX:number;anchorY:number};
type Gesture={group?:GraphKey[];speed?:{keyframeId?:string;percent:number;clockRate:number};rate:boolean;startX:number;startY:number;rect:DOMRect;curve:ValueCurve;key:GraphKey;handle?:GraphHandle;range:Range;mapping:TimelineState;plotHeight:number;revision:number;moved:boolean;operations:CompositionOperation[];targets:number[]};
export interface ValueGraphFocus {instanceId:string;channel?:'parameter'|'time-remap';parameter?:string;effectId?:string;name?:string;keyframeId?:string;occurrenceTime?:number}

export function ValueGraphEditor(props:{
 embedded?:boolean; preparedCurves?:ValueCurve[]; curveSelection?:CurveSelection; snapFrames?:boolean;
 snapTargets?(keys:readonly KeyframeReference[]):number[];
 hiddenInstances?:readonly string[];
 focus?:ValueGraphFocus;
 pasteTarget?:{current:KeyframeReference|undefined};
 renderLayers? (checkbox:(row:TimelineRow)=>ReactNode,legend:(row:TimelineRow)=>ReactNode):ReactNode; headingWidth?:number; editKeys?():void;active:boolean;activation?:object;document:CompositionDocument;schema:CompositionSchema;contextKey:string;time:number;view:TimelineState;locked:boolean;
 selectedInstances:readonly string[];selectedKeys:readonly KeyframeReference[];
 operation(operation:TimelineOperation):void;seek(time:number):void;seekTimeline?(time:number):void;pause():void;select(key:KeyframeReference):void;selectKeys?(keys:KeyframeReference[]):void;
 toggle():void;preview(operations:readonly CompositionOperation[]|undefined):void;
 commit(operations:readonly CompositionOperation[],revision:number):Promise<TimelineCommitResult>;
}) {
 const {text}=useStudioI18n(),clip=useId();
 const initialized=useRef<{context:string;activation?:object;selection:string}|undefined>(undefined),scrub=useRef<number|null>(null);
 const appliedFocus=useRef<{target:ValueGraphFocus;context:string}|undefined>(undefined);
 const plot=useRef<HTMLDivElement>(null),svg=useRef<SVGSVGElement>(null),drag=useRef<Gesture|null>(null);
 const latest=useRef(props);latest.current=props;
 const skipSpeedClick=useRef(false);
 const graphSelection=useRef<KeyframeReference|undefined>(undefined);
 const selectionContext=JSON.stringify([props.contextKey,props.selectedKeys]);
 const followedSelection=useRef<string>(undefined);
 const [size,setSize]=useState({width:700,height:220}),[localChecked,setLocalChecked]=useState<Set<string>>(new Set()),[activeCurve,setActiveCurve]=useState<string>(),[segment,setSegment]=useState(1);
 const [checked,setChecked]=props.curveSelection??[localChecked,setLocalChecked];
 const [activeKey,setActiveKey]=useState<{curveId:string;occurrenceId:string}>();
 const [draft,setDraft]=useState<readonly CompositionOperation[]>(),[error,setError]=useState('');
 const [presetTarget,setPresetTarget]=useState<PresetTarget>(),[presetScope,setPresetScope]=useState<CurvePresetScope>('segment');
 const clipboard=useSyncExternalStore(keyframeClipboard.subscribe,keyframeClipboard.read,keyframeClipboard.read);
 const [surfaceMenu,setSurfaceMenu]=useState<{x:number;y:number;time:number}>();
 const [keyMenu,setKeyMenu]=useState<KeyframeMenuTarget>();
 const [rangeOverride,setRangeOverride]=useState<Range>();
 const [verticalView,setVerticalView]=useState<{context:string;ranges:Map<string,Range>}>();
 const [modes,setModes]=useState<{context:string;rates:Map<string,boolean>}>();
 const inRate=(curve:ValueCurve)=>Boolean(curve.rates)&&((modes?.context===props.contextKey?modes.rates.get(curve.id):undefined)??Boolean(curve.retime));
 function switchMode(curve:ValueCurve,rate:boolean){
  if(drag.current||inRate(curve)===rate)return;
  setModes(previous=>({context:props.contextKey,rates:new Map(previous?.context===props.contextKey?previous.rates:[]).set(curve.id,rate)}));
 }
 const prepared=useMemo(()=>props.active?(props.preparedCurves??valueCurves(props.document,props.schema)):[],[props.active,props.document,props.schema,props.preparedCurves]);
 const base=useMemo(()=>prepared.filter(curve=>!props.hiddenInstances?.includes(curve.instanceId)),[prepared,props.hiddenInstances]);
 const curves=useMemo(()=>{if(!props.active||!draft?.length)return base;try{return valueCurves(applyCompositionBatch(props.document,props.schema,{operations:draft,expectedRevision:props.document.revision}),props.schema).filter(curve=>!props.hiddenInstances?.includes(curve.instanceId)&&(!props.preparedCurves||base.some(item=>item.id===curve.id)));}catch{return base;}},[props.active,draft,base,props.document,props.schema,props.hiddenInstances,props.preparedCurves]);
 const owners=useMemo(()=>props.active&&!props.embedded?compositionInstanceOwners(props.document,props.schema):new Map<string,string>(),[props.active,props.document,props.schema,props.embedded]);
 const visible=curves.filter(c=>checked.has(c.id)).map(curve=>({...curve,keys:curve.keys.map(key=>{const selected=props.selectedKeys.find(ref=>sameKeyframe(ref,key)&&ref.occurrenceTime!==undefined&&occurrenceContains(key,ref.occurrenceTime));const occurrence=selected?selectedKeyframeOccurrence([key],selected):undefined;return occurrence?{...key,time:occurrence.time,occurrenceTime:occurrence.occurrenceTime}:key;})}));
 const presetContext=JSON.stringify([props.contextKey,props.document.rootInstanceId,props.schema.id]);
 const presetCurve=base.find(curve=>curve.id===presetTarget?.curveId);
 const presetIndex=presetCurve?.sourceKeys?.findIndex(key=>key.keyframeId===presetTarget?.startKeyId)??-1;
 const presetSegment=presetCurve&&presetTarget?.startKeyId!==undefined?graphSourceSegment(presetCurve,presetTarget.time,presetTarget.startKeyId):undefined;
 const presetStart=presetSegment?.start,presetEnd=presetSegment?.end;
 const presetKeys=presetScope==='curve'?presetCurve?.sourceKeys?.slice(0,-1)??[]:presetStart&&presetEnd?[presetStart]:[];
 const presetSpeed=presetScope==='segment'&&presetTarget?(presetCurve?.retime?.segments.find(segment=>segment.startKeyId!==undefined&&segment.startKeyId===presetTarget.startKeyId)??presetCurve?.retime?.segments.find(segment=>segment.occurrences.some(range=>containsProjectTime(range,presetTarget.time)))):undefined;
 const presetEasing=presetKeys.length&&!presetKeys.some(key=>key.curveSlice)&&presetKeys.every(key=>JSON.stringify(key.easing)===JSON.stringify(presetKeys[0].easing))?presetKeys[0].easing:undefined;
 const presetOpen=Boolean(presetTarget&&presetTarget.context===presetContext&&presetCurve&&checked.has(presetTarget.curveId)&&activeCurve===presetTarget.curveId&&props.active&&!props.locked);
 const presetRange=presetScope==='curve'&&presetCurve?.keys.length?{start:Math.min(...presetCurve.keys.map(key=>key.time)),end:Math.max(...presetCurve.keys.map(key=>key.occurrenceEnd??key.time))}:presetSegment?.range;
 const presetRangeLabel=presetRange?`${text('工程时间')} · ${Number(presetRange.start.toFixed(3))}–${Number(presetRange.end.toFixed(3))} s`:undefined;
 const axisWidth=props.embedded?0:44;
 const mapping=createTimelineState({...props.view,...props.document.settings,time:props.time,width:props.embedded?props.view.width:Math.max(1,size.width-axisWidth)});
 const keyNavigation=useTimelinePositionKeys({view:mapping,locked:props.locked,seek:props.seekTimeline??props.seek,operation:props.operation});
 const plots=useMemo(()=>{
  const start=mapping.scroll/mapping.pixelsPerSecond,end=Math.min(mapping.duration,(mapping.scroll+mapping.width)/mapping.pixelsPerSecond);
  const count=Math.max(64,Math.ceil(mapping.width/3));
  return new Map(curves.filter(curve=>checked.has(curve.id)).map(curve=>[curve.id,graphSamples(curve,start,end,count,inRate(curve))]));
 },[curves,checked,modes,props.contextKey,mapping.duration,mapping.width,mapping.pixelsPerSecond,mapping.scroll]);
 const lanes=useMemo(()=>{
  const groups=new Map<string,ValueCurve[]>();
  for(const curve of curves){
   const samples=plots.get(curve.id);if(!samples)continue;
   const type=curve.retime?(samples.rate?'%':'s'):samples.rate?(curve.unit||'1')+'/s':curve.unit||'';
   const group=groups.get(type);if(group)group.push(curve);else groups.set(type,[curve]);
  }
  return [...groups].map(([unit,group])=>({unit,group,fit:inRate(group[0])?sampleRange(group.map(c=>plots.get(c.id)!)):graphRange(group,mapping.duration)}));
 },[curves,plots,mapping.duration]);
 const height=Math.max(size.height,lanes.length*76),laneHeight=height/Math.max(1,lanes.length),graphHeight=laneHeight-32;
 const manual=verticalView?.context===props.contextKey?verticalView.ranges:undefined;
 const x=(t:number)=>axisWidth+t*mapping.pixelsPerSecond-mapping.scroll;
 const axes=lanes.map(({unit,fit,group},i)=>{
  const top=i*laneHeight;
  const range=(group.some(c=>c.id===activeCurve)?rangeOverride:undefined)??manual?.get(unit)??fit;
  return {unit,top,group,range,y:(v:number)=>top+16+(range.max-v)/(range.max-range.min)*graphHeight};
 });
 const byCurve=new Map(axes.flatMap(axis=>axis.group.map(c=>[c.id,axis] as const)));
 const axis=byCurve.get(activeCurve??'')??axes[0];
 const range=axis?.range??{min:0,max:1},y=axis?.y??(()=>0),manualRange=axis&&manual?.get(axis.unit);
 const selected=visible.find(c=>c.id===activeCurve),selectedEnd=selected?.keys[Math.min(segment,(selected?.keys.length??1)-1)];
 const target=selected?.sourceKeys?.[0];
 useLayoutEffect(()=>{
  const ref=props.pasteTarget;
  if(!ref||!props.active)return;
  ref.current=target&&graphReference(target);
  return ()=>{ref.current=undefined;};
 },[props.pasteTarget,props.active,target]);
 const selectedStart=selected&&selectedEnd?selected.keys[Math.max(0,selected.keys.indexOf(selectedEnd)-1)]:undefined;
 const selectedPoint=selected&&(activeKey?.curveId===selected.id?selected.keys.find(key=>activeKey.occurrenceId===key.occurrenceId):selected.keys.find(key=>props.selectedKeys.some(ref=>sameKeyframe(ref,key)&&(ref.occurrenceTime===undefined||occurrenceContains(key,ref.occurrenceTime)))));
 const showRate=selected&&inRate(selected);
 const unit=axis?.unit;
 const zoomAnchor=showRate?plots.get(selected.id)?.at.get(selectedPoint?.time??props.time)??undefined:selectedPoint?.scalar??(selected?graphValue(selected,props.time):undefined);
 useLayoutEffect(()=>{
  const node=plot.current;if(!node||!axis||!node.clientHeight)return;
  if(node.scrollTop>axis.top)node.scrollTop=axis.top;
  else if(node.scrollTop+node.clientHeight<axis.top+laneHeight)node.scrollTop=axis.top+laneHeight-node.clientHeight;
 },[activeCurve,axis?.top,laneHeight]);
 const layout={range,graphHeight,height,axes,axis,anchor:zoomAnchor};
 const vertical=useRef(layout);vertical.current=layout;
 const changeVerticalRange=(next?:Range,unit=vertical.current.axis?.unit)=>{
  if(unit===undefined)return;
  const context=latest.current.contextKey;
  setVerticalView(old=>{const ranges=new Map(old?.context===context?old.ranges:[]);if(next)ranges.set(unit,next);else ranges.delete(unit);return {context,ranges};});
 };
 const handles:GraphHandle[]=selected?.keys.flatMap((right,index)=>{
  const left=selected.keys[index-1];if(!left||(!selectedPoint&&index!==segment)||selectedPoint&&selectedPoint!==left&&selectedPoint!==right)return [];
  const bezier=graphBezierSegment(selected,left,right);if(!bezier)return [];
  return ([1,2] as const).flatMap(control=>{
   const anchor=control===1?(bezier.startTime===left.time?left:right):(bezier.endTime===left.time?left:right);
   if(selectedPoint&&anchor!==selectedPoint)return [];
   if(showRate){
    const rate=rateHandle(bezier,control,rateScale(selected));if(!rate)return [];
    const anchorX=x(anchor.time),anchorY=y(rate.value);
    const cx=anchorX+(anchor===left?1:-1)*Math.min(16,Math.abs(x(right.time)-x(left.time))*.25);
    return [{rate,segment:bezier,control,anchor,index,time:anchor.time,value:rate.value,cx,cy:anchorY,anchorX,anchorY}];
   }
   const {controls}=bezier,time=bezier.startTime+(bezier.endTime-bezier.startTime)*(control===1?controls.x1:controls.x2),value=bezier.start.scalar+(bezier.end.scalar-bezier.start.scalar)*(control===1?controls.y1:controls.y2);
   const anchorX=x(anchor.time),anchorY=y(anchor.scalar);let cx=x(time),cy=y(value);
   const distance=Math.hypot(cx-anchorX,cy-anchorY);
   if(distance<18){let dx=cx-anchorX,dy=cy-anchorY;if(distance<1e-6){dx=x(bezier.startTime+(bezier.endTime-bezier.startTime)*(control===1?controls.x2:controls.x1))-anchorX;dy=y(bezier.start.scalar+(bezier.end.scalar-bezier.start.scalar)*(control===1?controls.y2:controls.y1))-anchorY;if(Math.hypot(dx,dy)<1e-6){dx=x(control===1?bezier.endTime:bezier.startTime)-anchorX;dy=y(control===1?bezier.end.scalar:bezier.start.scalar)-anchorY;}}const length=Math.hypot(dx,dy)||1;cx=anchorX+dx/length*18;cy=anchorY+dy/length*18;}
   return [{segment:bezier,control,anchor,index,time,value,cx,cy,anchorX,anchorY}];
  });
 })??[];
 const clear=()=>{drag.current=null;setDraft(undefined);setRangeOverride(undefined);latest.current.preview(undefined);};
 const commit=useTimelineDragCommit({revision:props.document.revision,context:props.contextKey,disabled:props.locked||!props.active,
  clear,error:cause=>setError(cause instanceof Error?cause.message:String(cause))});
 const pending=commit.pending;
 const pointer=useTimelinePointerDrag({revision:props.document.revision,context:props.contextKey,disabled:props.locked||!props.active,
  cancel:clear,
  move(event){const g=drag.current;if(!g)return;if(Math.hypot(event.clientX-g.startX,event.clientY-g.startY)>2)g.moved=true;if(!g.moved)return;try{g.operations=operationsAt(event,g);setDraft(g.operations);props.preview(g.operations);}catch(cause){fail(cause);}},
  end(event){const g=drag.current;if(!g)return;drag.current=null;if(g.moved||Math.hypot(event.clientX-g.startX,event.clientY-g.startY)>2){try{const operations=operationsAt(event,g);setDraft(operations);props.preview(operations);void save(operations,g.revision);}catch(cause){fail(cause);}}else{clear();if(!g.speed)props.seek(g.key.occurrenceTime??g.key.time);}if(g.speed)skipSpeedClick.current=g.moved;}
 });
 const fail=(cause:unknown)=>{pointer.cancel();clear();setError(cause instanceof Error?cause.message:String(cause));};
 useLayoutEffect(()=>{setKeyMenu(undefined);setSurfaceMenu(undefined);setError('');},[props.document.revision,props.contextKey,props.active,props.locked]);
 useLayoutEffect(()=>{setPresetTarget(undefined);},[presetContext,props.active,props.locked]);
 useLayoutEffect(()=>{if(presetTarget&&(!presetCurve||!checked.has(presetTarget.curveId)||activeCurve!==presetTarget.curveId||presetTarget.startKeyId!==undefined&&presetIndex<0))setPresetTarget(undefined);},[presetTarget,presetCurve,checked,activeCurve,presetIndex]);
 useEffect(()=>{
  const fresh=initialized.current?.context!==props.contextKey;
  const selection=JSON.stringify([props.selectedInstances,props.selectedKeys]);
  if(!props.active||props.curveSelection||(!fresh&&(initialized.current?.activation===props.activation||initialized.current?.selection===selection)))return;
  initialized.current={context:props.contextKey,activation:props.activation,selection};
  const ids=new Set([...props.selectedInstances,...props.selectedKeys.map(k=>k.instanceId)]);
  const initial=base.filter(c=>ids.has(c.instanceId));
  const chosen=initial.length?initial:base.filter(c=>c.instanceId===base[0]?.instanceId);
  const preferred=chosen.find(curve=>props.selectedKeys.some(ref=>curve.sourceKeys?.some(key=>sameKeyframe(ref,key))));
  setChecked(old=>new Set([...(fresh?[]:old),...chosen.map(c=>c.id)]));setActiveCurve(preferred?.id??chosen[0]?.id);setActiveKey(undefined);setSegment(1);
 },[props.active,props.contextKey,props.activation]);
 useEffect(()=>{
  if(!props.active)return;
  if(base.some(curve=>curve.id===activeCurve&&checked.has(curve.id)))return;
  setActiveCurve(base.find(curve=>checked.has(curve.id))?.id);setActiveKey(undefined);setSegment(1);setRangeOverride(undefined);
 },[props.active,base,checked,activeCurve]);
 useEffect(()=>{
  if(!props.active||followedSelection.current===selectionContext)return;
  followedSelection.current=selectionContext;
  const reference=props.selectedKeys.at(-1),owned=graphSelection.current;graphSelection.current=undefined;
  if(!reference||owned&&props.selectedKeys.length===1&&sameKeyframe(owned,reference)&&(owned.occurrenceTime===undefined||reference.occurrenceTime===undefined||owned.occurrenceTime===reference.occurrenceTime))return;
  const contains=(curve:ValueCurve)=>curve.keys.some(key=>sameKeyframe(key,reference));
  const curve=base.find(curve=>curve.id===activeCurve&&contains(curve))??base.find(contains);if(!curve)return;
  const key=selectedKeyframeOccurrence(curve.keys,reference)??curve.keys.find(key=>sameKeyframe(key,reference));if(!key)return;
  setChecked(old=>new Set([...old,curve.id]));setActiveCurve(curve.id);setActiveKey({curveId:curve.id,occurrenceId:key.occurrenceId});setSegment(Math.max(1,curve.keys.findIndex(item=>item.occurrenceId===key.occurrenceId)));
 },[selectionContext,props.active,props.contextKey]);
 useEffect(()=>{if(props.active&&!props.curveSelection)setChecked(current=>new Set([...current].filter(id=>base.some(c=>c.id===id))));},[props.contextKey,props.active]);
 useEffect(()=>{
  const focus=props.focus;if(!focus||!props.active||props.locked||appliedFocus.current?.target===focus&&appliedFocus.current.context===props.contextKey)return;
  const target=base.find(curve=>{const key=curve.sourceKeys?.[0]??curve.keys[0];return key&&curve.instanceId===focus.instanceId&&(key.channel??'parameter')===(focus.channel??'parameter')&&(focus.parameter===undefined||key.parameter===focus.parameter)&&(focus.effectId===undefined||key.effectId===focus.effectId)&&(focus.name===undefined||key.name===focus.name);});
  if(!target||focus.keyframeId&&!target.sourceKeys?.some(key=>key.keyframeId===focus.keyframeId))return;
  appliedFocus.current={target:focus,context:props.contextKey};
  if(focus.channel==='time-remap')switchMode(target,true);
  setChecked(old=>new Set([...old,target.id]));setActiveCurve(target.id);setPresetTarget(undefined);setRangeOverride(undefined);
  const candidates=target.keys.filter(key=>!focus.keyframeId||key.keyframeId===focus.keyframeId),near=focus.occurrenceTime??props.time;
  const key=candidates.find(key=>occurrenceContains(key,near))??candidates.reduce<GraphKey|undefined>((best,key)=>!best||Math.abs(key.time-near)<Math.abs(best.time-near)?key:best,undefined);
  if(key){const at=occurrenceContains(key,near)?near:key.occurrenceTime??key.time,reference={...graphReference(key),...(key.occurrences?{occurrenceTime:at}:{})};setSegment(Math.max(1,target.keys.indexOf(key)));setActiveKey({curveId:target.id,occurrenceId:key.occurrenceId});selectKey(reference);props.seek(at);const pixel=at*props.view.pixelsPerSecond-props.view.scroll;if(pixel<0||pixel>props.view.width)props.operation({type:'scroll',delta:pixel-props.view.width/2});}
 },[props.focus,props.active,props.contextKey,props.locked,base]);
 useLayoutEffect(()=>{
  if(!props.active){setSize({width:700,height:220});return;}
  if(!plot.current)return;
  const measure=()=>{const {clientWidth:width,clientHeight:height}=plot.current!;if(width>44&&height>0){setSize(current=>current.width===width&&current.height===height?current:{width,height});if(!props.embedded)latest.current.operation({type:'resize',width:width-axisWidth});}};
  measure();const observer=new ResizeObserver(measure);observer.observe(plot.current);return()=>observer.disconnect();
 },[props.active]);

 useEffect(()=>{
  const node=plot.current;if(!node||!props.active)return;
   const wheel=(event:WheelEvent)=>{if(latest.current.locked||drag.current||commit.isPending())return;
   const layout=vertical.current,rect=svg.current!.getBoundingClientRect(),delta=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?rect.height:1);
   const py=(event.clientY-rect.top)/rect.height*layout.height;
   const axis=layout.axes.find(lane=>py>=lane.top&&py<lane.top+layout.graphHeight+32)??layout.axis;
   if(axis&&!event.ctrlKey&&!event.metaKey&&(event.altKey||!event.shiftKey&&!event.deltaX)){
    if(!delta||rect.height<=0)return;
    if(layout.height>node.clientHeight&&node.clientHeight>0&&!event.altKey){event.stopPropagation();return;}event.preventDefault();event.stopPropagation();
    if(event.altKey){const fraction=Math.max(0,Math.min(1,(py-axis.top-16)/layout.graphHeight)),anchor=axis.range.max-fraction*(axis.range.max-axis.range.min);changeVerticalRange(zoomGraphValueRange(axis.range,Math.exp(Math.max(-1,Math.min(1,-delta*.002))),anchor),axis.unit);}
    else changeVerticalRange(panGraphValueRange(axis.range,-delta/rect.height*layout.height/layout.graphHeight),axis.unit);
    return;
   }
   if(latest.current.embedded)return;
   const current=createTimelineState({...latest.current.view,...latest.current.document.settings,width:Math.max(1,node.getBoundingClientRect().width-44)});
   if(event.ctrlKey||event.metaKey){event.preventDefault();latest.current.operation({type:'zoom',pixelsPerSecond:current.pixelsPerSecond*Math.exp(-event.deltaY*.002),anchorPixel:Math.max(0,event.clientX-node.getBoundingClientRect().left-44)});}
   else if(event.shiftKey||event.deltaX){event.preventDefault();latest.current.operation({type:'scroll',delta:event.deltaX||event.deltaY});}};
  node.addEventListener('wheel',wheel,{passive:false});return()=>node.removeEventListener('wheel',wheel);
 },[props.active,props.locked]);
 async function save(operations:readonly CompositionOperation[],revision:number){
  if(!operations.length){clear();return;}setError('');
  await commit.run(()=>props.commit(operations,revision),revision);
 }
 function selectKey(key:KeyframeReference){graphSelection.current=key;props.select(key);}
 function operationsAt(event:{clientX:number;clientY:number;shiftKey:boolean;altKey:boolean},g:Gesture):CompositionOperation[]{
  if(g.handle){const h=g.handle,{start:a,end:b,controls:old,startTime,endTime}=h.segment;
   let dx=(event.clientX-g.startX)/g.rect.width*size.width,dy=(event.clientY-g.startY)/g.rect.height*height;
   if(h.rate)return dy?[h.rate.change(h.value-dy/g.plotHeight*(g.range.max-g.range.min))]:[];
   if(event.shiftKey){const vx=h.cx-h.anchorX,vy=h.cy-h.anchorY,projection=(dx*vx+dy*vy)/(vx*vx+vy*vy);dx=vx*projection;dy=vy*projection;}
   const time=h.time+dx/g.mapping.pixelsPerSecond,value=h.value-dy/g.plotHeight*(g.range.max-g.range.min);
   const nx=Math.max(0,Math.min(1,(time-startTime)/(endTime-startTime))),ny=Math.abs(b.scalar-a.scalar)<1e-12?(h.control===1?old.y1:old.y2):(value-a.scalar)/(b.scalar-a.scalar);
   return [graphEasingOperation(a,h.control===1?cubicBezier(nx,ny,old.x2,old.y2):cubicBezier(old.x1,old.y1,nx,ny))];}
  if(g.speed){
   const delta=(g.startY-event.clientY)/g.rect.height*height/g.plotHeight*(g.range.max-g.range.min);
   if(!delta)return [];
   const {percent,keyframeId,clockRate}=g.speed;
   const requested=percent+delta/clockRate*(event.shiftKey?.1:1);
   const next=Math.sign(percent)*Math.max(.01,Math.sign(percent)*requested);
   return [{type:'time-remap/retime',operation:'speed',instanceId:g.curve.instanceId,keyframeId,percent:Number(next.toPrecision(12))}];
  }
  const delta=(event.clientX-g.startX)/g.rect.width*size.width/g.mapping.pixelsPerSecond;
  const origin=g.key.occurrenceTime??g.key.time;
  const times=g.group?.map(k=>k.occurrenceTime??k.time)??[origin];
  const shift=snapKeyframeDelta(delta,times,g.targets,g.mapping.pixelsPerSecond*g.rect.width/size.width,g.key.channel==='time-remap'&&!g.group?Infinity:g.mapping.duration,{bypass:event.altKey,frames:props.snapFrames?g.mapping.fps:undefined});
  const t=origin+shift;
  const v=event.shiftKey||g.rate?g.key.scalar:g.key.scalar-(event.clientY-g.startY)/g.rect.height*height/g.plotHeight*(g.range.max-g.range.min);
  if(g.group)return graphGroupOperations(g.curve,g.group,shift,v-g.key.scalar);
  if(g.rate&&!g.curve.retime)return [];
  return graphKeyOperations(g.curve,g.key,t,v);
 }
 function begin(event:React.PointerEvent<SVGElement>,curve:ValueCurve,key:GraphKey,index:number,handle?:GraphHandle){
  if(props.locked||drag.current||commit.isPending()||event.button!==0)return;event.preventDefault();event.stopPropagation();event.currentTarget.focus({preventScroll:true});props.pause();setActiveCurve(curve.id);setSegment(Math.max(1,index));setError('');
  const reference=graphReference(key);
  const members:GraphKey[]=[];
  if(!handle)for(const ref of props.selectedKeys){
   const hit=selectedKeyframeOccurrence(curve.keys,ref);
   if(hit)members.push(hit as GraphKey);
  }
  const selected=members.some(k=>k.occurrenceId===key.occurrenceId);
  const additive=event.shiftKey&&props.selectKeys&&members.length>0;
  const group=selected||additive?[key,...members.filter(k=>!sameKeyframe(k,key))]:[key];
  const refs=group.map(graphReference);
  if(additive&&!selected)props.selectKeys?.([...refs.slice(1),reference]);
  else if(group.length===1)selectKey(reference);
  if(!handle)setActiveKey({curveId:curve.id,occurrenceId:key.occurrenceId});
  const range=byCurve.get(curve.id)!.range;
  drag.current={group:group.length>1?group:undefined,rate:inRate(curve),startX:event.clientX,startY:event.clientY,rect:svg.current!.getBoundingClientRect(),curve,key,handle,range,mapping,plotHeight:graphHeight,revision:props.document.revision,moved:false,operations:[],targets:handle?[]:props.snapTargets?props.snapTargets(refs):keyframeSnapTargets(studioKeyframes(props.document,props.schema),refs,studioTimeRanges(props.document,props.schema).values(),props.time,mapping.duration)};setRangeOverride(range);pointer.start(event,svg.current!);
 }
 function beginSpeed(event:React.PointerEvent<SVGPathElement>,curve:ValueCurve){
  skipSpeedClick.current=false;
  if(!curve.retime||!inRate(curve)||props.locked||commit.isPending()||drag.current||event.button!==0)return;
  const rect=svg.current!.getBoundingClientRect(),at=((event.clientX-rect.left)/rect.width*size.width-axisWidth+mapping.scroll)/mapping.pixelsPerSecond;
  const speed=curve.retime.segments.find(item=>item.editable&&item.occurrences.some(range=>containsProjectTime(range,at)));
  if(!speed||!speed.percent)return;
  const index=graphSegment(curve,at),key=curve.keys[index]??curve.keys[0];if(!key)return;
  const a=curve.clock?.(at-1e-5)??at-1e-5,b=curve.clock?.(at+1e-5)??at+1e-5;
  const clockRate=Number(((b-a)/2e-5).toPrecision(9));
  if(!Number.isFinite(clockRate)||Math.abs(clockRate)<1e-9)return;
  event.preventDefault();event.stopPropagation();props.pause();setActiveCurve(curve.id);setSegment(index);setError('');
  const range=byCurve.get(curve.id)!.range;
  drag.current={rate:true,speed:{keyframeId:speed.startKeyId,percent:speed.percent,clockRate},startX:event.clientX,startY:event.clientY,rect,curve,key,range,mapping,plotHeight:graphHeight,revision:props.document.revision,moved:false,operations:[],targets:[]};
  setRangeOverride(range);pointer.start(event,event.currentTarget);
 }
 function heldKey(key:GraphKey,clientX:number):GraphKey{
  const rect=svg.current!.getBoundingClientRect(),wanted=((clientX-rect.left)/rect.width*size.width-axisWidth+mapping.scroll)/mapping.pixelsPerSecond;
  const start=key.occurrenceStart??key.time,end=key.occurrenceEnd??key.time,bounded=Math.max(start,Math.min(end,wanted));
  const time=occurrenceContains(key,bounded)?bounded:key.occurrenceTime??key.time;
  return {...key,time,occurrenceTime:time};
 }
 function keyContext(event:React.MouseEvent<SVGElement>,key:GraphKey){
  event.preventDefault();event.stopPropagation();event.currentTarget.focus({preventScroll:true});if(props.locked||commit.isPending())return;
  try{
   const already=props.selectedKeys.some(reference=>sameKeyframe(reference,key)&&reference.occurrenceTime===key.occurrenceTime);
   const keys=resolveCompositionKeyframeSelection(props.document,{keys:already?props.selectedKeys:[graphReference(key)]},props.schema);
   if(!already)selectKey(graphReference(key));setPresetTarget(undefined);setKeyMenu({x:event.clientX,y:event.clientY,keys});
  }catch(cause){setError(String(cause));}
 }
 function context(event:React.MouseEvent<SVGElement>,curve:ValueCurve){
  event.preventDefault();event.stopPropagation();if(props.locked||commit.isPending())return;
  const rect=svg.current!.getBoundingClientRect(),t=((event.clientX-rect.left)/rect.width*size.width-axisWidth+mapping.scroll)/mapping.pixelsPerSecond;
  const start=graphSourceSegment(curve,t)?.start;
  const index=graphSegment(curve,t);props.pause();setKeyMenu(undefined);setActiveCurve(curve.id);setActiveKey({curveId:curve.id,occurrenceId:''});setSegment(index);if(curve.keys[index])selectKey(graphReference(curve.keys[index]));
  setPresetScope('segment');setPresetTarget({context:presetContext,curveId:curve.id,time:t,startKeyId:start?.keyframeId});
 }
 function applyEase(easing:ParameterEasing){
  if(!presetOpen||!presetKeys.length||props.locked||commit.isPending())return;
  props.pause();void save(presetKeys.map(key=>graphEasingOperation(key,easing)),props.document.revision);
 }
 const changeSpeed=async(percent:number)=>{if(!presetCurve||!presetSpeed?.editable||props.locked||commit.isPending())return;props.pause();await save([{type:'time-remap/retime',instanceId:presetCurve.instanceId,operation:'speed',keyframeId:presetSpeed.startKeyId,percent}],props.document.revision);};
 function handleKey(event:React.KeyboardEvent<SVGGElement>,handle:GraphHandle){
  if(props.locked||commit.isPending()||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
  event.preventDefault();event.stopPropagation();props.pause();
  const {start,end,controls:old,startTime,endTime}=handle.segment,step=event.altKey?.002:event.shiftKey?.1:.02;
  if(handle.rate){
   if(event.key==='ArrowUp'||event.key==='ArrowDown')void save([handle.rate.change(handle.value+(event.key==='ArrowUp'?1:-1)*step*(range.max-range.min))],props.document.revision);
   return;
  }
  const dx=(event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0)*Math.sign(endTime-startTime),dy=(event.key==='ArrowUp'?step:event.key==='ArrowDown'?-step:0)*Math.sign(end.scalar-start.scalar);
  if(!dx&&!dy)return;
  const next=handle.control===1?cubicBezier(Math.max(0,Math.min(1,old.x1+dx)),old.y1+dy,old.x2,old.y2):cubicBezier(old.x1,old.y1,Math.max(0,Math.min(1,old.x2+dx)),old.y2+dy);
  void save([graphEasingOperation(start,next)],props.document.revision);
 }
 const editableSegment=selectedStart&&selectedEnd&&selected?graphSourceSegment(selected,(selectedStart.time+selectedEnd.time)/2):undefined;
 const convertToBezier=()=>{if(!editableSegment||props.locked||commit.isPending())return;props.pause();void save([graphEasingOperation(editableSegment.start,cubicBezier(1/3,0,2/3,1))],props.document.revision);};
 const handleHint=showRate&&selected?.retime&&handles.length?'上下拖动曲线调整区间速度，拖动手柄调整加减速。':handles.some(handle=>handle.segment.approximate)?'拖动控制柄将转为贝塞尔缓动':showRate&&handles.length?'上下拖动端点速度，保持关键帧时间与数值。':handles.length&&handles.every(handle=>Math.abs(handle.segment.end.scalar-handle.segment.start.scalar)<1e-12)?'相邻关键帧数值相同，曲线保持水平':!handles.length&&editableSegment?.start.curveSlice?'精确裁切曲线：可转为贝塞尔后调节手柄':!handles.length&&editableSegment&&['step-start','step-end'].includes(String(editableSegment.start.easing))?'跳变曲线：可转为贝塞尔后调节手柄':!handles.length&&editableSegment?'非线性时间映射：点击曲线段调整原始缓动':'选择关键帧显示两侧手柄 · Shift 拖动锁定方向';
 if(!props.active)return null;
 const ticks=timelineTicks(mapping,80);
 return <div data-keyframe-interaction="" className="studio-graph-editor" data-embedded={props.embedded||undefined} data-presets-open={presetOpen||undefined} data-value-axis={manualRange?'manual':'auto'} style={props.embedded?undefined:{gridTemplateColumns:`${props.headingWidth??260}px minmax(0,1fr)${presetOpen?' minmax(176px,208px)':''}`}} aria-label={text('运动曲线编辑器')} aria-busy={pending||undefined}>
  {!props.embedded&&<aside className="studio-graph-layers">{props.renderLayers?.(row=>{
   const tracks=timelineRowCurves(row,base,owners);
   const count=tracks.filter(c=>checked.has(c.id)).length;
   return <input data-telemetry-id="components.timeline.value-graph-editor.input.001" className="studio-graph-checkbox" type="checkbox" aria-label={text(row.property?'显示曲线：{0}':'显示{0}运动曲线',[row.label])} disabled={!tracks.length} checked={tracks.length>0&&count===tracks.length} ref={e=>{if(e)e.indeterminate=count>0&&count<tracks.length;}} onChange={event=>{setChecked(old=>{const next=new Set(old);for(const c of tracks)event.target.checked?next.add(c.id):next.delete(c.id);return next;});setRangeOverride(undefined);if(event.target.checked)setActiveCurve(tracks[0]?.id);}}/>;
  },row=>{
   const tracks=timelineRowCurves(row,base,owners).filter(curve=>checked.has(curve.id));
   return tracks.length?<TimelineCurveLegend curves={tracks}/>:null;
  })}{!props.renderLayers&&base.map(curve=><label key={curve.id}><input type="checkbox" data-telemetry-id="timeline.graph.track" checked={checked.has(curve.id)} onChange={event=>setChecked(old=>{const next=new Set(old);event.target.checked?next.add(curve.id):next.delete(curve.id);return next;})}/>{text(curve.label)}{checked.has(curve.id)&&<TimelineCurveLegend curves={[curve]}/>}</label>)}</aside>}
  <div className="studio-graph-main">
   {!props.embedded&&<div data-telemetry-id="timeline.graph.ruler" data-timeline-position="" className="studio-graph-ruler" role="slider" tabIndex={props.locked?-1:0} aria-label={text("曲线播放位置")} aria-valuemin={0} aria-valuemax={mapping.duration} aria-valuenow={props.time}
    onKeyDown={keyNavigation}
    onPointerDown={event=>{if(event.button!==0||props.locked)return;event.preventDefault();event.currentTarget.focus({preventScroll:true});scrub.current=event.pointerId;event.currentTarget.setPointerCapture(event.pointerId);const rect=event.currentTarget.getBoundingClientRect();(props.seekTimeline??props.seek)(Math.max(0,Math.min(mapping.duration,(event.clientX-rect.left-axisWidth+mapping.scroll)/mapping.pixelsPerSecond)));}}
    onPointerMove={event=>{if(scrub.current!==event.pointerId)return;const rect=event.currentTarget.getBoundingClientRect();(props.seekTimeline??props.seek)(Math.max(0,Math.min(mapping.duration,(event.clientX-rect.left-axisWidth+mapping.scroll)/mapping.pixelsPerSecond)));}}
    onPointerUp={event=>{scrub.current=null;if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}} onPointerCancel={()=>{scrub.current=null;}} onLostPointerCapture={()=>{scrub.current=null;}}>
    <span className="studio-graph-axis-title">{unit||text('数值')}</span>{ticks.map(t=><span className="studio-graph-tick" key={t.time} style={{left:axisWidth+t.pixel}}>{t.label}</span>)}<TimelinePlayhead variant="cap" x={x(props.time)-.5}/>
   </div>}
   <div ref={plot} data-keyframe-interaction="" className="studio-graph-plot" data-timeline-playback="" tabIndex={props.locked?-1:0} onPointerDown={event=>{if(event.button===0&&!props.locked)event.currentTarget.focus({preventScroll:true});}}>
    <svg ref={svg} style={{height}} viewBox={`0 0 ${size.width} ${height}`} preserveAspectRatio="none" role="img" aria-label={text(showRate?'变化率图表':'值图表')} onContextMenu={event=>{if(props.locked||pending)return;event.preventDefault();event.stopPropagation();plot.current?.focus({preventScroll:true});const rect=svg.current!.getBoundingClientRect();const at=Math.max(0,Math.min(mapping.duration,((event.clientX-rect.left)/rect.width*size.width-axisWidth+mapping.scroll)/mapping.pixelsPerSecond));setKeyMenu(undefined);setSurfaceMenu({x:event.clientX,y:event.clientY,time:props.snapFrames?Math.min(mapping.duration,Math.round(at*mapping.fps)/mapping.fps):at});}} onDoubleClick={event=>{if(!(event.target as Element).closest('[data-graph-key],[data-graph-handle]'))props.toggle();}}
     >
     <defs><clipPath id={clip}><rect x={axisWidth} y="0" width={Math.max(1,size.width-axisWidth)} height={height}/></clipPath>{axes.map(({top},i)=><clipPath key={i} id={clip+'-'+top}><rect x={axisWidth} y={top} width={Math.max(1,size.width-axisWidth)} height={laneHeight}/></clipPath>)}</defs>
     {axes.map(({range,y,unit,top})=><g key={unit} data-graph-unit={unit}>
      {axes.length>1&&<text className="studio-graph-axis-unit" x="48" y={top+12}>{unit||text('数值')}</text>}
      {(laneHeight<125?[0,.5,1]:[0,.25,.5,.75,1]).map(f=>{const v=range.min+(range.max-range.min)*f;return <g key={f}><path className="studio-graph-grid" d={`M${axisWidth} ${y(v)}H${size.width}`}/><text className="studio-graph-axis" x="38" y={y(v)+3} textAnchor="end">{graphValueTickLabel(v,range.max-range.min)}</text></g>;})}
     </g>)}
     <g clipPath={`url(#${clip})`}>{ticks.map(t=><path className="studio-graph-grid" key={t.time} d={`M${axisWidth+t.pixel} 0V${height}`}/>)}
      {visible.map(curve=>{
       const {range,y,top}=byCurve.get(curve.id)!;
       const samples=plots.get(curve.id)!,path=graphPath(samples,x,y),rate=samples.rate;
       const displayValue=(key:GraphKey)=>rate?samples.at.get(key.time)??0:key.scalar;
       return <g key={curve.id} clipPath={`url(#${clip}-${top})`} style={{color:curve.color}} data-graph-mode={rate?'rate':'value'} data-graph-channel={(curve.sourceKeys?.[0]??curve.keys[0])?.channel??'parameter'}><path className="studio-graph-curve" d={path} data-active={curve.id===activeCurve||undefined}/>{curve.id===activeCurve&&selectedStart&&selectedEnd&&<path className="studio-graph-active-segment" d={graphPath(samples,x,y,selectedStart.time,selectedEnd.time)}/>}
        <path data-telemetry-id="timeline.graph.curve" className="studio-graph-hit" d={path} aria-label={text('曲线：{0}',[text(curve.label)])} onPointerDown={e=>beginSpeed(e,curve)} onClick={e=>{if(!skipSpeedClick.current)context(e,curve);skipSpeedClick.current=false;}} onContextMenu={e=>context(e,curve)}/>
        {curve.keys.map((key,index)=>key.occurrenceEnd!==undefined&&key.occurrenceEnd>(key.occurrenceStart??key.time)&&key.occurrenceEnd>=mapping.scroll/mapping.pixelsPerSecond&&(key.occurrenceStart??key.time)<=(mapping.scroll+mapping.width)/mapping.pixelsPerSecond&&<path key={`held:${key.occurrenceId}`} data-telemetry-id="timeline.graph.held-key" data-graph-held-key={key.keyframeId} d={`M${Math.max(axisWidth,x(key.occurrenceStart??key.time))} ${y(displayValue(key))}H${Math.min(size.width,x(key.occurrenceEnd))}`} fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round" opacity=".55" role="button" tabIndex={props.locked?-1:0} aria-label={text('定格区间关键帧')} aria-disabled={props.locked||pending} onPointerDown={event=>begin(event,curve,heldKey(key,event.clientX),index)} onContextMenu={event=>keyContext(event,heldKey(key,event.clientX))} onKeyDown={event=>{if(event.key==='Enter'&&!props.locked&&!commit.isPending()){event.preventDefault();selectKey(graphReference(key));props.seek(key.occurrenceTime??key.time);}}}/>)}
        {curve.keys.map((key,index)=>key.time>=mapping.scroll/mapping.pixelsPerSecond&&key.time<=(mapping.scroll+mapping.width)/mapping.pixelsPerSecond&&<rect data-telemetry-id="timeline.graph.key" key={key.occurrenceId} data-graph-key={key.keyframeId} x={x(key.time)-4} y={y(displayValue(key))-4} width="8" height="8" className="studio-graph-key" data-selected={props.selectedKeys.some(ref=>sameKeyframe(ref,key)&&(ref.occurrenceTime===undefined||occurrenceContains(key,ref.occurrenceTime)))||undefined} role="button" tabIndex={props.locked?-1:0} aria-label={text(rate?'{0}：{1} 秒，变化率 {2}':'{0}：{1} 秒，值 {2}',[text(curve.label),Number(key.time.toFixed(3)),Number(displayValue(key).toFixed(3))])} aria-disabled={props.locked||pending} onPointerDown={e=>begin(e,curve,key,index)} onContextMenu={event=>keyContext(event,key)} onDoubleClick={e=>{e.stopPropagation();props.toggle();}} onKeyDown={e=>{if(props.locked||commit.isPending())return;if(e.key==='Enter'){setActiveCurve(curve.id);setActiveKey({curveId:curve.id,occurrenceId:key.occurrenceId});setSegment(Math.max(1,index));selectKey(graphReference(key));props.seek(key.occurrenceTime??key.time);}else if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)&&!props.locked&&!commit.isPending()){e.preventDefault();e.stopPropagation();const horizontal=e.key==='ArrowLeft'||e.key==='ArrowRight',time=Math.max(0,Math.min(key.channel==='time-remap'?Infinity:mapping.duration,(key.occurrenceTime??key.time)+(horizontal?(e.key==='ArrowRight'?1:-1)/mapping.fps:0))),value=key.scalar+(horizontal||rate?0:(e.key==='ArrowUp'?1:-1)*(range.max-range.min)/100);if(rate&&(!horizontal||!curve.retime))return;try{void save(graphKeyOperations(curve,key,time,value),props.document.revision);}catch(cause){fail(cause);}}}}/>)}
       </g>;
      })}
      {selected&&handles.map(handle=>{const {segment:{start,controls,approximate},control,anchor,index,cx,cy,anchorX,anchorY}=handle;return <g clipPath={`url(#${clip}-${axis.top})`} key={`${start.keyframeId}:${index}:${control}`} style={{color:selected.color}} data-telemetry-id={`timeline.graph.handle.${control}`} data-graph-handle={control} data-graph-handle-key={anchor.keyframeId} data-graph-handle-source={start.keyframeId} className="studio-graph-handle" data-rate={handle.rate?true:undefined} data-approximate={approximate||undefined} role="slider" tabIndex={props.locked?-1:0} aria-label={text(control===1?'出点控制柄：{0}，{1} 秒':'入点控制柄：{0}，{1} 秒',[text(selected.label),Number(anchor.time.toFixed(3))])} aria-valuetext={handle.rate?String(handle.value):`${control===1?controls.x1:controls.x2},${control===1?controls.y1:controls.y2}`} aria-disabled={props.locked||pending} onPointerDown={event=>begin(event,selected,anchor,index,handle)} onKeyDown={event=>handleKey(event,handle)}>
       <path className="studio-graph-handle-line" d={`M${anchorX} ${anchorY}L${cx} ${cy}`}/><circle className="studio-graph-handle-hit" cx={cx} cy={cy} r="10"/><circle className="studio-graph-handle-dot" cx={cx} cy={cy} r="4.5"/>
      </g>;})}
      <path className="studio-graph-playhead" d={`M${x(props.time)} 0V${height}`}/>
     </g>
    </svg>
    {!visible.length&&<p className="studio-graph-empty">{text(base.length?'勾选左侧图层或属性以显示运动曲线。':'当前工程没有可显示的数值关键帧。')}</p>}
   </div>
   <footer className="studio-graph-footer">
    {selected&&<div className="studio-graph-mode" role="group" aria-label={text('图表模式')}>
     {(selected.retime?[true,false]:[false,true]).map(rate=><Button key={String(rate)} data-telemetry-id={rate?'timeline.graph.rate':'timeline.graph.value'} size="sm" variant="ghost" disabled={pending||Boolean(rangeOverride)} aria-pressed={showRate===rate} onClick={()=>switchMode(selected,rate)}>{text(selected.retime?rate?'速度曲线':'时间映射':rate?'变化率':'数值')}</Button>)}
     {unit&&<span>{unit}</span>}
    </div>}
    <span>{selected?text(selected.label):text('值图表')}{selected?.axis?` · ${text('各分量共用缓动')}`:''}{selected?.sourceKeys?.[0].loop?` · ${text('循环曲线')}`:''}</span><span title={text(handleHint)}>{text(handleHint)}</span>{editableSegment&&(editableSegment.start.curveSlice||['step-start','step-end'].includes(String(editableSegment.start.easing)))&&<Button data-telemetry-id="timeline.graph.bezier" variant="ghost" size="sm" disabled={props.locked||pending} onClick={convertToBezier}>{text('转为贝塞尔')}</Button>}<div className="studio-graph-value-controls" role="group" aria-label={text('纵轴视图')} title={text('滚轮上下平移，Alt+滚轮缩放纵轴。')}>
    <span>{text('纵轴')}</span>
    <Button data-telemetry-id="timeline.graph.value-zoom-out" variant="ghost" size="icon-sm" aria-label={text('缩小纵轴')} title={text('缩小纵轴')} disabled={props.locked||pending||Boolean(rangeOverride)||!visible.length} onClick={()=>changeVerticalRange(zoomGraphValueRange(vertical.current.range,1/1.5,vertical.current.anchor))}>−</Button>
    <Button data-telemetry-id="timeline.graph.value-zoom-in" variant="ghost" size="icon-sm" aria-label={text('放大纵轴')} title={text('放大纵轴')} disabled={props.locked||pending||Boolean(rangeOverride)||!visible.length} onClick={()=>changeVerticalRange(zoomGraphValueRange(vertical.current.range,1.5,vertical.current.anchor))}>+</Button>
    <Button data-telemetry-id="timeline.graph.value-fit" variant="ghost" size="sm" aria-label={text('纵轴自动适配')} aria-pressed={!manualRange} title={text('纵轴自动缩放，完整显示勾选的曲线。')} disabled={props.locked||pending||Boolean(rangeOverride)||!visible.length} onClick={()=>changeVerticalRange()}>{text('自动适配')}</Button>
   </div></footer>
   {!props.embedded&&<TimelineScrollbar width={mapping.width} contentWidth={mapping.duration*mapping.pixelsPerSecond} scroll={mapping.scroll} locked={props.locked||pending} onScrollOffset={offset=>props.operation({type:'scroll',delta:offset-mapping.scroll})}/>}
  </div>
  {presetOpen&&presetCurve&&<CurvePresetPanel label={text(presetCurve.label)} rangeLabel={presetRangeLabel} scope={presetScope} onScopeChange={setPresetScope} easing={presetEasing} canApply={presetKeys.length>0} locked={props.locked||pending||Boolean(draft?.length)} close={()=>setPresetTarget(undefined)} apply={applyEase} speed={presetSpeed?{percent:presetSpeed.percent,contextKey:`${props.contextKey}:${props.document.revision}:${presetSpeed.startKeyId??'boundary'}`,disabled:!presetSpeed.editable,reason:presetSpeed.readOnlyReason,change:changeSpeed}:undefined}/>}
  {error&&<p role="alert" className="studio-graph-error">{text(error)}</p>}
  <PointerMenu keyframes point={surfaceMenu} close={()=>setSurfaceMenu(undefined)}>
   {surfaceMenu&&<TimelineMenuTime time={surfaceMenu.time} fps={mapping.fps}/>}
   <DropdownMenuItem data-telemetry-id="timeline.graph.paste" disabled={props.locked||pending||!clipboard||!keyframeClipboard.canPaste(props.document,props.schema)} onSelect={()=>{const at=surfaceMenu!.time;setSurfaceMenu(undefined);try{void save(keyframeClipboard.pasteOperations(props.document,props.schema,at,undefined,selected?.sourceKeys?.slice(0,1)),props.document.revision);}catch(cause){fail(cause);}}}>{text('在此处粘贴关键帧')}</DropdownMenuItem>
  </PointerMenu>
  <KeyframeContextMenu target={keyMenu} close={()=>setKeyMenu(undefined)} document={props.document} schema={props.schema} time={props.time} locked={props.locked||pending} commit={operations=>void save(operations,props.document.revision)} edit={props.editKeys}/>
 </div>;
}
