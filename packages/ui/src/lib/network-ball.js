// @ts-check
/* The loading ball shared by Studio, its standalone pages and the website: a closed
   network of nodes that turns while it waits, and folds into a caret (handing off to
   writing) or into an orange "!" (handing off to a warning). Plain JavaScript with no
   imports, so a page that loads nothing else can inline `createNetworkBall.toString()`. */

/**
 * @typedef {'loading'|'normal'|'error'|'empty'} NetworkBallPhase
 * @typedef {'opening'|'error'} NetworkBallTarget
 * @typedef {{
 *  flight?: HTMLElement|null,
 *  area?: () => Element|null|undefined,
 *  target?: (kind: NetworkBallTarget) => HTMLElement|null|undefined,
 *  daylight?: () => boolean,
 *  skip?: EventTarget|null,
 *  radius?: number,
 *  motionAttribute?: string,
 *  morphAttribute?: string,
 * }} NetworkBallOptions
 * @typedef {{update(phase: NetworkBallPhase, opening: boolean, firstFrame: boolean): void, destroy(): void}} NetworkBall
 */

/**
 * Draws the ball on `canvas`, sized to its parent. `area` is the element the ball
 * centres in (the whole canvas by default); `target` names the caret an opening folds
 * into and the warning glyph an error folds into, each hidden by `morphAttribute`
 * while the fold runs; `flight` is the element carried to the caret, or the caret is
 * drawn on the canvas. `skip` cuts the opening short on a press or key.
 * @param {HTMLCanvasElement} canvas
 * @param {NetworkBallOptions} [options]
 * @returns {NetworkBall}
 */
