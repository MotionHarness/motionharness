import {useLayoutEffect,useRef,type ReactNode} from 'react';

const tearPath='M0 0H600V3'+Array.from({length:120},(_,index)=>`L${595-index*5} ${index%2===0?7:3}`).join('')+'Z';
function TearEdge({top=false}:{top?:boolean}){
 return <svg className={`studio-community-tear-edge${top?' is-top':''}`} viewBox="0 0 600 8" preserveAspectRatio="none" aria-hidden="true"><path d={tearPath}/></svg>;
}

export function CommunityCard({kind,platform,title,sequence,children,actions}:{kind:string;platform:string;title:string;sequence:number;children:ReactNode;actions:ReactNode}){
 const stub=useRef<HTMLDivElement>(null),seam=useRef<HTMLSpanElement>(null);
 useLayoutEffect(()=>{
  if(!sequence||!stub.current?.animate||window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)return;
  const peel=stub.current.animate([
   {transform:sequence===1?'translateY(0) rotate(0deg)':'translateY(10px) rotate(0deg)',offset:0},
   {transform:'translate(0, 3px) rotate(-1.6deg)',offset:.28},
   {transform:'translate(1px, 13px) rotate(-2deg)',offset:.65},
   {transform:'translateY(10px) rotate(0deg)',offset:1},
  ],{duration:820,easing:'cubic-bezier(.22,.7,.24,1)'});
  const rip=seam.current?.animate([{clipPath:'inset(0 0 0 0)',opacity:1},{clipPath:'inset(0 0 0 100%)',opacity:0}],{duration:480,easing:'cubic-bezier(.3,0,.45,1)'});
  return()=>{peel.cancel();rip?.cancel();};
 },[sequence]);
 return <section className="studio-community-card" data-community={kind} data-used={sequence>0}>
  <div className="studio-community-ticket-body">
   <div className="studio-community-ticket-heading"><div><span className="studio-community-platform" aria-hidden="true">{platform}</span><h3>{title}</h3></div><span className="studio-community-stamp" aria-hidden="true">ADMIT ONE</span></div>
   {children}<TearEdge/>
  </div>
  <div className="studio-community-ticket-stub" ref={stub}>
   <TearEdge top/><span className="studio-community-perforation" ref={seam} aria-hidden="true"/>
   <div className="studio-community-stub-caption" aria-hidden="true"><span>MotionHarness</span><span>{platform.toUpperCase()}</span></div>
   <div className="studio-community-card-actions">{actions}</div>
  </div>
 </section>;
}
