import {MarkerCard} from '../markers/MarkerCard.js';
import {Fragment,useEffect,useLayoutEffect,useMemo,useRef,useState,type CSSProperties,type PointerEvent} from 'react';
import type {CompositionDocument} from '@motionharness/core/composition';
import {sketchAnchorBounds,type ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {MarkerUpdate} from '@motionharness/sdk';
import {useStudioI18n} from '../../lib/i18n.js';
import {useAiMarkers} from '../../studio/ai-markers.js';
import {createCanvasMarkerDrag} from '../../studio/canvas-marker-drag.js';
import {projectToViewport,type ViewportState} from '../../studio/viewport.js';
import {markerColor} from '../timeline/TimeMarkerLane.js';
import {canvasMarkerPresentation,type MarkerPresentation} from '../../studio/canvas-marker-presentation.js';
import {MarkerRegion} from '../markers/MarkerRegion.js';
import {MarkerSketchLayer} from '../markers/MarkerSketch.js';
import {blurLeftPage} from '../../studio/window-blur.js';
import {StudioChrome} from '../../lib/theme.js';
import {useProWorkflow} from '../workspace/pro-workflow-context.js';
import {ProSplitMarkers} from './ProSplitMarkers.js';

const motionStyle=(motion:MarkerPresentation)=>({'--marker-glass':motion.glass,'--marker-stem':motion.stem,'--marker-dot':motion.dot,'--marker-opacity':motion.opacity,'--marker-rise':`${motion.rise}px`,'--marker-tilt':`${motion.tilt}deg`} as CSSProperties);

type CanvasMarkersProps={document:Pick<CompositionDocument,'revision'|'settings'>;time?:number;viewport:ViewportState;playing?:boolean};
export function CanvasMarkers(props:CanvasMarkersProps){
 const flow=useProWorkflow();
 return flow?.active?<ProSplitMarkers {...props}/>:<OrdinaryCanvasMarkers {...props}/>;
}
function OrdinaryCanvasMarkers({document,time,viewport,playing=false}:CanvasMarkersProps){
 const services=useAiMarkers(),{text}=useStudioI18n();
 const reduced=Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
 const shown=useMemo(()=>time===undefined?[]:(services?.markers??[]).flatMap(marker=>{if(marker.intent?.kind==='pro-edit')return [];const motion=canvasMarkerPresentation(marker,time,document.settings.fps,playing,reduced);return motion?[{marker,motion}]:[];}),[services?.markers,time,document.settings.fps,playing,reduced]);
 const previous=useRef({shown,time,playing});
 const [leaving,setLeaving]=useState<Array<{marker:ListedTimeMarker;motion:MarkerPresentation;expires:number;pause:boolean}>>([]);
 // Removal has one visual exit, regardless of actor or reason. The real marker
 // disappears immediately; these non-interactive copies last at most 600 ms.
 useLayoutEffect(()=>{
  const before=previous.current;previous.current={shown,time,playing};
  const paused=before.playing&&!playing;
  if(!services?.showCanvas||time===undefined||reduced||before.time!==time&&!paused){setLeaving(current=>current.length?[]:current);return;}
  const ids=new Set(services.markers.map(marker=>marker.id));
  const visibleIds=new Set(shown.map(item=>item.marker.id));
  const removed=before.shown.filter(item=>!ids.has(item.marker.id));
  const withdrawn=paused?before.shown.filter(item=>ids.has(item.marker.id)&&!visibleIds.has(item.marker.id)):[];
  setLeaving(current=>{
   const kept=current.filter(item=>!visibleIds.has(item.marker.id)&&(!ids.has(item.marker.id)||item.pause&&!playing));
   const additions=[...removed.map(item=>({...item,expires:Date.now()+600,pause:false})),...withdrawn.map(item=>({...item,expires:Date.now()+240,pause:true}))];
   return additions.length?[...kept,...additions]:kept.length===current.length?current:kept;
  });
 },[shown,services?.markers,services?.showCanvas,time,playing,reduced]);
 useEffect(()=>{
  if(!leaving.length)return;
  const timer=setTimeout(()=>setLeaving(current=>current.filter(item=>item.expires>Date.now())),Math.max(0,Math.min(...leaving.map(item=>item.expires))-Date.now()));
  return()=>clearTimeout(timer);
 },[leaving]);
 const [draft,setDraft]=useState<MarkerUpdate[]>();
 const [hoveredId,setHoveredId]=useState<string>();
 const gesture=useRef<{pointer:number;x:number;y:number;scaleX:number;scaleY:number;revision:number;model:ReturnType<typeof createCanvasMarkerDrag>;started:boolean;ready:boolean;timer:ReturnType<typeof setTimeout>;updates:MarkerUpdate[];capture:HTMLElement;origin:HTMLElement}|undefined>(undefined),skipClick=useRef(false);
 const cancel=()=>{const current=gesture.current;if(!current)return;clearTimeout(current.timer);gesture.current=undefined;setDraft(undefined);for(const element of [current.capture,current.origin])if(element.hasPointerCapture?.(current.pointer))element.releasePointerCapture(current.pointer);};
 useEffect(()=>{cancel();},[document.revision,time,services?.locked,services?.showCanvas,viewport]);
 useEffect(()=>{const blur=(event:Event)=>{if(blurLeftPage(event))cancel();};window.addEventListener('blur',blur);return()=>{window.removeEventListener('blur',blur);cancel();};},[]);
 if(!services||!services.showCanvas||time===undefined)return null;
 // An opened plate stays over the picture: the room to each edge, a little inside the gate.
 const pictureLeft=viewport.x+6,pictureRight=viewport.x+document.settings.width*viewport.scale-6;
 const move=(event:PointerEvent<HTMLDivElement>)=>{
  const current=gesture.current;if(!current||event.pointerId!==current.pointer||!current.ready)return;
  const x=(event.clientX-current.x)/current.scaleX,y=(event.clientY-current.y)/current.scaleY;
  if(!current.started&&Math.hypot(event.clientX-current.x,event.clientY-current.y)<3)return;
  if(!current.started)current.capture.setPointerCapture?.(current.pointer);
  if(!current.started&&!services.selected.some(ref=>ref.id===current.model.ids[0]))services.select(current.model.ids[0]);
  current.started=true;skipClick.current=true;current.updates=current.model.move(x,y);setDraft(current.updates);
 };
 const finish=(event:PointerEvent<HTMLDivElement>)=>{
  const current=gesture.current;if(!current||current.pointer!==event.pointerId)return;clearTimeout(current.timer);gesture.current=undefined;
  for(const element of [current.capture,current.origin])if(element.hasPointerCapture?.(event.pointerId))element.releasePointerCapture(event.pointerId);
  if(current.started&&current.updates.length)void services.commit(current.updates,current.revision).catch(cause=>services.error(String(cause))).finally(()=>setDraft(undefined));else setDraft(undefined);
 };
 return <StudioChrome data-studio-canvas-overlay="" className="studio-canvas-markers" onPointerMove={move} onPointerUp={finish} onPointerCancel={cancel} onLostPointerCapture={event=>{if(event.target===gesture.current?.capture)cancel();}}>
  {shown.map(({marker,motion})=>{
   if(services.editingSketchId===marker.id)return null;
   const update=draft?.find(item=>item.id===marker.id);
   const sketch=update?.sketch===null?undefined:update?.sketch??marker.sketch;
   const anchor=update?.anchor??marker.anchor??sketchAnchorBounds(sketch,document.settings);
   if(!anchor)return null;
   const point=projectToViewport(viewport,{x:anchor.x+(anchor.width??0)/2,y:anchor.y}),selected=services.selected.some(ref=>ref.id===marker.id);
   const agent=marker.origin==='agent';
   const save=services.pendingSaves?.get(marker.id);
   return <Fragment key={marker.id}>
    {sketch?.items.length
     ?<MarkerSketchLayer sketch={sketch} compositionSize={document.settings} viewport={viewport} highlighted={selected||hoveredId===marker.id} id={marker.id} style={{opacity:motion.opacity}}/>
     :<MarkerRegion anchor={anchor} viewport={viewport} color={markerColor(marker)} id={marker.id} style={{'--region-opacity':motion.opacity} as CSSProperties}/>}
   <button type="button" data-marker-anchor="canvas" className="studio-canvas-marker" data-time-marker-id={marker.id} data-telemetry-id="markers.canvas.open" data-agent-created={agent||undefined} data-done={marker.completion?'':undefined} data-dragging={draft?.some(update=>update.id===marker.id)||undefined} aria-pressed={selected} aria-label={text('编辑 AI 标记：{0}',[marker.notes||marker.label])}
    data-marker-motion={motion.phase==='still'?undefined:motion.phase} data-temporal-preview={!motion.interactive||undefined} aria-hidden={!motion.interactive||undefined} tabIndex={motion.interactive?0:-1}
    aria-busy={save?.phase==='saving'||undefined} title={save?(save.phase==='error'?`${text('保存失败，点击重试')} · ${save.error}`:text('正在保存…')):undefined}
    style={{left:point.x,top:point.y,color:markerColor(marker),...motionStyle(motion)} as CSSProperties}
    onPointerEnter={()=>setHoveredId(marker.id)}
    onPointerLeave={()=>setHoveredId(cur=>cur===marker.id?undefined:cur)}
    onPointerDown={event=>{
     event.stopPropagation();if(save||event.button!==0||services.locked||event.shiftKey||event.metaKey||event.ctrlKey)return;
     event.preventDefault();skipClick.current=false;services.leave();
     try{const model=createCanvasMarkerDrag(document,services.markers,services.selected,marker.id),capture=event.currentTarget.parentElement!;
      const origin=event.currentTarget;origin.setPointerCapture?.(event.pointerId);
      const bounds=capture.getBoundingClientRect(),ratioX=capture.clientWidth?bounds.width/capture.clientWidth:1,ratioY=capture.clientHeight?bounds.height/capture.clientHeight:1;
      const current={pointer:event.pointerId,x:event.clientX,y:event.clientY,scaleX:viewport.scale*(ratioX||1),scaleY:viewport.scale*(ratioY||1),revision:document.revision,model,capture,origin,started:false,ready:false,updates:[] as MarkerUpdate[],timer:setTimeout(()=>{current.ready=true;},200)};
      gesture.current=current;
     }catch(cause){services.error(String(cause));}
    }}
    onClick={event=>{event.stopPropagation();if(save){if(save.phase==='error'&&!services.locked)save.retry();return;}if(skipClick.current){skipClick.current=false;return;}const toggle=event.shiftKey||event.metaKey||event.ctrlKey;services.select(marker.id,marker.start,toggle);if(!toggle)services.open(marker.id,event.currentTarget.getBoundingClientRect());}}
    onKeyDown={event=>{if(event.key==='Escape'){cancel();event.stopPropagation();}}}
   ><MarkerCard number={marker.number} color={markerColor(marker)} agent={agent} done={Boolean(marker.completion)} saving={save?.phase} note={save?.phase==='error'?text('保存失败，点击重试'):marker.notes||marker.label}
     room={{left:point.x-pictureLeft,right:pictureRight-point.x}}/>
   </button></Fragment>;
  })}
  {leaving.map(({marker,motion,expires,pause})=>{
   const anchor=marker.anchor??sketchAnchorBounds(marker.sketch,document.settings);
   if(!anchor)return null;
   const point=projectToViewport(viewport,{x:anchor.x+(anchor.width??0)/2,y:anchor.y});
   return <Fragment key={`${marker.id}:${expires}`}>{marker.sketch?.items.length?<MarkerSketchLayer leaving sketch={marker.sketch} compositionSize={document.settings} viewport={viewport} id={`${marker.id}-leaving`} style={{opacity:motion.opacity}}/>:anchor.width!==undefined&&<MarkerRegion leaving anchor={anchor} viewport={viewport} color={markerColor(marker)} id={`${marker.id}-leaving`} style={{'--region-opacity':motion.opacity} as CSSProperties}/>}
   <div data-marker-anchor="canvas" className={`studio-canvas-marker ${pause?'studio-marker-withdraw':'studio-marker-leaving'}`} data-marker-motion="exit" data-leaving-marker-id={marker.id} aria-hidden="true" style={{left:point.x,top:point.y,color:markerColor(marker),...motionStyle(motion)} as CSSProperties}>
    <MarkerCard number={marker.number} color={markerColor(marker)} agent={marker.origin==='agent'} done={Boolean(marker.completion)}/>
   </div></Fragment>;
  })}
 </StudioChrome>;
}
