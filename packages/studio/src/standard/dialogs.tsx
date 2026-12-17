import {useEffect,useMemo,useRef,useState} from 'react';
import type {StandardState} from '@motionharness/core/standard-viewport';
import {editStandardMarkers,listStandardMarkerData} from '@motionharness/core/composition-markers';
import type {MarkerAnchor} from '@motionharness/sdk';
import {useMarkerInteraction} from '../studio/useMarkerInteraction.js';
import {createProjectedMarkerDrag} from '../studio/marker-drag.js';
import type {AiMarkerServices} from '../studio/ai-markers.js';
import {lazyFeature} from '../studio/lazy-feature.js';
import type {StudioRequest} from '../studio/transport.js';
import {createAssetPreviewLoader} from '../studio/asset-preview.js';
import type {StudioExportIntegration} from '../studio/export-actions.js';
import type {createExportTask} from '../studio/export-task.js';
import {useStudioI18n} from '../lib/i18n.js';
import {TimeMarkerEditor} from '../components/markers/deferred.js';
import type {StandardWorkRuntime} from './runtime.js';
import {markersEnabled,type StudioFeatures} from '../studio/studio-features.js';
import {useMarkerWorkflow} from '../studio/useMarkerWorkflow.js';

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

export interface StandardStudioUrls {storageKey:string;asset(reference:{$asset:string}):string;exportArtifact(id:string):string}

