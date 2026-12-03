import {useLayoutEffect,useRef,type RefObject} from 'react';
import {createNetworkBall,type NetworkBall,type NetworkBallPhase} from '@motionharness/ui/network-ball';

/** The shared loading ball. In the opening curtain it centres on the full viewport and
 * folds into To Agent's caret; inside the monitor it centres on the clear area and folds
 * into the warning glyph on failure. */
export function OpeningBall({phase,notice,opening=false,firstFrame=false,centered=false,onSettled}:{
 phase:NetworkBallPhase;notice?:RefObject<HTMLDivElement|null>;opening?:boolean;firstFrame?:boolean;centered?:boolean;onSettled?:()=>void;
}){
 const canvas=useRef<HTMLCanvasElement>(null);
 const flyingCaret=useRef<HTMLElement>(null);
 const ball=useRef<NetworkBall>(undefined);
 const phaseRef=useRef(phase);
 const settledRef=useRef(onSettled);
 phaseRef.current=phase;
 settledRef.current=onSettled;
 useLayoutEffect(()=>{
  const element=canvas.current!,host=element.parentElement!;
  const owner=host.closest<HTMLElement>('[data-mh-studio]')??host.closest<HTMLElement>('[data-studio-shell]')??host;
  const instance=createNetworkBall(element,{
   flight:flyingCaret.current,skip:owner,
   area:centered?undefined:()=>host.querySelector('.studio-monitor-clear-area'),
   daylight:()=>(host.dataset.studioTheme??owner.dataset.studioTheme??owner.querySelector<HTMLElement>('[data-studio-theme]')?.dataset.studioTheme)==='light',
   target:kind=>kind==='opening'
    ?owner.querySelector<HTMLElement>('.studio-agent-row [data-agent-caret]:not([data-hidden])')
    :Array.from((notice?.current??owner).querySelectorAll<HTMLElement>('[data-monitor-glyph]')).find(node=>node.getClientRects().length>0),
   motionAttribute:'data-monitor-motion',morphAttribute:'data-monitor-morphing',
  });
  ball.current=instance;
  const observer=new MutationObserver(()=>{
   if(phaseRef.current!=='loading'&&element.getAttribute('data-monitor-motion')==='idle'){
    settledRef.current?.();
   }
  });
  observer.observe(element,{attributes:true,attributeFilter:['data-monitor-motion']});
  return ()=>{observer.disconnect();ball.current=undefined;instance.destroy();};
 },[notice,centered]);
 useLayoutEffect(()=>{
  ball.current?.update(phase,opening,firstFrame);
  if(phase==='loading')return;
  let cancelled=false;
  const check=()=>{
   if(!cancelled&&phaseRef.current!=='loading'&&canvas.current?.getAttribute('data-monitor-motion')==='idle'){
    settledRef.current?.();
   }
  };
  const raf=requestAnimationFrame(()=>requestAnimationFrame(check));
  return ()=>{cancelled=true;cancelAnimationFrame(raf);};
 },[phase,opening,firstFrame]);
 return <>
  <canvas ref={canvas} className="studio-opening-ball" data-monitor-motion="idle" aria-hidden="true"/>
  <i ref={flyingCaret} className="studio-opening-caret" aria-hidden="true" hidden/>
 </>;
}
