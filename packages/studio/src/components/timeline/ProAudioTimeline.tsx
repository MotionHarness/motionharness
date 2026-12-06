import {TimelineTrack} from '@motionharness/ui/timeline';
import {Button} from '@motionharness/ui/button';
import {Fragment,useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore,type CSSProperties,type ReactNode,type PointerEvent as ReactPointerEvent} from 'react';
import {readAudioLayout,type AudioLayout} from '@motionharness/project-format';
import type {AuthorComputed} from '../../studio/work-runtime.js';
import {compositionInstanceNames,compositionInstanceOwners,type CompositionDocument,type InstanceTimeRange} from '@motionharness/core/composition';
import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import type {CompositionOperation} from '@motionharness/core/composition-commands';
import {audioWaveformCache} from '../../studio/audio-waveform-cache.js';
import {audioReparentReason,audioReparentOperation} from '../../studio/audio-ownership.js';
import {audioMuteState} from '../../studio/audio-state.js';
import {animationDocument} from '../../studio/animation-document.js';
import {type TimelineGeometry,type useTimelineRanges} from './TimelineRanges.js';
import {AudioClip} from './AudioClip.js';
import {useStudioI18n} from '../../lib/i18n.js';
import {useStudioFeatures} from '../../studio/studio-features.js';
import {Annot} from '../common/Annot.js';
import {TimelineGrid} from './TimelineAxis.js';
import {WaveformActualAmplitude} from './WaveformCanvas.js';
import {audioRowHeight,audioSectionHeight,audioSummaryHeight,visibleAudioLanes,arrangeAudioClips} from '../../studio/audio-timeline-layout.js';
import {timingLockReason} from '../../studio/timing-lock.js';
import {createProAudioLayout,proAudioKey,proAudioSource,type ProAudioClip,type ProAudioLayoutStore} from '../../studio/pro-audio-layout.js';

const amplitudePreference='mh.studio.audio.actualAmplitude';
/** The layer rows' disclosure triangle; CSS turns it when its button is expanded. */
function ExpandIcon(){return <svg viewBox="0 0 12 12" aria-hidden="true"><path transform="translate(1.035 11.66) scale(1 -1)" d="M2.189 3.2V8.12Q2.189 8.242 2.275 8.323Q2.361 8.404 2.478 8.429Q2.594 8.454 2.695 8.404L7.586 5.984Q7.707 5.923 7.743 5.792Q7.778 5.66 7.743 5.528Q7.707 5.397 7.596 5.336L2.705 2.916Q2.604 2.865 2.483 2.886Q2.361 2.906 2.275 2.992Q2.189 3.078 2.189 3.2Z"/></svg>;}
function including(set:ReadonlySet<string>,id:string,on=!set.has(id)){const next=new Set(set);if(on)next.add(id);else next.delete(id);return next;}

