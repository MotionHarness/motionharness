import {useCallback,useId,useLayoutEffect,useRef} from 'react';
import {CornerFrame} from '@motionharness/ui/decoration';

type Shape={x:number;y:number;width:number;height:number};
type Spotlight={anchor:HTMLElement;shape:Shape;step:string;animations:Animation[]};

function frame({x,y,width,height}:Shape):Keyframe{
 return {x:x+'px',y:y+'px',width:width+'px',height:height+'px'};
}
function cornerFrame({x,y,width,height}:Shape){
 return {left:x+'px',top:y+'px',width:width+'px',height:height+'px'};
}
function sameShape(a:Shape,b:Shape){
 return Math.abs(a.x-b.x)<.5&&Math.abs(a.y-b.y)<.5&&Math.abs(a.width-b.width)<.5&&Math.abs(a.height-b.height)<.5;
}
function currentShape(node:SVGRectElement,otherwise:Shape){
 const css=node.ownerDocument.defaultView?.getComputedStyle(node);
 const value=(key:keyof Shape)=>{const parsed=parseFloat(css?.getPropertyValue(key)??'');return Number.isFinite(parsed)?parsed:otherwise[key];};
 return {x:value('x'),y:value('y'),width:value('width'),height:value('height')};
}

/** One rectangular aperture travels between the live overview regions. */
export function useStudioQuickStartSpotlight(){
 const id='studio-quick-start-mask-'+useId();
 const layer=useRef<HTMLDivElement>(null),corners=useRef<HTMLDivElement>(null);
 const hole=useRef<SVGRectElement>(null),edge=useRef<SVGRectElement>(null);
 const placed=useRef<Spotlight>(null);
 const clear=useCallback(()=>{
  for(const animation of placed.current?.animations??[])animation.cancel();
  placed.current=null;
  if(layer.current)layer.current.style.visibility='hidden';
 },[]);
 useLayoutEffect(()=>clear,[clear]);

 const place=useCallback((anchor:HTMLElement,step:string)=>{
  const overlay=layer.current,aperture=hole.current,outline=edge.current,decoration=corners.current;
  if(!overlay||!aperture||!outline||!decoration)return;
  const bounds=overlay.getBoundingClientRect(),box=anchor.getBoundingClientRect();
  if(!bounds.width||!bounds.height||!box.width||!box.height){clear();return;}
  const x=Math.max(1,box.left-bounds.left-4),y=Math.max(1,box.top-bounds.top-4);
  const width=Math.min(bounds.width-1,box.right-bounds.left+4)-x,height=Math.min(bounds.height-1,box.bottom-bounds.top+4)-y;
  if(width<=0||height<=0){clear();return;}
  const shape={x,y,width,height};
  const previous=placed.current;
  if(previous?.anchor===anchor&&previous.step===step&&sameShape(previous.shape,shape))return;
  const view=overlay.ownerDocument.defaultView;
  const move=!previous||previous.anchor!==anchor||previous.step!==step||previous.animations[0]?.playState==='running';
  // If Next is pressed mid-move, continue from the aperture currently on screen.
  const from=previous?currentShape(aperture,previous.shape):{x:-24,y:-24,width:bounds.width+48,height:bounds.height+48};
  const shadeOpening=previous?Number(view?.getComputedStyle(aperture).opacity??1):0;
  for(const animation of previous?.animations??[])animation.cancel();
  for(const node of [aperture,outline])for(const [key,value] of Object.entries(shape))node.setAttribute(key,String(value));
  Object.assign(decoration.style,cornerFrame(shape));
  const animations:Animation[]=[];
  if(move&&typeof aperture.animate==='function'&&!view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches){
   const start=frame(from),end=frame(shape),options={duration:previous?440:630,easing:'cubic-bezier(.24,.72,.24,1)'};
   animations.push(aperture.animate([start,end],options));
   // On entry the full shade takes over from the welcome veil. Only open the
   // cutout when its frame is near the first control, so the editor never flashes.
   if(shadeOpening<1)animations.push(aperture.animate(previous?
    [{opacity:shadeOpening},{opacity:1}]:
    [{opacity:0},{opacity:0,offset:.55},{opacity:1}],{duration:options.duration,easing:'linear'}));
   animations.push(outline.animate([{...start,opacity:.95},{...end,opacity:.68}],options));
   animations.push(decoration.animate([cornerFrame(from),cornerFrame(shape)],options));
  }
  placed.current={anchor,shape,step,animations};
  overlay.dataset.area=step;
  overlay.style.visibility='visible';
 },[clear]);

 return {place,clear,element:<div ref={layer} className="studio-quick-start-spotlight" aria-hidden="true">
  <svg focusable="false">
   <defs><mask id={id} x="0" y="0" width="100%" height="100%" maskUnits="userSpaceOnUse">
    <rect width="100%" height="100%" fill="white"/>
    <rect ref={hole} fill="black"/>
   </mask></defs>
   <rect width="100%" height="100%" mask={'url(#'+id+')'} className="studio-quick-start-shade"/>
   <rect ref={edge} className="studio-quick-start-outline"/>
  </svg>
  <CornerFrame ref={corners} className="studio-quick-start-aperture-corners" active/>
 </div>};
}
