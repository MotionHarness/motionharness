import {TimelinePlayhead,TimelineTrack} from '@motionharness/ui/timeline';
import {useEffect,useLayoutEffect,useMemo,useRef,useState,useContext,type CSSProperties,type ReactNode,type PointerEvent as ReactPointerEvent} from 'react';
import type {AuthorComputed} from '../../studio/work-runtime.js';
import {compositionInstanceNames,compositionInstanceOwners,type CompositionDocument,type InstanceTimeRange} from '@motionharness/core/composition';
import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import type {CompositionOperation} from '@motionharness/core/composition-commands';
import {audioWaveformCache} from '../../studio/audio-waveform-cache.js';
import {audioReparentReason,audioReparentOperation} from '../../studio/audio-ownership.js';
import {audioMuteState} from '../../studio/audio-state.js';
import {animationDocument} from '../../studio/animation-document.js';
import {PlayheadPosition} from './TimelineRow.js';
import {type TimelineGeometry,type useTimelineRanges} from './TimelineRanges.js';
import {AudioClip} from './AudioClip.js';
import {useStudioI18n} from '../../lib/i18n.js';
import {TimelineGrid} from './TimelineAxis.js';
import {WaveformActualAmplitude} from './WaveformCanvas.js';
import {audioRowHeight,audioSectionHeight,audioGroupHeight,visibleAudioLanes,keepAudioLanes,type AudioLaneHint} from '../../studio/audio-timeline-layout.js';

const amplitudePreference='mh.studio.audio.actualAmplitude';

