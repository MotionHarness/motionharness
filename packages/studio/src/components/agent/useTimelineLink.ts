import {useEffect,type RefObject} from 'react';

const SVG='http://www.w3.org/2000/svg';
/** Floating glass the thread passes behind, as the glass passes over the picture. */
const GLASS='.studio-agent-pair,.studio-stage-hud,.studio-pro-workflow,.studio-pro-prompt';

/** Whether the part of the timeline holding `rect` is in view (not scrolled or clipped away). */
function inView(node:HTMLElement,rect:DOMRect){
 const x=rect.left+rect.width/2;
 for(let parent=node.parentElement;parent&&!parent.hasAttribute('data-studio-shell');parent=parent.parentElement){
  const style=getComputedStyle(parent);if(style.overflowX==='visible'&&style.overflowY==='visible')continue;
  const box=parent.getBoundingClientRect();if(x<box.left-1||x>box.right+1||rect.bottom<box.top||rect.top>box.bottom)return false;
 }
 return true;
}
/** A moment's mark on the timeline (the draft's, or a saved marker's): the one in view
 * nearest the top, so the timeline's own lane comes before a layer's. */
function timelineMark(host:HTMLElement,selector:string){
 let best:HTMLElement|undefined,top=Infinity;
 for(const node of host.querySelectorAll<HTMLElement>(selector)){
  if(node.closest('.studio-canvas-marker'))continue;
  const rect=node.getBoundingClientRect();
  if(rect.height>0&&rect.top<top&&inView(node,rect)){best=node;top=rect.top;}
 }
 return best;
}
/** Where the thread meets a mark: the top of its plate, over its leader. */
function markEnd(mark:HTMLElement){
 const rect=mark.getBoundingClientRect(),tip=mark.querySelector('.studio-mark-tip')?.getBoundingClientRect(),body=mark.querySelector('.studio-mark-body')?.getBoundingClientRect();
 return {x:tip?.width?tip.left+tip.width/2:rect.left+rect.width/2,y:body?.height?body.top:rect.top};
}
/** The timeline mark of a saved marker (not its mark on the picture). */
export const timelineMarkOf=(id:string)=>`.studio-time-marker[data-time-marker-id="${typeof CSS!=='undefined'&&typeof CSS.escape==='function'?CSS.escape(id):id.replace(/["\\]/g,'\\$&')}"]`;
/** The timeline mark of the note being written. */
export const draftMark='[data-time-marker-draft]';

/** A transient thread from a note to its moment on the timeline (`target`, the mark
 * there): a hairline with a warm accent running down it. It starts on the
 * point the note is for (the centre of `from`, an anchor on the picture) or, `under` a
 * glass with no point of its own, at a lit dot centred on its bottom edge. `glass` is the
 * note's own glass, which the thread passes behind. View state only: it never creates
 * or edits a marker. */
