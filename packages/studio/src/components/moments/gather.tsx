
const reduced=()=>typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A point being placed: a few motes converge on it, where the note then rises.
 * The same gathering as the site's opening, at the scale of a mark. */
export function gatherInto(marker:HTMLElement){
 if(reduced()||typeof marker.animate!=='function')return;
 const layer=marker.parentElement;if(!layer)return;
 const x=parseFloat(marker.style.left)||0,y=parseFloat(marker.style.top)||0,motes:HTMLElement[]=[];
 const targets=[[-12,-12],[12,-12],[12,12],[-12,12],[0,0]];
 for(let i=0;i<18;i++){
  const mote=document.createElement('i');mote.className='studio-gather-mote';if(i%3===0)mote.dataset.warm='';
  mote.style.left=`${x}px`;mote.style.top=`${y}px`;layer.append(mote);motes.push(mote);
  const angle=Math.random()*Math.PI*2,radius=44+Math.random()*44,[tx,ty]=targets[i%targets.length];
  mote.animate([{transform:`translate(${Math.cos(angle)*radius}px,${Math.sin(angle)*radius}px) scale(.5)`,opacity:0},{opacity:1,offset:.35},{transform:`translate(${tx}px,${ty}px) scale(1)`,opacity:.9}],
   {duration:380,delay:Math.random()*90,easing:'cubic-bezier(.2,.8,.2,1)',fill:'forwards'});
 }
 setTimeout(()=>{for(const mote of motes)mote.animate([{opacity:.9},{opacity:0}],{duration:160,fill:'forwards'}).finished.then(()=>mote.remove(),()=>mote.remove());},440);
}

/** The Agent has finished a request: a light runs from its 修改单 card to the
 * marker on the picture, whose plate glows and whose tick draws as it arrives. */
export function confirmInto(from:HTMLElement,markerId:string){
 if(reduced()||typeof from.animate!=='function')return;
 const host=from.closest<HTMLElement>('[data-studio-shell]');if(!host)return;
 const a=from.getBoundingClientRect(),time=host.dataset.previewTime;
 const selector=`.studio-canvas-marker[data-done][data-time-marker-id="${CSS.escape(markerId)}"]`;
 const target=host.querySelector<HTMLElement>(selector);
 if(target){fly(host,a,target);return;}
 // Pro briefly removes its canvas marks while presenting the new revision.
 // Use the same moment's replacement, not a mark revealed later by a seek.
 const canvas=host.querySelector('.studio-canvas-mount');if(!canvas)return;
 const observer=new MutationObserver(()=>{
  if(time!==undefined&&host.dataset.previewTime!==undefined&&host.dataset.previewTime!==time){stop();return;}
  const next=canvas.querySelector<HTMLElement>(selector);
  if(next){stop();if(!reduced())fly(host,a,next);}
 });
 const stop=()=>{observer.disconnect();clearTimeout(timeout);};
 const timeout=setTimeout(stop,1200);
 observer.observe(canvas,{childList:true,subtree:true,attributes:true,attributeFilter:['data-done']});
}

function fly(host:HTMLElement,a:DOMRect,to:HTMLElement){
 const box=host.getBoundingClientRect(),b=to.getBoundingClientRect();
 const sx=a.left+a.width/2-box.left,sy=a.top+a.height/2-box.top,ex=b.left+b.width/2-box.left,ey=b.top+b.height/2-box.top;
 const cx=(sx+ex)/2,cy=Math.min(sy,ey)-70,frames:Keyframe[]=[];
 for(let step=0;step<=16;step++){const t=step/16,x=(1-t)**2*sx+2*(1-t)*t*cx+t*t*ex,y=(1-t)**2*sy+2*(1-t)*t*cy+t*t*ey;frames.push({transform:`translate(${x-sx}px,${y-sy}px)`,opacity:Math.min(1,t*8)});}
 const dot=document.createElement('i');dot.className='studio-confirm-dot';dot.style.left=`${sx}px`;dot.style.top=`${sy}px`;host.append(dot);
 const travel=760;
 to.querySelector('.studio-marker-token-check path')?.animate([{strokeDashoffset:12},{strokeDashoffset:12,offset:.72},{strokeDashoffset:0}],{duration:travel+300,easing:'ease-out'});
 dot.animate(frames,{duration:travel,easing:'cubic-bezier(.45,0,.25,1)',fill:'forwards'}).finished.then(()=>{
  dot.remove();
  to.querySelector('.studio-mark-body')?.animate([{filter:'none'},{filter:'var(--studio-marker-confirm-light)',offset:.3},{filter:'none'}],{duration:900});
 },()=>dot.remove());
}
