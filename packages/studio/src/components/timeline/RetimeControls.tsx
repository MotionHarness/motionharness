import { keyframeSnapTargets, snapKeyframeDelta } from '../../studio/keyframe-interaction.js';
import { studioKeyframes } from '../../studio/keyframe-index.js';
import { studioTimeRanges } from '../../studio/time-range-cache.js';
import {containsProjectTime} from '../../studio/project-time-interval.js';
import {useEffect,useMemo,useRef,useState,type PointerEvent as ReactPointerEvent} from 'react';
import type {CompositionSchema} from '@motionharness/sdk';
import {compositionInstanceOwners,instanceLocalTime,compositionRetimeModel,type CompositionDocument,type ProjectTimeInterval,type TimeRemapRetimeAction as Action} from '@motionharness/core/composition';
import {applyCompositionBatch,type CompositionOperation} from '@motionharness/core/composition-commands';
import {DropdownMenuItem,DropdownMenuLabel,DropdownMenuSeparator} from '@motionharness/ui/dropdown-menu';
import {ChevronDown,Plus,X} from 'lucide-react';
import {PointerMenu} from '../common/PointerMenu.js';
import {NumericEditor} from '../parameters/NumericEditor.js';
import {useStudioScope,inStudioScope} from '../../studio/scope.js';
import {useStudioI18n} from '../../lib/i18n.js';
import type {TimelineGeometry} from './TimelineRanges.js';
import {TimelineMenuTime} from './TimelineMenuTime.js';
import {useAiMarkers} from '../../studio/ai-markers.js';

export interface RetimeControlsProps {
 document:CompositionDocument;
 schema:CompositionSchema;
 instanceId:string;
 view:TimelineGeometry;
 time:number;
 locked:boolean;
 contextKey?:string;
 commit(operations:CompositionOperation[],revision:number):Promise<void>;
 preview?(operations:CompositionOperation[]|undefined):void;
 openCurve?(keyId?:string,occurrenceTime?:number):void;
 close?():void;
 select?():void;
}
type Menu={x:number;y:number;time:number;kind:'point'|'segment'|'blank';keyId?:string;inputTime?:number;segment?:number;end?:number};
type Gesture={
 kind:'move'|'align'|'roll'|'speed'|'range'|'transition';segment?:number;keyId?:string;boundary?:'start'|'end';pointer:number;x:number;y:number;origin:number;scale:number;moved:boolean;
 capture:HTMLElement;
 base:CompositionDocument;schema:CompositionSchema;instanceId:string;contextKey?:string;view:TimelineGeometry;
 ramp?:{duration:number;parent?:string};targets:number[];
 operations?:CompositionOperation[];
};
const easingChoices=[['ease-in','缓入'],['ease-out','缓出'],['ease-in-out','缓入缓出'],['linear','取消缓动']] as const;
const message=(cause:unknown)=>cause instanceof Error?cause.message:String(cause);
const seconds=(value:number)=>Number(value.toFixed(4));
function visibleOccurrences(occurrences:readonly ProjectTimeInterval[],ranges:readonly ProjectTimeInterval[]):ProjectTimeInterval[]{
 const result:ProjectTimeInterval[]=[];
 for(const occurrence of occurrences)for(const range of ranges){
  const start=Math.max(occurrence.start,range.start),end=Math.min(occurrence.end,range.end);
  if(end>=start&&!result.some(item=>item.start===start&&item.end===end))result.push({start,end});
 }
 return result;
}