export function createNetworkBall(canvas,options={}){
 const NODES=96,WHITE=[236,238,242],GRAPHITE=[69,76,86],ORANGE=[255,106,26];
 const PULSES=6,PULSE_SPEED=2.4,TAIL=1.4;
 /** @param {number} value */
 const clamp=value=>Math.min(1,Math.max(0,value));
 /** @param {number} value @param {number} from @param {number} to */
 const segment=(value,from,to)=>clamp((value-from)/(to-from));
 /** @param {number} from @param {number} to @param {number} amount */
 const blend=(from,to,amount)=>from+(to-from)*amount;
 /** @param {number} value */
 const ease=value=>value*value*(3-2*value);
 /** @typedef {{x:number,y:number,z:number}} Vector */
 /** @typedef {{x:number,y:number,width:number,height:number}} Point */
 const quiet={update(){},destroy(){}};
 /** The Studio and website start from the same closed network of nodes. */
 const ball=()=>{
  let seed=0x2b1e;
  const random=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/0xffffffff;};
  const nodes=Array.from({length:NODES},(_,i)=>{
   const y=1-(2*(i+.5))/NODES,rr=Math.sqrt(1-y*y),phi=i*2.399963,jitter=1+(random()-.5)*.08;
   return {x:Math.cos(phi)*rr*jitter,y:y*jitter,z:Math.sin(phi)*rr*jitter,lag:random()};
  });
  /** @type {[number,number][]} */
  const edges=[];
  /** @param {Vector} a @param {Vector} b */
  const d2=(a,b)=>(a.x-b.x)**2+(a.y-b.y)**2+(a.z-b.z)**2;
  nodes.forEach((a,i)=>nodes.forEach((b,j)=>{
   if(j<=i||d2(a,b)>1.1)return;
   const mid={x:(a.x+b.x)/2,y:(a.y+b.y)/2,z:(a.z+b.z)/2},r2=d2(a,b)/4;
   if(nodes.every((c,k)=>k===i||k===j||d2(c,mid)>=r2))edges.push([i,j]);
  }));
  /** @type {number[][]} */
  const near=nodes.map(()=>[]);edges.forEach(([a,b])=>{near[a].push(b);near[b].push(a);});
  return {nodes,edges,near};
 };
 const view=canvas.ownerDocument.defaultView,host=canvas.parentElement;
 if(!view?.CanvasRenderingContext2D||!host)return quiet;
 const renderingContext=canvas.getContext('2d');
 if(!renderingContext)return quiet;
 const context=renderingContext,element=canvas,flight=options.flight??undefined;
 const motionAttribute=options.motionAttribute??'data-motion',morphAttribute=options.morphAttribute??'data-morphing';
 const share=/** @type {{graph?:ReturnType<typeof ball>}} */(/** @type {unknown} */(createNetworkBall));
 const {nodes,edges,near}=share.graph??=ball();
 const reduced=view.matchMedia?.('(prefers-reduced-motion: reduce)');
 const projected=nodes.map(()=>({x:0,y:0,d:0}));
 const pulses=Array.from({length:PULSES},(_,i)=>({path:/** @type {number[]|null} */(null),born:.3+i*.35}));
 const origin=view.performance.now();
 /** @type {NetworkBallPhase} */
 let phase='empty';
 let last=origin,raf=0,width=0,height=0,dpr=1,yaw=0;
 let painted=false,introDone=false;
 /** @type {HTMLElement|undefined} */ let glyph;
 /** @type {Point|undefined} */ let errorPoint;
 /** @type {{kind:'opening'|'error'|'retry',start:number,end?:Point}|undefined} */ let transition;

 /** @param {Element|null|undefined} node @returns {Point|undefined} */
 const point=node=>{
  const box=node?.getBoundingClientRect(),bounds=element.getBoundingClientRect();
  if(!box?.width||!box.height||!bounds.width||!bounds.height)return;
  const sx=width/bounds.width,sy=height/bounds.height;
  return {x:(box.left+box.width/2-bounds.left)*sx,y:(box.top+box.height/2-bounds.top)*sy,width:box.width*sx,height:box.height*sy};
 };
 const caret=()=>options.target?.('opening')??undefined;
 const warning=()=>options.target?.('error')??undefined;
 /** @param {HTMLElement|undefined} node */
 const hideGlyph=node=>{
  if(glyph===node)return;
  glyph?.removeAttribute(morphAttribute);
  glyph=node;
  glyph?.setAttribute(morphAttribute,'');
 };
 const finish=()=>{transition=undefined;if(flight)flight.hidden=true;hideGlyph(undefined);};
 /** @param {string} mode */
 const show=mode=>{if(element.getAttribute(motionAttribute)!==mode)element.setAttribute(motionAttribute,mode);};
 const schedule=()=>{if(!raf)raf=view.requestAnimationFrame(draw);};
 const skipOpening=()=>{
  if(phase==='error')errorPoint=point(warning())??errorPoint;
  introDone=true;
  if(transition?.kind==='opening'){finish();schedule();}
 };
 /** @param {number} from */
 const walk=from=>{
  const path=[from];
  for(let index=0;index<5;index++){
   const at=nodes[path[path.length-1]],previous=path.length>1?nodes[path[path.length-2]]:null;
   const choices=near[path[path.length-1]].filter(j=>!path.includes(j)).map(j=>{
    const to=nodes[j];
    const direction=previous?(at.x-previous.x)*(to.x-at.x)+(at.y-previous.y)*(to.y-at.y)+(at.z-previous.z)*(to.z-at.z):0;
    return /** @type {const} */([j,direction+Math.random()*.02]);
   }).sort((a,b)=>b[1]-a[1]);
   if(!choices.length)break;
   path.push(choices[0][0]);
  }
  return path;
 };
 /** @param {number} cx @param {number} cy @param {number} time @param {boolean} daylight @param {number} opacity */
 const paintPulses=(cx,cy,time,daylight,opacity)=>{
  context.globalCompositeOperation=daylight?'source-over':'lighter';
  for(const pulse of pulses){
   if(time<pulse.born)continue;
   if(!pulse.path){
    const front=projected.map((p,i)=>/** @type {const} */([i,Math.hypot(p.x-cx,p.y-cy)])).filter(([i])=>projected[i].d>.72).sort((a,b)=>a[1]-b[1]).slice(0,20);
    pulse.path=walk(front[Math.floor(Math.random()*front.length)]?.[0]??0);
   }
   const path=pulse.path,end=path.length-1,head=(time-pulse.born)*PULSE_SPEED;
   if(head-TAIL>end){pulse.path=null;pulse.born=time+Math.random()*.8;continue;}
   if(end<1)continue;
   /** @param {number} value */
   const at=value=>{
    const index=Math.min(end-1,Math.floor(value)),fraction=value-index;
    const a=projected[path[index]],b=projected[path[index+1]];
    return {x:blend(a.x,b.x,fraction),y:blend(a.y,b.y,fraction),d:blend(a.d,b.d,fraction)};
   };
   for(let part=0;part<6;part++){
    const from=head-TAIL*(1-part/6),to=head-TAIL*(1-(part+1)/6);
    if(to<=0||from>=end)continue;
    const a=at(Math.max(0,from)),b=at(Math.min(end,to));
    const alpha=.9*opacity*((part+1)/6)**1.6*((a.d+b.d)/2)**3;
    context.strokeStyle=`rgba(${daylight?'184,100,47':'255,158,96'},${alpha})`;context.lineWidth=1.3;
    context.beginPath();context.moveTo(a.x,a.y);context.lineTo(b.x,b.y);context.stroke();
   }
  }
  context.globalCompositeOperation='source-over';
 };
 /** @param {number} now */
 function draw(now){
  raf=0;
  if(reduced?.matches)finish();
  const active=transition;
  const progress=active?clamp((now-active.start)/(active.kind==='opening'?1080:320)):0;
  if(active&&progress===1)finish();
  show(transition?.kind??(phase==='loading'?'waiting':'idle'));
  if(!transition&&phase!=='loading'){
   if(element.width!==1)element.width=1;
   if(element.height!==1)element.height=1;
   painted=false;return;
  }
  if(!width||!height)return;
  const pixelWidth=Math.round(width*dpr),pixelHeight=Math.round(height*dpr);
  if(element.width!==pixelWidth)element.width=pixelWidth;
  if(element.height!==pixelHeight)element.height=pixelHeight;
  context.setTransform(dpr,0,0,dpr,0,0);context.clearRect(0,0,width,height);

  const center=point(options.area?.())??{x:width/2,y:height/2,width,height};
  const time=reduced?.matches?0:(now-origin)/1000;
  const dt=reduced?.matches?0:Math.min(.05,(now-last)/1000);last=now;
  const radius=Math.min(center.width,center.height)*(options.radius??.17)*(1+.012*Math.sin(time*1.3)),focus=radius*3.2;
  const kind=transition?.kind;
  const fold=kind==='retry'?1-progress:kind?progress:0;
  const closing=ease(segment(fold,0,.47));
  const warningGlyph=kind==='error'?warning():undefined;
  const goal=kind==='opening'?point(caret()):kind==='error'?point(warningGlyph):transition?.end;
  if(kind==='opening'&&!goal){finish();show('idle');return;}
  if(kind==='error'){
   hideGlyph(warningGlyph);
   if(goal)errorPoint=goal;
  }
  const target=goal??center;
  const travel=ease(segment(fold,kind==='opening'?.44:0,.84));
  const x=blend(center.x,target.x,travel),y=blend(center.y,target.y,travel);
  const ballX=kind==='error'||kind==='retry'?x:center.x,ballY=kind==='error'||kind==='retry'?y:center.y;
  const half=blend(radius*.42,kind==='opening'?target.height/2:4,ease(segment(fold,.36,.72)));
  const dot=kind!=='opening',stemY=y-(dot?2.5*closing:0);
  yaw+=dt*.22*(1+6*closing);
  const cos=Math.cos(yaw),sin=Math.sin(yaw),pitch=-.32+.06*Math.sin(time*.4),cp=Math.cos(pitch),sp=Math.sin(pitch);
  for(const [index,node] of nodes.entries()){
   const x1=node.x*cos+node.z*sin,z1=-node.x*sin+node.z*cos,y2=node.y*cp-z1*sp,z2=node.y*sp+z1*cp;
   const scale=focus/(focus-z2*radius);
   const collapse=segment(fold-node.lag*.08,0,.42)**3;
   projected[index]={x:blend(ballX+x1*radius*scale,x,collapse),y:blend(ballY-y2*radius*scale,stemY-node.y*half,collapse),d:clamp((z2+1)/2)};
  }
  const daylight=options.daylight?.()??false,warm=segment(fold,.04,.32);
  const color=(daylight?GRAPHITE:WHITE).map((channel,index)=>Math.round(blend(channel,ORANGE[index],warm))).join(',');
  const wire=(1-segment(fold,.40,.51))*(kind==='error'?.48:1);
  context.lineCap='round';
  if(wire>0){
   for(const [a,b] of edges){
    const p=projected[a],q=projected[b],d=(p.d+q.d)/2;
    context.strokeStyle=`rgba(${color},${wire*(.06+.36*d**2.2+.4*closing)})`;context.lineWidth=.6+.5*d+closing;
    context.beginPath();context.moveTo(p.x,p.y);context.lineTo(q.x,q.y);context.stroke();
   }
   for(const p of projected){
    context.fillStyle=`rgba(${color},${wire*.9*p.d**1.8})`;
    context.beginPath();context.arc(p.x,p.y,Math.max(.05,(.6+1.2*p.d)*(1-closing)),0,Math.PI*2);context.fill();
   }
  }
  const pulseOpacity=1-segment(fold,0,.2);
  if(pulseOpacity>0)paintPulses(ballX,ballY,time,daylight,pulseOpacity*(kind==='error'?.48:1));
  const line=segment(fold,.34,.49);
  if(line>0&&kind==='opening'&&flight){
   // Both carets use the same CSS box and glow at the handoff.
   Object.assign(flight.style,{left:`${x-target.width/2}px`,top:`${stemY-half}px`,width:`${target.width}px`,height:`${2*half}px`,opacity:String(line)});
   flight.hidden=false;
  }else if(line>0){
   for(const [stroke,opacity] of [[8,.14],[4,.22],[2,.92]]){
    context.lineWidth=stroke;context.strokeStyle=`rgba(${ORANGE},${opacity*line})`;
    context.beginPath();context.moveTo(x,stemY-half);context.lineTo(x,stemY+half);context.stroke();
   }
   if(dot){
    const opacity=segment(fold,.40,.65)*line;
    context.fillStyle=`rgba(${ORANGE},${opacity})`;context.beginPath();context.arc(x,y+6,1.5,0,Math.PI*2);context.fill();
   }
  }
  painted=phase==='loading';
  if(transition||!reduced?.matches&&phase==='loading')schedule();
 }
 const size=()=>{
  const style=view.getComputedStyle(element);
  // Keep placement in fractional CSS pixels. Only the canvas bitmap is rounded.
  dpr=Math.min(2,view.devicePixelRatio||1);
  width=Number.parseFloat(style.width)||host.clientWidth;
  height=Number.parseFloat(style.height)||host.clientHeight;
  schedule();
 };
 const resize=new ResizeObserver(size);resize.observe(host);size();
 options.skip?.addEventListener('pointerdown',skipOpening,true);
 options.skip?.addEventListener('keydown',skipOpening,true);
 reduced?.addEventListener('change',schedule);
 return {
  update(next,opening,firstFrame){
   const previous=phase;
   if(next===previous&&(next!=='normal'||introDone||!firstFrame))return;
   const previousError=errorPoint;
   const wasPainting=painted;
   phase=next;finish();
   const start=view.performance.now();
   switch(next){
    case 'loading':
     if(previous==='error'&&previousError&&!reduced?.matches)transition={kind:'retry',start,end:previousError};
     break;
    case 'error':{
     introDone=true;
     const target=warning();errorPoint=point(target);
     if(previous==='loading'&&wasPainting&&errorPoint&&!reduced?.matches){
      hideGlyph(target??undefined);transition={kind:'error',start};
     }
     break;
    }
    case 'normal':
     if(firstFrame&&!introDone){
      introDone=true;
      const target=caret();
      if(opening&&!reduced?.matches&&point(target)){
       hideGlyph(target??undefined);transition={kind:'opening',start};
      }
     }
     break;
   }
   schedule();
  },
  destroy(){
   finish();view.cancelAnimationFrame(raf);resize.disconnect();
   options.skip?.removeEventListener('pointerdown',skipOpening,true);options.skip?.removeEventListener('keydown',skipOpening,true);
   reduced?.removeEventListener('change',schedule);
  },
 };
}
