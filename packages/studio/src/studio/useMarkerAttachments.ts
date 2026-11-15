import {useEffect,useRef,useState} from 'react';
import {useStudioI18n} from '../lib/i18n.js';
import {markerAttachmentLimits,prepareMarkerAttachment,type MarkerAttachmentDraft} from './marker-attachments.js';
import {emitStudioTelemetry} from './ui-telemetry.js';

const release=(items:readonly MarkerAttachmentDraft[])=>{for(const item of items)if(item.url)URL.revokeObjectURL(item.url);};

/** One owner for reference batches and their preview URLs, shared by all note editors. */
export function useMarkerAttachments({initial=[],disabled=false}:{initial?:readonly MarkerAttachmentDraft[];disabled?:boolean}={}){
 const {text}=useStudioI18n();
 const [attachments,setState]=useState(()=>[...initial]),[preparing,setPreparing]=useState(false),[error,setError]=useState('');
 const drafts=useRef(attachments),work=useRef(Promise.resolve(true)),alive=useRef(true),epoch=useRef(0),pending=useRef(0),failed=useRef<File[]>([]);
 const setAttachments=(items:MarkerAttachmentDraft[])=>{
  release(drafts.current.filter(item=>item.url&&!items.some(next=>next.url===item.url)));
  drafts.current=items;setState(items);
 };
 const cancelFailures=()=>{failed.current=[];setError('');};
 const reset=(items:MarkerAttachmentDraft[]=[])=>{
  epoch.current++;pending.current=0;setPreparing(false);cancelFailures();setAttachments(items);
 };
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;epoch.current++;release(drafts.current);};},[]);
 const add=(files:File[]):Promise<boolean>=>{
  if(disabled||!alive.current||!files.length)return Promise.resolve(false);
  const version=epoch.current,current=()=>alive.current&&epoch.current===version;
  pending.current++;setPreparing(true);
  const task=work.current.then(async()=>{
   const prepared:MarkerAttachmentDraft[]=[];
   try{
    if(!current())return false;
    const checkCount=()=>{if(drafts.current.length+files.length>markerAttachmentLimits.count)throw new Error(text('每条标注最多添加 6 个附件。'));};
    checkCount();
    for(const file of files){prepared.push(await prepareMarkerAttachment(file));if(!current()){release(prepared);return false;}}
    checkCount();setAttachments([...drafts.current,...prepared]);
    emitStudioTelemetry(typeof document==='undefined'?null:document,'marker.attachment_prepared',{item_count:prepared.length});
    failed.current=failed.current.filter(file=>!files.includes(file));
    if(!failed.current.length)setError('');
    return true;
   }catch(cause){
    release(prepared);
    if(current()){emitStudioTelemetry(typeof document==='undefined'?null:document,'marker.attachment_failed',{item_count:files.length,error_code:'operation_error'});failed.current=[...new Set([...failed.current,...files])];setError(text(cause instanceof Error?cause.message:String(cause)));}
    return false;
   }finally{if(current()){pending.current--;setPreparing(pending.current>0);}}
  });
  work.current=task;return task;
 };
 const ready=()=>alive.current&&pending.current===0&&!failed.current.length;
 const settled=async()=>{
  let task:Promise<boolean>;
  do{task=work.current;await task;}while(task!==work.current);
  return ready();
 };
 return {attachments,setAttachments,drafts,preparing,error,hasFailed:failed.current.length>0,add,ready,settled,reset,cancelFailures,retry:()=>add([...failed.current])};
}
export type MarkerAttachmentDraftState=ReturnType<typeof useMarkerAttachments>;
