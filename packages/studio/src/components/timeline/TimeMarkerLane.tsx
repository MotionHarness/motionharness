import {useTimelinePointerDrag} from '../../studio/timeline-drag.js';
import {useTimelineEdgeScroll} from '../../studio/useTimelineEdgeScroll.js';
import {timelineClientToPixel} from '../../studio/timeline.js';
import type {TimelineViewSource} from '../../studio/TimelineView.js';
import {MARKER_COLORS,MarkerToken,markerTone} from '../markers/MarkerToken.js';
import {MarkerCard} from '../markers/MarkerCard.js';
import {useAiMarkers} from '../../studio/ai-markers.js';
import {useProWorkflow} from '../workspace/ProWorkflow.js';
import {MarkerLayerBadge} from './MarkerLayerBadge.js';
import {markerLayerInstanceId} from '../../studio/marker-data.js';
import type {ProDestination} from '../../studio/pro-navigation.js';
export {MarkerFlag,markerFlagOutline} from './MarkerGlyph.js';
import {useTimelineSelectionPreview} from '../../studio/useTimelineMarquee.js';
import {containsProjectTime,representativeTime} from '../../studio/project-time-interval.js';
import {TimelineMenuTime} from './TimelineMenuTime.js';
import {Fragment,memo,useEffect,useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type PointerEvent,type MouseEvent} from 'react';
import {useMarkerRangePreview} from '../../studio/marker-range.js';
import {timelineIntervalIndex} from '../../studio/timeline-window.js';
import {PointerMenu} from '../common/PointerMenu.js';
import {DropdownMenuItem,DropdownMenuLabel,DropdownMenuSeparator,DropdownMenuSub,DropdownMenuSubTrigger,DropdownMenuSubContent} from '@motionharness/ui/dropdown-menu';
import {useStudioI18n} from '../../lib/i18n.js';
import type {ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {MarkerSelection} from '../../studio/session.js';
import type {TimelineGeometry} from './TimelineRanges.js';
import type {MarkerDragMode} from '../../studio/marker-drag.js';
export {MARKER_COLORS} from '../markers/MarkerToken.js';
export const markerColor=(marker:{color?:string})=>marker.color??MARKER_COLORS[0].value;
function animateMarkerClick(element:HTMLElement,selected:boolean){
 if(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
 for(const flag of element.querySelectorAll<SVGElement>('.studio-marker-flag,.studio-marker-half')){
  for(const animation of flag.getAnimations?.()??[])if(animation.id==='studio-marker-click')animation.cancel();
  flag.animate?.([
   {transform:'translateY(.7px) scale(.92,.9)',offset:0},
   {transform:'translateY(-.1px) scale(1.17,1.1)',offset:.42},
   {transform:'translateY(-.3px) scale(1.02,1.04)',offset:.72},
   {transform:selected?'translateY(-.5px) scale(1.06)':'translateY(0) scale(1)',offset:1},
  ],{id:'studio-marker-click',duration:340,easing:'cubic-bezier(.22,.7,.3,1)'});
 }
}
export type MarkerDragHandlers={active:boolean;begin(id:string,time:number,additive?:boolean,mode?:MarkerDragMode):boolean;move(delta:number):void;finish():void;cancel():void};
type MarkerSpan={start:number;end:number};
export const TimeMarkerLane=memo(function TimeMarkerLane({visible=true,draft,markers,selected:savedSelection,view,timeline,select,open,leave,drag,locked=false,revision,contextKey,command,seek,types={},fps,resolveOverlaps=false,layerNames,revealLayer}:{visible?:boolean;draft?:{time:number;number:number;color:string};layerNames?:ReadonlyMap<string,string>;revealLayer?(target:ProDestination,time?:number):void;resolveOverlaps?:boolean;fps?:number;locked?:boolean;revision?:number;contextKey?:string;types?:Record<string,string>;command?(body:Record<string,unknown>):Promise<unknown>;seek?(time:number):void;markers:readonly ListedTimeMarker[];selected:readonly MarkerSelection[];view:TimelineGeometry;timeline?:Pick<TimelineViewSource,'read'|'dispatch'>;select(id:string,time:number,toggle:boolean):void;open(id:string,anchor:DOMRect,mode?:'hover'|'pin'):void;leave?():void;drag?:MarkerDragHandlers}){
 const {text}=useStudioI18n();
 const services=useAiMarkers();
 const ranges=useMarkerRangePreview(),lane=useRef<HTMLDivElement>(null);
 const markerButton=(id:string,at:number)=>Array.from(lane.current?.querySelectorAll<HTMLButtonElement>('[data-time-marker-id]')??[])
  .find(element=>element.dataset.timeMarkerId===id&&Number(element.dataset.markerOccurrence)===at);
 useLayoutEffect(()=>{if(resolveOverlaps&&visible&&lane.current)return ranges?.register(lane.current,view);},[ranges?.register,resolveOverlaps,visible,view.width,view.scroll,view.pixelsPerSecond]);
 const splitting=useProWorkflow()?.active;
 const marqueePreview=useTimelineSelectionPreview(),selected=marqueePreview?.markers??savedSelection;
 const [menu,setMenu]=useState<{x:number;y:number;id:string;start:number;end:number;anchor:DOMRect}>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const query=useMemo(()=>timelineIntervalIndex(markers.map(marker=>ranges?.marker?.id===marker.id?ranges.marker:marker).filter(marker=>splitting?marker.intent?.kind==='pro-edit':marker.intent?.kind!=='pro-edit').flatMap(marker=>marker.occurrences.map((hit,index)=>({...hit,marker,index})))),[markers,splitting,ranges?.marker]);
 const [overlap,setOverlap]=useState<{x:number;y:number;anchor:DOMRect;items:ReturnType<typeof query>}>();
 const gesture=useRef<{id:string;at:number;x:number;time:number;span:MarkerSpan;ready:boolean;started:boolean;additive:boolean;mode:MarkerDragMode;timer:ReturnType<typeof setTimeout>}|undefined>(undefined),skipClick=useRef(false);
 const rangeGesture=useRef<{time:number;end:number;resize(end:number):void}>(undefined);
 const disabled=locked||busy||(!visible&&!splitting);
 const scrollView=timeline&&{...timeline.read(),...view};
 const zoomed=Boolean(scrollView&&scrollView.duration*view.pixelsPerSecond>view.width);
 const edgeScroll=useTimelineEdgeScroll({view:scrollView,coordinateElement:lane,operation:disabled?undefined:timeline?.dispatch,onScroll:moveAt});
 const clearGesture=()=>{edgeScroll.stop();const range=rangeGesture.current;rangeGesture.current=undefined;if(range)range.resize(range.end);const active=gesture.current;if(!active)return;clearTimeout(active.timer);gesture.current=undefined;if(active.started){skipClick.current=true;drag?.cancel();}};
 const pointer=useTimelinePointerDrag({revision,context:contextKey,disabled,move:event=>moveGesture(event,true),end:finishGesture,cancel:clearGesture});
 useEffect(()=>{setMenu(undefined);setOverlap(undefined);},[revision,locked]);
 const run=async(body:Record<string,unknown>)=>{if(locked||busy||!command)return;setMenu(undefined);setBusy(true);try{await command({...body,expectedRevision:revision});setError('');}catch(e){setError(String(e));}finally{setBusy(false);}};
 const resolvePoint=(event:PointerEvent<HTMLButtonElement>|MouseEvent<HTMLButtonElement>,fallback:{marker:ListedTimeMarker;at:number;hit:{start:number;end:number}})=>{
  const lane=event.currentTarget.parentElement!,rect=lane.getBoundingClientRect();
  const pixel=(event.clientX-rect.left)*view.width/(rect.width||view.width);
  let chosen=fallback,distance=Math.abs(fallback.hit.start*view.pixelsPerSecond-view.scroll-pixel);
  // Dense flags overlap their hit boxes. The center closest to the pointer owns
  // a point click, independent of DOM order or selection stacking.
  if(event.clientX!==0&&fallback.hit.start===fallback.hit.end)for(const candidate of query(view.scroll/view.pixelsPerSecond,(view.scroll+view.width)/view.pixelsPerSecond)){
   if(candidate.start!==candidate.end||services?.pendingSaves?.has(candidate.marker.id))continue;const next=Math.abs(candidate.start*view.pixelsPerSecond-view.scroll-pixel);
   if(next<=7&&next<distance){chosen={marker:candidate.marker,at:representativeTime(candidate),hit:candidate};distance=next;}
  }
  const element=markerButton(chosen.marker.id,chosen.at)??event.currentTarget;
  return {...chosen,element,active:selected.some(ref=>ref.id===chosen.marker.id&&(ref.occurrenceTime===undefined||containsProjectTime(chosen.hit,ref.occurrenceTime)))};
 };
 const chooseOverlap=(event:MouseEvent<HTMLButtonElement>)=>{
  if(!resolveOverlaps||event.detail===0||event.shiftKey||event.metaKey||event.ctrlKey)return false;
  const lane=event.currentTarget.parentElement!,rect=lane.getBoundingClientRect();
  const pixel=(event.clientX-rect.left)*view.width/(rect.width||view.width);
  const items=query(view.scroll/view.pixelsPerSecond,(view.scroll+view.width)/view.pixelsPerSecond).filter(hit=>{
    if(services?.pendingSaves?.has(hit.marker.id))return false;
    const start=hit.start*view.pixelsPerSecond-view.scroll,end=hit.end*view.pixelsPerSecond-view.scroll;
    return hit.start===hit.end?Math.abs(start-pixel)<=7:pixel>=start&&pixel<=Math.max(start+14,end);
  });
  if(items.length<2)return false;
  leave?.();event.currentTarget.focus({preventScroll:true});
  setOverlap({x:event.clientX,y:event.clientY,anchor:event.currentTarget.getBoundingClientRect(),items});return true;
 };
 function pointerTime(clientX:number){
  const bounds=lane.current!.getBoundingClientRect();
  const pixel=timelineClientToPixel(view,clientX,bounds);
  const at=zoomed&&bounds.width?Math.max(0,Math.min(view.width,pixel)):pixel;
  return (at+(edgeScroll.readScroll()??view.scroll))/view.pixelsPerSecond;
 }
 function visibleDelta(delta:number,{start,end}:MarkerSpan){
  if(!zoomed)return delta;
  const scroll=edgeScroll.readScroll()??view.scroll;
  // A flag or handle can be grabbed off center. Keep it visible at the edge.
  return Math.max(scroll/view.pixelsPerSecond-end,Math.min((scroll+view.width)/view.pixelsPerSecond-start,delta));
 }
 function moveAt(time:number){
  const range=rangeGesture.current;
  if(range){range.resize(range.end+visibleDelta(time-range.time,{start:range.end,end:range.end}));return;}
  const active=gesture.current;
  if(active?.started){skipClick.current=true;drag!.move(visibleDelta(time-active.time,active.span));}
 }
 function moveGesture(event:globalThis.PointerEvent,scroll:boolean){
  if(!rangeGesture.current){
   const pending=gesture.current;
   if(!pending?.ready||!pending.started&&Math.abs(event.clientX-pending.x)<3)return;
   if(!pending.started){
    pointer.capture(lane.current!);
    pending.started=drag!.begin(pending.id,pending.at,pending.additive,pending.mode);
    if(!pending.started){pointer.cancel();return;}
   }
  }
  moveAt(pointerTime(event.clientX));
  if(scroll)edgeScroll.update(event.clientX);
 }
 function finishGesture(event:globalThis.PointerEvent){
  edgeScroll.stop();
  // Include the release position, even when no final pointermove was delivered.
  moveGesture(event,false);
  if(rangeGesture.current){rangeGesture.current=undefined;return;}
  const pending=gesture.current;if(!pending)return;clearTimeout(pending.timer);gesture.current=undefined;
  if(pending.started){skipClick.current=true;drag!.finish();}
 }
 const beginGesture=(event:PointerEvent<HTMLButtonElement>,id:string,at:number,mode:MarkerDragMode,span:MarkerSpan)=>{
  event.stopPropagation();if(!drag||!pointer.start(event,event.currentTarget))return;event.preventDefault();skipClick.current=false;
  const pending={id,at,x:event.clientX,time:pointerTime(event.clientX),span,ready:mode==='end',started:false,additive:event.shiftKey||event.metaKey||event.ctrlKey,mode,timer:setTimeout(()=>{pending.ready=true;},200)};
  // The stable lane keeps capture as a resized range becomes a point or is reordered.
  gesture.current=pending;
 };
 const beginRangeGesture=(event:PointerEvent<HTMLButtonElement>)=>{
  const preview=ranges?.preview;event.stopPropagation();if(!preview||!pointer.start(event,event.currentTarget))return;
  event.preventDefault();
  rangeGesture.current={time:pointerTime(event.clientX),end:preview.end??preview.start,resize:preview.resize};
  pointer.capture(lane.current!);
 };
 if(!visible&&!splitting)return null;
 const markerPixel=(time:number)=>{
  const pixel=time*view.pixelsPerSecond-view.scroll;
  // A time mapped to either edge can round just outside the visible lane.
  if(Math.abs(pixel)<1e-7)return 0;
  if(Math.abs(pixel-view.width)<1e-7)return view.width;
  return pixel;
 };
 const draftRange=draft&&!ranges?.preview?.id?ranges?.preview:undefined;
 const draftStart=markerPixel(draftRange?.start??draft?.time??0);
 const draftEnd=markerPixel(draftRange?.end??draftRange?.start??draft?.time??0);
 const draftInterval=draftEnd>draftStart;
 return <><div ref={lane} data-time-markers="" className="studio-time-marker-lane">{query(view.scroll/view.pixelsPerSecond,(view.scroll+view.width)/view.pixelsPerSecond).map(({marker,index,...hit})=>{
  const start=markerPixel(hit.start),end=markerPixel(hit.end);
  if(end<0||start>view.width)return null;
  const interval=hit.end>hit.start,left=interval?Math.max(0,start):start-9,width=interval?Math.max(0,Math.min(view.width,end)-left):18;
  const at=representativeTime(hit),color=markerTone(markerColor(marker));
  const save=services?.pendingSaves?.get(marker.id);
  const active=selected.some(ref=>ref.id===marker.id&&(ref.occurrenceTime===undefined||containsProjectTime(hit,ref.occurrenceTime)));
  const layerId=markerLayerInstanceId(marker),layerName=layerId?(layerNames?.get(layerId)??marker.targetInfo?.name??marker.context?.name??text('未命名图层')):undefined;
  const available=layerId?layerNames?layerNames.has(layerId):marker.targetStatus!=='missing':false;
  return <Fragment key={`${marker.id}:${index}`}><button type="button" data-telemetry-id="timeline.time-marker" data-time-marker-id={marker.id} data-marker-occurrence={at} className="studio-time-marker" data-agent-created={marker.origin==='agent'||undefined} data-interval={interval||undefined} data-dragging={drag?.active&&active||undefined} aria-pressed={active} aria-label={`${marker.notes||marker.label||text(splitting?'拆分选择':'AI 标记')} · ${Number(hit.start.toFixed(4))} s`} style={{left,width,color}}
   aria-busy={save?.phase==='saving'||undefined} title={save?(save.phase==='error'?`${text('保存失败，点击重试')} · ${save.error}`:text('正在保存…')):undefined}
   onContextMenu={event=>{event.preventDefault();event.stopPropagation();if(save)return;const target=resolvePoint(event,{marker,at,hit});if(services?.pendingSaves?.has(target.marker.id))return;setMenu({x:event.clientX,y:event.clientY,id:target.marker.id,start:target.hit.start,end:target.hit.end,anchor:target.element.getBoundingClientRect()});}}
   onPointerLeave={()=>leave?.()}
   onPointerDown={event=>{
    if(save)return;const target=resolvePoint(event,{marker,at,hit});if(services?.pendingSaves?.has(target.marker.id)||ranges?.preview?.id===target.marker.id)return;beginGesture(event,target.marker.id,target.at,'move',target.hit);
   }}
   onClick={event=>{event.stopPropagation();if(save){if(save.phase==='error'&&!locked)save.retry();return;}if(skipClick.current){skipClick.current=false;return;}if(chooseOverlap(event))return;const toggle=event.shiftKey||event.metaKey||event.ctrlKey;
    const target=resolvePoint(event,{marker,at,hit});if(ranges?.preview?.id===target.marker.id)return;animateMarkerClick(target.element,!(toggle&&target.active));target.element.focus({preventScroll:true});if(toggle||!target.active)select(target.marker.id,target.at,toggle);else seek?.(target.at);if(!toggle)open(target.marker.id,target.element.getBoundingClientRect(),'pin');}}
   onDoubleClick={event=>{event.stopPropagation();if(save)return;const target=resolvePoint(event,{marker,at,hit});open(target.marker.id,target.element.getBoundingClientRect(),'pin');}} onKeyDown={event=>{
    if(save||ranges?.preview?.id===marker.id)return;
    if(event.key==='Enter'){event.preventDefault();event.stopPropagation();animateMarkerClick(event.currentTarget,true);if(!active)select(marker.id,at,false);open(marker.id,event.currentTarget.getBoundingClientRect(),'pin');}
   }}>
   {interval&&<><span className="studio-marker-range" style={{'--mark':color} as CSSProperties}/>{end<=view.width&&<i className="studio-marker-range-end" aria-hidden="true"/>}</>}
   {(!interval||start>=0)&&<MarkerCard size="lane" number={marker.number} color={color} agent={marker.origin==='agent'} done={Boolean(marker.completion)} saving={save?.phase} note={save?.phase==='error'?text('保存失败，点击重试'):marker.notes||marker.label}/>}
  </button>{!save&&interval&&end>=0&&end<=view.width&&drag&&<button type="button" className="studio-marker-resize-handle" data-telemetry-id="markers.duration.resize" data-time-marker-resize-id={marker.id} disabled={locked||busy}
   aria-label={text(splitting?'调整拆分范围：{0}':'调整 AI 标记时长：{0}',[marker.notes||marker.label||String(marker.number??'')])} title={text('拖动调整时长')} style={{left:end-6,color}}
   data-marker-range-draft={ranges?.preview?.id===marker.id&&marker.timeSpace==='project'?ranges.preview.owner:undefined}
   onPointerDown={event=>{if(ranges?.preview?.id===marker.id&&marker.timeSpace==='project')beginRangeGesture(event);else beginGesture(event,marker.id,at,'end',{start:hit.end,end:hit.end});}} onClick={event=>{event.stopPropagation();skipClick.current=false;}}
   onKeyDown={event=>{if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;event.preventDefault();event.stopPropagation();if(locked||busy)return;const delta=(event.key==='ArrowLeft'?-1:1)*(event.shiftKey?1:1/(fps??10));if(ranges?.preview?.id===marker.id&&marker.timeSpace==='project'){ranges.preview.resize((ranges.preview.end??ranges.preview.start)+delta);return;}if(!drag.begin(marker.id,at,false,'end'))return;drag.move(delta);drag.finish();}}/>
  }{layerId&&layerName&&<MarkerLayerBadge name={layerName} available={available} style={{left:Math.min(Math.max(0,start)+1,Math.max(0,view.width-8)),top:marker.origin==='agent'?8:0,color}}
   onInspect={leave} reveal={revealLayer?()=>revealLayer({instanceId:layerId},at):undefined}/>}</Fragment>;
 })}
 {/* The note being written: shown at its moment as a marker before it is saved. */}
 {draft&&<span className="studio-time-marker studio-time-marker-draft" data-time-marker-draft="" data-interval={draftInterval||undefined} aria-hidden="true" style={{left:draftInterval?Math.max(0,draftStart):draftStart-9,width:draftInterval?Math.max(0,Math.min(view.width,draftEnd)-Math.max(0,draftStart)):18,color:markerTone(draft.color)}}>
  {draftInterval&&<><span className="studio-marker-range"/>{draftEnd<=view.width&&<i className="studio-marker-range-end"/>}</>}
  {(!draftInterval||draftStart>=0)&&<MarkerCard size="lane" number={draft.number} color={markerTone(draft.color)}/>}</span>}
 {draft&&draftRange&&draftInterval&&draftEnd>=0&&draftEnd<=view.width&&<button type="button" className="studio-marker-resize-handle" data-marker-range-draft={draftRange.owner} data-telemetry-id="markers.duration.resize" disabled={locked||busy} aria-label={text('调整 AI 标记时长：{0}',[String(draft.number)])} title={text('拖动调整时长')} style={{left:draftEnd-6,color:markerTone(draft.color)}} onPointerDown={beginRangeGesture} onClick={event=>event.stopPropagation()} onKeyDown={event=>{if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;event.preventDefault();event.stopPropagation();if(!locked&&!busy)draftRange.resize((draftRange.end??draftRange.start)+(event.key==='ArrowLeft'?-1:1)*(event.shiftKey?1:1/(fps??10)));}}/>}
 </div>{overlap&&<PointerMenu point={overlap} close={()=>setOverlap(undefined)}>
 <DropdownMenuLabel>{text(splitting?'选择拆分内容':'选择 AI 标记')}</DropdownMenuLabel>
 {overlap.items.map(hit=><DropdownMenuItem key={`${hit.marker.id}:${hit.index}`} data-telemetry-id="markers.overlap.choose" onSelect={()=>{
   const at=representativeTime(hit);
   const anchor=markerButton(hit.marker.id,at)?.getBoundingClientRect();
   select(hit.marker.id,at,false);open(hit.marker.id,anchor??overlap.anchor,'pin');setOverlap(undefined);
 }}><MarkerToken number={hit.marker.number} color={markerColor(hit.marker)} agent={hit.marker.origin==='agent'} done={Boolean(hit.marker.completion)}/><span>{hit.marker.label||text('未命名 AI 标记')} · {Number(hit.start.toFixed(4))}s{hit.marker.targetInfo?.name?` · ${hit.marker.targetInfo.name}`:''}</span></DropdownMenuItem>)}
 </PointerMenu>}{menu&&<PointerMenu point={menu} close={()=>setMenu(undefined)}>
 <DropdownMenuLabel>{text(splitting?'拆分选择':'AI 标记')}</DropdownMenuLabel>{menu&&fps&&<TimelineMenuTime time={menu.start} end={menu.end} fps={fps}/>}
 <DropdownMenuItem data-telemetry-id="markers.context.1" onSelect={()=>{open(menu!.id,menu!.anchor);setMenu(undefined);}}>{text(splitting?'调整拆分选择':'编辑 AI 标记')}</DropdownMenuItem>
 <DropdownMenuItem data-telemetry-id="markers.context.2" onSelect={()=>{seek?.(menu!.start);setMenu(undefined);}}>{text('定位到起点')}</DropdownMenuItem>
 <DropdownMenuItem data-telemetry-id="markers.context.3" disabled={menu?.end===menu?.start} onSelect={()=>{seek?.(menu!.end);setMenu(undefined);}}>{text('定位到终点')}</DropdownMenuItem>
 {!splitting&&<DropdownMenuSub><DropdownMenuSubTrigger data-telemetry-id="markers.menu.types" disabled={locked||busy||!command}>{text('颜色 / 类型')}</DropdownMenuSubTrigger><DropdownMenuSubContent className="studio-context-menu">{MARKER_COLORS.map(color=><DropdownMenuItem data-telemetry-id="markers.context.4" key={color.value} onSelect={()=>{const marker=markers.find(marker=>marker.id===menu!.id);void run({operation:'upsert',markers:[{id:menu!.id,color:color.value,...(marker?.origin==='agent'&&markerColor(marker)!==color.value?{origin:'user'}:{})}]});}}><i className="studio-color-dot" style={{background:markerTone(color.value)}}/>{types[color.value]||text(color.label)}</DropdownMenuItem>)}</DropdownMenuSubContent></DropdownMenuSub>}
 <DropdownMenuSeparator/><DropdownMenuItem data-telemetry-id="markers.context.5" disabled={locked||busy||!command} onSelect={()=>void run({operation:'remove',ids:selected.some(ref=>ref.id===menu!.id)?[...new Set(selected.map(ref=>ref.id))]:[menu!.id]})}>{text(splitting?'移除拆分选择':selected.some(ref=>ref.id===menu.id)&&selected.length>1?'删除选中 AI 标记':'删除 AI 标记')}</DropdownMenuItem>
 </PointerMenu>}{error&&<p role="alert" className="studio-field-error">{text(error)}</p>}</>;

});
