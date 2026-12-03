import { randomUuid } from '@motionharness/core/browser-crypto';
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {CompositionMarkerData,ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {MarkerUpdate} from '@motionharness/sdk';
import {MARKER_COLORS} from '../components/markers/MarkerToken.js';

const creationColorKey = 'mh.studio.marker-color';
/** The colour a new marker takes is remembered in this browser, if it is still in the palette. */
export function readCreationColor(): string {
  try {
    const stored = localStorage.getItem(creationColorKey);
    if (stored && MARKER_COLORS.some(color => color.value === stored)) return stored;
  } catch { /* Storage is optional. */ }
  return MARKER_COLORS[0].value;
}
function writeCreationColor(color: string) {
  if (!MARKER_COLORS.some(entry => entry.value === color)) return;
  try { localStorage.setItem(creationColorKey, color); } catch { /* Storage is optional. */ }
}
import {markerTimeAt,type MarkerEditorTarget} from './marker-occurrence.js';
import {createMarkerCreation,type MarkerCreation} from './marker-creation.js';
import {movedMarkerSelection,type createMarkerDragModel,type MarkerDragMode} from './marker-drag.js';
import type {MarkerSelection} from './session.js';
import type {MarkerLocation} from './ai-markers.js';
import {useStudioScope} from './scope.js';
import {useTimelineDragCommit} from './timeline-drag.js';

type MarkerDocument=Pick<CompositionDocument,'revision'|'timeMarkers'>;
export interface MarkerModel<D extends MarkerDocument> {
 list(document:D):CompositionMarkerData;
 update(document:D,updates:MarkerUpdate[]):D;
 drag(document:D,selection:readonly MarkerSelection[],mode?:MarkerDragMode):ReturnType<typeof createMarkerDragModel>;
}
/** Shared creation, selection, drafts, hover and drag lifecycle. Only projection
 * and validation depend on the authored document; both adapters use the kernel. */
const emptyMarkers:CompositionMarkerData={markers:[],types:{}};
export function useMarkerInteraction<D extends MarkerDocument>({document,buildId,contextKey,model,selection,selected,locked,label,pause,seek,getTime,error,command,onCreate,enabled=true}:{
 document:D;buildId:string;contextKey:string;model:MarkerModel<D>;enabled?:boolean;
 selection:{read():readonly MarkerSelection[];write(markers:MarkerSelection[]):void};selected:readonly MarkerSelection[];
 locked:boolean;label:string;pause():void;seek(time:number):void;getTime():number;error(message:string):void;
 command(body:Record<string,unknown>):Promise<{document:D}>;
 onCreate?(marker:ListedTimeMarker,location:MarkerLocation,time?:number):void;
}) {
  const scope=useStudioScope();
  const [creationColor, setCreationColor] = useState<string>(readCreationColor);
  useEffect(() => { writeCreationColor(creationColor); }, [creationColor]);
  const [addingMarker, setAddingMarker] = useState(false);
  const [showCanvas,setShowCanvas]=useState(true),[showTimeline,setShowTimeline]=useState(true);
  const [markerCreation,setMarkerCreation]=useState<MarkerCreation<D>>();
  const creationRef=useRef<MarkerCreation<D>|undefined>(undefined);
  const creationSelection=useRef<string|undefined>(undefined);
  const latest=useRef({document,buildId,model,command});latest.current={document,buildId,model,command};
  const addingMarkerRef = useRef(false);
  const [markerEditor, setMarkerEditor] = useState<MarkerEditorTarget>();
  const editorTarget=useRef(markerEditor);editorTarget.current=markerEditor;
  const editorSave=useRef<(()=>Promise<boolean>)|undefined>(undefined);
  const registerMarkerSave=(save:()=>Promise<boolean>)=>{editorSave.current=save;return()=>{if(editorSave.current===save)editorSave.current=undefined;};};
  const savePending=async()=>!editorSave.current||await editorSave.current();
  const saveDetailsForArchive=async(reveal:(id?:string)=>void)=>{
    const creation=creationRef.current;
    if(creation){
      // Joining the current save is safe. A failed creation needs the user's
      // retry, including when its editor was hidden before the archive request.
      if(creation.saving)await creation.save().catch(()=>undefined);
      if(!creation.saved&&!latest.current.document.timeMarkers?.[creation.marker.id]){
        const {id,start}=creation.marker;
        pause();if(start!==undefined)seek(start);
        setMarkerEditor(current=>({...((current?.id===id)?current:{}),id,pinned:true,focusNotes:true}));
        reveal(id);throw new Error('AI 标记尚未保存，请重试。');
      }
    }
    const ok=await savePending();
    if(!ok)reveal(editorTarget.current?.id);
    return ok;
  };
  const replaceMarkerEditor=(next?:MarkerEditorTarget)=>{
    const previous=editorTarget.current;
    if(previous&&previous.pinned!==false&&(previous.id!==next?.id||previous.view!==next?.view)&&editorSave.current){
      void editorSave.current().then(ok=>{if(ok&&editorTarget.current===previous)setMarkerEditor(next);});
    }else setMarkerEditor(next);
  };
  const hoverTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const clearHover=()=>{clearTimeout(hoverTimer.current);hoverTimer.current=undefined;};
  useEffect(()=>()=>clearHover(),[]);
  const leaveMarker=()=>{clearHover();hoverTimer.current=setTimeout(()=>setMarkerEditor(current=>current?.pinned===false?undefined:current),180);};
  const showMarker=(id:string,anchor:DOMRect,mode:'hover'|'pin'='pin')=>{
    clearHover();
    if(mode==='hover')hoverTimer.current=setTimeout(()=>setMarkerEditor(current=>current&&current.pinned!==false?current:{id,anchor,pinned:false}),280);
    else replaceMarkerEditor({id,anchor,pinned:true});
  };
  const pinMarker=()=>{clearHover();setMarkerEditor(current=>current?{...current,pinned:true}:current);};
  const [draft,setDraft]=useState<{markers:ListedTimeMarker[];selection:MarkerSelection[];delta:number;updates:MarkerUpdate[]}>();
  const [moved,setMoved]=useState<{selection:readonly MarkerSelection[];delta:number;context:string}>();
  const gesture=useRef<{document:D;model:ReturnType<typeof createMarkerDragModel>;latest:NonNullable<typeof draft>;mode:MarkerDragMode}|undefined>(undefined);
  const cancelDrag=()=>{gesture.current=undefined;setDraft(undefined);};
  const commit=useTimelineDragCommit({revision:document.revision,context:contextKey,disabled:locked||!enabled,
    clear:cancelDrag,error:cause=>error(String(cause))});
  const moving=commit.pending;
  const data=useMemo(()=>enabled?model.list(document):emptyMarkers,[enabled,document,contextKey]);
  const {markers:savedMarkers}=data;
  const timeMarkers=useMemo(()=>markerCreation&&!savedMarkers.some(marker=>marker.id===markerCreation.marker.id)
    ? [...savedMarkers,markerCreation.marker]:savedMarkers,[savedMarkers,markerCreation?.marker]);
  useEffect(()=>{
    if(!moved)return;
    // Studio synchronizes its session in a passive effect. Restore selection
    // afterwards, using the latest occurrences if another edit arrived first.
    if(moved.context===(contextKey)){
      selection.write(movedMarkerSelection(timeMarkers,moved.selection,moved.delta));
    }
    setMoved(undefined);
  },[moved,timeMarkers,contextKey]);
  const selectedMarkerId = selected[0]?.id;
  const selectedMarkerColor = timeMarkers.find(item => item.id === selectedMarkerId)?.color;
  useEffect(() => { if (selectedMarkerColor) setCreationColor(selectedMarkerColor); }, [selectedMarkerId, selectedMarkerColor]);
  const selectMarker = (id:string, at?:number, toggle=false) => {
    if(creationRef.current)creationSelection.current=id;
    if(id===creationRef.current?.marker.id&&!document.timeMarkers?.[id]){pause();if(at!==undefined)seek(at);return;}
    const current = selection.read();
    const reference = {id, ...(at === undefined ? {} : {occurrenceTime:at})};
    const matches=(item:MarkerSelection)=>item.id===id&&(at===undefined||item.occurrenceTime===undefined||item.occurrenceTime===at);
    const markers = toggle
      ? current.some(matches)
        ? current.filter(item => !matches(item))
        : [...current, reference]
      : [reference];
    selection.write(markers);
    pause(); if (at !== undefined) seek(at);
    if(toggle){clearHover();replaceMarkerEditor(undefined);}
  };
  const openCreatedMarker=(id:string,at?:number,requestedAnchor?:DOMRect)=>{
    selectMarker(id,at);
    const root=scope?.root.current??globalThis.document;
    const element=Array.from(root.querySelectorAll<HTMLElement>('[data-time-marker-id]')).find(element=>element.dataset.timeMarkerId===id&&element.getClientRects().length);
    const anchor=requestedAnchor??element?.getBoundingClientRect()??root.querySelector('[data-telemetry-id="markers.add"]')?.getBoundingClientRect()??new DOMRect(Math.max(16,window.innerWidth/2-160),window.innerHeight-100,14,18);
    clearHover();replaceMarkerEditor({id,anchor,pinned:true,focusNotes:true});
  };
  const addMarker = async (location:MarkerLocation,anchor?:DOMRect) => {
    if (!enabled || locked || addingMarkerRef.current) return;
    const at = location.time??(!location.target||location.target.kind==='instance'?getTime():undefined), id = randomUuid();
    addingMarkerRef.current = true; setAddingMarker(true); pause();
    try {
      if(editorSave.current&&!await editorSave.current())return;
      const marker:MarkerUpdate = {id,timeSpace:at===undefined?'object':'project',
        ...(at===undefined?{}:{start:at}),label,color:creationColor,origin:'user',onResolve:'delete',
        ...(location.intent?{intent:location.intent,label:'Pro',color:'#df783e'}:{}),
        ...(location.target?{target:location.target}:{}),...(location.anchor?{anchor:location.anchor}:{})};
      const current=latest.current;
      const preview=current.model.update(current.document,[marker]);
      const optimistic=current.model.list(preview).markers.find(item=>item.id===id)!;
      const creation=createMarkerCreation<D>(optimistic,{
        read:()=>({document:latest.current.document,buildId:latest.current.buildId}),
        submit:()=>latest.current.command({operation:'upsert',markers:[marker]}),
        changed:next=>{if(creationRef.current===next)setMarkerCreation({...next});},
      });
      creationRef.current=creation;creationSelection.current=id;setMarkerCreation({...creation});if(at!==undefined)seek(at);
      onCreate?.(optimistic,location,at);
      clearHover();
      const root=scope?.root.current??globalThis.document;
      setMarkerEditor({id,candidateTarget:location.candidateTarget,anchor:anchor??root.querySelector('[data-telemetry-id="markers.add"]')?.getBoundingClientRect(),pinned:true,focusNotes:true});
      await creation.save();error('');
    } catch (cause) { error(String(cause)); }
    finally { addingMarkerRef.current = false; setAddingMarker(false); }
  };
  const addTimelineMarker=(requestedTime?:number)=>addMarker({time:requestedTime??getTime()});
  useLayoutEffect(()=>{
    if(!markerCreation)return;
    const root=scope?.root.current??globalThis.document;
    const element=Array.from(root.querySelectorAll<HTMLElement>('[data-time-marker-id]')).find(element=>element.dataset.timeMarkerId===markerCreation.marker.id&&element.getClientRects().length);
    if(element){const anchor=element.getBoundingClientRect();setMarkerEditor(current=>current?.id===markerCreation.marker.id?{...current,anchor}:current);}
  },[markerCreation?.marker.id]);
  useEffect(()=>{
    if(!markerCreation)return;
    const saved=savedMarkers.find(marker=>marker.id===markerCreation.marker.id);
    if(!saved&&(!markerCreation.saved||document.revision<markerCreation.saved.revision))return;
    if(saved&&editorTarget.current?.id===saved.id&&creationSelection.current===saved.id){
      const at=markerCreation.marker.start===undefined?undefined:markerTimeAt(saved,markerCreation.marker.start);
      // A save acknowledgement must not seek back after the user moved on.
      selection.write([{id:saved.id,...(at===undefined?{}:{occurrenceTime:at})}]);
    }
    creationSelection.current=undefined;
    creationRef.current=undefined;setMarkerCreation(undefined);
  },[markerCreation,document,savedMarkers]);
  const drag={
    active:Boolean(draft),
    begin(id:string,at:number,additive=false,mode:MarkerDragMode='move'){
      if(!enabled||locked||gesture.current||commit.isPending()||creationRef.current)return false;
      try{
        clearHover();setMarkerEditor(current=>current?.pinned===false?undefined:current);
        const current=selection.read();
        const references=mode==='end'?[{id,occurrenceTime:at}]:current.some(ref=>ref.id===id)?[...current.filter(ref=>ref.id!==id),{id,occurrenceTime:at}]:[...(additive?current:[]),{id,occurrenceTime:at}];
        const dragModel=model.drag(document,references,mode),latest={markers:timeMarkers,selection:references,...dragModel.move(0)};
        gesture.current={document,model:dragModel,latest,mode};setDraft(latest);pause();
        selection.write(references);return true;
      }catch(cause){error(String(cause));return false;}
    },
    move(delta:number){const active=gesture.current;if(!active)return;try{
      const plan=active.model.move(delta),preview=model.update(active.document,plan.updates);
      const markers=model.list(preview).markers,latest={...plan,markers,selection:movedMarkerSelection(markers,active.model.selection,active.mode==='end'?0:plan.delta)};
      active.latest=latest;setDraft(latest);
    }catch(cause){cancelDrag();error(String(cause));}},
    async finish(){const active=gesture.current;gesture.current=undefined;if(!active||Math.abs(active.latest.delta)<1e-9){setDraft(undefined);return;}
      await commit.run(async()=>{
        const updated=await command({operation:'upsert',markers:active.latest.updates,expectedRevision:active.document.revision});
        error('');return updated.document.revision;
      },active.document.revision,()=>setMoved({selection:active.model.selection,delta:active.mode==='end'?0:active.latest.delta,context:contextKey}));
    },
    cancel:cancelDrag,
  };
  const beginMarkerMarquee=()=>{pause();clearHover();setMarkerEditor(current=>current?.pinned===false?undefined:current);};
  const finishMarkerMarquee=()=>{clearHover();replaceMarkerEditor(undefined);};
  return {data,creationColor,setCreationColor,addingMarker,markerEditor,markerCreation,setMarkerEditor:replaceMarkerEditor,
    closeMarkerEditor:()=>setMarkerEditor(undefined),registerMarkerSave,savePending,saveDetailsForArchive,
    setSelected:(markers:MarkerSelection[])=>{pause();selection.write(markers);},
    showMarker,selectMarker,beginMarkerMarquee,finishMarkerMarquee,addTimelineMarker,addMarker,timeMarkers,
    showCanvas,showTimeline,setShowCanvas,setShowTimeline,openCreatedMarker,leaveMarker,keepMarker:clearHover,pinMarker,
    drag,moving,hasActiveGesture:()=>Boolean(gesture.current),displayMarkers:draft?.markers??timeMarkers,displaySelection:markerCreation?[{id:markerCreation.marker.id}]:draft?.selection??selected};
}
