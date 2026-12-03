import { randomUuid } from '@motionharness/core/browser-crypto';
import {useEffect,useMemo,useRef,useState} from 'react';
import type {StandardState} from '@motionharness/core/standard-viewport';
import {editStandardMarkers,listStandardMarkerData,sketchAnchorBounds} from '@motionharness/core/composition-markers';
import type {MarkerUpdate,MarkerAnchor} from '@motionharness/sdk';
import {useMarkerInteraction} from '../studio/useMarkerInteraction.js';
import {createProjectedMarkerDrag} from '../studio/marker-drag.js';
import {markerAnchorFrom} from '../studio/canvas-marker-picker.js';
import type {AiMarkerServices} from '../studio/ai-markers.js';
import {lazyFeature} from '../studio/lazy-feature.js';
import type {StudioRequest} from '../studio/transport.js';
import {createAssetPreviewLoader} from '../studio/asset-preview.js';
import {deferMarkerFrameCapture} from '../studio/marker-frame-loader.js';
import {useMarkerNotes} from '../studio/useMarkerNotes.js';
import {useMarkerSketch} from '../studio/useMarkerSketch.js';
import {saveEditedSketchMarker} from '../studio/marker-sketch-save.js';
import {prepareProjectArchive} from '../studio/project-download.js';
import type {createExportTask} from '../studio/export-task.js';
import {useStudioI18n} from '../lib/i18n.js';
import type {AgentNote,PendingAnchor} from '../components/agent/AgentInput.js';
import type {DockTab} from '../components/workspace/WorkspaceShell.js';
import {MarkerQuickEdit,PendingTimelineNote,TimeMarkerEditor} from '../components/markers/deferred.js';
import {quickEditAnchor,type QuickEditAnchor} from '../components/markers/quick-edit-anchor.js';
import type {StandardWorkRuntime} from './runtime.js';
import {markersEnabled,type StudioFeatures} from '../studio/studio-features.js';

const StandardExportPanel = lazyFeature(async () => (await import('./StandardExportPanel.js')).StandardExportPanel);

export interface StandardDialogActions {
 request:StudioRequest;
 track?(work:Promise<void>):Promise<void>;
 flushWrites():Promise<void>;
 command(path:string,body:Record<string,unknown>):Promise<StandardState>;
 preferences(value:Record<string,unknown>):Promise<void>;
 playback(operation:{type:'pause'}|{type:'seek';time:number}):void;
 exports?:ReturnType<typeof createExportTask<StandardState>>;
 fail(error:unknown):void;
 pointMarker(active:boolean):void;
}

/** Renderer-specific data enters the shared marker and export interactions here.
 * Notes are written in the To Agent row or on the picture; a marker clicked on the
 * picture or the timeline opens in place, and 修改单 keeps the full form. */

/** Host locations: originals and export artifacts, and the key for session-scoped UI memory. */
export interface StandardStudioUrls {storageKey:string;asset(reference:{$asset:string}):string;exportArtifact(id:string):string}