export function useTimelineLink(enabled:boolean,from:RefObject<HTMLElement|null>,target:string,{under=false,glass,delay=0}:{under?:boolean;glass?:RefObject<HTMLElement|null>;delay?:number}={}){
 useEffect(()=>{
  const source=from.current,host=source?.closest<HTMLElement>('[data-studio-shell]');
  if(!enabled||!source||!host)return;
  const id=`studio-link-${Math.random().toString(36).slice(2)}`;
  const svg=document.createElementNS(SVG,'svg');
  svg.setAttribute('class','studio-timeline-link');svg.setAttribute('data-slot','connector-line');svg.setAttribute('data-mh-ui','');svg.setAttribute('data-timeline-link',under?'under':'point');svg.setAttribute('aria-hidden','true');
  svg.style.setProperty('--link-delay',`${delay}s`);
  const sweep=`begin="${delay+.45}s" dur="3.2s" repeatCount="indefinite"`;
  // Glass is cut out of the thread's mask in grey, so the thread shows faintly through it.
  svg.innerHTML=`<defs><mask id="${id}" maskUnits="userSpaceOnUse"><rect width="100%" height="100%" fill="#fff"/><g data-glass=""></g></mask>
   <linearGradient data-slot="connector-gradient" id="${id}-pulse" gradientUnits="userSpaceOnUse" x1="-.28" x2="0" y1="0" y2="0">
    <stop offset="0" stop-opacity="0"/><stop offset=".16" stop-opacity=".08"/><stop offset=".36" stop-opacity=".38"/>
    <stop offset=".55" stop-opacity=".76"/><stop offset=".71" class="studio-link-peak" data-slot="connector-peak"/><stop offset=".80" class="studio-link-peak" data-slot="connector-peak" stop-opacity=".92"/>
    <stop offset=".91" stop-opacity=".40"/><stop offset=".97" stop-opacity=".07"/><stop offset="1" stop-opacity="0"/>
    <animate attributeName="x1" from="-.28" to="1" ${sweep}/><animate attributeName="x2" from="0" to="1.28" ${sweep}/>
   </linearGradient></defs>`+
   `<g mask="url(#${id})" stroke="url(#${id}-pulse)"><path class="studio-timeline-link-line" data-slot="connector-path" pathLength="1"/><path class="studio-timeline-link-halo" data-slot="connector-halo"/><path class="studio-timeline-link-light" data-slot="connector-light"/></g>`+
   (under?'<circle class="studio-timeline-link-dot" r="2.6"/>':'');
  const paths=Array.from(svg.querySelectorAll('path')),holes=svg.querySelector('[data-glass]')!,pulse=svg.querySelector('linearGradient')!,dot=svg.querySelector('circle');
  host.append(svg);
  let frame=0,last='',lastGlass='';
  const draw=()=>{
   frame=requestAnimationFrame(draw);
   const theme=host.dataset.studioTheme??'dark';if(svg.dataset.mhUiTheme!==theme)svg.dataset.mhUiTheme=theme;
   const mark=timelineMark(host,target);svg.style.display=mark?'':'none';if(!mark)return;
   const box=host.getBoundingClientRect(),scaleX=box.width/(host.clientWidth||box.width),scaleY=box.height/(host.clientHeight||box.height);
   const x=(value:number)=>(value-box.left)/scaleX,y=(value:number)=>(value-box.top)/scaleY;
   const end=markEnd(mark),at=source.getBoundingClientRect();
   const x0=x(at.left+at.width/2),y0=y(under?at.bottom:at.top+at.height/2+3);
   const x1=x(end.x),y1=y(end.y),middle=(y0+y1)/2,f=(value:number)=>value.toFixed(1);
   const d=`M${f(x0)} ${f(y0)}C${f(x0)} ${f(middle)} ${f(x1)} ${f(middle)} ${f(x1)} ${f(y1)}`;
   if(d!==last){
    for(const path of paths)path.setAttribute('d',d);dot?.setAttribute('cx',f(x0));dot?.setAttribute('cy',f(y0));
    // The gradient's 0..1 axis runs from the note to the timeline, including on vertical links.
    const dx=x1-x0,dy=y1-y0;pulse.setAttribute('gradientTransform',`matrix(${f(dx)} ${f(dy)} ${f(-dy)} ${f(dx)} ${f(x0)} ${f(y0)})`);last=d;
   }
   const panes=[glass?.current,...host.querySelectorAll<HTMLElement>(GLASS)].filter((node):node is HTMLElement=>Boolean(node)&&node!==source);
   const cut=panes.map(node=>{const r=node.getBoundingClientRect();if(!r.width)return '';const round=parseFloat(getComputedStyle(node).borderTopLeftRadius)||0;
    return `<rect x="${f(x(r.left))}" y="${f(y(r.top))}" width="${f(r.width/scaleX)}" height="${f(r.height/scaleY)}" rx="${round}" fill="#3a3a3a"/>`;}).join('');
   if(cut!==lastGlass){holes.innerHTML=cut;lastGlass=cut;}
  };
  draw();
  return()=>{cancelAnimationFrame(frame);svg.remove();};
 },[from,enabled,target,under,glass,delay]);
}
