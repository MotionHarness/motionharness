import {useEffect,useRef} from 'react';

const NODES=96,WHITE=[236,238,242],GRAPHITE=[69,76,86];
const PULSES=6,PULSE_SPEED=2.4,TAIL=1.4;
const clamp=(v:number,a=0,b=1)=>Math.min(b,Math.max(a,v));

/** Seeded nodes on a sphere, linked as a Gabriel graph so every cell closes (as on the site). */
function ball(){
 let s=0x2b1e;
 const r=()=>{s^=s<<13;s^=s>>>17;s^=s<<5;return (s>>>0)/0xffffffff;};
 const nodes=Array.from({length:NODES},(_,i)=>{
  const y=1-(2*(i+.5))/NODES,rr=Math.sqrt(1-y*y),phi=i*2.399963,jitter=1+(r()-.5)*.08;
  return {x:Math.cos(phi)*rr*jitter,y:y*jitter,z:Math.sin(phi)*rr*jitter,lag:r()};
 });
 const edges:[number,number][]=[];
 const d2=(a:{x:number;y:number;z:number},b:{x:number;y:number;z:number})=>(a.x-b.x)**2+(a.y-b.y)**2+(a.z-b.z)**2;
 nodes.forEach((a,i)=>nodes.forEach((b,j)=>{
  if(j<=i||d2(a,b)>1.1)return;
  const mid={x:(a.x+b.x)/2,y:(a.y+b.y)/2,z:(a.z+b.z)/2},r2=d2(a,b)/4;
  if(nodes.every((c,k)=>k===i||k===j||d2(c,mid)>=r2))edges.push([i,j]);
 }));
 const near=nodes.map(()=>[] as number[]);edges.forEach(([a,b])=>{near[a].push(b);near[b].push(a);});
 return {nodes,edges,near};
}
/** The opening sphere reused as persistent, non-interactive preview feedback. */
export function OpeningBall(){
 const canvas=useRef<HTMLCanvasElement>(null);
 useEffect(()=>{
  const cv=canvas.current!,ctx=cv.getContext('2d'),host=cv.parentElement!;
  if(!ctx)return;
  const shell=cv.closest<HTMLElement>('[data-studio-shell]');
  const motion=matchMedia('(prefers-reduced-motion: reduce)');
  const {nodes,edges,near}=ball();
  const projected=nodes.map(()=>({x:0,y:0,d:0}));
  const pulses=Array.from({length:PULSES},(_,i)=>({path:null as number[]|null,born:.3+i*.35}));
  const start=performance.now();
  let raf=0,W=0,H=0,dpr=1,yaw=0,last=start;
  const walk=(from:number)=>{
   const path=[from];
   for(let i=0;i<5;i++){
    const at=nodes[path[path.length-1]],prev=path.length>1?nodes[path[path.length-2]]:null;
    const options=near[path[path.length-1]].filter(j=>!path.includes(j)).map(j=>{const to=nodes[j];return [j,(prev?(at.x-prev.x)*(to.x-at.x)+(at.y-prev.y)*(to.y-at.y)+(at.z-prev.z)*(to.z-at.z):0)+Math.random()*.02] as const;}).sort((a,b)=>b[1]-a[1]);
    if(!options.length)break;path.push(options[0][0]);
   }
   return path;
  };
  const front=(cx:number,cy:number)=>{const c=projected.map((p,i)=>[i,Math.hypot(p.x-cx,p.y-cy)] as const).filter(([i])=>projected[i].d>.72).sort((a,b)=>a[1]-b[1]).slice(0,20);return c.length?c[Math.floor(Math.random()*c.length)][0]:0;};
  const frame=(now:number)=>{
   raf=0;
   if(!motion.matches)raf=requestAnimationFrame(frame);
   const dt=motion.matches?0:Math.min(.05,(now-last)/1000);last=now;
   const time=motion.matches?0:(now-start)/1000;
   const cx=W/2,cy=H/2,R=Math.min(W,H)*.17*(1+.012*Math.sin(time*1.3)),F=R*3.2;
   ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,W,H);
   yaw+=dt*.22;
   const cyaw=Math.cos(yaw),syaw=Math.sin(yaw),pitch=-.32+.06*Math.sin(time*.4),cp=Math.cos(pitch),sp=Math.sin(pitch);
   nodes.forEach((n,i)=>{
    const x1=n.x*cyaw+n.z*syaw,z1=-n.x*syaw+n.z*cyaw,y2=n.y*cp-z1*sp,z2=n.y*sp+z1*cp,s=F/(F-z2*R);
    projected[i]={x:cx+x1*R*s,y:cy-y2*R*s,d:clamp((z2+1)/2)};
   });
   const daylight=shell?.dataset.studioTheme==='light',color=(daylight?GRAPHITE:WHITE).join(',');
   ctx.lineCap='round';
   for(const [a,b] of edges){
    const p=projected[a],q=projected[b],d=(p.d+q.d)/2;
    ctx.strokeStyle=`rgba(${color},${.06+.36*d**2.2})`;ctx.lineWidth=.6+.5*d;
    ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);ctx.stroke();
   }
   for(const p of projected){
    ctx.fillStyle=`rgba(${color},${.9*p.d**1.8})`;ctx.beginPath();ctx.arc(p.x,p.y,.6+1.2*p.d,0,Math.PI*2);ctx.fill();
   }
   ctx.globalCompositeOperation=daylight?'source-over':'lighter';
   const at=(path:number[],v:number)=>{const i=Math.min(path.length-2,Math.max(0,Math.floor(v))),f=clamp(v-i),p=projected[path[i]],q=projected[path[i+1]];return {x:p.x+(q.x-p.x)*f,y:p.y+(q.y-p.y)*f,d:p.d+(q.d-p.d)*f};};
   for(const pulse of pulses){
    if(time<pulse.born)continue;
    pulse.path??=walk(front(cx,cy));
    const path=pulse.path,end=path.length-1,head=(time-pulse.born)*PULSE_SPEED;
    if(head-TAIL>end){pulse.path=null;pulse.born=time+Math.random()*.8;continue;}
    if(end<1)continue;
    for(let j=0;j<6;j++){
     const v0=head-TAIL*(1-j/6),v1=head-TAIL*(1-(j+1)/6);if(v1<=0||v0>=end)continue;
     const p=at(path,Math.max(0,v0)),q=at(path,Math.min(end,v1)),a=((j+1)/6)**1.6*((p.d+q.d)/2)**3;
     ctx.strokeStyle=`rgba(${daylight?'184,100,47':'255,158,96'},${.9*a})`;ctx.lineWidth=1.3;ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);ctx.stroke();
    }
   }
   ctx.globalCompositeOperation='source-over';
  };
  const redraw=()=>{if(!raf)raf=requestAnimationFrame(frame);};
  const size=()=>{dpr=Math.min(2,devicePixelRatio||1);W=host.clientWidth;H=host.clientHeight;cv.width=Math.round(W*dpr);cv.height=Math.round(H*dpr);redraw();};
  const observer=new ResizeObserver(size);observer.observe(host);size();
  motion.addEventListener('change',redraw);
  return()=>{cancelAnimationFrame(raf);observer.disconnect();motion.removeEventListener('change',redraw);};
 },[]);
 return <canvas ref={canvas} className="studio-opening-ball" aria-hidden="true"/>;
}
