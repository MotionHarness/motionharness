import {useCallback,useEffect,useRef,useState} from 'react';
import type {NetworkBallPhase} from '@motionharness/ui/network-ball';
import {StudioChrome} from '../../lib/theme.js';
import {OpeningBall} from './OpeningBall.js';

const reducedMotion=()=>typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Full-viewport startup curtain shared by Pro and Standard: keeps one centred loading
 * ball until the first frame (or a failure) is ready, then fades the backdrop out so the
 * workspace reveals smoothly while the ball folds into To Agent's caret (or the warning glyph). */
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

 // If the curtain mounts already ready (e.g. a cached first frame), paint one opaque frame
 // first so the CSS opacity transition runs instead of popping straight to opacity: 0.
 useEffect(()=>{
  if(waiting){setArmed(true);return;}
  if(armed)return;
  const raf=requestAnimationFrame(()=>setArmed(true));
  return ()=>cancelAnimationFrame(raf);
 },[waiting,armed]);
 const activeReveal=revealing&&armed;

 // Reset completion flags whenever loading resumes (e.g. retrying a stage-1 startup failure).
 useEffect(()=>{
  if(waiting){
   setBallSettled(false);
   setBackdropDone(false);
   setSkipped(false);
  }
 },[waiting]);

 // Safety timers so reduced-motion, jsdom, or mocked OpeningBall never stall completion.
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

 // Clicking or pressing a key while revealing cuts the curtain fade short alongside the ball.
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
