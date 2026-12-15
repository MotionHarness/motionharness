import {useLayoutEffect,useRef,useState} from 'react';
import {createStandardViewport} from '@motionharness/core/standard-viewport';
import type {StandardExportPreviewProps} from './runtime.js';
import {ExportLivePreviewFrame} from '../studio/ExportCompositionPreview.js';

export function StandardExportPreview({state,base,time,maxHeight=270,playing=false,onReady,onFailed}:StandardExportPreviewProps&{base:string}){
 const scene=useRef<HTMLDivElement>(null);
 const [displayed,setDisplayed]=useState<{key:string;time:number}>(),[failure,setFailure]=useState<{key:string;time:number;message:string}>();
 const callbacks=useRef({onReady,onFailed});callbacks.current={onReady,onFailed};
 const key=JSON.stringify([state.buildId,state.generation,state.document.revision]);
 const request=useRef({time,version:0}),prepare=useRef<(()=>void)|undefined>(undefined);
 useLayoutEffect(()=>{
  const viewport=createStandardViewport(scene.current!,base,state);
  let disposed=false,busy=false,pending=true;
  const drain=async()=>{
   if(busy||disposed)return;busy=true;
   try{while(pending&&!disposed){pending=false;const {time:at,version}=request.current;
    try{if(await viewport.prepareFrame(at,()=>!disposed&&version===request.current.version)){setDisplayed({key,time:at});setFailure(undefined);callbacks.current.onReady?.(at);}}
    catch(error){if(!disposed&&version===request.current.version){setFailure({key,time:at,message:error instanceof Error?error.message:String(error)});callbacks.current.onFailed?.();}}
   }}finally{busy=false;}
  };
  prepare.current=()=>{pending=true;void drain();};prepare.current();
  return()=>{disposed=true;prepare.current=undefined;void viewport.dispose();};
 },[base,key]);
 useLayoutEffect(()=>{request.current={time,version:request.current.version+1};prepare.current?.();},[time,key]);
 const ready=displayed?.key===key&&displayed.time===time,error=failure?.key===key&&failure.time===time?failure.message:undefined;
 return <ExportLivePreviewFrame settings={state.document.settings} maxHeight={maxHeight} ready={ready} error={error} playing={playing} displayedTime={displayed?.time} sceneRef={scene}/>;
}
