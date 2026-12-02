import {useEffect,useLayoutEffect,useRef,type ComponentProps} from 'react';
import {Button} from '@motionharness/ui/button';
import {StudioChrome} from '../../lib/theme.js';
import {useStudioI18n} from '../../lib/i18n.js';
import {useAiMarkers,sameMarkerFrame} from '../../studio/ai-markers.js';
import {projectToViewport,type ViewportState} from '../../studio/viewport.js';
import {timecode} from '../../lib/timecode.js';
import {useProWorkflow} from '../workspace/pro-workflow-context.js';
import {MarkerDetails,type MarkerDetailsHandle} from '../timeline/MarkerDetails.js';
import {MarkerRegion} from '../markers/MarkerRegion.js';
import {MarkerSketchLayer} from '../markers/MarkerSketch.js';
import {MarkerCard} from '../markers/MarkerCard.js';
import {markerNumberLabel} from '../markers/MarkerToken.js';
import {MarkerNote,type MarkerNoteHandle} from '../markers/MarkerNote.js';
import {markerNoteSource,type MarkerNoteSource} from '../markers/quick-edit-anchor.js';
import {useTimelineLink,timelineMarkOf} from '../agent/useTimelineLink.js';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {ListedTimeMarker} from '@motionharness/core/composition-markers';

function ProSplitHeading({marker,select,locked}:{marker:ListedTimeMarker;select():void;locked:boolean}){
 const {locale}=useStudioI18n(),zh=locale!=='en';
 return <header className="studio-pro-note-heading"><span className="studio-pro-tag">PRO</span><strong>{marker.targetInfo?.name??marker.context?.name??(zh?'拆分内容':'Split content')}</strong><Button variant="outline" size="sm" className="studio-agent-time" data-telemetry-id="pro.seek-choice" disabled={locked||marker.start===undefined} onClick={select}>{marker.start===undefined?(zh?'对象':'Object'):timecode(marker.start)}</Button></header>;
}

/** Keep the original editor's attachments, capture, retries and versioned saves. */
export function ProSplitEditor({registerSave,...props}:ComponentProps<typeof MarkerDetails>&{registerSave(save:()=>Promise<boolean>):()=>void}){
 const details=useRef<MarkerDetailsHandle>(null);
 useEffect(()=>registerSave(()=>details.current?.save(false)??Promise.resolve(true)),[registerSave]);
 return <MarkerDetails {...props} ref={details} pointNote={{header:<ProSplitHeading marker={props.marker} locked={props.locked} select={()=>{if(props.marker.start!==undefined)props.select(props.marker.start);}}/>}}/>;
}

/** The ordinary marker already folds, expands on hover and catches the whole click.
 * Pro keeps that interaction with a wider plate, then opens the shared point editor. */
function ProSplitPoint({marker,point,current,editing}:{marker:ListedTimeMarker;point:{x:number;y:number};current:boolean;editing:boolean}){
 const services=useAiMarkers()!,flow=useProWorkflow()!,{locale}=useStudioI18n(),zh=locale!=='en';
 const element=useRef<HTMLDivElement>(null),glass=useRef<HTMLElement|null>(null),note=useRef<MarkerNoteHandle>(null);
 const opening=useRef<MarkerNoteSource|undefined>(undefined);
 const notes=marker.notes||(zh?'将这里拆成可编辑图层':'Make this content an editable layer');
 const card=<MarkerCard wide number={marker.number} color="var(--studio-orange)" done={Boolean(marker.completion)} label={`${markerNumberLabel(marker.number)}  PRO`} note={notes}/>;
 useLayoutEffect(()=>{glass.current=element.current?.querySelector(editing?'.studio-point-note-body':'.studio-mark-body')??null;});
 useTimelineLink(current&&!flow.locked&&(editing||services.selected.some(item=>item.id===marker.id)),element,timelineMarkOf(marker.id),{glass,delay:.1});
 return <div ref={element} className="studio-pending-point studio-pro-point studio-quick-edit" style={{left:point.x,top:point.y}}>
  <button type="button" data-marker-anchor="canvas" className="studio-canvas-marker studio-pro-choice" data-pro-request-id={marker.id} data-telemetry-id="pro.edit-choice" aria-hidden={editing||undefined} tabIndex={editing?-1:0} style={{visibility:editing?'hidden':undefined}} aria-label={`${zh?'调整拆分选择':'Adjust split choice'} ${markerNumberLabel(marker.number)}: ${notes}`} aria-pressed={services.selected.some(item=>item.id===marker.id)} disabled={editing||flow.locked||services.locked}
   onPointerDown={event=>event.stopPropagation()} onClick={event=>{event.stopPropagation();const plate=event.currentTarget.querySelector<HTMLElement>('.studio-mark-body');opening.current=plate?markerNoteSource(plate):undefined;services.select(marker.id,marker.start);services.open(marker.id,event.currentTarget.getBoundingClientRect());}}>
   {card}
  </button>
  {editing&&<MarkerNote ref={note} color="var(--studio-orange)" source={opening.current} card={card} close={flow.editor?.close} className="studio-pro-choice" data-telemetry-id="pro.choice-editor" data-pro-request-id={marker.id} data-editing="">
   {flow.editor?.render(()=>note.current?.finish())}
  </MarkerNote>}
 </div>;
}

