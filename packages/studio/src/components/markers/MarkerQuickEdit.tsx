import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {Pencil} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import type {ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {MarkerUpdate} from '@motionharness/sdk';
import {StudioChrome} from '../../lib/theme.js';
import {useAiMarkers} from '../../studio/ai-markers.js';
import {markerColor} from '../timeline/TimeMarkerLane.js';
import {MarkerCard} from './MarkerCard.js';
import {useTimelineLink,timelineMarkOf} from '../agent/useTimelineLink.js';
import {CommentAuthor,PointNoteBody,useComposer,type AgentNote} from '../agent/AgentInput.js';
import {useStudioFeatures} from '../../studio/studio-features.js';
import {markerAttachmentIdentity,savedMarkerAttachments} from '../../studio/marker-attachments.js';
import type {MarkerAttachmentAccess} from '../timeline/MarkerAttachments.js';
import {MarkerNote,type MarkerNoteHandle} from './MarkerNote.js';
import type {QuickEditAnchor} from './quick-edit-anchor.js';

/** A marker clicked on the picture or the timeline opens in place: its plate widens
 * into the same note the pick key writes, with the note and the type to change.
 * The glass grows out of the plate the pointer had opened, centred where it stood,
 * so hovering and clicking are one movement. It shares the point-note layout,
 * wrapping text up to four lines. Opened on the picture, a thread ties it
 * to the marker's moment on the timeline. Enter or a click elsewhere keeps the
 * change, Escape drops it; both fold the note back into its plate. The full form
 * stays in 修改单. */
export function MarkerQuickEdit({marker,anchor,types,revision,locked:sessionLocked,command,close,access}:{
 marker:ListedTimeMarker;anchor:QuickEditAnchor;types:Record<string,string>;revision:number;locked:boolean;
 command(route:string,body:Record<string,unknown>):Promise<unknown>;close():void;access?:MarkerAttachmentAccess;
}){
 const comments=useStudioFeatures().comments;
 const aiMarkers=useAiMarkers();
 // A comment others wrote can be read here; the product decides who may change or delete it.
 const locked=sessionLocked||Boolean(comments&&!comments.canEdit(marker.id)),deleteLocked=sessionLocked||Boolean(comments&&!comments.canDelete(marker.id));
 const original=markerColor(marker);
 const opened=useRef(marker).current;
 const [color,setColor]=useState(original);
 const element=useRef<HTMLDivElement>(null),body=useRef<HTMLDivElement>(null),note=useRef<MarkerNoteHandle>(null);
 const deleting=marker.intent?.kind==='delete-instance'||marker.intent?.kind==='delete-standard-audio';
 const composer=useComposer({locked,editing:true,range:opened.start===undefined?undefined:{id:opened.id,start:opened.start,...(opened.timeSpace==='source'?{maximum:opened.source.duration}:{})},initial:{notes:opened.notes??'',attachments:savedMarkerAttachments(opened.attachments),duration:opened.start===undefined||opened.end===undefined?0:opened.end-opened.start,onResolve:opened.onResolve??'keep'},submit:save});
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
  if(saved.start!==undefined){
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
  if(deleteLocked)return;
  await command('markers',{operation:'remove',ids:[marker.id],expectedRevision:revision});
  finish();
 };
 // the listener below outlives renders; it saves against the current revision and marker
 const saveLatest=useRef(composer.send);saveLatest.current=composer.send;
 // A click anywhere else keeps what was written, as the To Agent row does.
 useEffect(()=>{
  const outside=(event:PointerEvent)=>{
   const target=event.target as Element;
   if(target.closest?.('[data-swatch-popover],[data-sketch-popover]'))return;
   if(target.closest?.('[data-time-marker-resize-id][data-marker-range-draft]')?.getAttribute('data-time-marker-resize-id')===marker.id)return;
   if(!note.current?.finishing&&!element.current?.contains(event.target as Node))void saveLatest.current();
  };
  document.addEventListener('pointerdown',outside,true);return()=>document.removeEventListener('pointerdown',outside,true);
 },[]);
 return <StudioChrome className="studio-quick-edit-layer" data-marker-note-area="">
  {/* the clicked mark has become this note; its plate stays out of sight until the note closes */}
  {origin&&<style>{`${origin}[data-time-marker-id="${CSS.escape(marker.id)}"]>.studio-mark{visibility:hidden}`}</style>}
  <div ref={element} className="studio-pending-point studio-quick-edit" data-telemetry-id="markers.quick-edit" data-studio-draft={hasDraft||undefined} style={{left:anchor.x,top:anchor.y} as CSSProperties}>
   <MarkerNote ref={note} color={color} source={source} close={close} card={<MarkerCard size={size} number={marker.number} color={original} agent={marker.origin==='agent'} done={Boolean(marker.completion)} note={marker.notes||marker.label}/>}>
    <PointNoteBody header={comments?<CommentAuthor author={comments.author(marker.id)}/>:undefined} deleteLocked={deleteLocked} policyLocked={deleting} deleteLabel={deleting?'取消删除':undefined} composer={composer} number={marker.number} color={color} types={types} onTypeChange={setColor} locked={locked} onCancel={finish} onDelete={remove} access={access} bodyRef={body} timed={marker.start!==undefined}
     options={marker.timeSpace==='project'&&!locked&&!deleting&&aiMarkers?.editSketch?<Button type="button" variant="ghost" size="sm" className="studio-edit-sketch-btn" data-telemetry-id="markers.sketch.edit" onClick={()=>{close();aiMarkers.editSketch!(marker.id);}}><Pencil size={12}/><span>{composer.text(marker.sketch?.items.length?'编辑笔迹':'画布写画')}</span></Button>:undefined}/>
   </MarkerNote>
  </div>
 </StudioChrome>;
}
