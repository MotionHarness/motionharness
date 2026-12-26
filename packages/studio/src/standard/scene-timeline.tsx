import {TimelineGrid,TimelinePlayhead,TimelineRuler,TimelineRulerTicks,TimelineTrack} from '@motionharness/ui/timeline';
import {TimelineScrollbar} from '../studio/TimelineScrollbar.js';
import {audioLaneHeight as SOUND_LANE,audioClipInset} from '../studio/audio-timeline-layout.js';
import {AudioClip} from '../components/timeline/AudioClip.js';
import {useAiMarkers} from '../studio/ai-markers.js';
import {useStudioFeatures} from '../studio/studio-features.js';
import {useEffect,useLayoutEffect,useRef,useState,type ReactNode,type PointerEvent as ReactPointerEvent} from 'react';
import type {StandardState} from '@motionharness/core/standard-viewport';
import {standardAudioTiming} from '@motionharness/core/standard-audio';
import {timelineAxis,timelineClientToPixel,timelinePixelDeltaToSeconds,timelinePixelToTime,timelineTimeToPixel,type TimelineState,type TimelineOperation} from '../studio/timeline.js';
import {useTimelinePointerDrag} from '../studio/timeline-drag.js';
import {useTimelineNavigation} from '../studio/useTimelineNavigation.js';
import type {TimelineViewSource} from '../studio/TimelineView.js';
import {useTimelineGestures} from '../studio/useTimelineGestures.js';
import {useMarqueeSelection} from '../studio/useTimelineMarquee.js';
import {isTimelineSelectionInput,mergeMarqueeSelection,selectionIntersects} from '../studio/timeline-selection.js';
import {timelineRangeBounds} from '../studio/timeline-selection-geometry.js';
import {useStudioI18n} from '../lib/i18n.js';
import type {TimelineGeometry} from '../components/timeline/TimelineRanges.js';
import type {MarkerDragHandlers} from '../components/timeline/TimeMarkerLane.js';
import {TimeMarkerLane} from '../components/markers/deferred.js';
import {Annot} from '../components/common/Annot.js';
import {StandardAudioWaveform} from './audio-waveform.js';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import type {StandardTimelineAudio} from './useTimelineAudio.js';
import {standardAudioRange} from './audio-timeline.js';
import {editStandardAudioTime,type StandardAudioPatch} from './audio-edit.js';
import {PointerMenu} from '../components/common/PointerMenu.js';
import {DropdownMenuItem} from '@motionharness/ui/dropdown-menu';
import type {StandardAudioEditor} from './useAudioEditor.js';
import {standardAudioKey,type StandardAudioLayoutStore,type StandardAudioPlacement} from './audio-layout.js';
import {placeAudioClip} from '../studio/audio-timeline-layout.js';
import {useStandardAudioLayout} from './useAudioLayout.js';

