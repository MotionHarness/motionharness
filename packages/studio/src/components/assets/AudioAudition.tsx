import {useEffect,useRef,useState} from 'react';
import type {AssetReference} from '@motionharness/sdk';
import {Button} from '@motionharness/ui/button';
import {useStudioI18n} from '../../lib/i18n.js';
/** Audition an original without adding a clip or changing the work. */
export function AudioAudition({reference,active,locked,contextKey,activate,load}:{reference:AssetReference;active:boolean;locked:boolean;contextKey:string;activate():void;load(reference:AssetReference):Promise<AudioBuffer>}){
 const {text}=useStudioI18n(),context=useRef<AudioContext|undefined>(undefined),source=useRef<AudioBufferSourceNode|undefined>(undefined),generation=useRef(0),[status,setStatus]=useState<'idle'|'loading'|'playing'>('idle'),[error,setError]=useState('');
 const stop=()=>{generation.current++;if(source.current){source.current.onended=null;try{source.current.stop();}catch{}source.current.disconnect();source.current=undefined;}setStatus('idle');};
 const close=()=>{stop();const old=context.current;context.current=undefined;if(old&&old.state!=='closed')void old.close().catch(()=>{});};
 useEffect(()=>{if(!active||locked)close();},[active,locked]);
 useEffect(()=>close,[contextKey,reference.$asset]);
 const play=async()=>{
  if(status!=='idle'){stop();return;}activate();setError('');setStatus('loading');const token=++generation.current;
  try{
   const audio=context.current??=new AudioContext();await audio.resume();const buffer=await load(reference);if(token!==generation.current)return;
   if(audio.state!=='running')throw new Error(text('音频设备暂不可用，请重新试听。'));
   const node=audio.createBufferSource();node.buffer=buffer;node.connect(audio.destination);source.current=node;node.onended=()=>{if(source.current===node){source.current=undefined;node.disconnect();setStatus('idle');}};
   node.start();setStatus('playing');
  }catch(cause){if(token===generation.current){stop();setError(String(cause));}}
 };
 return <><Button data-telemetry-id="assets.audio.audition" size="xs" variant="outline" disabled={locked} onClick={()=>void play()}>{text(status==='idle'?'试听原件':status==='loading'?'取消试听':'停止试听')}</Button>{error&&<small role="alert">{text(error)}</small>}</>;
}
