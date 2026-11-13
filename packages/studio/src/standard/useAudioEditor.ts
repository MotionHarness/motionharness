import {useMemo,useRef,useState} from 'react';
import type {StandardState} from '@motionharness/core/standard-viewport';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import type {StandardAudioPatch} from './audio-edit.js';

export interface StandardAudioActions {
  editAudio?(index:number,patch:StandardAudioPatch,revision:number):Promise<unknown>;
  deleteAudio?(index:number,revision:number):Promise<unknown>;
  cancelDelete?(id:string,revision:number):Promise<unknown>;
}

/** Selection and the shared audio edit lock belong to the workspace. */
export function useStandardAudioEditor({state,locked,editAudio,deleteAudio,cancelDelete}:StandardAudioActions&{state:StandardState;locked:boolean}) {
  const tracks=state.document.audio as readonly StandardAudioTrack[];
  // The edit API uses array indices, and several references may share a source.
  // Clear selection when indices change; the shared lock is independent of it.
  const references=tracks.map(track=>({source:JSON.stringify([track.src,track.stream??0]),id:track.referenceId,value:JSON.stringify(track,Object.keys(track).sort())}));
  const snapshot=JSON.stringify(references);
  const [access,setAccess]=useState<{snapshot:string;references:typeof references;selected?:number}>(()=>({snapshot,references}));
  let current=access;
  if(access.snapshot!==snapshot){
    const previous=new Set(access.references.map(reference=>reference.value));
    const moved=references.length!==access.references.length||references.some((reference,index)=>{
      const before=access.references[index];
      return reference.source!==before.source||Boolean(before.id&&reference.id!==before.id)||(reference.value!==before.value&&previous.has(reference.value));
    });
    current=moved?{snapshot,references}:{...access,snapshot,references};
    setAccess(current);
  }
  const [audioLocked,setAudioLocked]=useState(true);
  const [saving,setSaving]=useState(false),[error,setError]=useState('');
  const busy=useRef(false);
  const pendingDeletes=useMemo(()=>new Map(Object.values(state.document.timeMarkers??{}).flatMap(marker=>marker.intent?.kind==='delete-standard-audio'?[[marker.intent.reference.id,marker] as const]:[])),[state.document.timeMarkers]);
  const pendingDeletion=(index:number)=>pendingDeletes.get(tracks[index]?.referenceId??'');
  const disabled=(index:number)=>locked||saving||audioLocked||!tracks[index];
  const run=async(write:()=>Promise<unknown>)=>{
    if(busy.current)return;
    busy.current=true;setSaving(true);setError('');
    try{await write();return true;}catch(cause){setError(cause instanceof Error?cause.message:String(cause));return false;}
    finally{busy.current=false;setSaving(false);}
  };
  return {
    selected:current.selected,selectedTrack:current.selected===undefined?undefined:tracks[current.selected],
    saving,error,audioLocked,hasAudio:tracks.length>0,canEdit:Boolean(editAudio),canDelete:Boolean(deleteAudio),disabled,pendingDeletion,
    select(index:number|undefined){if(!locked&&(index===undefined||tracks[index])){setAccess({...current,selected:index});setError('');}},
    toggleLock(){
      if(locked||busy.current||!tracks.length||!editAudio)return;
      setAudioLocked(value=>!value);
    },
    async submit(index:number,patch:StandardAudioPatch,revision=state.document.revision){
      if(!editAudio||disabled(index)||pendingDeletion(index))return false;
      return Boolean(await run(()=>editAudio(index,patch,revision)));
    },
    async requestDeletion(index:number){
      if(disabled(index))return;
      const marker=pendingDeletion(index);
      if(marker&&cancelDelete)await run(()=>cancelDelete(marker.id,state.document.revision));
      else if(!marker&&deleteAudio)await run(()=>deleteAudio(index,state.document.revision));
    },
  };
}
export type StandardAudioEditor=ReturnType<typeof useStandardAudioEditor>;