export function ProAudioTimeline({document,schema,resources,composition,geometry,grid,ranges,handlers,dragging,locked,time,selected,select,keyframed,renderKeys,selectMany,renderAudio,renderDetails,soloIds,toggleSolo,toggleMuted,reorder,commit,revealId,hiddenInstances,included,audioLayout,savedLayout,linkVideo,linkedSounds}:{
 document:CompositionDocument;schema:CompositionSchema;resources:CompositionResources;composition:AuthorComputed|undefined;geometry:TimelineGeometry;grid:number;
 ranges:ReadonlyMap<string,InstanceTimeRange>;handlers:ReturnType<typeof useTimelineRanges>['handlers'];dragging:boolean;locked:boolean;time:number;
 selected:readonly string[];select?(id:string):void;
 /** Sounds with keyframe tracks; only these can open property rows, as with layers. */
 keyframed?:ReadonlySet<string>;
 /** A sound's keyframes on its lane. `within` limits them to that sound's clips on a shared lane. */
 renderKeys?(id:string,within?:readonly {start:number;end:number}[]):ReactNode;
 /** Selects every sound of a group, from its heading. */
 selectMany?(ids:string[]):void;
 renderAudio?(id:string,view:TimelineGeometry):ReactNode;
 /** A sound's property and keyframe rows, or null when it has none. */
 renderDetails(id:string):ReactNode;
 soloIds?:ReadonlySet<string>;toggleSolo?(id:string):void;toggleMuted?(id:string):void;reorder?(id:string,target:string,revision:number):Promise<void>;
 commit?(operations:CompositionOperation[],revision:number):Promise<unknown>;revealId?:string;hiddenInstances?:readonly string[];included?:ReadonlySet<string>;
 /** Workspace-owned display rows; without one the timeline keeps rows for this mount only. */
 audioLayout?:ProAudioLayoutStore;savedLayout?:AudioLayout|null;
 /** Reports the sound bound to a video that is pointed at (or pressed), so the
  * timeline can show which video a drag will edit. */
 linkVideo?(audio:string|undefined,pressed?:boolean):void;
 /** Sounds whose video bar is pointed at or dragged: they move with it. */
 linkedSounds?:readonly string[];
}){
 // Expanded groups give each sound its own row; `details` lists sounds whose
 // property rows are open beneath that row. Both are view state for this mount.
 const {text}=useStudioI18n(),features=useStudioFeatures(),[expanded,setExpanded]=useState(new Set<string>()),[details,setDetails]=useState(new Set<string>()),[version,setVersion]=useState(0),[error,setError]=useState(''),[pending,setPending]=useState(false);
 const [actualAmplitude,setActualAmplitude]=useState(()=>{try{return localStorage.getItem(amplitudePreference)==='true';}catch{return false;}});
 const [drop,setDrop]=useState<{source:string;owner?:string;target?:string;reason?:string}>();
 // A vertical clip drag; `released` keeps its preview while a time edit from
 // the same gesture saves, so the clip does not flash back to its old row.
 const [rowDrag,setRowDrag]=useState<{clip:string;wanted:number;released?:boolean}>();
 const area=useRef<HTMLDivElement>(null),[window,setWindow]=useState<{top:number;bottom:number;details:Record<string,number>}>({top:0,bottom:0,details:{}});
 const local=useMemo(()=>audioLayout?undefined:createProAudioLayout(),[audioLayout]),store=audioLayout??local!;
 const stable=animationDocument(document,schema);
 const owners=useMemo(()=>compositionInstanceOwners(stable,schema),[stable,schema]),names=useMemo(()=>compositionInstanceNames(stable,schema),[stable,schema]);
 // Every sound keeps a remembered row, including those a search or hidden
 // layer leaves out of view; the view filters only what it shows.
 const sounds=useMemo(()=>Object.keys(stable.instances).filter(id=>schema.components[stable.instances[id].componentId].audio),[stable,schema]);
 const ids=useMemo(()=>sounds.filter(id=>!hiddenInstances?.includes(id)&&(!included||included.has(id))),[sounds,hiddenInstances,included]);
 const entries=useMemo(()=>sounds.map(instanceId=>({id:instanceId,entry:audioWaveformCache(resources).ranges({document:stable,schema,instanceId,composition})})),[stable,schema,resources,composition,sounds]);
 useEffect(()=>{
  let frame=0;const update=()=>{if(!frame)frame=requestAnimationFrame(()=>{frame=0;setVersion(value=>value+1);});};
  const off=entries.map(({entry})=>entry.subscribe(update));update();return()=>{off.forEach(dispose=>dispose());cancelAnimationFrame(frame);};
 },[entries]);
 const model=useMemo(()=>{
  const order=stable.layerOrder??[],rank=(id:string)=>order.indexOf(id);
  const groups=new Map<string,{id:string;label:string;ids:string[];loading:number}>(),clips:ProAudioClip[]=[],keys:{key:string}[]=[],errors=new Map<string,string>();
  for(const {id,entry} of [...entries].sort((a,b)=>rank(a.id)-rank(b.id))){const owner=owners.get(id)??stable.rootInstanceId,key=proAudioKey(owner,id),source=proAudioSource(stable,schema,id);
   let group=groups.get(owner);if(!group){group={id:owner,label:owner===stable.rootInstanceId?'工程音频':names.get(owner)??owner,ids:[],loading:0};groups.set(owner,group);}
   group.ids.push(id);keys.push({key});const snapshot=entry.read(),intervals=snapshot.intervals;
   if(!intervals){if(snapshot.status==='pending')group.loading++;else if(snapshot.error)errors.set(id,snapshot.error);continue;}
   intervals.forEach((range,occurrence)=>clips.push({id,occurrence,...range,index:clips.length,key,source,group:owner,label:names.get(id)??id}));
  }
  return {groups:[...groups.values()],clips,keys,errors,complete:[...groups.values()].every(group=>!group.loading)};
 },[entries,version,owners,names,stable,schema]);
 const snapshot=useSyncExternalStore(store.subscribe,store.read,store.read);
 // Gestures preview against the arrangement they started from; the store
 // learns the result once the gesture and any time edit it saves have settled.
 const gesturing=dragging||Boolean(drop)||Boolean(rowDrag);
 useLayoutEffect(()=>{if(!gesturing)store.sync(model.keys,model.clips,readAudioLayout(savedLayout)??undefined,model.complete);},[store,model,savedLayout,gesturing]);
 const frozen=useRef<typeof snapshot|undefined>(undefined);
 if(gesturing&&!frozen.current)frozen.current=snapshot;else if(!gesturing)frozen.current=undefined;
 const slot=(clip:{key:string;occurrence:number})=>`${clip.key}:${clip.occurrence}`;
 const arranged=useMemo(()=>{
  const base=frozen.current;if(!base)return snapshot;
  const before=new Map(base.clips.map(clip=>[slot(clip),clip]));
  return arrangeAudioClips(model.clips.filter(clip=>before.has(slot(clip))),clip=>{
   const previous=before.get(slot(clip))!,row=rowDrag?.clip===slot(clip)?rowDrag.wanted:previous.lane;
   return {row,changed:row!==previous.lane||previous.start!==clip.start||previous.end!==clip.end};
  });
 },[snapshot,model,rowDrag,gesturing]);
 const latest=useRef(arranged);latest.current=arranged;
 useLayoutEffect(()=>{if(rowDrag?.released&&!dragging)setRowDrag(undefined);},[rowDrag,dragging]);
 const shown=new Set(ids);
 const groups=model.groups.filter(group=>group.ids.some(id=>shown.has(id))).map(group=>{
  const clips=arranged.clips.filter(clip=>clip.group===group.id&&shown.has(clip.id));
  return {...group,ids:group.ids.filter(id=>shown.has(id)),clips,lanes:Math.max(arranged.groups.get(group.id)??0,frozen.current?.groups.get(group.id)??0,...clips.map(clip=>clip.lane+1))};
 });
 // Only mount clips near the enclosing timeline's vertical viewport.
 useLayoutEffect(()=>{
  const node=area.current;if(!node)return;let scroller:HTMLElement=node;
  for(let parent=node.parentElement;parent;parent=parent.parentElement)if(/auto|scroll/.test(getComputedStyle(parent).overflowY)){scroller=parent;break;}
  let frame=0;const measure=()=>{frame=0;const box=node.getBoundingClientRect(),view=scroller.getBoundingClientRect(),scale=box.height/(node.offsetHeight||box.height)||1;const details:Record<string,number>={};for(const item of node.querySelectorAll<HTMLElement>('[data-audio-details]'))details[item.dataset.audioDetails!]=item.offsetHeight;setWindow({top:Math.max(0,(view.top-box.top)/scale-100),bottom:(view.bottom-box.top)/scale+100,details});};
  const schedule=()=>{if(!frame)frame=requestAnimationFrame(measure);};
  const observer=new ResizeObserver(schedule);observer.observe(node);observer.observe(scroller);scroller.addEventListener('scroll',schedule,{passive:true});measure();return()=>{observer.disconnect();scroller.removeEventListener('scroll',schedule);cancelAnimationFrame(frame);};
 },[]);
 // Revealing a sound opens its group, so the sound has its own row to land on.
 useEffect(()=>{if(!revealId||!ids.includes(revealId))return;const owner=owners.get(revealId)??stable.rootInstanceId;setExpanded(previous=>including(previous,owner,true));requestAnimationFrame(()=>area.current?.querySelector(`[data-audio-sound="${CSS.escape(revealId)}"]`)?.scrollIntoView({block:'nearest'}));},[revealId]);
 const dragCleanup=useRef<(()=>void)|undefined>(undefined);useEffect(()=>()=>dragCleanup.current?.(),[]);
 useEffect(()=>{dragCleanup.current?.();},[document.revision,locked]);
 /** Dragging a clip up or down picks its display row. Time stays with the shared
  * range gesture; this only follows the pointer's vertical travel. */
 const beginRow=(event:ReactPointerEvent<HTMLButtonElement>,clip:{key:string;occurrence:number;lane:number},rows:number)=>{
  if(event.button!==0||locked||pending||dragging)return;
  dragCleanup.current?.();
  const id=slot(clip),origin=event.clientY,node=area.current,scale=node&&node.offsetHeight?node.getBoundingClientRect().height/node.offsetHeight||1:1;
  let active=false;
  const move=(next:PointerEvent)=>{
   if(next.pointerId!==event.pointerId)return;const travel=next.clientY-origin;active ||= Math.abs(travel)>=3;if(!active)return;
   const wanted=Math.max(0,Math.min(rows-1,clip.lane+Math.round(travel/(audioRowHeight*scale))));
   setRowDrag(previous=>previous?.clip===id&&previous.wanted===wanted?previous:{clip:id,wanted});
  };
  const cleanup=()=>{windowEvent.removeEventListener('pointermove',move);windowEvent.removeEventListener('pointerup',up);windowEvent.removeEventListener('pointercancel',cancel);windowEvent.removeEventListener('keydown',key);windowEvent.removeEventListener('blur',cancel);dragCleanup.current=undefined;};
  const cancel=()=>{cleanup();setRowDrag(undefined);};
  const up=(next:PointerEvent)=>{
   if(next.pointerId!==event.pointerId)return;move(next);cleanup();if(!active)return;
   // Record where the preview placed the clip, then apply it once any time
   // edit from this gesture has saved.
   const lane=latest.current.clips.find(item=>slot(item)===id)?.lane;
   if(lane!==undefined&&lane!==clip.lane)store.setRows(new Map([[clip.key,lane]]),false);
   setRowDrag(previous=>previous?.clip===id?{...previous,wanted:lane??previous.wanted,released:true}:previous);
  };
  const key=(next:KeyboardEvent)=>{if(next.key==='Escape')cancel();};
  const windowEvent=globalThis.window;dragCleanup.current=cancel;windowEvent.addEventListener('pointermove',move);windowEvent.addEventListener('pointerup',up);windowEvent.addEventListener('pointercancel',cancel);windowEvent.addEventListener('keydown',key);windowEvent.addEventListener('blur',cancel);
 };
 const moveHandlers=(clip:{id:string;key:string;occurrence:number;lane:number},rows:number,target:string,range:InstanceTimeRange|undefined)=>{
  const base=handlers(target,'move',range,clip.id);
  return {...base,onPointerDown(event:ReactPointerEvent<HTMLButtonElement>){base.onPointerDown(event);beginRow(event,clip,rows);}};
 };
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
 const openDetails=(id:string)=>{setExpanded(previous=>including(previous,owners.get(id)??stable.rootInstanceId,true));setDetails(previous=>including(previous,id));};
 const muteState=(id:string)=>audioMuteState(document,schema,id,time);
 /** Group mute edits each sound's saved mute. Sounds whose mute the code or
  * keyframes decide are left alone and named in the button's tooltip. */
 const groupMute=(ids:readonly string[])=>{
  const editable=ids.flatMap(id=>{const state=muteState(id);return state&&!state.readOnly&&!document.instances[id]?.tracks[state.parameter]?[{id,parameter:state.parameter,muted:state.muted}]:[];});
  const on=editable.filter(item=>item.muted).length;
  return {editable,pressed:(editable.length>0&&on===editable.length?true:on?'mixed':false) as boolean|'mixed'};
 };
 const setGroupMuted=(ids:readonly string[])=>{
  const {editable,pressed}=groupMute(ids),value=pressed!==true;
  const operations=editable.filter(item=>item.muted!==value).map(item=>({type:'edit',instanceId:item.id,parameter:item.parameter,value,time}) as CompositionOperation);
  if(!operations.length||!commit)return;setPending(true);setError('');
  void Promise.resolve(commit(operations,document.revision)).catch(cause=>setError(String(cause))).finally(()=>setPending(false));
 };
 const groupSolo=(ids:readonly string[])=>{const on=ids.filter(id=>soloIds?.has(id)).length;return (ids.length>0&&on===ids.length?true:on?'mixed':false) as boolean|'mixed';};
 const setGroupSolo=(ids:readonly string[])=>{const all=groupSolo(ids)===true;for(const id of ids)if(all||!soloIds?.has(id))toggleSolo?.(id);};
 const soundControls=(id:string,label:string)=>{const mute=muteState(id);return <span className="studio-timeline-audio-controls">
  <Button data-telemetry-id="timeline.audio.row-mute" size="icon-sm" variant="ghost" aria-label={text('作品静音：{0}',[label])} aria-pressed={mute?.muted??false} title={!mute?text('这段声音未开放静音控制'):mute.readOnly?text('静音由创作代码控制'):undefined} disabled={locked||pending||!toggleMuted||!mute||mute.readOnly} onClick={()=>toggleMuted?.(id)}>M</Button>
  <Button data-telemetry-id="timeline.audio.row-solo" size="icon-sm" variant="ghost" aria-label={text('临时独奏：{0}',[label])} aria-pressed={soloIds?.has(id)??false} disabled={locked||!toggleSolo} onClick={()=>toggleSolo?.(id)}>S</Button>
 </span>;};
 const groupControls=(ids:readonly string[],label:string)=>{const mute=groupMute(ids),skipped=ids.length-mute.editable.length;return <span className="studio-timeline-audio-controls">
  <Button data-telemetry-id="timeline.audio.group-mute" size="icon-sm" variant="ghost" aria-label={text('作品静音整组：{0}',[label])} aria-pressed={mute.pressed} disabled={locked||pending||!commit||!mute.editable.length} onClick={()=>setGroupMuted(ids)}
   title={!mute.editable.length?text('这组声音的静音都由创作代码或关键帧控制'):skipped?text('静音或恢复整组声音，影响导出，可撤销；{0} 段声音的静音由创作代码或关键帧控制，不随整组切换',[skipped]):text('静音或恢复整组声音，影响导出，可撤销')}>M</Button>
  <Button data-telemetry-id="timeline.audio.group-solo" size="icon-sm" variant="ghost" aria-label={text('临时独奏整组：{0}',[label])} aria-pressed={groupSolo(ids)} title={text('只在预览中独奏整组，不影响导出')} disabled={locked||!toggleSolo} onClick={()=>setGroupSolo(ids)}>S</Button>
 </span>;};
 const horizontal=(clip:{start:number;end:number})=>clip.end*geometry.pixelsPerSecond>geometry.scroll&&clip.start*geometry.pixelsPerSecond<geometry.scroll+geometry.width;
 const unavailableNote=(id:string,loading:boolean)=>model.errors.has(id)?text('读取失败：{0}',[model.errors.get(id)!]):text(loading?'读取播放范围…':'当前没有可播放范围，或素材信息暂不可用');
  /** One clip with its waveform and tools. `rows` bounds a vertical drag to change display row. */
 const renderClip=(clip:typeof arranged.clips[number],rows:number)=>{
  const range=ranges.get(clip.id);if(!range)return null;const mute=audioMuteState(document,schema,clip.id,time),chosen=selected.includes(clip.id);
  // A sound bound to a video plays on that video's clock: dragging it
  // edits the video, by the pointer's travel from the video's own edges.
  const video=stable.instances[clip.id]?.linkedVideo?owners.get(clip.id):undefined,videoRange=video?ranges.get(video):undefined,videoName=video?names.get(video)??video:'';
  const target=video??clip.id,editable=video?Boolean(videoRange?.editable):range.editable,disabled=locked||pending||!editable;
  const occurrence=video?undefined:{...range,intervals:undefined,start:clip.start,end:clip.end,visibleStart:clip.start,visibleEnd:clip.end};
  const lock=editable?undefined:timingLockReason(stable,schema,clip.id);
  const binding=lock?text(lock.message,lock.values):video?text('与视频「{0}」绑定：拖动会同步调整这段视频的时间。只想调整声音？右键选择“分离视频原声”。',[videoName]):'';
  const link=video&&editable&&!locked&&linkVideo?{onPointerEnter:()=>linkVideo(clip.id),onPointerLeave:()=>linkVideo(undefined),onPointerDownCapture:(event:ReactPointerEvent)=>{if(event.button===0)linkVideo(clip.id,true);}}:undefined;
  return <div key={`${clip.id}:${clip.occurrence}`} data-timeline-instance={clip.id} data-audio-clip-id={clip.id} data-audio-occurrence={clip.occurrence} data-linked-video={video} {...link}>
   <AudioClip view={geometry} startTime={clip.start} endTime={clip.end} data-selected={chosen||undefined} data-linked={linkedSounds?.includes(clip.id)||undefined} data-locked={disabled||undefined} data-dragging={dragging&&chosen||undefined} title={`${clip.label} · ${clip.start.toFixed(2)}–${clip.end.toFixed(2)} s${binding?`\n${binding}`:''}`} contentClassName="studio-pro-audio-clip-content"
    move={{'aria-label':text(disabled?'选择图层：{0}':video?'整体移动视频{0}，声音跟随':'整体移动{0}',[video&&!disabled?videoName:clip.label]),'aria-pressed':chosen,disabled:locked||pending,...moveHandlers(clip,rows,target,occurrence)}}
    start={{'aria-label':video?text('调整视频{0}开始时间',[videoName]):text('调整{0}开始时间',[clip.label]),disabled,...handlers(target,'start',occurrence,clip.id)}}
    end={{'aria-label':video?text('调整视频{0}结束时间',[videoName]):text('调整{0}结束时间',[clip.label]),disabled,...handlers(target,'end',occurrence,clip.id)}}>
    <div className="studio-pro-audio-wave" style={{width:geometry.width}}>{renderAudio?.(clip.id,geometry)}</div>
    <div className="studio-pro-audio-clip-tools">
     <button data-telemetry-id="timeline.audio.select" className="studio-pro-audio-name" data-audio-name={clip.id} data-sort-target={drop?.target===clip.id||undefined} disabled={locked||pending} title={text('拖动名称可排序；拖到左侧其他组名可更改所属组')} onPointerDown={event=>beginName(event,clip.id)} onClick={()=>select?.(clip.id)}>{clip.label}</button>
     <button data-telemetry-id="timeline.audio.mute" aria-label={text('静音{0}',[clip.label])} aria-pressed={mute?.muted??false} title={!mute?text('这段声音未开放静音控制'):mute.readOnly?text('静音由创作代码控制'):undefined} disabled={locked||!toggleMuted||!mute||mute.readOnly} onClick={()=>toggleMuted?.(clip.id)}>M</button>
     <button data-telemetry-id="timeline.audio.solo" aria-label={text('独奏{0}',[clip.label])} aria-pressed={soloIds?.has(clip.id)??false} disabled={locked||!toggleSolo} onClick={()=>toggleSolo?.(clip.id)}>S</button>
     <button data-telemetry-id="timeline.audio.details" aria-label={text('查看{0}的属性和关键帧',[clip.label])} aria-expanded={keyframed?.has(clip.id)?details.has(clip.id):undefined} onClick={()=>{select?.(clip.id);if(keyframed?.has(clip.id))openDetails(clip.id);}}>◇</button>
    </div>
   </AudioClip>
  </div>;
 };
 let top=audioSectionHeight;
 return <WaveformActualAmplitude.Provider value={actualAmplitude}><div className="studio-pro-audio" ref={area} data-pro-audio="" style={{'--audio-section-height':`${audioSectionHeight}px`} as CSSProperties}>
  <div className="studio-pro-audio-title"><b>{text('音频')}</b><span>{text('按实际所属组收纳')} · {ids.length}</span>
   <button data-telemetry-id="timeline.audio.compact" type="button" disabled={locked||gesturing||!ids.length} title={text('重新排列全部声音片段，长片段放在上方。只改变显示，不影响声音。')} onClick={()=>store.compact()}>{text('整理音频')}</button>
   <label className="studio-audio-amplitude-option" title={text('按原始电平显示波形；关闭时放大轻声音，便于查看。不改变音量。')}><input data-telemetry-id="timeline.audio.actual-amplitude" type="checkbox" checked={actualAmplitude} onChange={event=>{const value=event.target.checked;setActualAmplitude(value);try{localStorage.setItem(amplitudePreference,String(value));}catch{/* The session setting still applies. */}}}/>{text('实际振幅')}</label>
  </div>
  {drop&&<p role="status" className="studio-pro-audio-drag-status">{text(drop.reason??(drop.owner?'松开以更改所属组，保留工程时间位置':drop.target?'松开以调整同组顺序':'拖到同组声音名称以排序，拖到左侧其他组名以移组'))}</p>}
  {error&&<p role="alert" className="studio-field-error">{text(error)}</p>}
  {groups.map(group=>{
   const open=expanded.has(group.id),label=text(group.label),unavailable=group.ids.filter(id=>!group.clips.some(clip=>clip.id===id));
   const laneCount=Math.max(1,group.lanes+Number(unavailable.length>0)),height=open?audioSummaryHeight:laneCount*audioRowHeight,offset=top;top+=height+1;
   const visible=open?[]:visibleAudioLanes(laneCount,offset,window.top,window.bottom,audioRowHeight);
   const rows=open?group.ids.map(id=>{const at=top;top+=audioRowHeight+(details.has(id)?window.details[id]??0:0);return {id,near:at+audioRowHeight>window.top&&at<window.bottom};}):[];
   const groupChosen=group.ids.length>0&&group.ids.every(id=>selected.includes(id));
   // Collapsed: one block, the group's name beside packed lanes. Expanded: an
   // overview strip, then a row per sound with its own clips, controls and properties.
   return <section key={group.id} className="studio-pro-audio-group" data-audio-group={group.id} data-expanded={open||undefined}>
    <div className="studio-pro-audio-group-row" data-expanded={open||undefined} style={{height}}>
     <div className="studio-pro-audio-group-heading" data-audio-owner={group.id} data-selected={groupChosen||undefined} data-drop-target={drop?.owner===group.id||undefined} data-blocked={drop?.owner===group.id&&Boolean(drop.reason)||undefined}>
      <button className="studio-timeline-expand studio-pro-audio-toggle" data-telemetry-id="timeline.audio.toggle-group" type="button" aria-expanded={open} aria-label={text(open?'收起{0}':'展开{0}',[label])} title={text(open?'收起为一组':'展开为每段声音一行')} onClick={()=>setExpanded(previous=>including(previous,group.id))}><ExpandIcon/></button>
      <button className="studio-pro-audio-group-name" data-telemetry-id="timeline.audio.select-group" type="button" disabled={!selectMany} aria-label={text('选中整组：{0}',[label])} title={text('选中整组声音；拖片段调时间或换行，拖名称排序 / 移组')} onClick={()=>selectMany?.([...group.ids])}>
       <small>AUDIO</small><b>{label}</b><small>{group.loading?text('正在读取音频范围…'):text('{0} 段声音',[group.ids.length])}</small>
      </button>
      {groupControls(group.ids,label)}
     </div>
     <div className="studio-pro-audio-lanes">
      {open?<TimelineTrack className="studio-timeline-lane studio-pro-audio-summary" aria-hidden="true"><TimelineGrid spacing={grid} scroll={geometry.scroll}/></TimelineTrack>
      :<>{visible.filter(lane=>lane<Math.max(1,group.lanes)).map(lane=><div key={lane} className="studio-pro-audio-row" data-audio-lane={lane} style={{position:'absolute',top:lane*audioRowHeight,left:0,right:0,height:audioRowHeight}}>
       <TimelineTrack className="studio-timeline-lane">
        <TimelineGrid spacing={grid} scroll={geometry.scroll}/>
        {group.clips.filter(clip=>clip.lane===lane&&horizontal(clip)).map(clip=>renderClip(clip,group.ids.length))}
        {[...new Set(group.clips.filter(clip=>clip.lane===lane).map(clip=>clip.id))].map(id=><Fragment key={id}>{renderKeys?.(id,group.clips.filter(clip=>clip.lane===lane&&clip.id===id))}</Fragment>)}
       </TimelineTrack>
      </div>)}
      {visible.includes(group.lanes)&&unavailable.length>0&&<div className="studio-pro-audio-unavailable" style={{top:group.lanes*audioRowHeight}}>
       {unavailable.map(id=><button data-telemetry-id="timeline.audio.unavailable-details" key={id} type="button" title={text('查看声音属性和关键帧')} onClick={()=>{select?.(id);openDetails(id);}}>{names.get(id)??id}<small>{unavailableNote(id,group.loading>0)}</small></button>)}
      </div>}</>}
     </div>
    </div>
    {rows.map(({id,near})=>{const name=names.get(id)??id,clips=group.clips.filter(clip=>clip.id===id),keyed=Boolean(keyframed?.has(id)),open=keyed&&details.has(id),detail=open?renderDetails(id):null;
     return <Fragment key={id}>
      <div className="studio-pro-audio-sound-row" data-audio-sound={id} style={{height:audioRowHeight}}>
       <div className="studio-pro-audio-sound-heading" data-selected={selected.includes(id)||undefined}>
        {keyed?<button className="studio-timeline-expand studio-pro-audio-toggle" data-telemetry-id="timeline.audio.toggle-details" type="button" aria-expanded={open} aria-label={text('展开{0}的关键帧轨道',[name])} onClick={()=>setDetails(previous=>including(previous,id))}><ExpandIcon/></button>:<span className="studio-timeline-expand-spacer studio-pro-audio-toggle" aria-hidden="true"/>}
        <button className="studio-pro-audio-sound-name" data-telemetry-id="timeline.audio.row-select" type="button" data-audio-name={id} data-sort-target={drop?.target===id||undefined} disabled={locked||pending} title={text('拖动名称可排序；拖到左侧其他组名可更改所属组')} onPointerDown={event=>beginName(event,id)} onClick={()=>select?.(id)}><small>AUDIO</small><b>{name}</b></button>
        {soundControls(id,name)}
       </div>
       <TimelineTrack className="studio-timeline-lane">
        <TimelineGrid spacing={grid} scroll={geometry.scroll}/>
        {near&&clips.filter(horizontal).map(clip=>renderClip(clip,1))}
        {near&&!open&&renderKeys?.(id)}
        {!clips.length&&<small className="studio-pro-audio-row-note">{unavailableNote(id,group.loading>0)}</small>}
       </TimelineTrack>
      </div>
      {open&&detail&&<div className="studio-pro-audio-details" data-audio-details={id}>{detail}</div>}
     </Fragment>;})}
   </section>;
  })}
  {!ids.length&&<div className="studio-pro-audio-empty-row" style={{height:audioRowHeight}}>
   <div className="studio-pro-audio-empty-heading">
    <Annot className="studio-clip-annot" en="A —" zh="声 —"/>
    <b>{text('无音轨')}</b>
   </div>
   <TimelineTrack className="studio-timeline-lane studio-pro-audio-empty-lane">
    <TimelineGrid spacing={grid} scroll={geometry.scroll}/>
    <div className="studio-standard-silence studio-pro-audio-silence" style={{left:-geometry.scroll,width:document.settings.duration*geometry.pixelsPerSecond}}>
     {features.agent&&<span className="studio-standard-silence-label"><small>{text('需要配乐或音效时，可从素材添加或让 Agent 在作品里加入音频')}</small></span>}
    </div>
   </TimelineTrack>
  </div>}
 </div></WaveformActualAmplitude.Provider>;
}