/** Saved plates retain their wider labels; the shared note owns editor layout. */
function arrangePlates(area:HTMLDivElement){
 const bounds=area.getBoundingClientRect(),shell=area.closest('[data-studio-shell]');
 const header=shell?.querySelector('.studio-pro-workflow')?.getBoundingClientRect();
 const top=Math.max(16,(header?.bottom??bounds.top)-bounds.top+12);
 for(const anchor of area.querySelectorAll<HTMLElement>('.studio-pro-point')){
  if(anchor.closest('[hidden]'))continue;
  const x=parseFloat(anchor.style.left),y=parseFloat(anchor.style.top),saved=anchor.querySelector<HTMLElement>('.studio-canvas-marker');
  if(saved){saved.style.setProperty('--room-l',`${x-16}px`);saved.style.setProperty('--room-r',`${bounds.width-x-16}px`);saved.toggleAttribute('data-below',y-44<top);}
 }
}

/** Show choices at their frame or within their range. Keep hidden editors mounted
 * so seeking elsewhere never discards text or attachments that are still being edited. */
export function ProSplitMarkers({document,time,viewport}:{document:Pick<CompositionDocument,'revision'|'settings'>;time?:number;viewport:ViewportState}){
 const services=useAiMarkers(),flow=useProWorkflow(),element=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{
  const area=element.current;if(!area)return;
  const arrange=()=>arrangePlates(area),observer=new ResizeObserver(arrange);
  observer.observe(area);
  arrange();return()=>observer.disconnect();
 },[services?.markers,flow?.marking,time,viewport.x,viewport.y,viewport.scale]);
 if(!flow||!services)return null;
 const markers=services.markers.filter(marker=>marker.intent?.kind==='pro-edit'&&marker.origin!=='agent');
 return <StudioChrome className="studio-pro-canvas" data-studio-canvas-overlay=""><div ref={element} className="studio-pro-canvas-area" data-marker-note-area="">
  {markers.map((marker,index)=>{
   if(services.editingSketchId===marker.id)return null;
   const anchor=marker.anchor,point=anchor?projectToViewport(viewport,{x:anchor.x+(anchor.width??0)/2,y:anchor.y}):{x:160+index*24,y:260+index*24};
   const at=marker.start,current=at===undefined||time!==undefined&&(marker.end===undefined?sameMarkerFrame(at,time,document.settings.fps):time>=at&&time<=marker.end);
   const editing=flow.editor?.id===marker.id;
   return <div key={marker.id} hidden={!current}>{current&&(marker.sketch?.items.length?<MarkerSketchLayer sketch={marker.sketch} compositionSize={document.settings} viewport={viewport} highlighted={editing||services.selected.some(item=>item.id===marker.id)} id={marker.id}/>:anchor&&<MarkerRegion anchor={anchor} viewport={viewport} color="var(--studio-orange)"/>)}<ProSplitPoint marker={marker} point={point} current={current} editing={editing}/></div>;
  })}
 </div></StudioChrome>;
}
