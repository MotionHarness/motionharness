import {MarkerNoteLeader} from '@motionharness/ui/marker';
import {forwardRef,useImperativeHandle,useLayoutEffect,useRef,type CSSProperties,type HTMLAttributes,type ReactNode} from 'react';
import {expandMarkerGlass,markerGlassClip,OPEN_MARKER_GLASS,type MarkerGlassBox} from './marker-glass-motion.js';
import {markerNoteLayout} from './marker-note-layout.js';

export type MarkerNoteSource={plate?:Element;from:MarkerGlassBox;expanded?:boolean};
export type MarkerNoteHandle={element:HTMLDivElement|null;readonly finishing:boolean;finish():void};
/** Capture the hovered plate before selection or focus can change its dimensions. */
export function markerNoteSource(plate:HTMLElement):MarkerNoteSource{
 const box=plate.getBoundingClientRect();
 return {plate,from:{left:box.left,top:box.top,right:box.right,bottom:box.bottom,radius:parseFloat(getComputedStyle(plate).borderTopLeftRadius)||6},expanded:getComputedStyle(plate.querySelector('.studio-mark-note')??plate).whiteSpace==='normal'};
}

/** Shared shell for drafts, ordinary notes and split requests. The parent is the
 * picked point; the nearest note area supplies bounds. Content owns saving. */
export const MarkerNote=forwardRef<MarkerNoteHandle,Omit<HTMLAttributes<HTMLDivElement>,'color'|'children'|'onPointerDown'|'onClick'|'onContextMenu'|'onKeyDown'>&{
 color:string;source?:MarkerNoteSource;card?:ReactNode;close?():void;children:ReactNode;
}>(function MarkerNote({color,source,card,close,children,className='',style,...props},ref){
 const element=useRef<HTMLDivElement>(null),ghost=useRef<HTMLSpanElement>(null),leaving=useRef(false),closing=useRef<Animation|null>(null);
 const reduced=Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
 const morph=Boolean(source)&&!reduced;
 const toolbar=source?.plate?.closest('.studio-timeline-panel')?.querySelector(':scope > .studio-transport');
 const arrange=()=>{
  const note=element.current,point=note?.parentElement;if(!note||!point||point.closest('[hidden]'))return;
  const area=point.closest<HTMLElement>('[data-marker-note-area]'),bounds=area?.getBoundingClientRect();
  const areaWidth=area?.clientWidth||bounds?.width||window.innerWidth,areaHeight=area?.clientHeight||bounds?.height||window.innerHeight;
  const sx=bounds?.width?bounds.width/areaWidth:1,sy=bounds?.height?bounds.height/areaHeight:1;
  const at=point.getBoundingClientRect(),x=(at.left-(bounds?.left??0))/sx,y=(at.top-(bounds?.top??0))/sy;
  const obstacle=area?.closest('[data-studio-shell]')?.querySelector('[data-marker-note-obstacle]')?.getBoundingClientRect();
  const top=Math.max(16,obstacle?(obstacle.bottom-(bounds?.top??0))/sy+12:16);
  const edge=toolbar?.getBoundingClientRect();
  const alignBottom=edge?.height?(edge.bottom-(bounds?.top??0))/sy:undefined;
  note.style.width=`${Math.min(520,Math.max(1,areaWidth-32))}px`;
  const width=note.offsetWidth,height=note.offsetHeight;
  const centre=source?(source.from.left+source.from.right)/2:undefined;
  const layout=markerNoteLayout({x,y,width,height,areaWidth,areaHeight,top,alignBottom,...(centre===undefined?{}:{centre:(centre-(bounds?.left??0))/sx})});
  note.toggleAttribute('data-below',layout.below);note.toggleAttribute('data-tip-hidden',layout.tipHidden);
  note.style.setProperty('--shift',`${layout.shift}px`);note.style.setProperty('--leader',`${layout.leader}px`);
 };
 useLayoutEffect(()=>{arrange();});
 useLayoutEffect(()=>{
  const note=element.current;if(!note)return;
  const observer=new ResizeObserver(arrange),area=note.closest('[data-marker-note-area]');
  const obstacle=area?.closest('[data-studio-shell]')?.querySelector('[data-marker-note-obstacle]');
  for(const target of [note,area,obstacle,toolbar,toolbar?.parentElement])if(target)observer.observe(target);
  window.addEventListener('resize',arrange);return()=>{observer.disconnect();window.removeEventListener('resize',arrange);};
 },[source,toolbar]);
 const placeGhost=(box:MarkerGlassBox)=>{
  const note=element.current,plate=ghost.current;if(!note||!plate)return;
  const to=note.getBoundingClientRect();
  Object.assign(plate.style,{left:`${box.left-to.left}px`,top:`${box.top-to.top}px`,width:`${box.right-box.left}px`,height:`${box.bottom-box.top}px`});
  plate.style.setProperty('--marker-plate-width',`${box.right-box.left}px`);
 };
 useLayoutEffect(()=>{
  const body=element.current?.querySelector<HTMLElement>('.studio-point-note-body');
  if(!morph||!source||!body)return;
  placeGhost(source.from);
  const {animation}=expandMarkerGlass(body,source.from,element.current!.hasAttribute('data-below'));
  return()=>animation.cancel();
 },[]);
 const finish=()=>{
  if(leaving.current)return;leaving.current=true;
  const note=element.current,body=note?.querySelector<HTMLElement>('.studio-point-note-body'),plate=source?.plate?.isConnected?source.plate.getBoundingClientRect():undefined;
  if(!note||!body||!plate?.width||reduced){close?.();return;}
  note.dataset.leaving='';
  for(const animation of body.getAnimations())animation.cancel();
  body.dataset.settling='';
  const to=body.getBoundingClientRect(),below=note.hasAttribute('data-below'),dy=below?plate.top-to.top:plate.bottom-to.bottom;
  for(const child of Array.from(body.children))child.animate([{opacity:1},{opacity:0}],{duration:110,fill:'forwards'});
  if(ghost.current){placeGhost(plate);ghost.current.style.animation='none';ghost.current.animate([{opacity:0},{opacity:0,offset:.55},{opacity:1}],{duration:240,fill:'forwards'});}
  const animation=body.animate([{transform:'none',clipPath:OPEN_MARKER_GLASS},{transform:`translateY(${dy}px)`,clipPath:markerGlassClip(to,plate,dy,below)}],{duration:240,easing:'cubic-bezier(.5,0,.2,1)',fill:'forwards'});
  closing.current=animation;animation.onfinish=()=>close?.();
 };
 useImperativeHandle(ref,()=>({element:element.current,get finishing(){return leaving.current;},finish}));
 useLayoutEffect(()=>()=>{if(closing.current){closing.current.onfinish=null;closing.current.cancel();}},[]);
 return <div data-telemetry-id="markers.note" {...props} ref={element} className={`studio-point-note ${className}`} data-mh-ui-marker-note="" data-studio-canvas-overlay="" data-morph={morph||undefined} style={{'--mark':color,...style} as CSSProperties}
  onPointerDown={event=>event.stopPropagation()} onClick={event=>event.stopPropagation()} onContextMenu={event=>event.stopPropagation()}
  onKeyDown={event=>{if(event.key==='Escape'&&!event.nativeEvent.isComposing){event.preventDefault();event.stopPropagation();finish();}}}>
  {children}
  {morph&&card&&<span ref={ghost} className="studio-quick-ghost" data-expanded={source?.expanded||undefined} aria-hidden="true">{card}</span>}
  <MarkerNoteLeader className="studio-point-note-tip"/>
 </div>;
});