export function useStandardDialogs({state,locked,active,proMode=false,actions,getTime,runtime,urls,features}:{state:StandardState;locked:boolean;active:boolean;proMode?:boolean;actions:StandardDialogActions;getTime():number;runtime:StandardWorkRuntime;urls:StandardStudioUrls;features:Pick<StudioFeatures,'assets'|'agent'|'comments'>}){
 const {text}=useStudioI18n();
 const [selected,setSelected]=useState<AiMarkerServices['selected']>([]),selection=useRef(selected);selection.current=selected;
 const writeSelection=(next:typeof selected)=>{selection.current=next;setSelected(next);};
 const contextKey=`${state.buildId}:${state.generation}`;
 const marker=useMarkerInteraction({document:state.document,buildId:state.buildId,contextKey,enabled:markersEnabled(features),
  model:{list:document=>listStandardMarkerData(document,state.schema),update:(document,updates)=>editStandardMarkers(document,state.schema,updates),
   drag:(document,selection,mode)=>createProjectedMarkerDrag(document.settings.duration,listStandardMarkerData(document,state.schema).markers,selection,undefined,mode)},
  selection:{read:()=>selection.current,write:writeSelection},selected,locked,label:text('AI 标记'),
  pause:()=>actions.playback({type:'pause'}),seek:time=>actions.playback({type:'seek',time}),getTime,
  error:actions.fail,command:body=>actions.command('markers',body),
 });
 const data=useMemo(()=>({...marker.data,markers:marker.timeMarkers,revision:state.document.revision}),[marker.data,marker.timeMarkers,state.document.revision]);
 const [expanded,setExpanded]=useState<string>(),[quick,setQuick]=useState<QuickEditAnchor&{n:number}>(),quickCount=useRef(0);
 useEffect(()=>{if(expanded&&!data.markers.some(item=>item.id===expanded))setExpanded(undefined);if(quick&&!data.markers.some(item=>item.id===quick.id))setQuick(undefined);},[data,expanded,quick]);
 const [dockRequest,setDockRequest]=useState<{tab:DockTab;nonce:number}>();
 const showNotes=()=>setDockRequest(current=>({tab:'notes',nonce:(current?.nonce??0)+1}));
 const [pending,setPending]=useState<PendingAnchor>(),[focusRequest,setFocusRequest]=useState(0);
 const sketch=useMarkerSketch({compositionSize:state.document.settings,now:getTime});
 const wasActive=useRef(active);
 useEffect(()=>{
  if(active&&!wasActive.current&&!sketch.editingMarker)sketch.reset('pick');
  if(!active&&wasActive.current&&!sketch.editingMarker)sketch.reset('pick');
  wasActive.current=active;
 },[active,sketch.editingMarker]);
 const focusInput=()=>setFocusRequest(value=>value+1);
 const nextNumber=()=>Math.max(Number((state.document as {markerSequence?:number}).markerSequence??0),...[...data.markers,...notes.markers].map(item=>item.number??0))+1;
 const [exportOpen,setExportOpen]=useState(false),[exportTime,setExportTime]=useState(0);
 const preview=useMemo(()=>createAssetPreviewLoader((path,signal)=>actions.request(path,undefined,{signal})),[actions.request]);
 const latest=useRef(state);latest.current=state;
 const captureFrame=useMemo(()=>deferMarkerFrameCapture(actions.request,()=>({buildId:latest.current.buildId,revision:latest.current.document.revision,width:latest.current.document.settings.width})),[actions.request]);
 // Screenshots and attachment previews are originals the host stores; without assets there are none.
 const access={preview:features.assets?preview:undefined,captureFrame:features.assets?captureFrame:undefined,assetUrl:urls.asset};
 const notes=useMarkerNotes({state,enabled:markersEnabled(features),captureFrames:!features.comments,draft:pending,capture:captureFrame,command:body=>actions.command('markers',body),track:actions.track});
 const savePending=async()=>{if(!await marker.savePending())return false;try{await notes.flush();return true;}catch(error){actions.fail(error);return false;}};
 const prepareArchive=()=>prepareProjectArchive(()=>marker.saveDetailsForArchive(id=>{if(id)setExpanded(id);showNotes();}),()=>notes.flush(note=>{
  actions.playback({type:'pause'});actions.playback({type:'seek',time:note.start});showNotes();
 }),actions.flushWrites);
 const displayMarkers=useMemo(()=>notes.markers.length?[...marker.displayMarkers,...notes.markers.filter(item=>!state.document.timeMarkers?.[item.id])]:marker.displayMarkers,[marker.displayMarkers,notes.markers,state.document]);
 useEffect(()=>{const next=selection.current.filter(ref=>displayMarkers.some(marker=>marker.id===ref.id));if(next.length!==selection.current.length)writeSelection(next);},[displayMarkers]);
 const openNote=(id:string)=>{setExpanded(id);showNotes();};
 useEffect(()=>{if(marker.markerEditor?.id&&marker.markerEditor.pinned!==false&&!marker.timeMarkers.some(item=>item.id===marker.markerEditor?.id&&item.intent?.kind==='pro-edit'))openNote(marker.markerEditor.id);},[marker.markerEditor?.id,marker.markerEditor?.pinned]);
 /** A marker opens its card; a point waits for its note; otherwise the row takes focus. */
 const editMarker=async(id?:string,anchor?:MarkerAnchor,at=getTime(),forPro=proMode)=>{
  if(locked)return;
  actions.playback({type:'pause'});
  if(id){marker.selectMarker(id);openNote(id);return;}
  if(forPro&&anchor){setPending({...anchor,time:at,number:nextNumber(),color:'#df783e',proSplit:true});return;}
  if(forPro){setPending(undefined);await marker.addMarker({time:at,anchor,intent:{kind:'pro-edit'}});return;}
  // A picked place opens its note on the picture; otherwise To Agent takes focus.
  if(anchor){setPending({...anchor,time:at,number:nextNumber(),color:marker.creationColor});return;}
  setPending(undefined);focusInput();
 };
 const cancelPending=()=>setPending(undefined);
 /** Switching the type of the note being written also makes it the type of the next one. */
 const setType=(color:string)=>{marker.setCreationColor(color);setPending(current=>current&&{...current,color});};
 /** Clicking into To Agent starts a note at the current moment; it shows on the timeline until sent or dropped. */
 const beginNote=()=>{if(locked||pending)return;actions.playback({type:'pause'});setPending({time:getTime(),number:nextNumber(),color:marker.creationColor});};
 const beginTimelineNote=(time:number,anchor:DOMRect)=>{
  if(locked)return;actions.playback({type:'pause'});actions.playback({type:'seek',time});
  setPending({time,number:nextNumber(),color:marker.creationColor,timelineAnchor:{x:anchor.left+anchor.width/2,y:anchor.bottom}});
 };
 const createNote=async({notes:comment,attachments,start,duration=0,onResolve='delete',proControls}:AgentNote)=>{
  if(locked||!await marker.savePending())throw new Error(text('当前不能编辑'));
  actions.playback({type:'pause'});
  const id=randomUuid(),at=start??pending?.time??getTime();
  const point=markerAnchorFrom(pending);
  const isPro=Boolean(pending?.proSplit);
  notes.submit({id,timeSpace:'project',start:at,...(!isPro&&duration>0?{end:at+duration}:{}),number:pending?.number??nextNumber(),
   label:isPro?'Pro':text('AI 标记'),notes:comment,
   color:isPro?'#df783e':pending?.color??marker.creationColor,origin:'user',onResolve:isPro?'delete':onResolve,
   ...(isPro?{intent:{kind:'pro-edit',...(proControls?.length?{controls:proControls}:{})}}:{}),
   ...(point?{anchor:point}:{})},attachments);
  writeSelection([{id,occurrenceTime:at}]);
  setPending(undefined);
  if(!isPro)actions.pointMarker(false);
  actions.playback({type:'seek',time:at});
 };
 const editSketch=(id:string)=>{
  if(locked)return;
  const target=displayMarkers.find(item=>item.id===id);
  if(!target||target.timeSpace!=='project')return;
  actions.playback({type:'pause'});
  if(target.start!==undefined)actions.playback({type:'seek',time:target.start});
  setPending(undefined);setQuick(undefined);setExpanded(undefined);marker.closeMarkerEditor();
  sketch.startEditing(target);
 };
 const submitSketch=async(note:AgentNote)=>{
  if(locked||!await marker.savePending())throw new Error(text('当前不能编辑'));
  actions.playback({type:'pause'});
  if(sketch.editingMarker){
   await saveEditedSketchMarker({
    marker:sketch.editingMarker,note,compositionSize:state.document.settings,
    captureFrame:features.assets?captureFrame:undefined,captureFrames:!features.comments,
    command:body=>actions.command('markers',body),revision:state.document.revision,
   });
   sketch.reset('pick');
   if(!proMode)actions.pointMarker(false);
   return;
  }
  // A sketch belongs to the frame it was started on, wherever the playhead is now.
  const id=randomUuid(),at=note.start??sketch.startedAt??getTime();
  const nextSketch=note.sketch?.items.length?note.sketch:undefined;
  const point=sketchAnchorBounds(nextSketch,state.document.settings);
  const isPro=proMode;
  notes.submit({id,timeSpace:'project',start:at,...(!isPro&&(note.duration??0)>0?{end:at+(note.duration??0)}:{}),
   number:nextNumber(),label:isPro?'Pro':text('AI 标记'),notes:note.notes,
   color:isPro?'#df783e':note.color??marker.creationColor,origin:'user',onResolve:isPro?'delete':note.onResolve??'delete',
   ...(isPro?{intent:{kind:'pro-edit',...(note.proControls?.length?{controls:note.proControls}:{})}}:{}),
   ...(point?{anchor:point}:{}),...(nextSketch?{sketch:nextSketch}:{})},note.attachments);
  writeSelection([{id,occurrenceTime:at}]);
  sketch.reset('pick');
  if(!isPro)actions.pointMarker(false);
  actions.playback({type:'seek',time:at});
 };
 const cancelSketch=()=>{
  const wasEditing=Boolean(sketch.editingMarker);
  sketch.reset('pick');
  setPending(undefined);
  if(!proMode&&!wasEditing)actions.pointMarker(false);
 };
 const openExport=async()=>{if(!await savePending())return;actions.playback({type:'pause'});setPending(undefined);setExportTime(getTime());setExportOpen(true);};
 const aiMarkers:AiMarkerServices={request:actions.request,active,locked,creationColor:marker.creationColor,markers:displayMarkers,pendingSaves:notes.saves,selected:marker.displaySelection,
  markerAgentDecides:state.uiPreferences?.markerAgentDecides,setMarkerAgentDecides:enabled=>actions.preferences({markerAgentDecides:enabled}),
  showCanvas:marker.showCanvas,showTimeline:marker.showTimeline,setShowCanvas:marker.setShowCanvas,setShowTimeline:marker.setShowTimeline,
  add:(location,anchor)=>{
   if(!location.intent&&location.time!==undefined&&anchor){beginTimelineNote(location.time,anchor);return Promise.resolve();}
   return marker.addMarker(location,anchor);
  },select:marker.selectMarker,setSelected:marker.setSelected,
  open:(id,anchor,mode='pin')=>{
   if(displayMarkers.some(item=>item.id===id&&item.intent?.kind==='pro-edit')){marker.showMarker(id,anchor,'pin');return;}
   // A click opens the marker where it stands, growing out of the clicked mark's plate.
   if(mode==='pin'){marker.keepMarker();if(marker.markerEditor?.pinned===false)marker.setMarkerEditor(undefined);
    if(locked)return;actions.playback({type:'pause'});setQuick({...quickEditAnchor(id,anchor),n:++quickCount.current});}
   else if(!expanded&&!pending)marker.showMarker(id,anchor,'hover');
  },leave:marker.leaveMarker,
  commit:(markers,revision)=>actions.command('markers',{operation:'upsert',markers,expectedRevision:revision}),error:actions.fail,manage:showNotes,
  editingSketchId:sketch.editingMarker?.id,editSketch};
 const quickMarker=quick&&data.markers.find(item=>item.id===quick.id);
 const overlays=<>
  {pending?.timelineAnchor&&<PendingTimelineNote key={`${pending.time}:${pending.number}`} pending={pending} locked={locked} types={data.types} onTypeChange={setType} onCancelPending={cancelPending} submit={createNote} access={access}/>}
  {quick&&quickMarker&&<MarkerQuickEdit key={quick.n} marker={quickMarker} anchor={quick} types={data.types} revision={state.document.revision} locked={locked}
   command={actions.command} access={access} close={()=>setQuick(current=>current?.n===quick.n?undefined:current)}/>}
  {marker.markerEditor?.pinned===false&&!expanded&&<TimeMarkerEditor markerData={data} target={marker.markerEditor} time={getTime()} locked={locked}
   close={marker.closeMarkerEditor} select={marker.selectMarker} command={actions.command} preview={preview}
   assetUrl={urls.asset} onKeep={marker.keepMarker} onLeave={marker.leaveMarker} onPin={marker.pinMarker}
   navigate={()=>{marker.setMarkerEditor(undefined);showNotes();}}/>}
  {actions.exports&&<StandardExportPanel state={state} runtime={runtime} urls={urls} request={actions.request} task={actions.exports}
    open={exportOpen} setOpen={setExportOpen} time={exportTime} fail={actions.fail}/>}
 </>;
 return {savePending,prepareArchive,hasPendingMarker:()=>Boolean(pending||sketch.dirty||sketch.editingMarker||marker.hasActiveGesture()||marker.markerCreation),hasMarkerDraft:()=>Boolean(pending||quick||expanded||sketch.editingMarker||sketch.dirty||(active&&sketch.tool!=='pick')||marker.markerEditor),retryTarget:notes.retryTarget,closeMarkerEditor:()=>{marker.closeMarkerEditor();setExpanded(undefined);setPending(undefined);setQuick(undefined);sketch.reset('pick');},overlays,aiMarkers,data,marker,markerDrag:marker.drag,markerBusy:marker.moving||Boolean(marker.markerCreation),creationColor:marker.creationColor,adding:marker.addingMarker,
  editMarker,openManager:showNotes,openExport,open:exportOpen,sketch,submitSketch,cancelSketch,
  // Deselecting never pauses playback.
  clearSelection:()=>{if(selection.current.length)writeSelection([]);},expanded,setExpanded,dockRequest,pending,cancelPending,beginNote,upcoming:{number:nextNumber(),color:marker.creationColor},types:data.types,setType,createNote,focusRequest,focusInput,
  access};
}