export function RetimeControls(props:RetimeControlsProps){
 const {document,schema,instanceId,view,time,locked,contextKey}=props,{text}=useStudioI18n();
 const scope=useStudioScope();
 const aiMarkers=useAiMarkers(),markerClick=useRef(false);
 const latest=useRef(props);latest.current=props;
 const host=useRef<HTMLDivElement>(null),alive=useRef(true),saving=useRef(false),gesture=useRef<Gesture|undefined>(undefined);
 const published=useRef<RetimeControlsProps['preview']>(undefined),precisionInput=useRef<HTMLDivElement>(null),[draft,setDraft]=useState<CompositionDocument>();
 const [pending,setPending]=useState(false),[error,setError]=useState(''),[menu,setMenu]=useState<Menu>(),[selected,setSelected]=useState<string>();
 const [precision,setPrecision]=useState(false),[selection,setSelection]=useState<[number,number]>();
 const shown=draft??document;
 const result=useMemo(()=>{try{return {model:compositionRetimeModel(shown,schema,instanceId)};}catch(cause){return {error:message(cause)};}},[shown,schema,instanceId]);
 const model=result.model;
 const points=useMemo(()=>model?.points.map(point=>({...point,occurrences:visibleOccurrences(point.occurrences,model.ranges)}))??[],[model]);
 const clearPreview=()=>{const callback=published.current;published.current=undefined;callback?.(undefined);};
 const clear=()=>{
  const active=gesture.current;gesture.current=undefined;
  if(active?.capture.hasPointerCapture?.(active.pointer))active.capture.releasePointerCapture(active.pointer);
  clearPreview();if(alive.current){setDraft(undefined);setSelection(undefined);}
 };
 const valid=(active:Pick<Gesture,'base'|'instanceId'|'contextKey'>)=>alive.current&&!latest.current.locked&&active.instanceId===latest.current.instanceId&&active.contextKey===latest.current.contextKey&&active.base.rootInstanceId===latest.current.document.rootInstanceId&&active.base.revision===latest.current.document.revision;
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;clear();};},[]);
 useEffect(()=>setPrecision(menu?.end!==undefined),[menu]);
 useEffect(()=>{if(precision)precisionInput.current?.querySelector<HTMLInputElement>('input')?.focus();},[precision]);
 useEffect(()=>{clear();setMenu(undefined);setError('');setSelected(undefined);},[document.revision,document.rootInstanceId,instanceId,contextKey,locked,view.width,view.scroll,view.pixelsPerSecond]);
 useEffect(()=>{
  const cancel=()=>clear(),key=(event:KeyboardEvent)=>{if(!inStudioScope(scope,event))return;if(event.key==='Escape'&&gesture.current){event.preventDefault();event.stopPropagation();clear();}};
  window.addEventListener('blur',cancel);window.addEventListener('keydown',key,true);
  return()=>{window.removeEventListener('blur',cancel);window.removeEventListener('keydown',key,true);};
 },[]);
 const operations=(action:Action,id=instanceId):CompositionOperation[]=>[{type:'time-remap/retime',instanceId:id,...action}];
 const run=async(ops:CompositionOperation[],base=document)=>{
  if(locked||saving.current)throw new Error(text('请等待当前修改完成'));
  if(!ops.length)return;
  saving.current=true;setPending(true);setError('');
  const started={base,instanceId,contextKey};
  try{await props.commit(ops,base.revision);if(alive.current&&latest.current.instanceId===started.instanceId&&latest.current.contextKey===started.contextKey)setMenu(undefined);}
  finally{saving.current=false;clearPreview();if(alive.current){setPending(false);setDraft(undefined);}}
 };
 const perform=(action:Action)=>{void run(operations(action)).catch(cause=>{if(alive.current)setError(message(cause));});};
 const projectAt=(x:number)=>{
  const rect=host.current?.getBoundingClientRect();return ((x-(rect?.left??0))*view.width/(rect?.width||view.width)+view.scroll)/view.pixelsPerSecond;
 };
 const contains=(at:number)=>Boolean(model?.ranges.some(range=>containsProjectTime(range,at)));
 const add=(at:number)=>{if(!locked&&!pending&&!model?.readOnlyReason&&contains(at))perform({operation:'add',time:at,timeSpace:'project'});};
 const start=(event:ReactPointerEvent<HTMLButtonElement>,kind:Gesture['kind'],keyId:string|undefined,origin:number,boundary?:'start'|'end',segment?:number)=>{
  event.stopPropagation();if(event.button!==0||locked||saving.current)return;
  event.preventDefault();setError('');setMenu(undefined);event.currentTarget.focus({preventScroll:true});
  const rect=host.current?.getBoundingClientRect();
  gesture.current={kind,keyId,segment,boundary,pointer:event.pointerId,x:event.clientX,y:event.clientY,origin,scale:view.width/(rect?.width||view.width),moved:false,capture:event.currentTarget,base:document,schema,instanceId,contextKey,view,targets:keyframeSnapTargets(studioKeyframes(document,schema),keyId?[{instanceId,channel:'time-remap',keyframeId:keyId}]:[],studioTimeRanges(document,schema).values(),time,document.settings.duration)};
  if(kind==='transition')gesture.current.ramp={duration:points.find(point=>point.keyId===keyId)?.transitionDuration??0,parent:compositionInstanceOwners(document,schema).get(instanceId)};
  event.currentTarget.setPointerCapture?.(event.pointerId);
 };
 const calculate=(event:ReactPointerEvent<HTMLDivElement>)=>{
  const active=gesture.current;if(!active||event.pointerId!==active.pointer)return;
  if(!valid(active)){clear();return;}
  const dx=event.clientX-active.x,dy=active.y-event.clientY;
  if(!active.moved&&active.kind==='speed'&&Math.abs(dx)>=3&&Math.abs(dx)>Math.abs(dy))active.kind='range';
  const distance=active.kind==='speed'?dy:dx;
  if(!active.moved&&Math.abs(distance)<3)return;
  active.moved=true;
  if(host.current&&active.capture!==host.current){active.capture=host.current;host.current.setPointerCapture?.(active.pointer);host.current.focus({preventScroll:true});}
  try{
   if(active.kind==='range'){
    const start=projectAt(active.x),finish=projectAt(event.clientX);
    const hit=model?.segments[active.segment!]?.occurrences.find(item=>containsProjectTime(item,start));
    if(!hit)return;
    const range:[number,number]=[Math.max(hit.start,Math.min(start,finish)),Math.min(hit.end,Math.max(start,finish))];
    if(event.type==='pointerup'&&range[1]>range[0])setMenu({kind:'segment',segment:active.segment,x:event.clientX,y:event.clientY,time:range[0],end:range[1]});
    else setSelection(range);
    return;
   }
   let action:Action;
   if(active.kind==='transition'){
    const {parent,duration}=active.ramp!;
    const input=(at:number)=>parent?instanceLocalTime(active.base,active.schema,parent,at):at;
    const width=input(active.origin+dx*active.scale/active.view.pixelsPerSecond)-input(active.origin);
    const next=duration?Math.max(0,duration+2*width):2*Math.abs(width);
    if(!duration&&!next){clearPreview();setDraft(undefined);active.operations=undefined;return;}
    action={operation:'transition',keyframeId:active.keyId!,duration:next};
   }
   else if(active.kind==='speed')action={operation:'speed',keyframeId:active.keyId,percent:Number((active.origin+Math.sign(active.origin)*distance*(event.shiftKey?.1:1)).toPrecision(12))};
   else {
    const target=active.origin+snapKeyframeDelta(distance*active.scale/active.view.pixelsPerSecond,[active.origin],active.targets,active.view.pixelsPerSecond/active.scale,Infinity,{bypass:event.altKey});
    action=active.kind==='move'?{operation:'move',...(active.keyId?{keyframeId:active.keyId}:{boundary:active.boundary!}),time:target,timeSpace:'project'}:{operation:active.kind,keyframeId:active.keyId!,time:target,timeSpace:'project'};
   }
   const ops=operations(action,active.instanceId),next=applyCompositionBatch(active.base,active.schema,{operations:ops,expectedRevision:active.base.revision});
   active.operations=ops;setDraft(next);setError('');
   const callback=latest.current.preview;if(published.current&&published.current!==callback)clearPreview();
   published.current=callback;callback?.(ops);
  }catch(cause){active.operations=undefined;clearPreview();setDraft(undefined);setError(message(cause));}
 };
 const end=(event:ReactPointerEvent<HTMLDivElement>)=>{
  event.stopPropagation();const active=gesture.current;if(!active||active.pointer!==event.pointerId)return;
  calculate(event);gesture.current=undefined;
  if(active.capture.hasPointerCapture?.(event.pointerId))active.capture.releasePointerCapture(event.pointerId);
  if(active.moved&&active.operations&&valid(active))void run(active.operations,active.base).catch(cause=>{if(alive.current)setError(message(cause));});else clear();
 };
 const pointMenu=(event:React.MouseEvent<HTMLButtonElement>,point:{keyId?:string;inputTime:number},at:number)=>{event.preventDefault();event.stopPropagation();setMenu({x:event.clientX,y:event.clientY,time:at,kind:'point',keyId:point.keyId,inputTime:point.inputTime});};
 const openCurve=(keyId?:string,occurrenceTime?:number)=>{
  if(locked||saving.current)return;
  const started={instanceId,contextKey,rootId:document.rootInstanceId};
  void (async()=>{
   if(!keyId)await run(operations({operation:'ensure'}));
   const current=latest.current;
   if(alive.current&&!current.locked&&current.instanceId===started.instanceId&&current.contextKey===started.contextKey&&current.document.rootInstanceId===started.rootId){setMenu(undefined);current.openCurve?.(keyId,occurrenceTime);}
  })().catch(cause=>{if(alive.current)setError(message(cause));});
 };
 const menuPoint=menu?.kind==='point'?points.find(point=>menu.keyId?point.keyId===menu.keyId:point.inputTime===menu.inputTime):undefined;
 const menuSegment=menu?.kind==='segment'?model?.segments[menu.segment!]:menuPoint?model?.segments.find(segment=>segment.inputStart===menuPoint.inputTime):undefined;
 const disabled=locked||pending||Boolean(model?.readOnlyReason),menuKey=menuSegment?.startKeyId;
 const previous=menuPoint&&model?.segments.find(segment=>segment.inputEnd===menuPoint.inputTime);
 const transition=menuPoint?.transitionDuration;
 const canSmooth=transition!==undefined||(previous?.constant&&menuSegment?.constant&&Math.abs(previous.percent-menuSegment.percent)>1e-8);
 const range=menu?.end!==undefined?[menu.time,menu.end]:selection;
 const speedAction=(percent:number):Action=>menu?.end!==undefined?{operation:'range-speed',time:menu.time,end:menu.end,timeSpace:'project',percent}:{operation:'speed',keyframeId:menuKey,percent};
 const bounds=model?.ranges.map(range=>({left:Math.max(0,range.start*view.pixelsPerSecond-view.scroll),right:Math.min(view.width,range.end*view.pixelsPerSecond-view.scroll)})).filter(range=>range.right>range.left)??[];
 const toolRight=bounds.length?Math.max(...bounds.map(range=>range.right)):view.width;
 return <div ref={host} tabIndex={-1} data-telemetry-id="timeline.retime-controls" data-keyframe-interaction="" className="studio-retime-controls" data-instance-id={instanceId} aria-label={text('片段速度')} aria-busy={pending||undefined}
  onPointerDownCapture={event=>{markerClick.current=false;if(event.currentTarget.contains(event.target as Node)&&event.button===0&&!locked){if(aiMarkers?.active){markerClick.current=true;event.preventDefault();event.stopPropagation();void aiMarkers.add({time:projectAt(event.clientX),target:{kind:'timing',instanceId,channel:'time-remap'}},new DOMRect(event.clientX,event.clientY,1,1));}else props.select?.();}}} onClickCapture={event=>{if((aiMarkers?.active||markerClick.current)&&event.currentTarget.contains(event.target as Node)){markerClick.current=false;event.preventDefault();event.stopPropagation();}}} onPointerDown={event=>event.stopPropagation()} onPointerMove={event=>{event.stopPropagation();calculate(event);}} onPointerUp={end} onPointerCancel={event=>{event.stopPropagation();clear();}} onLostPointerCapture={event=>{if(gesture.current?.capture===event.target)clear();}}
  onClick={event=>event.stopPropagation()} onDoubleClick={event=>event.stopPropagation()} onContextMenu={event=>{event.stopPropagation();if(event.target instanceof Element&&event.target.closest('input,textarea,[contenteditable]'))return;event.preventDefault();const at=projectAt(event.clientX);if(contains(at))setMenu({x:event.clientX,y:event.clientY,time:at,kind:'blank'});}}
  onKeyDown={event=>{if(event.key==='Insert'&&!event.nativeEvent.isComposing){event.preventDefault();event.stopPropagation();add(time);}}}>
  {bounds.map((range,index)=><span key={index} className="studio-retime-window" style={{left:range.left,width:range.right-range.left}}/>)}
  {model?.segments.flatMap((segment,index)=>segment.occurrences.map((occurrence,occurrenceIndex)=>{
   const left=Math.max(0,occurrence.start*view.pixelsPerSecond-view.scroll),right=Math.min(view.width,occurrence.end*view.pixelsPerSecond-view.scroll),width=right-left;if(width<=0)return null;
   const freeze=segment.constant&&segment.percent===0,jump=segment.easing==='step-end'||segment.easing==='step-start';
   const label=text('区间速度 {0}',[index+1]),eased=!segment.constant,canEdit=segment.editable!==false,summary=`${text(eased?'平均速度':'播放速度')} ${seconds(segment.percent)}% · ${seconds(occurrence.start)}–${seconds(occurrence.end)} s${segment.readOnlyReason?'\n'+text(segment.readOnlyReason):''}`;
   const showMenu=(event:React.MouseEvent<HTMLElement>)=>{event.preventDefault();event.stopPropagation();setMenu({x:event.clientX,y:event.clientY,time:projectAt(event.clientX),kind:'segment',keyId:segment.startKeyId,segment:index});};
   return <div key={`${segment.startKeyId??'identity'}:${index}:${occurrenceIndex}`} className="studio-retime-segment" data-retime-segment={index} data-eased={eased||undefined} style={{left,width}} title={jump?text('跳切'):freeze?text('定格'):summary}>
    {!jump&&width>=92&&<span aria-hidden="true" className="studio-retime-ticks" data-held={segment.percent===0||undefined} style={{backgroundSize:Math.max(10,Math.min(36,180/Math.sqrt(Math.abs(segment.percent))))+'px 8px',transform:segment.percent<0?'scaleX(-1)':undefined}}/>}
    <button type="button" data-telemetry-id="timeline.retime.segment" className="studio-retime-line" aria-label={text('上下拖动调整区间 {0} 的速度',[index+1])} disabled={disabled||!canEdit||jump} onPointerDown={event=>start(event,'speed',segment.startKeyId,segment.percent,undefined,index)} onContextMenu={showMenu}
     onDoubleClick={event=>{event.preventDefault();event.stopPropagation();add(projectAt(event.clientX));}} onKeyDown={event=>{if(!['ArrowUp','ArrowDown'].includes(event.key)||disabled||!canEdit)return;event.preventDefault();event.stopPropagation();perform({operation:'speed',keyframeId:segment.startKeyId,percent:segment.percent+Math.sign(segment.percent)*(event.key==='ArrowUp'?1:-1)*(event.shiftKey?.1:1)});}}/>
    {!jump&&width>=38&&<div className="studio-retime-rate" onPointerDown={event=>event.stopPropagation()}>
     {freeze&&width>=92&&<NumericEditor label={text('定格时长')} value={segment.inputEnd-segment.inputStart} unit="s" step={.01} contextKey={instanceId+':hold:'+document.revision+':'+index} disabled={disabled} onCommit={duration=>run(operations({operation:'move',...(segment.endKeyId?{keyframeId:segment.endKeyId}:{boundary:'end' as const}),time:segment.inputStart+duration,timeSpace:'local'}))}/>}
     {!freeze&&width>=92&&<>{segment.percent<0&&<span aria-label={text('倒放')}>‹</span>}{eased&&<span className="studio-retime-average" aria-label={text('平均速度')}>≈</span>}<NumericEditor label={label} value={Math.abs(segment.percent)} unit="%" step={1} contextKey={`${contextKey??''}:${document.rootInstanceId}:${instanceId}:${document.revision}:${segment.startKeyId??'identity'}`} disabled={disabled||!canEdit||jump} onCommit={percent=>run(operations({operation:'speed',keyframeId:segment.startKeyId,percent:Math.abs(percent)*Math.sign(segment.percent)}))}/></>}
     <button type="button" data-telemetry-id="timeline.retime.segment-menu" className={width<92?'studio-retime-compact-rate':undefined} aria-label={text('区间 {0} 的速度菜单',[index+1])} onClick={event=>{const rect=event.currentTarget.getBoundingClientRect();event.stopPropagation();setMenu({x:rect.left,y:rect.bottom,time:containsProjectTime(occurrence,time)?time:(occurrence.start+occurrence.end)/2,kind:'segment',keyId:segment.startKeyId,segment:index});}}>{width<92&&freeze&&<span>Ⅱ</span>}{width<92&&!freeze&&<span>{eased?'≈':''}{segment.percent<0?'‹':''}{Math.abs(Math.round(segment.percent))}%</span>}<ChevronDown/></button>
    </div>}
   </div>;
  }))}
  {range&&<span className="studio-retime-selection" style={{left:range[0]*view.pixelsPerSecond-view.scroll,width:(range[1]-range[0])*view.pixelsPerSecond}}/>}
  {points.flatMap((point,pointIndex)=>point.occurrences.map((occurrence,index)=>{
   if(points[pointIndex-1]?.transitionDuration!==undefined||points[pointIndex+1]?.transitionDuration!==undefined)return null;
   const at=occurrence.start,pixel=at*view.pixelsPerSecond-view.scroll;if(pixel<0||pixel>view.width)return null;
   const left=model?.segments[pointIndex-1],right=model?.segments[pointIndex];
   const smoothable=point.transitionDuration!==undefined||Boolean(left?.constant&&right?.constant&&Math.abs(left.percent-right.percent)>1e-8);
   const canRoll=left?.constant&&right?.constant&&left.percent*right.percent>0;
   const held=occurrence.end>occurrence.start,canMove=point.movable&&!held,identity=point.keyId??`implicit:${point.inputTime}`;
   const repeat=point.occurrences.length>1?text('同一速度点 · 第 {0}/{1} 次出现',[index+1,point.occurrences.length]):'';
   const summary=`${seconds(at)}${held?'–'+seconds(occurrence.end):''} s · ${Math.round(at*document.settings.fps)} ${text('帧')}${repeat?'\n'+repeat:''}${held?'\n'+text('父组在此停留，请在运动曲线中调整。'):''}`;
   return <button type="button" key={`${identity}:${index}`} data-telemetry-id="timeline.retime.point" className="studio-retime-point" data-keyframe-id={point.keyId} data-input-time={point.inputTime} data-implicit={!point.keyId||undefined} data-held={held||undefined} aria-pressed={selected===identity} aria-label={text('速度点 · {0} 秒',[seconds(at)])} title={point.boundary||held?summary:summary+'\n'+(smoothable?text('拖动中间圆点调整速度过渡。')+'\n':'')+text(canRoll?'横拖竖线改变前段速度，拖底部保持两侧速度，按住 Shift 拖动画面对齐。':'拖动变速，按住 Shift 拖动画面对齐。')} style={{left:pixel}} disabled={disabled}
    onPointerDown={event=>{event.stopPropagation();if(event.button!==0)return;setSelected(identity);if(!canMove)return;
     const rect=event.currentTarget.getBoundingClientRect(),lower=event.clientY>rect.top+rect.height*.725;
     start(event,!point.boundary&&point.keyId?(event.shiftKey?'align':smoothable&&event.target instanceof Element&&event.target.closest('[data-transition]')?'transition':canRoll&&lower?'roll':'move'):'move',point.keyId,at,pointIndex===0?'start':'end');}}
    onContextMenu={event=>pointMenu(event,point,at)} onDoubleClick={event=>{event.stopPropagation();openCurve(point.keyId,at);}}
    onKeyDown={event=>{
     if(event.key==='Delete'||event.key==='Backspace'){event.preventDefault();event.stopPropagation();if(!disabled&&point.keyId&&point.removable)perform({operation:'remove',keyframeId:point.keyId});}
     else if(['ArrowLeft','ArrowRight'].includes(event.key)){event.preventDefault();event.stopPropagation();if(!disabled&&canMove)perform({operation:'move',...(point.keyId?{keyframeId:point.keyId}:{boundary:point.inputTime===model?.points[0]?.inputTime?'start' as const:'end' as const}),time:at+(event.key==='ArrowRight'?1:-1)/document.settings.fps,timeSpace:'project'});}
     else if(event.key==='Enter'&&!disabled){event.preventDefault();event.stopPropagation();const rect=event.currentTarget.getBoundingClientRect();setMenu({x:rect.left,y:rect.bottom,time:at,kind:'point',keyId:point.keyId,inputTime:point.inputTime});}
    }}><svg viewBox="0 0 12 40" aria-hidden="true"><line x1="6" y1="2" x2="6" y2="38"/>{canMove&&<rect x="1" y="1" width="10" height="7" rx="2"/>}{canMove&&canRoll&&<rect x="2.5" y="29" width="7" height="10" rx="2"/>}{canMove&&smoothable&&<circle data-transition="" cx="6" cy="19" r="4"/>}</svg></button>;
  }))}
  {model&&<div className="studio-retime-tools" style={{left:Math.max(42,toolRight-9)}}>
   <button type="button" data-telemetry-id="timeline.retime.add" aria-label={text('在播放头添加速度点')} title={text('在播放头添加速度点')} disabled={disabled||!contains(time)} onClick={()=>add(time)}><Plus/></button>
   {props.close&&<button type="button" data-telemetry-id="timeline.retime.close" aria-label={text('收起速度控制')} title={text('收起速度控制')} onClick={()=>{clear();props.close?.();}}><X/></button>}
  </div>}
  {(result.error||model?.readOnlyReason)&&<div className="studio-retime-notice"><span>{text(result.error??model?.readOnlyReason??'')}</span>{props.openCurve&&!model?.readOnlyReason&&<button type="button" data-telemetry-id="timeline.retime.open-curve" disabled={locked||pending} onClick={()=>openCurve()}>{text('在运动曲线中编辑')}</button>}</div>}
  {error&&!menu&&<div className="studio-retime-error" role="alert">{text(error)}</div>}
  {menu&&<PointerMenu keyframes point={menu} close={()=>setMenu(undefined)}>
   <DropdownMenuLabel>{text(menu.kind==='point'?'速度点':'区间速度')}</DropdownMenuLabel><TimelineMenuTime time={menu.time} fps={document.settings.fps}/>
   {aiMarkers&&<DropdownMenuItem data-telemetry-id="markers.retime.add" disabled={locked} onSelect={()=>{void aiMarkers.add({time:menu.time,target:{kind:'timing',instanceId,channel:'time-remap'}},new DOMRect(menu.x,menu.y,1,1));setMenu(undefined);}}>{text('添加 AI 标记')}</DropdownMenuItem>}
   {menuPoint&&menuPoint.occurrences.length>1&&<DropdownMenuLabel>{text('此修改影响同一速度点的全部出现。')}</DropdownMenuLabel>}
   {menu.end===undefined&&<>
    {menu.kind!=='point'&&<DropdownMenuItem data-telemetry-id="timeline.retime.menu.add" disabled={disabled||!contains(menu.time)} onSelect={event=>{event.preventDefault();add(menu.time);}}>{text('添加速度点')}</DropdownMenuItem>}
    {menuPoint?.removable&&menuPoint.keyId&&<DropdownMenuItem data-telemetry-id="timeline.retime.menu.align" disabled={disabled||!contains(time)} onSelect={()=>perform({operation:'align',keyframeId:menuPoint.keyId!,time,timeSpace:'project'})}>{text('对齐到播放头')}</DropdownMenuItem>}
    {menuPoint?.keyId&&canSmooth&&previous&&menuSegment&&<>
     <DropdownMenuItem data-telemetry-id="timeline.retime.menu.transition" disabled={disabled} onSelect={()=>perform({operation:'transition',keyframeId:menuPoint.keyId!,duration:transition?0:Math.min(.5,previous.inputEnd-previous.inputStart,menuSegment.inputEnd-menuSegment.inputStart)})}>{text(transition?'移除速度过渡':'添加速度过渡')}</DropdownMenuItem>
     {transition!==undefined&&<div className="studio-retime-menu-input" onKeyDown={event=>event.stopPropagation()} onPointerDown={event=>event.stopPropagation()}><NumericEditor label={text('速度过渡时长')} contextKey={menuPoint.keyId} value={transition} unit="s" step={.01} disabled={disabled} onCommit={duration=>run(operations({operation:'transition',keyframeId:menuPoint.keyId!,duration}))}/></div>}
    </>}
    {!menuPoint?.boundary&&menuSegment?.percent!==0&&<DropdownMenuItem data-telemetry-id="timeline.retime.menu.freeze" disabled={disabled||!contains(menu.time)} onSelect={()=>perform({operation:'freeze',time:menu.time,timeSpace:'project',duration:1})}>{text('定格 1 秒')}</DropdownMenuItem>}
    {menuSegment?.editable&&menuSegment.easing!=='step-end'&&menuSegment.easing!=='step-start'&&<>
     <DropdownMenuItem data-telemetry-id="timeline.retime.menu.reverse" disabled={disabled} onSelect={()=>perform({operation:'reverse',keyframeId:menuKey})}>{text(menuSegment.percent<0?'改为正放':'倒放此段')}</DropdownMenuItem>
     <DropdownMenuItem data-telemetry-id="timeline.retime.menu.replay" disabled={disabled} onSelect={()=>perform({operation:'replay',keyframeId:menuKey})}>{text('回放并重播')}</DropdownMenuItem>
    </>}
    {menuSegment&&<DropdownMenuItem data-telemetry-id="timeline.retime.menu.speed" disabled={disabled||menuSegment.editable===false} onSelect={event=>{event.preventDefault();setPrecision(true);}}>{text('精确输入速度')}</DropdownMenuItem>}
   </>}
   {menu.end!==undefined&&<TimelineMenuTime time={menu.end} fps={document.settings.fps}/>}
   {menu.kind==='segment'&&menuSegment?.editable&&<div className="studio-retime-presets">{[50,100,200].map(speed=><DropdownMenuItem key={speed} data-telemetry-id="timeline.retime.menu.preset" disabled={disabled} onSelect={()=>perform(speedAction(speed*Math.sign(menuSegment.percent)))}>{speed}%</DropdownMenuItem>)}</div>}
   {precision&&menuSegment&&<div ref={precisionInput} className="studio-retime-menu-input" onKeyDown={event=>event.stopPropagation()} onPointerDown={event=>event.stopPropagation()}><NumericEditor label={text('精确输入速度')} value={Math.abs(menuSegment.percent)} unit="%" step={1} contextKey={`${contextKey??''}:${document.rootInstanceId}:${instanceId}:${document.revision}:${menuKey??'identity'}`} disabled={disabled||menuSegment.editable===false} onCommit={percent=>run(operations(speedAction(Math.abs(percent)*Math.sign(menuSegment.percent))))}/></div>}
   {menu.end===undefined&&<>
   <DropdownMenuSeparator/>
   {easingChoices.map(([easing,label])=><DropdownMenuItem key={easing} data-telemetry-id={`timeline.retime.easing.${easing}`} disabled={disabled||!menuSegment} onSelect={event=>{event.preventDefault();perform({operation:'easing',keyframeId:menuKey,easing});}}>{text(label)}</DropdownMenuItem>)}
   {props.openCurve&&<DropdownMenuItem data-telemetry-id="timeline.retime.menu.curve" disabled={locked||pending} onSelect={()=>openCurve(menu.keyId,menu.time)}>{text('在运动曲线中编辑')}</DropdownMenuItem>}
   {menuPoint?.keyId&&<><DropdownMenuSeparator/><DropdownMenuItem data-telemetry-id="timeline.retime.menu.remove" disabled={disabled||!menuPoint.removable} onSelect={event=>{event.preventDefault();perform({operation:'remove',keyframeId:menuPoint.keyId!});}}>{text('删除速度点')}</DropdownMenuItem></>}
   </>}
   {error&&<DropdownMenuLabel role="alert">{text(error)}</DropdownMenuLabel>}
  </PointerMenu>}
 </div>;
}
