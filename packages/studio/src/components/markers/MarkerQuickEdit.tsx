import {useEffect,useRef,useState,type CSSProperties} from 'react';
import type {ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {MarkerUpdate} from '@motionharness/sdk';
import {StudioChrome} from '../../lib/theme.js';
import {markerColor} from '../timeline/TimeMarkerLane.js';
import {MarkerCard} from './MarkerCard.js';
import {useTimelineLink,timelineMarkOf} from '../agent/useTimelineLink.js';
import {PointNoteBody,useComposer,type AgentNote} from '../agent/AgentInput.js';
import {markerAttachmentIdentity,savedMarkerAttachments} from '../../studio/marker-attachments.js';
import type {MarkerAttachmentAccess} from '../timeline/MarkerAttachments.js';
import {MarkerNote,markerNoteSource,type MarkerNoteHandle,type MarkerNoteSource} from './MarkerNote.js';

/** Where a marker was clicked: the point its leader stands on, in the window, and the
 * clicked mark's plate. The source captures its outline at the click (opened by the
 * pointer); the note grows out of it and, closing, folds back into the plate. */
export type QuickEditAnchor={id:string;x:number;y:number;source?:MarkerNoteSource};
/** Where a click on one of a marker's marks (on the picture, on the timeline) opens it:
 * the leader's foot is the bottom of the clicked mark (the start of a range), and the
 * note grows out of that mark's plate as the pointer had opened it. */
export function quickEditAnchor(id:string,anchor:DOMRect):QuickEditAnchor{
 let plate:HTMLElement|undefined;
 for(const element of document.querySelectorAll(`[data-time-marker-id="${CSS.escape(id)}"]`)){
  const bounds=element.getBoundingClientRect();
  if(Math.abs(bounds.left-anchor.left)<.5&&Math.abs(bounds.top-anchor.top)<.5){plate=element.querySelector<HTMLElement>('.studio-mark-body')??undefined;break;}
 }
 return {id,x:anchor.width>24?anchor.left:anchor.left+anchor.width/2,y:anchor.bottom,source:plate?markerNoteSource(plate):undefined};
}

/** A marker clicked on the picture or the timeline opens in place: its plate widens
 * into the same note the pick key writes, with the note and the type to change.
 * The glass grows out of the plate the pointer had opened, centred where it stood,
 * so hovering and clicking are one movement. It shares the point-note layout,
 * wrapping text up to four lines. Opened on the picture, a thread ties it
 * to the marker's moment on the timeline. Enter or a click elsewhere keeps the
 * change, Escape drops it; both fold the note back into its plate. The full form
 * stays in 修改单. */
export function MarkerQuickEdit({marker,anchor,types,revision,locked,command,close,access}:{
 marker:ListedTimeMarker;anchor:QuickEditAnchor;types:Record<string,string>;revision:number;locked:boolean;
 command(route:string,body:Record<string,unknown>):Promise<unknown>;close():void;access?:MarkerAttachmentAccess;
}){
 const original=markerColor(marker);
 const opened=useRef(marker).current;
 const [color,setColor]=useState(original);
 const element=useRef<HTMLDivElement>(null),body=useRef<HTMLDivElement>(null),note=useRef<MarkerNoteHandle>(null);
 const deleting=marker.intent?.kind==='delete-instance'||marker.intent?.kind==='delete-standard-audio';
 const composer=useComposer({locked,editing:true,range:opened.timeSpace==='object'?undefined:{id:opened.id,start:opened.start,...(opened.timeSpace==='source'?{maximum:opened.source.duration}:{})},initial:{notes:opened.notes??'',attachments:savedMarkerAttachments(opened.attachments),duration:opened.timeSpace==='object'||opened.end===undefined?0:opened.end-opened.start,onResolve:opened.onResolve??'keep'},submit:save});
 const source=anchor.source;
 const size=(source?.plate?.closest('.studio-mark') as HTMLElement|null)?.dataset.size==='lane'?'lane':'canvas';
 // the clicked mark: on the picture, or on the timeline
 const origin=source?.plate?(source.plate.closest('.studio-canvas-marker')?'.studio-canvas-marker':'.studio-time-marker'):undefined;
 useTimelineLink(origin==='.studio-canvas-marker',element,timelineMarkOf(marker.id),{glass:body,delay:source?.32:.1});
 const finish=()=>{
  if(note.current)note.current.finish();else close();
 };
 function readUpdate({notes:nextNotes,attachments,start,duration=0,onResolve='delete'}:AgentNote,saved:ListedTimeMarker):MarkerUpdate{
  const update:MarkerUpdate={id:saved.id};
  if(nextNotes!==(saved.notes??''))update.notes=nextNotes||null;
  if(color!==markerColor(saved))update.color=color;
  if(!deleting&&onResolve!==(saved.onResolve??'keep'))update.onResolve=onResolve;
  if(saved.timeSpace!=='object'){
   const at=start??saved.start;
   if(at!==saved.start)update.start=at;
   if(at!==saved.start||duration!==(saved.end===undefined?0:saved.end-saved.start))update.end=duration===0?null:at+duration;
  }
  if(markerAttachmentIdentity(attachments)!==markerAttachmentIdentity(savedMarkerAttachments(saved.attachments)))update.attachments=attachments.length?attachments.map(item=>item.reference):null;
  return update;
 }
 const hasDraft=composer.preparing||composer.attachmentState.hasFailed||composer.range?.valid===false||Object.keys(readUpdate({notes:composer.value,attachments:composer.attachments,start:composer.range?.at,duration:composer.range?.duration,onResolve:composer.keep?'keep':'delete'},opened)).length>1;
 async function save(input:AgentNote){
  const update=readUpdate(input,opened);
  if(Object.keys(update).length===1||locked){finish();return;}
  if(marker.origin==='agent')update.origin='user';
  const uploads=input.attachments.flatMap(item=>item.upload?[item.upload]:[]);
  await command('markers',{operation:'upsert',markers:[update],expectedRevision:revision,...(uploads.length?{attachmentUploads:uploads}:{})});finish();
 }
 const remove=async()=>{
  await command('markers',{operation:'remove',ids:[marker.id],expectedRevision:revision});
  finish();
 };
 // the listener below outlives renders; it saves against the current revision and marker
 const saveLatest=useRef(composer.send);saveLatest.current=composer.send;
 // A click anywhere else keeps what was written, as the To Agent row does.
 useEffect(()=>{
  const outside=(event:PointerEvent)=>{if((event.target as Element).closest?.('[data-time-marker-resize-id][data-marker-range-draft]')?.getAttribute('data-time-marker-resize-id')===marker.id)return;if(!note.current?.finishing&&!element.current?.contains(event.target as Node))void saveLatest.current();};
  document.addEventListener('pointerdown',outside,true);return()=>document.removeEventListener('pointerdown',outside,true);
 },[]);
 return <StudioChrome className="studio-quick-edit-layer" data-marker-note-area="">
  {/* the clicked mark has become this note; its plate stays out of sight until the note closes */}
  {origin&&<style>{`${origin}[data-time-marker-id="${CSS.escape(marker.id)}"]>.studio-mark{visibility:hidden}`}</style>}
  <div ref={element} className="studio-pending-point studio-quick-edit" data-telemetry-id="markers.quick-edit" data-studio-draft={hasDraft||undefined} style={{left:anchor.x,top:anchor.y} as CSSProperties}>
   <MarkerNote ref={note} color={color} source={source} close={close} card={<MarkerCard size={size} number={marker.number} color={original} agent={marker.origin==='agent'} done={Boolean(marker.completion)} note={marker.notes||marker.label}/>}>
    <PointNoteBody policyLocked={deleting} deleteLabel={deleting?'取消删除':undefined} composer={composer} number={marker.number} color={color} types={types} onTypeChange={setColor} locked={locked} onCancel={finish} onDelete={remove} access={access} bodyRef={body} timed={marker.timeSpace!=='object'}/>
   </MarkerNote>
  </div>
 </StudioChrome>;
}