export function SceneTimeline({state,view,locked,seek,operation,markers,audio,editor,audioLayout}:{audioLayout:StandardAudioLayoutStore;editor:StandardAudioEditor;audio:StandardTimelineAudio;state:StandardState;view:TimelineState;locked:boolean;seek(time:number):void;operation(operation:TimelineOperation):void;markers:ReactNode}) {
  const {text}=useStudioI18n();
  const services=useAiMarkers(),features=useStudioFeatures();
  const [menu,setMenu]=useState<{x:number;y:number;time:number;indices?:readonly number[]}>();
  useLayoutEffect(()=>setMenu(undefined),[state.document.revision,state.generation]);
  const {cache}=audio;
  const {selectedIndices,saving}=editor;
  const [draft,setDraft]=useState<{index:number;patch:StandardAudioPatch;layout:StandardAudioPlacement;target?:string}>();
  const gesture=useRef<{index:number;mode:'move'|'start'|'end';x:number;y:number;rowHeight:number;scrollTop:number;scale:number;lane:number;width:number;view:TimelineState;revision:number;track:StandardAudioTrack;mediaDuration:number;moved:boolean}|undefined>(undefined);
  const [rowWindow,setRowWindow]=useState({top:0,height:320});
  const scroller=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const node=scroller.current;if(!node)return;let frame=0;
    const measure=()=>{frame=0;setRowWindow(previous=>previous.top===node.scrollTop&&previous.height===node.clientHeight?previous:{top:node.scrollTop,height:node.clientHeight});};
    const scroll=()=>{if(!frame)frame=requestAnimationFrame(measure);};
    const observer=new ResizeObserver(measure);observer.observe(node);node.addEventListener('scroll',scroll,{passive:true});measure();
    return()=>{cancelAnimationFrame(frame);observer.disconnect();node.removeEventListener('scroll',scroll);};
  },[]);
  const surface=useRef<HTMLDivElement>(null),ruler=useRef<HTMLDivElement>(null);
  const latest=useRef(operation);latest.current=operation;
  useLayoutEffect(()=>{const node=surface.current!;const measure=()=>latest.current({type:'resize',width:Math.max(1,node.clientWidth)});measure();const observer=new ResizeObserver(measure);observer.observe(node);return()=>observer.disconnect();},[]);
  const {duration,time}=view;
  const playheadX=timelineTimeToPixel(view,time);
  const declaredAudio=state.document.audio as readonly StandardAudioTrack[];
  const axis=timelineAxis(view);
  const navigation=useTimelineNavigation({view,locked,coordinateElement:surface,focusElement:ruler,contextKey:state.document.revision,seek,operation});
  useTimelineGestures({element:scroller,coordinates:surface,view,locked,operation,contextKey:state.generation});
  const packed=useStandardAudioLayout(audioLayout,state,audio);
  const frozen=useRef<typeof packed|undefined>(undefined);
  const layout=draft?.layout??packed;
  useLayoutEffect(()=>{if(draft?.target&&(standardAudioKey(declaredAudio)===draft.target||!packed.busy)){setDraft(undefined);frozen.current=undefined;}},[declaredAudio,draft?.target,packed.busy]);
  const submit=async(index:number,patch:StandardAudioPatch,revision:number)=>{
    const success=await editor.submit(index,patch,revision);audioLayout.settle(success);
    if(!success||!audioLayout.read().busy){setDraft(undefined);frozen.current=undefined;}
  };
  const clearDrag=()=>{gesture.current=undefined;audioLayout.endGesture();setDraft(undefined);frozen.current=undefined;};
  const calculate=(active:NonNullable<typeof gesture.current>,clientX:number)=>editStandardAudioTime(active.track,active.mediaDuration,active.view.duration,active.mode,
    timelinePixelDeltaToSeconds(active.view,timelineClientToPixel(active.view,clientX-active.x,{left:0,width:active.width})));
  const preview=(active:NonNullable<typeof gesture.current>,event:{clientX:number;clientY:number})=>{
    const patch=calculate(active,event.clientX),dy=event.clientY-active.y+((scroller.current?.scrollTop??0)-active.scrollTop)*active.scale;
    const wanted=active.mode==='move'?Math.max(0,Math.min(declaredAudio.length-1,active.lane+Math.round(dy/active.rowHeight))):active.lane;
    const range=standardAudioRange({...active.track,...patch},active.mediaDuration,duration);
    return {index:active.index,patch,layout:placeAudioClip(frozen.current!.clips,active.index,range,wanted)};
  };
  const pointer=useTimelinePointerDrag({revision:state.document.revision,context:state.generation,disabled:locked||saving||editor.audioLocked,cancel:clearDrag,
    move(event){const active=gesture.current;if(!active)return;active.moved ||= Math.abs(event.clientX-active.x)>=3||active.mode==='move'&&Math.abs(event.clientY-active.y)>=3;if(active.moved)setDraft(preview(active,event));},
    end(event){
      const active=gesture.current;if(!active)return;
      const next=preview(active,event),{patch}=next,base={...active.track,start:active.track.start??0,offset:active.track.offset??0,duration:standardAudioTiming(active.track,active.mediaDuration).duration};
      const changed=(active.moved||Math.abs(event.clientX-active.x)>=3)&&Object.entries(patch).some(([key,value])=>value!==base[key as keyof typeof base]);
      gesture.current=undefined;audioLayout.endGesture();
      if(changed){
        const target=declaredAudio.map((track,index)=>index===active.index?{...track,...patch}:track);
        audioLayout.stage(target,next.layout);setDraft({...next,target:standardAudioKey(target)});void submit(active.index,patch,active.revision);
      }else{if(next.layout.clips.some(clip=>clip.lane!==frozen.current!.clips.find(item=>item.index===clip.index)?.lane))audioLayout.setRows(next.layout);clearDrag();}
    },
  });
  const canStartMarquee=(event:ReactPointerEvent<HTMLElement>)=>{const target=event.target as Element;return !isTimelineSelectionInput(target)&&Boolean(target.closest('.studio-standard-timeline-surface'))&&!target.closest('.studio-standard-ruler-wrap,[data-audio-clip]');};
  const marquee=useMarqueeSelection<readonly number[]>({
    root:surface,disabled:locked||Boolean(draft),contextKey:JSON.stringify([state.document.revision,state.generation]),
    selection:selectedIndices,
    canStart:canStartMarquee,
    start:()=>{scroller.current?.focus({preventScroll:true});},
    click:(event,_target,additive)=>{if(!additive)editor.select(undefined);navigation.seekAt(event.clientX);},
    hit:box=>{
      const surfaceNode=surface.current,clipsNode=surfaceNode?.querySelector<HTMLElement>('.studio-standard-clips');
      if(!surfaceNode||!clipsNode)return [];
      const surfaceRect=surfaceNode.getBoundingClientRect(),clipsRect=clipsNode.getBoundingClientRect();
      const scale=surfaceRect.width/(surfaceNode.offsetWidth||surfaceRect.width||1);
      const rulerBox={x:surfaceRect.left,y:surfaceRect.top,width:surfaceRect.width,height:surfaceRect.height};
      const hits:number[]=[];
      for(const clip of layout.clips){
        const bounds=timelineRangeBounds(view,rulerBox,clip.start,clip.end,clipsRect.top+(clip.lane*SOUND_LANE+audioClipInset)*scale,(SOUND_LANE-audioClipInset*2)*scale);
        if(bounds&&selectionIntersects(box,bounds))hits.push(clip.index);
      }
      return hits;
    },
    merge:(base,hits,additive)=>mergeMarqueeSelection(base,hits,additive,index=>String(index)),
    commit:indices=>editor.selectMany(indices),
  });
  const displayedSelected=new Set(marquee.preview??selectedIndices);
  const lockWatch=useRef<(()=>void)|undefined>(undefined);
  useEffect(()=>()=>{lockWatch.current?.();},[]);
  const watchLockedDrag=(event:ReactPointerEvent<HTMLButtonElement>)=>{
    lockWatch.current?.();
    const pointerId=event.pointerId,originX=event.clientX,originY=event.clientY;
    const stop=()=>{window.removeEventListener('pointermove',onMove);window.removeEventListener('pointerup',stop);window.removeEventListener('pointercancel',stop);lockWatch.current=undefined;};
    const onMove=(next:PointerEvent)=>{if(next.pointerId===pointerId&&Math.hypot(next.clientX-originX,next.clientY-originY)>=4){stop();editor.notifyLocked();}};
    lockWatch.current=stop;
    window.addEventListener('pointermove',onMove);window.addEventListener('pointerup',stop);window.addEventListener('pointercancel',stop);
  };
  const begin=(event:ReactPointerEvent<HTMLButtonElement>,index:number,mode:'move'|'start'|'end')=>{
    if(event.button!==0||locked)return;
    event.preventDefault();event.stopPropagation();
    const toggle=mode==='move'&&(event.shiftKey||event.metaKey||event.ctrlKey);
    editor.select(index,toggle?{toggle:true}:undefined);
    event.currentTarget.focus({preventScroll:true});
    if(toggle)return;
    if(editor.audioLocked&&editor.canEdit){watchLockedDrag(event);return;}
    if(editor.disabled(index)||gesture.current||packed.busy||!editor.canEdit||editor.pendingDeletion(index))return;
    const track=declaredAudio[index],mediaDuration=audio.durations.get(index);if(!track||mediaDuration===undefined)return;
    frozen.current=packed;
    const lane=packed.clips.find(clip=>clip.index===index)?.lane;if(lane===undefined)return;
    const bounds=surface.current!.getBoundingClientRect(),scale=bounds.width/(surface.current!.offsetWidth||bounds.width)||1;
    gesture.current={index,mode,x:event.clientX,y:event.clientY,lane,scrollTop:scroller.current?.scrollTop??0,scale,rowHeight:SOUND_LANE*scale,width:bounds.width||view.width,view,revision:state.document.revision,track,mediaDuration,moved:false};
    audioLayout.beginGesture();
    if(!pointer.start(event))clearDrag();
  };
  const firstRow=Math.max(0,Math.floor((rowWindow.top-36)/SOUND_LANE)-1),lastRow=Math.ceil((rowWindow.top+rowWindow.height-36)/SOUND_LANE)+1;
  const visible=layout.clips.filter(clip=>clip.lane>=firstRow&&clip.lane<=lastRow&&clip.end>view.scroll/view.pixelsPerSecond&&clip.start<(view.scroll+view.width)/view.pixelsPerSecond);
  const loading=state.document.audio.length>0&&audio.durations.size+audio.failed<state.document.audio.length;
  const menuTargets=menu?.indices??[];
  const menuAllPending=menuTargets.length>0&&menuTargets.every(index=>Boolean(editor.pendingDeletion(index)));
  const menuDisabled=menuTargets.length===0||locked||saving;
  const menuDeleteLabel=menuTargets.length>1
    ?text(menuAllPending?'取消删除选中的 {0} 个音频引用':'删除选中的 {0} 个音频引用',[menuTargets.length])
    :text(menuAllPending?'取消删除':'删除这次音频引用');
  return <div ref={scroller} tabIndex={-1} className="studio-standard-timeline" aria-label={text('片段时间线')}>
    {editor.lockNotice&&<div className="studio-standard-audio-lock-overlay"><p className="studio-standard-audio-lock-notice" role="status"><span>{text('音频已锁定，请先解锁后再移动或删除')}</span><button type="button" data-telemetry-id="timeline.standard.audio.unlock-notice" onClick={editor.toggleLock}>{text('立即解锁')}</button></p></div>}
    {editor.error&&<p className="studio-standard-audio-error" role="alert">{text(editor.error)}</p>}
    {packed.error&&<p className="studio-standard-audio-error" role="status">{text(packed.error)}</p>}
    <div className="studio-standard-timeline-surface" ref={surface} data-marquee-active={Boolean(marquee.preview)||undefined}
      {...marquee.handlers}
      onPointerDownCapture={event=>{
        if(canStartMarquee(event)){marquee.handlers.onPointerDownCapture(event);return;}
        if(event.button===0&&!(event.target as Element).closest('[data-audio-clip]'))editor.select(undefined);
      }}
      onContextMenu={event=>{if(locked)return;event.preventDefault();const bounds=surface.current!.getBoundingClientRect();const raw=(event.target as Element).closest<HTMLElement>('[data-audio-clip]')?.dataset.audioClip;let indices:readonly number[]|undefined;if(raw!==undefined){const index=Number(raw);if(selectedIndices.includes(index))indices=selectedIndices;else{editor.select(index);indices=[index];}}setMenu({x:event.clientX,y:event.clientY,indices,time:timelinePixelToTime(view,timelineClientToPixel(view,event.clientX,bounds))});}}
      >
      <div className="studio-standard-ruler-wrap">
        <TimelineRuler className="studio-standard-ruler studio-time-ruler" ref={ruler} role="slider" tabIndex={locked?-1:0} data-timeline-position="" data-telemetry-id="timeline.standard.ruler"
          aria-label={text('播放位置')} aria-valuemin={0} aria-valuemax={duration} aria-valuenow={time} aria-valuetext={text('{0} 秒',[time.toFixed(2)])} aria-disabled={locked}
          {...navigation.scrubHandlers} onKeyDown={navigation.keyNavigation}>
          <TimelineRulerTicks {...axis} scroll={view.scroll} duration={duration}/>
          <TimelinePlayhead variant="cap" data-timeline-playhead="" x={playheadX}/>
        </TimelineRuler>
        {markers}
      </div>
      <TimelineTrack className="studio-standard-clips" data-empty={layout.clips.length?undefined:''} data-audio-lanes={layout.lanes} style={{height:Math.max(1,layout.lanes,draft?frozen.current?.lanes??0:0)*SOUND_LANE}}>
        {marquee.overlay}
        <TimelineGrid spacing={axis.spacing} scroll={view.scroll}/>
        {visible.map(clip=>{const track={...audio.tracks[clip.index],...declaredAudio[clip.index],...(draft?.index===clip.index?draft.patch:{})},disabled=editor.disabled(clip.index)||Boolean(editor.pendingDeletion(clip.index)),mediaDuration=audio.durations.get(clip.index),playback=mediaDuration===undefined?{start:clip.start,end:clip.end}:standardAudioRange(track,mediaDuration,Infinity);
          return <AudioClip className="studio-standard-clip" key={clip.index} view={view} startTime={playback.start} endTime={playback.end} data-audio-clip={clip.index} data-lane={clip.lane} data-selected={displayedSelected.has(clip.index)||undefined} data-locked={editor.audioLocked||undefined} data-pending-deletion={Boolean(editor.pendingDeletion(clip.index))||undefined} title={`${clip.label} · ${clip.start.toFixed(2)}–${clip.end.toFixed(2)} s`} contentClassName="studio-standard-clip-face"
           style={{top:clip.lane*SOUND_LANE+audioClipInset}}
           move={{'data-telemetry-id':'timeline.standard.clip',disabled:locked,'aria-label':text('编辑音频{0}',[clip.label]),onPointerDown:event=>begin(event,clip.index,'move'),onClick:event=>{if(!event.shiftKey&&!event.metaKey&&!event.ctrlKey)editor.select(clip.index);}}}
           start={editor.canEdit?{className:'studio-standard-audio-edge-start','aria-label':text('裁剪音频起点'),disabled,onPointerDown:event=>begin(event,clip.index,'start')}:undefined}
           end={editor.canEdit?{className:'studio-standard-audio-edge-end','aria-label':text('裁剪音频终点'),disabled,onPointerDown:event=>begin(event,clip.index,'end')}:undefined}>
           {cache&&<StandardAudioWaveform track={draft?.index===clip.index?{...audio.tracks[clip.index],...draft.patch}:audio.tracks[clip.index]} cache={cache} index={clip.index} view={view} start={clip.start} end={clip.end}/>}<Annot className="studio-clip-annot" en={`A${clip.index+1}`} zh={`声 ${clip.index+1}`}/><span>{clip.label}</span>{editor.pendingDeletion(clip.index)&&<small className="studio-standard-audio-pending">{text('待 Agent 删除')}</small>}
          </AudioClip>;
        })}
        {loading&&<small className="studio-standard-audio-status" role="status">{text('正在读取音频…')}</small>}
        {audio.failed>0&&<small className="studio-standard-audio-status" role="status">{text('部分音频信息暂不可用')}</small>}
        {!state.document.audio.length&&<div className="studio-standard-silence" style={{left:timelineTimeToPixel(view,0),width:duration*view.pixelsPerSecond}}>
          <span className="studio-standard-silence-label"><Annot className="studio-clip-annot" en="A —" zh="声 —"/><b>{text('无音轨')}</b>{features.agent&&<small>{text('需要配乐或音效时，让 Agent 在作品里加入音频')}</small>}</span>
        </div>}
      </TimelineTrack>
      <TimelinePlayhead className="studio-standard-playhead" variant="overlay" x={playheadX}/>
    </div>
    <TimelineScrollbar width={view.width} contentWidth={duration*view.pixelsPerSecond} scroll={view.scroll} locked={locked} onScrollOffset={offset=>operation({type:'scroll',delta:offset-view.scroll})}/>
    {menu&&<PointerMenu point={menu} close={()=>setMenu(undefined)}>{menuTargets.length>0&&editor.canDelete&&<DropdownMenuItem data-telemetry-id="timeline.standard.audio.context-delete" disabled={menuDisabled} onSelect={()=>{void editor.requestDeletion(menuTargets);setMenu(undefined);}}>{menuDeleteLabel}</DropdownMenuItem>}<DropdownMenuItem data-telemetry-id="timeline.standard.audio.compact" disabled={locked||saving||packed.busy} onSelect={()=>{audioLayout.compact();setMenu(undefined);}}>{text('整理音频')}</DropdownMenuItem>{services&&<DropdownMenuItem data-telemetry-id="timeline.standard.add-marker" onSelect={()=>{void services.add({time:menu.time},new DOMRect(menu.x,menu.y,1,1));setMenu(undefined);}}>{text('在此处添加 AI 标记')}</DropdownMenuItem>}</PointerMenu>}
  </div>;
}

export function SceneMarkerLane({draft,state,view,timeline,locked,drag,command,seek}:{draft?:{time:number;number:number;color:string};state:StandardState;view:TimelineGeometry;timeline?:Pick<TimelineViewSource,'read'|'dispatch'>;locked:boolean;drag:MarkerDragHandlers;command(body:Record<string,unknown>):Promise<unknown>;seek(time:number):void}):ReactNode {
  const service=useAiMarkers();
  if(!service)return null;
  return <TimeMarkerLane visible={service.showTimeline} draft={draft} markers={service.markers} selected={service.selected} view={view} timeline={timeline} drag={drag} command={command} resolveOverlaps
    locked={locked} revision={state.document.revision} contextKey={`${state.buildId}:${state.generation}`} types={state.document.markerTypes??{}} fps={state.document.settings.fps}
    select={(id,time,toggle)=>service.select(id,time,toggle)} open={service.open} leave={service.leave}
    seek={seek} />;
}