export function useStandardDialogs({exportIntegration,state,locked,active,proMode=false,actions,getTime,runtime,urls,features}:{exportIntegration?:StudioExportIntegration;state:StandardState;locked:boolean;active:boolean;proMode?:boolean;actions:StandardDialogActions;getTime():number;runtime:StandardWorkRuntime;urls:StandardStudioUrls;features:Pick<StudioFeatures,'assets'|'agent'|'comments'>}){
 const {text}=useStudioI18n();
 const [selected,setSelected]=useState<AiMarkerServices['selected']>([]),selection=useRef(selected);selection.current=selected;
 const writeSelection=(next:typeof selected)=>{selection.current=next;setSelected(next);};
 const contextKey=`${state.buildId}:${state.generation}`;
 const pause=()=>actions.playback({type:'pause'}),seek=(time:number)=>actions.playback({type:'seek',time});
 const marker=useMarkerInteraction({document:state.document,buildId:state.buildId,contextKey,enabled:markersEnabled(features),
  model:{list:document=>listStandardMarkerData(document,state.schema),update:(document,updates)=>editStandardMarkers(document,state.schema,updates),
   drag:(document,selection,mode)=>createProjectedMarkerDrag(document.settings.duration,listStandardMarkerData(document,state.schema).markers,selection,undefined,mode)},
  selection:{read:()=>selection.current,write:writeSelection},selected,locked,label:text('AI 标记'),
  pause,seek,getTime,error:actions.fail,command:body=>actions.command('markers',body),
 });
 const data=useMemo(()=>({...marker.data,markers:marker.timeMarkers,revision:state.document.revision}),[marker.data,marker.timeMarkers,state.document.revision]);
 const [expanded,setExpanded]=useState<string>();
 useEffect(()=>{if(expanded&&!data.markers.some(item=>item.id===expanded))setExpanded(undefined);},[data,expanded]);
 const [exportOpen,setExportOpen]=useState(false),[exportTime,setExportTime]=useState(0);
 const preview=useMemo(()=>createAssetPreviewLoader((path,signal)=>actions.request(path,undefined,{signal})),[actions.request]);
 const selectAndSeek=({id,at}:{id:string;at:number})=>{writeSelection([{id,occurrenceTime:at}]);seek(at);};
 const workflow=useMarkerWorkflow({
  state,marker,enabled:markersEnabled(features),active,proMode,locked,features,request:actions.request,track:actions.track,
  getTime,pause,seek,setPointing:actions.pointMarker,command:body=>actions.command('markers',body),overlayCommand:actions.command,
  assetUrl:urls.asset,preview,gateAssets:true,reportError:actions.fail,expanded,setExpanded,blockHoverWhenPending:true,
  onNoteSubmitted:selectAndSeek,onSketchCreated:selectAndSeek,
  onCancelSketch:wasEditing=>{if(!proMode&&!wasEditing)actions.pointMarker(false);},
 });
 useEffect(()=>{const next=selection.current.filter(ref=>workflow.displayMarkers.some(item=>item.id===ref.id));if(next.length!==selection.current.length)writeSelection(next);},[workflow.displayMarkers]);
 const openNote=(id:string)=>{setExpanded(id);workflow.showNotes();};
 useEffect(()=>{if(marker.markerEditor?.id&&marker.markerEditor.pinned!==false&&!marker.timeMarkers.some(item=>item.id===marker.markerEditor?.id&&item.intent?.kind==='pro-edit'))openNote(marker.markerEditor.id);},[marker.markerEditor?.id,marker.markerEditor?.pinned]);
 const editMarker=async(id?:string,anchor?:MarkerAnchor,at=getTime(),forPro=proMode)=>{
  if(locked)return;
  pause();
  if(id){marker.selectMarker(id);openNote(id);return;}
  if(forPro&&anchor){workflow.setPending({...anchor,time:at,number:workflow.nextNumber(),color:'#df783e',proSplit:true});return;}
  if(forPro){workflow.setPending(undefined);await marker.addMarker({time:at,anchor,intent:{kind:'pro-edit'}});return;}
  if(anchor){workflow.setPending({...anchor,time:at,number:workflow.nextNumber(),color:marker.creationColor});return;}
  workflow.setPending(undefined);workflow.focusInput();
 };
 const beginNote=()=>{if(locked||workflow.pending)return;pause();workflow.setPending({time:getTime(),number:workflow.nextNumber(),color:marker.creationColor});};
 const beginTimelineNote=(time:number,anchor:DOMRect)=>{
  if(locked)return;pause();seek(time);
  workflow.setPending({time,number:workflow.nextNumber(),color:marker.creationColor,timelineAnchor:{x:anchor.left+anchor.width/2,y:anchor.bottom}});
 };
 const openExport=async()=>{if(!await workflow.savePending())return;pause();workflow.setPending(undefined);setExportTime(getTime());setExportOpen(true);};
 const aiMarkers:AiMarkerServices={request:actions.request,active,locked,creationColor:marker.creationColor,markers:workflow.displayMarkers,pendingSaves:workflow.notes.saves,selected:marker.displaySelection,
  markerAgentDecides:state.uiPreferences?.markerAgentDecides,setMarkerAgentDecides:enabled=>actions.preferences({markerAgentDecides:enabled}),
  showCanvas:marker.showCanvas,showTimeline:marker.showTimeline,setShowCanvas:marker.setShowCanvas,setShowTimeline:marker.setShowTimeline,
  add:(location,anchor)=>{
   if(!location.intent&&location.time!==undefined&&anchor){beginTimelineNote(location.time,anchor);return Promise.resolve();}
   return marker.addMarker(location,anchor);
  },select:marker.selectMarker,setSelected:marker.setSelected,open:workflow.openMarker,leave:marker.leaveMarker,
  commit:(markers,revision)=>actions.command('markers',{operation:'upsert',markers,expectedRevision:revision}),error:actions.fail,manage:workflow.showNotes,
  editingSketchId:workflow.sketch.editingMarker?.id,editSketch:workflow.editSketch};
 const overlays=<>
  {workflow.markerOverlays}
  {marker.markerEditor?.pinned===false&&!expanded&&<TimeMarkerEditor markerData={data} target={marker.markerEditor} time={getTime()} locked={locked}
   close={marker.closeMarkerEditor} select={marker.selectMarker} command={actions.command} preview={preview}
   assetUrl={urls.asset} onKeep={marker.keepMarker} onLeave={marker.leaveMarker} onPin={marker.pinMarker}
   navigate={()=>{marker.setMarkerEditor(undefined);workflow.showNotes();}}/>}
  {actions.exports&&<StandardExportPanel {...exportIntegration} state={state} runtime={runtime} urls={urls} request={actions.request} task={actions.exports}
   open={exportOpen} setOpen={setExportOpen} time={exportTime} fail={actions.fail}/>}
 </>;
 return {savePending:workflow.savePending,prepareArchive:()=>workflow.prepareMarkerArchive(actions.flushWrites),hasPendingMarker:workflow.hasPendingMarker,hasMarkerDraft:workflow.hasMarkerDraft,
  retryTarget:workflow.notes.retryTarget,
  closeMarkerEditor:()=>{marker.closeMarkerEditor();setExpanded(undefined);workflow.setPending(undefined);workflow.setQuick(undefined);workflow.sketch.reset('pick');},
  overlays,aiMarkers,data,marker,markerDrag:marker.drag,markerBusy:marker.moving||Boolean(marker.markerCreation),creationColor:marker.creationColor,adding:marker.addingMarker,
  editMarker,openManager:workflow.showNotes,openExport,open:exportOpen,sketch:workflow.sketch,submitSketch:workflow.submitSketch,cancelSketch:workflow.cancelSketch,
  clearSelection:()=>{if(selection.current.length)writeSelection([]);},expanded,setExpanded,dockRequest:workflow.dockRequest,pending:workflow.pending,cancelPending:workflow.cancelPending,
  beginNote,upcoming:{number:workflow.nextNumber(),color:marker.creationColor},types:data.types,setType:workflow.setType,createNote:workflow.submitNote,
  focusRequest:workflow.focusRequest,focusInput:workflow.focusInput,access:workflow.access};
}
