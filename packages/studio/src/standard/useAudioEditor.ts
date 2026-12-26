import {useEffect,useMemo,useRef,useState} from 'react';
import type {StandardState} from '@motionharness/core/standard-viewport';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import type {StandardAudioPatch} from './audio-edit.js';

export interface StandardAudioActions {
  editAudio?(index:number,patch:StandardAudioPatch,revision:number):Promise<unknown>;
  deleteAudio?(indices:readonly number[],revision:number):Promise<unknown>;
  cancelDelete?(ids:readonly string[],revision:number):Promise<unknown>;
}

const normalizeSelection=(indices:readonly number[],length:number)=>[...new Set(indices.filter(index=>Number.isInteger(index)&&index>=0&&index<length))].sort((a,b)=>a-b);

export function useStandardAudioEditor({state,locked,editAudio,deleteAudio,cancelDelete}:StandardAudioActions&{state:StandardState;locked:boolean}) {
  const tracks=state.document.audio as readonly StandardAudioTrack[];
  const references=tracks.map(track=>({source:JSON.stringify([track.src,track.stream??0]),id:track.referenceId,value:JSON.stringify(track,Object.keys(track).sort())}));
  const snapshot=JSON.stringify(references);
  const [access,setAccess]=useState<{snapshot:string;references:typeof references;selected:readonly number[]}>(()=>({snapshot,references,selected:[]}));
  let current=access;
  if(access.snapshot!==snapshot){
    const previous=new Set(access.references.map(reference=>reference.value));
    const moved=references.length!==access.references.length||references.some((reference,index)=>{
      const before=access.references[index];
      return reference.source!==before.source||Boolean(before.id&&reference.id!==before.id)||(reference.value!==before.value&&previous.has(reference.value));
    });
    current=moved?{snapshot,references,selected:[]}:{...access,snapshot,references};
    setAccess(current);
  }
  const [audioLocked,setAudioLocked]=useState(true);
  const [lockNotice,setLockNotice]=useState(false);
  const [saving,setSaving]=useState(false),[error,setError]=useState('');
  const busy=useRef(false),noticeTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  useEffect(()=>()=>{if(noticeTimer.current!==undefined)clearTimeout(noticeTimer.current);},[]);
  const clearLockNotice=()=>{if(noticeTimer.current!==undefined){clearTimeout(noticeTimer.current);noticeTimer.current=undefined;}setLockNotice(false);};
  const notifyLocked=()=>{
    if(!audioLocked||locked||!tracks.length||!editAudio)return;
    setLockNotice(true);
    if(noticeTimer.current!==undefined)clearTimeout(noticeTimer.current);
    noticeTimer.current=setTimeout(()=>{noticeTimer.current=undefined;setLockNotice(false);},4000);
  };
  const pendingDeletes=useMemo(()=>new Map(Object.values(state.document.timeMarkers??{}).flatMap(marker=>marker.intent?.kind==='delete-standard-audio'?[[marker.intent.reference.id,marker] as const]:[])),[state.document.timeMarkers]);
  const pendingDeletion=(index:number)=>pendingDeletes.get(tracks[index]?.referenceId??'');
  const disabled=(index:number)=>locked||saving||audioLocked||!tracks[index];
  const run=async(write:()=>Promise<unknown>)=>{
    if(busy.current)return;
    busy.current=true;setSaving(true);setError('');
    try{await write();return true;}catch(cause){setError(cause instanceof Error?cause.message:String(cause));return false;}
    finally{busy.current=false;setSaving(false);}
  };
  const selected=current.selected.length===1?current.selected[0]:undefined;
  return {
    selected,selectedIndices:current.selected,selectedTrack:selected===undefined?undefined:tracks[selected],
    saving,error,audioLocked,lockNotice:audioLocked&&lockNotice,hasAudio:tracks.length>0,canEdit:Boolean(editAudio),canDelete:Boolean(deleteAudio),disabled,pendingDeletion,
    notifyLocked,clearLockNotice,
    select(index:number|undefined,options?:{toggle?:boolean}){
      if(locked)return;
      if(index===undefined){setAccess({...current,selected:[]});setError('');return;}
      if(!tracks[index])return;
      const next=options?.toggle?(current.selected.includes(index)?current.selected.filter(item=>item!==index):normalizeSelection([...current.selected,index],tracks.length)):[index];
      setAccess({...current,selected:next});setError('');
    },
    selectMany(indices:readonly number[]){
      if(locked)return;
      setAccess({...current,selected:normalizeSelection(indices,tracks.length)});setError('');
    },
    toggleLock(){
      if(locked||busy.current||!tracks.length||!editAudio)return;
      clearLockNotice();
      setAudioLocked(value=>!value);
    },
    async submit(index:number,patch:StandardAudioPatch,revision=state.document.revision){
      if(!editAudio||disabled(index)||pendingDeletion(index))return false;
      return Boolean(await run(()=>editAudio(index,patch,revision)));
    },
    async requestDeletion(target:number|readonly number[]){
      if(audioLocked){notifyLocked();return;}
      const indices=normalizeSelection(typeof target==='number'?[target]:target,tracks.length).filter(index=>!disabled(index));
      if(!indices.length)return;
      const toDelete=indices.filter(index=>!pendingDeletion(index));
      if(toDelete.length&&deleteAudio){await run(()=>deleteAudio(toDelete,state.document.revision));return;}
      const ids=indices.map(index=>pendingDeletion(index)?.id).filter((id):id is string=>Boolean(id));
      if(ids.length&&cancelDelete)await run(()=>cancelDelete(ids,state.document.revision));
    },
  };
}
export type StandardAudioEditor=ReturnType<typeof useStandardAudioEditor>;
