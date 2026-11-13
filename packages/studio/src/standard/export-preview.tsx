import {useLayoutEffect,useRef,useState} from 'react';
import {createStandardViewport} from '@motionharness/core/standard-viewport';
import type {ExportPreviewSource} from '../studio/ExportCompositionPreview.js';
import {useStudioI18n} from '../lib/i18n.js';

/** The export monitor has its own scene and never seeks the editor canvas. */
export function StandardExportPreview({input,time,maxHeight=270,playing=false,onReady,onFailed}:{
 input:Extract<ExportPreviewSource,{kind:'standard'}>;time:number;maxHeight?:number;playing?:boolean;
 onReady?(time:number):void;onFailed?():void;
}){
 const {text}=useStudioI18n(),host=useRef<HTMLDivElement>(null),scene=useRef<HTMLDivElement>(null);
 const [width,setWidth]=useState(0),[displayed,setDisplayed]=useState<{key:string;time:number}>(),[failure,setFailure]=useState<{key:string;time:number;message:string}>();
 const callbacks=useRef({onReady,onFailed});callbacks.current={onReady,onFailed};
 const key=JSON.stringify([input.buildId,input.generation,input.state.document.revision]);
 const request=useRef({time,version:0}),prepare=useRef<(()=>void)|undefined>(undefined);
 useLayoutEffect(()=>{const node=host.current!;const measure=()=>setWidth(node.clientWidth);measure();const observer=new ResizeObserver(measure);observer.observe(node);return()=>observer.disconnect();},[]);
 useLayoutEffect(()=>{
  const viewport=createStandardViewport(scene.current!,input.base,input.state);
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
 },[input.base,key]);
 useLayoutEffect(()=>{request.current={time,version:request.current.version+1};prepare.current?.();},[time,key]);
 const settings=input.state.document.settings,scale=Math.min(width/settings.width,maxHeight/settings.height);
 const ready=displayed?.key===key&&displayed.time===time,error=failure?.key===key&&failure.time===time?failure.message:undefined;
 return <div className="studio-export-live-preview">
  <div ref={host} className="studio-export-preview-viewport" style={{height:width?settings.height*scale:undefined,aspectRatio:width?undefined:`${settings.width} / ${settings.height}`}} aria-busy={!ready&&!error}>
   <div ref={scene} className="studio-export-preview-scene" inert style={{left:(width-settings.width*scale)/2,width:settings.width,height:settings.height,transform:`scale(${scale})`}}/>
  </div>
  <small className={!error&&(ready||playing&&displayed)?'sr-only':'studio-export-preview-state'} role="status" aria-live={playing?'off':'polite'}>{error?text(error):!ready?text('正在准备预览…'):text('画面时间：{0} 秒',[Number(displayed.time.toFixed(6))])}</small>
 </div>;
}
