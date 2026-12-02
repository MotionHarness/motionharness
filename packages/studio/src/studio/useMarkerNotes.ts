import {useEffect,useMemo,useRef,useState} from 'react';
import type {TimeMarker} from '@motionharness/sdk';
import type {ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {PendingAnchor} from '../components/agent/AgentInput.js';
import type {MarkerAttachmentDraft,MarkerFrameCapture} from './marker-attachments.js';
import {loadMarkerAttachments} from './marker-frame-loader.js';
import {markerAnchorFrom} from './canvas-marker-picker.js';

type State={buildId:string;sourceCurrent?:boolean;document:{revision:number;timeMarkers?:Record<string,unknown>}};
type NoteMarker=Extract<TimeMarker,{timeSpace:'project'}>;
export type PendingMarkerSave={phase:'saving'|'error';error?:string;retry():void};
type Entry={marker:ListedTimeMarker&NoteMarker;status:PendingMarkerSave;run():Promise<void>;work?:Promise<void>};
type Prepared={key:string;controller:AbortController;work:Promise<MarkerAttachmentDraft|undefined>;claimed:boolean};

// Annotation commits may advance the revision while another note is prepared.
// Only a change to the actual picture invalidates its captured context.
function pictureKey(state:State){
 const {revision,timeMarkers,markerTypes,markerSequence,...picture}=state.document as State['document']&{markerTypes?:unknown;markerSequence?:unknown};
 return JSON.stringify([state.buildId,picture]);
}

/** Draft capture overlaps typing. Submitted notes own their bytes and stable ID
 * until one atomic marker/attachment commit succeeds, including a lost receipt. */
export function useMarkerNotes({state,draft,capture,command,track,enabled=true,captureFrames=true}:{
 state:State;draft?:PendingAnchor;capture:MarkerFrameCapture;enabled?:boolean;
 /** Off: notes carry no frame (review comments; the CLI captures one when it pulls them). */
 captureFrames?:boolean;
 command(body:Record<string,unknown>):Promise<unknown>;
 track?(work:Promise<void>):Promise<void>;
}){
 const latest=useRef({state,capture,command,track});latest.current={state,capture,command,track};
 const [entries,setEntries]=useState<Entry[]>([]),items=useRef(entries),mounted=useRef(true);
 const [retryTarget,setRetryTarget]=useState<{id:string}>();
 const prepared=useRef<Prepared|undefined>(undefined),tail=useRef<Promise<void>>(Promise.resolve());
 const notify=()=>{if(mounted.current)setEntries([...items.current]);};
 const key=useMemo(()=>enabled?pictureKey(state):undefined,[enabled,state.buildId,state.document]);
 const prepare=(at:PendingAnchor)=>{
  const signature=JSON.stringify([pictureKey(latest.current.state),at.time,at.x,at.y,at.width,at.height,at.color,at.sketch]);
  if(prepared.current?.key===signature&&!prepared.current.controller.signal.aborted)return prepared.current;
  if(prepared.current&&!prepared.current.claimed)prepared.current.controller.abort();
  const controller=new AbortController();
  const capture=latest.current.capture;
  const work=!captureFrames?Promise.resolve(undefined):loadMarkerAttachments().then(({captureMarkerAttachment})=>controller.signal.aborted?undefined:
   captureMarkerAttachment(capture,at.time,markerAnchorFrom(at),controller.signal,at.color,...(at.sketch?[at.sketch]:[]))).catch(()=>undefined);
  const next:Prepared={key:signature,controller,claimed:false,work};
  prepared.current=next;return next;
 };
 useEffect(()=>{
  if(!enabled||!draft||state.sourceCurrent===false)return;
  const next=prepare(draft);
  return()=>{if(!next.claimed)next.controller.abort();};
 },[enabled,key,state.sourceCurrent,draft?.time,draft?.x,draft?.y,draft?.width,draft?.height,draft?.color,draft?.sketch]);
 useEffect(()=>{
  mounted.current=true;
  return()=>{mounted.current=false;prepared.current?.controller.abort();};
 },[]);
 useEffect(()=>{
  const leave=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
  if(!enabled||!entries.length)return;
  window.addEventListener('beforeunload',leave);
  return()=>window.removeEventListener('beforeunload',leave);
 },[enabled,entries.length]);
 useEffect(()=>{
  if(!items.current.length)return;
  const kept=items.current.filter(entry=>!state.document.timeMarkers?.[entry.marker.id]);
  if(kept.length!==items.current.length){items.current=kept;notify();}
 },[state.document]);

 const submit=(marker:NoteMarker,attachments:MarkerAttachmentDraft[])=>{
  if(!enabled)throw new Error('AI notes are unavailable');
  let version=pictureKey(latest.current.state);
  const at={time:marker.start,number:marker.number??0,color:marker.color??'#169cff',x:marker.anchor?.x,y:marker.anchor?.y,width:marker.anchor?.width,height:marker.anchor?.height,sketch:marker.sketch};
  const region=marker.anchor?.width!==undefined;
  const hasSketch=Boolean(marker.sketch?.items.length);
  let frame=prepare(at);frame.claimed=true;
  // The composer releases its object URLs as soon as Enter returns. Pending
  // saves retain only immutable upload data, never those UI-owned URLs.
  const files=attachments.map(({reference,upload})=>({reference,upload}));
  const entry:Entry={marker:{...marker,stale:false,occurrences:[{start:marker.start,end:marker.end??marker.start}]},
   status:{phase:'saving',retry(){
    if(entry.work||!mounted.current)return;
    version=pictureKey(latest.current.state);
    frame=prepare(at);frame.claimed=true;
    void entry.run();
   }},async run(){
    entry.status={...entry.status,phase:'saving',error:undefined};notify();
    const previous=tail.current;
    const commit=(async()=>{
      const captured=await frame.work;
      await previous;
      if(!mounted.current)return;
      const current=latest.current;
      if(current.state.document.timeMarkers?.[marker.id]){items.current=items.current.filter(item=>item!==entry);notify();return;}
      if(current.state.sourceCurrent===false||pictureKey(current.state)!==version)throw new Error('工程画面已变化，请重试保存标记。');
      if((region||hasSketch)&&!captured&&captureFrames){
       if(prepared.current===frame)prepared.current=undefined;
       throw new Error(hasSketch?'未能生成标注截图，请重试保存标记。':'未能生成区域截图，请重试保存标记。');
      }
      const all=captured?[captured,...files]:files;
      const {number,...update}=marker;
      await current.command({operation:'upsert',markers:[{...update,...(captured?{screenshot:captured.reference}:{}),...(files.length?{attachments:files.map(item=>item.reference)}:{})}],
       expectedBuildId:current.state.buildId,expectedRevision:current.state.document.revision,
       ...(all.some(item=>item.upload)?{attachmentUploads:all.flatMap(item=>item.upload?[item.upload]:[])}:{})});
    })();
    const work=(async()=>{
     try{
      await (latest.current.track?.(commit)??commit);
      items.current=items.current.filter(item=>item!==entry);
     }catch(cause){
      if(latest.current.state.document.timeMarkers?.[marker.id])items.current=items.current.filter(item=>item!==entry);
      else entry.status={...entry.status,phase:'error',error:cause instanceof Error?cause.message:String(cause)};
     }finally{entry.work=undefined;notify();}
    })();
    entry.work=work;tail.current=work;await work;
   }};
  items.current=[...items.current,entry];notify();void entry.run();
 };
 return {submit,retryTarget,markers:useMemo(()=>entries.map(entry=>entry.marker),[entries]),
  saves:useMemo(()=>new Map(entries.map(entry=>[entry.marker.id,entry.status])),[entries]),
  async flush(reveal?:(marker:Entry['marker'])=>void){
   let queued:Promise<void>;
   do{queued=tail.current;await queued;}while(queued!==tail.current);
   const first=items.current.find(entry=>!latest.current.state.document.timeMarkers?.[entry.marker.id]);
   if(first){
    if(reveal){setRetryTarget({id:first.marker.id});reveal(first.marker);}
    throw new Error('AI 标记尚未保存，请重试。');
   }
  }};
}
