import {useLayoutEffect,useRef,type RefObject} from 'react';
import {createNetworkBall,type NetworkBall,type NetworkBallPhase} from '@motionharness/ui/network-ball';

/** The shared loading ball, centred in the monitor's clear area. Opening folds it into
 * To Agent's caret; a failure folds it into the warning glyph of the monitor notice. */
export function OpeningBall({phase,notice,opening,firstFrame}:{
 phase:NetworkBallPhase;notice:RefObject<HTMLDivElement|null>;opening:boolean;firstFrame:boolean;
}){
 const canvas=useRef<HTMLCanvasElement>(null);
 const flyingCaret=useRef<HTMLElement>(null);
 const ball=useRef<NetworkBall>(undefined);
 useLayoutEffect(()=>{
  const element=canvas.current!,host=element.parentElement!;
  const owner=host.closest<HTMLElement>('[data-studio-shell]')??host;
  const instance=createNetworkBall(element,{
   flight:flyingCaret.current,skip:owner,
   area:()=>host.querySelector('.studio-monitor-clear-area'),
   daylight:()=>owner.dataset.studioTheme==='light',
   target:kind=>kind==='opening'
    ?owner.querySelector<HTMLElement>('.studio-agent-row [data-agent-caret]:not([data-hidden])')
    :Array.from(notice.current?.querySelectorAll<HTMLElement>('[data-monitor-glyph]')??[]).find(node=>node.getClientRects().length>0),
   motionAttribute:'data-monitor-motion',morphAttribute:'data-monitor-morphing',
  });
  ball.current=instance;
  return ()=>{ball.current=undefined;instance.destroy();};
 },[notice]);
 useLayoutEffect(()=>{ball.current?.update(phase,opening,firstFrame);},[phase,opening,firstFrame]);
 return <>
  <canvas ref={canvas} className="studio-opening-ball" data-monitor-motion="idle" aria-hidden="true"/>
  <i ref={flyingCaret} className="studio-opening-caret" aria-hidden="true" hidden/>
 </>;
}