function AudioPlayhead(){const left=useContext(PlayheadPosition);return <TimelinePlayhead className="studio-playhead-line" x={left}/>;}
export function ProAudioTimeline({document,schema,resources,composition,geometry,grid,ranges,handlers,dragging,locked,time,selected,select,renderAudio,renderDetails,soloIds,toggleSolo,toggleMuted,reorder,commit,revealId,hiddenInstances,included}:{
 document:CompositionDocument;schema:CompositionSchema;resources:CompositionResources;composition:AuthorComputed|undefined;geometry:TimelineGeometry;grid:number;
 ranges:ReadonlyMap<string,InstanceTimeRange>;handlers:ReturnType<typeof useTimelineRanges>['handlers'];dragging:boolean;locked:boolean;time:number;
 selected:readonly string[];select?(id:string):void;renderAudio?(id:string,view:TimelineGeometry):ReactNode;renderDetails(id:string):ReactNode;
 soloIds?:ReadonlySet<string>;toggleSolo?(id:string):void;toggleMuted?(id:string):void;reorder?(id:string,target:string,revision:number):Promise<void>;
 commit?(operations:CompositionOperation[],revision:number):Promise<unknown>;revealId?:string;hiddenInstances?:readonly string[];included?:ReadonlySet<string>;
}){
 const {text}=useStudioI18n(),[folded,setFolded]=useState(new Set<string>()),[details,setDetails]=useState<string>(),[version,setVersion]=useState(0),[error,setError]=useState(''),[pending,setPending]=useState(false);
 const [actualAmplitude,setActualAmplitude]=useState(()=>{try{return localStorage.getItem(amplitudePreference)==='true';}catch{return false;}});
 const [drop,setDrop]=useState<{source:string;owner?:string;target?:string;reason?:string}>();
 const area=useRef<HTMLDivElement>(null),[window,setWindow]=useState({top:0,bottom:0,detailHeight:0});
 const stable=animationDocument(document,schema);
 const owners=useMemo(()=>compositionInstanceOwners(stable,schema),[stable,schema]),names=useMemo(()=>compositionInstanceNames(stable,schema),[stable,schema]);
 const ids=useMemo(()=>Object.keys(stable.instances).filter(id=>schema.components[stable.instances[id].componentId].audio&&!hiddenInstances?.includes(id)&&(!included||included.has(id))),[stable,schema,hiddenInstances,included]);
 const entries=useMemo(()=>ids.map(instanceId=>({id:instanceId,entry:audioWaveformCache(resources).ranges({document:stable,schema,instanceId,composition})})),[stable,schema,resources,composition,ids]);
 useEffect(()=>{
  let frame=0;const update=()=>{if(!frame)frame=requestAnimationFrame(()=>{frame=0;setVersion(value=>value+1);});};
  const off=entries.map(({entry})=>entry.subscribe(update));update();return()=>{off.forEach(dispose=>dispose());cancelAnimationFrame(frame);};
 },[entries]);
 // Rows are a session view: keep them across edits so deleting or moving one
 // clip does not repack every later clip into a different row.
 const rows=useRef(new Map<string,AudioLaneHint&{id:string}>());
 const model=useMemo(()=>{
  const groups=new Map<string,{id:string;label:string;ids:string[];clips:{id:string;occurrence:number;start:number;end:number;lane:number;index:number;label:string}[];lanes:number;loading:number}>();
  for(const {id,entry} of entries){const owner=owners.get(id)??stable.rootInstanceId;
   let group=groups.get(owner);if(!group){group={id:owner,label:owner===stable.rootInstanceId?'工程音频':names.get(owner)??owner,ids:[],clips:[],lanes:0,loading:0};groups.set(owner,group);}
   group.ids.push(id);const snapshot=entry.read(),intervals=snapshot.intervals;
   if(!intervals){if(snapshot.status==='pending')group.loading++;continue;}
   intervals.forEach((range,occurrence)=>group!.clips.push({id,occurrence,...range,lane:0,index:group!.clips.length,label:names.get(id)??id}));
  }
  for(const group of groups.values()){
   const order=stable.layerOrder??[];group.clips.sort((a,b)=>order.indexOf(a.id)-order.indexOf(b.id));
   const packed=keepAudioLanes(group.clips.map((clip,index)=>({...clip,index})),group.clips.map(clip=>rows.current.get(`${clip.id}:${clip.occurrence}`)));
   group.clips=packed.clips.map(clip=>({...group.clips[clip.index],lane:clip.lane}));group.lanes=packed.lanes;
  }
  return [...groups.values()];
 },[entries,version,owners,names,stable]);
 const frozen=useRef<Map<string,number>|undefined>(undefined),settled=useRef(new Map<string,number>());
 if((dragging||drop)&&!frozen.current)frozen.current=settled.current;
 if(!dragging&&!drop){
  frozen.current=undefined;settled.current=new Map(model.flatMap(group=>group.clips.map(clip=>[`${clip.id}:${clip.occurrence}`,clip.lane] as const)));
  // Record rows only from complete groups: a partial first load would otherwise
  // fix rows in waveform arrival order. A reloading group keeps its earlier rows.
  const previous=rows.current;rows.current=new Map();
  for(const group of model){
   if(group.loading){const ids=new Set(group.ids);for(const [key,row] of previous)if(ids.has(row.id))rows.current.set(key,row);}
   else for(const clip of group.clips)rows.current.set(`${clip.id}:${clip.occurrence}`,{id:clip.id,lane:clip.lane,start:clip.start,end:clip.end});
  }
 }
 const groups=model.map(group=>{const clips=group.clips.filter(clip=>!frozen.current||frozen.current.has(`${clip.id}:${clip.occurrence}`)).map(clip=>({...clip,lane:frozen.current?.get(`${clip.id}:${clip.occurrence}`)??clip.lane}));return {...group,clips,lanes:Math.max(frozen.current?0:group.lanes,...clips.map(clip=>clip.lane+1))};});
 // Only mount clips near the enclosing timeline's vertical viewport.
 useLayoutEffect(()=>{
  const node=area.current;if(!node)return;let scroller:HTMLElement=node;
  for(let parent=node.parentElement;parent;parent=parent.parentElement)if(/auto|scroll/.test(getComputedStyle(parent).overflowY)){scroller=parent;break;}
  let frame=0;const measure=()=>{frame=0;const box=node.getBoundingClientRect(),view=scroller.getBoundingClientRect(),scale=box.height/(node.offsetHeight||box.height)||1;setWindow({top:Math.max(0,(view.top-box.top)/scale-100),bottom:(view.bottom-box.top)/scale+100,detailHeight:node.querySelector<HTMLElement>('.studio-pro-audio-details')?.offsetHeight??0});};
  const schedule=()=>{if(!frame)frame=requestAnimationFrame(measure);};
  const observer=new ResizeObserver(schedule);observer.observe(node);observer.observe(scroller);scroller.addEventListener('scroll',schedule,{passive:true});measure();return()=>{observer.disconnect();scroller.removeEventListener('scroll',schedule);cancelAnimationFrame(frame);};
 },[]);
 useEffect(()=>{if(!revealId||!ids.includes(revealId))return;const owner=owners.get(revealId);if(owner)setFolded(previous=>{const next=new Set(previous);next.delete(owner);return next;});setDetails(revealId);requestAnimationFrame(()=>area.current?.querySelector(`[data-audio-clip-id="${CSS.escape(revealId)}"]`)?.scrollIntoView({block:'nearest'}));},[revealId]);
 const dragCleanup=useRef<(()=>void)|undefined>(undefined);useEffect(()=>()=>dragCleanup.current?.(),[]);
 useEffect(()=>{dragCleanup.current?.();},[document.revision,locked]);
 const beginName=(event:ReactPointerEvent,id:string)=>{
  if(event.button!==0||locked||pending)return;event.preventDefault();event.stopPropagation();select?.(id);
  dragCleanup.current?.();const revision=document.revision;let target:typeof drop;let moved=false;const origin={x:event.clientX,y:event.clientY};
  const move=(next:PointerEvent)=>{
   if(next.pointerId!==event.pointerId)return;moved ||= Math.hypot(next.clientX-origin.x,next.clientY-origin.y)>4;if(!moved)return;
   const hit=globalThis.document.elementFromPoint(next.clientX,next.clientY);
   const header=area.current?.contains(hit)?hit?.closest<HTMLElement>('[data-audio-owner]'):undefined,name=area.current?.contains(hit)?hit?.closest<HTMLElement>('[data-audio-name]'):undefined;
   if(header&&header.dataset.audioOwner!==owners.get(id)){const owner=header.dataset.audioOwner!;target={source:id,owner,reason:audioReparentReason(document,schema,id,owner)};}
   else if(name&&name.dataset.audioName!==id&&owners.get(name.dataset.audioName!)===owners.get(id))target={source:id,target:name.dataset.audioName};
   else target={source:id};
   setDrop(target);
  };
  const cleanup=()=>{windowEvent.removeEventListener('pointermove',move);windowEvent.removeEventListener('pointerup',up);windowEvent.removeEventListener('pointercancel',cancel);windowEvent.removeEventListener('keydown',key);windowEvent.removeEventListener('blur',cancel);dragCleanup.current=undefined;};
  const cancel=()=>{cleanup();setDrop(undefined);};
  const up=(next:PointerEvent)=>{if(next.pointerId!==event.pointerId)return;move(next);cleanup();setDrop(undefined);if(target?.reason){setError(target.reason);return;}if(!target?.owner&&!target?.target)return;setPending(true);setError('');const work=target.owner?commit?.([audioReparentOperation(id,target.owner)],revision):reorder?.(id,target.target!,revision);void Promise.resolve(work).catch(error=>setError(String(error))).finally(()=>setPending(false));};
  const key=(next:KeyboardEvent)=>{if(next.key==='Escape')cancel();};
  const windowEvent=globalThis.window;dragCleanup.current=cancel;windowEvent.addEventListener('pointermove',move);windowEvent.addEventListener('pointerup',up);windowEvent.addEventListener('pointercancel',cancel);windowEvent.addEventListener('keydown',key);windowEvent.addEventListener('blur',cancel);
 };
 let top=audioSectionHeight;
 return <WaveformActualAmplitude.Provider value={actualAmplitude}><div className="studio-pro-audio" ref={area} data-pro-audio="" style={{'--audio-section-height':`${audioSectionHeight}px`,'--audio-group-height':`${audioGroupHeight}px`} as CSSProperties}>
  <div className="studio-pro-audio-title"><b>{text('音频')}</b><span>{text('按实际所属组收纳')} · {ids.length}</span>
   <label className="studio-audio-amplitude-option" title={text('按原始电平显示波形；关闭时放大轻声音，便于查看。不改变音量。')}><input data-telemetry-id="timeline.audio.actual-amplitude" type="checkbox" checked={actualAmplitude} onChange={event=>{const value=event.target.checked;setActualAmplitude(value);try{localStorage.setItem(amplitudePreference,String(value));}catch{/* The session setting still applies. */}}}/>{text('实际振幅')}</label>
  </div>
  {drop&&<p role="status" className="studio-pro-audio-drag-status">{text(drop.reason??(drop.owner?'松开以更改所属组，保留工程时间位置':drop.target?'松开以调整同组顺序':'拖到同组声音名称以排序，拖到其他组标题以移组'))}</p>}
  {error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
  {groups.map(group=>{const closed=folded.has(group.id),unavailable=group.ids.filter(id=>!group.clips.some(clip=>clip.id===id)),laneCount=Math.max(1,group.lanes+Number(unavailable.length>0)),height=audioGroupHeight+(closed?0:laneCount*audioRowHeight),offset=top;top+=height+(!closed&&details&&group.ids.includes(details)?window.detailHeight:0);
   const visible=closed?[]:visibleAudioLanes(laneCount,offset+audioGroupHeight,window.top,window.bottom,audioRowHeight);
   return <section key={group.id} data-audio-group={group.id}>
    <div className="studio-pro-audio-group-title" data-audio-owner={group.id} data-drop-target={drop?.owner===group.id||undefined} data-blocked={drop?.owner===group.id&&Boolean(drop.reason)||undefined}>
     <button data-telemetry-id="timeline.audio.toggle-group" aria-expanded={!closed} onClick={()=>setFolded(previous=>{const next=new Set(previous);if(closed)next.delete(group.id);else next.add(group.id);return next;})}><span>{closed?'▸':'▾'}</span><strong>{text(group.label)}</strong><small>{group.ids.length}</small></button>
     <span>{group.loading?text('正在读取音频范围…'):text('拖片段调时间 · 拖名称排序 / 移组')}</span>
    </div>
    {!closed&&<div className="studio-pro-audio-lanes" style={{height:laneCount*audioRowHeight}}>
     {visible.filter(lane=>lane<Math.max(1,group.lanes)).map(lane=><div key={lane} className="studio-timeline-row studio-pro-audio-row" data-audio-lane={lane} style={{position:'absolute',top:lane*audioRowHeight,left:0,right:0,height:audioRowHeight}}>
      <div className="studio-timeline-heading"><small>{lane===0?text('声音片段'):''}</small></div>
      <TimelineTrack className="studio-timeline-lane">
       <TimelineGrid spacing={grid} scroll={geometry.scroll}/>
       {group.clips.filter(clip=>clip.lane===lane&&clip.end*geometry.pixelsPerSecond>geometry.scroll&&clip.start*geometry.pixelsPerSecond<geometry.scroll+geometry.width).map(clip=>{
        const range=ranges.get(clip.id);if(!range)return null;const mute=audioMuteState(document,schema,clip.id,time),chosen=selected.includes(clip.id),disabled=locked||pending||!range.editable;
        const occurrence={...range,intervals:undefined,start:clip.start,end:clip.end,visibleStart:clip.start,visibleEnd:clip.end};
        return <div key={`${clip.id}:${clip.occurrence}`} data-timeline-instance={clip.id} data-audio-clip-id={clip.id} data-audio-occurrence={clip.occurrence}>
         <AudioClip view={geometry} startTime={clip.start} endTime={clip.end} data-selected={chosen||undefined} data-locked={disabled||undefined} data-dragging={dragging&&chosen||undefined} title={`${clip.label} · ${clip.start.toFixed(2)}–${clip.end.toFixed(2)} s`} contentClassName="studio-pro-audio-clip-content"
          move={{'aria-label':text(disabled?'选择图层：{0}':'整体移动{0}',[clip.label]),'aria-pressed':chosen,disabled:locked||pending,...handlers(clip.id,'move',occurrence)}}
          start={{'aria-label':text('调整{0}开始时间',[clip.label]),disabled,...handlers(clip.id,'start',occurrence)}}
          end={{'aria-label':text('调整{0}结束时间',[clip.label]),disabled,...handlers(clip.id,'end',occurrence)}}>
          <div className="studio-pro-audio-wave" style={{width:geometry.width}}>{renderAudio?.(clip.id,geometry)}</div>
          <div className="studio-pro-audio-clip-tools">
           <button data-telemetry-id="timeline.audio.select" className="studio-pro-audio-name" data-audio-name={clip.id} data-sort-target={drop?.target===clip.id||undefined} disabled={locked||pending} title={text('拖动名称可排序；拖到其他组标题可更改所属组')} onPointerDown={event=>beginName(event,clip.id)} onClick={()=>select?.(clip.id)}>{clip.label}</button>
           <button data-telemetry-id="timeline.audio.mute" aria-label={text('静音{0}',[clip.label])} aria-pressed={mute?.muted??false} title={!mute?text('这段声音未开放静音控制'):mute.readOnly?text('静音由创作代码控制'):undefined} disabled={locked||!toggleMuted||!mute||mute.readOnly} onClick={()=>toggleMuted?.(clip.id)}>M</button>
           <button data-telemetry-id="timeline.audio.solo" aria-label={text('独奏{0}',[clip.label])} aria-pressed={soloIds?.has(clip.id)??false} disabled={locked||!toggleSolo} onClick={()=>toggleSolo?.(clip.id)}>S</button>
           <button data-telemetry-id="timeline.audio.details" aria-label={text('查看{0}的属性和关键帧',[clip.label])} aria-expanded={details===clip.id} onClick={()=>{select?.(clip.id);setDetails(details===clip.id?undefined:clip.id);}}>◇</button>
          </div>
         </AudioClip>
        </div>;
       })}
       <AudioPlayhead/>
      </TimelineTrack>
     </div>)}
     {visible.includes(group.lanes)&&unavailable.length>0&&<div className="studio-pro-audio-unavailable" style={{top:group.lanes*audioRowHeight}}>
      {unavailable.map(id=><button data-telemetry-id="timeline.audio.unavailable-details" key={id} type="button" title={text('查看声音属性和关键帧')} onClick={()=>{select?.(id);setDetails(id);}}>{names.get(id)??id}<small>{text(group.loading?'读取播放范围…':'当前没有可播放范围，或素材信息暂不可用')}</small></button>)}
     </div>}
    </div>}
    {!closed&&details&&group.ids.includes(details)&&<div className="studio-pro-audio-details">{renderDetails(details)}</div>}
   </section>;
  })}
  {!ids.length&&<p className="studio-field-description">{text('工程中还没有音频。')}</p>}
 </div></WaveformActualAmplitude.Provider>;
}
