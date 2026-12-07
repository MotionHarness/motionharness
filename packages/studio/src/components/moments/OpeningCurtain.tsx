import {useCallback,useEffect,useRef,useState} from 'react';
import type {NetworkBallPhase} from '@motionharness/ui/network-ball';
import {StudioChrome} from '../../lib/theme.js';
import {OpeningBall} from './OpeningBall.js';

const reducedMotion=()=>typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;

export function OpeningCurtain({phase,opening,firstFrame,canComplete=true,onDone}:{
 phase:NetworkBallPhase;
 opening:boolean;
 firstFrame:boolean;
 canComplete?:boolean;
 onDone():void;
}){
 const waiting=phase==='loading'||(phase==='normal'&&!firstFrame);
 const revealing=!waiting;
 const [armed,setArmed]=useState(()=>waiting||reducedMotion());
 const [ballSettled,setBallSettled]=useState(false);
 const [backdropDone,setBackdropDone]=useState(false);
 const [skipped,setSkipped]=useState(false);
 const curtainRef=useRef<HTMLDivElement>(null);
 const doneRef=useRef(onDone);
 doneRef.current=onDone;

 useEffect(()=>{
  if(waiting){setArmed(true);return;}
  if(armed)return;
  const raf=requestAnimationFrame(()=>setArmed(true));
  return ()=>cancelAnimationFrame(raf);
 },[waiting,armed]);
 const activeReveal=revealing&&armed;

 useEffect(()=>{
  if(waiting){
   setBallSettled(false);
   setBackdropDone(false);
   setSkipped(false);
  }
 },[waiting]);

 useEffect(()=>{
  if(!activeReveal)return;
  if(reducedMotion()){
   setBackdropDone(true);
   setBallSettled(true);
   return;
  }
  const backdropTimer=setTimeout(()=>setBackdropDone(true),phase==='error'?280:520);
  const ballTimer=setTimeout(()=>setBallSettled(true),opening&&firstFrame?1250:420);
  return ()=>{clearTimeout(backdropTimer);clearTimeout(ballTimer);};
 },[activeReveal,phase,opening,firstFrame]);

 useEffect(()=>{
  if(!activeReveal)return;
  const owner=curtainRef.current?.closest<HTMLElement>('[data-mh-studio],[data-studio-shell]')??curtainRef.current?.ownerDocument;
  if(!owner)return;
  const skip=()=>{setSkipped(true);setBackdropDone(true);};
  owner.addEventListener('pointerdown',skip,true);
  owner.addEventListener('keydown',skip,true);
  return ()=>{
   owner.removeEventListener('pointerdown',skip,true);
   owner.removeEventListener('keydown',skip,true);
  };
 },[activeReveal]);

 useEffect(()=>{
  if(activeReveal&&canComplete&&ballSettled&&backdropDone){
   doneRef.current();
  }
 },[activeReveal,canComplete,ballSettled,backdropDone]);

 const handleSettled=useCallback(()=>setBallSettled(true),[]);

 return <StudioChrome
  className="studio-opening-curtain"
  data-state={activeReveal?'revealing':'loading'}
  data-tone={phase==='error'?'error':undefined}
  data-skipped={skipped?'':undefined}
  aria-hidden={activeReveal||undefined}
 >
  <div
   ref={curtainRef}
   className="studio-opening-curtain-backdrop"
   onTransitionEnd={event=>{
    if(event.target===event.currentTarget&&event.propertyName==='opacity'&&activeReveal){
     setBackdropDone(true);
    }
   }}
  />
  <OpeningBall
   phase={waiting?'loading':phase}
   opening={opening}
   firstFrame={firstFrame}
   centered
   onSettled={handleSettled}
  />
 </StudioChrome>;
}
