import {useCallback,useLayoutEffect,useState,type RefObject} from 'react';
import type {CompositionDocument,InstanceTimeRange} from '@motionharness/core/composition';
import {timelineTimeToPixel,type TimelineState} from './timeline.js';
import {useStudioI18n} from '../lib/i18n.js';

/** Which video a bound sound will edit while it is pointed at or pressed.
 * Pressing outlasts leaving the clip, so a trim keeps its feedback until release. */
export function useLinkedVideo({document,owners,rows}:{document:CompositionDocument;owners:ReadonlyMap<string,string>;rows:RefObject<HTMLElement|null>}){
 const [hovered,setHovered]=useState<string>(),[pressed,setPressed]=useState<string>();
 const linkVideo=useCallback((audio:string|undefined,press=false)=>{
  if(!press){setHovered(audio);return;}
  setPressed(audio);
  const release=()=>{setPressed(undefined);globalThis.removeEventListener('pointerup',release);globalThis.removeEventListener('pointercancel',release);};
  globalThis.addEventListener('pointerup',release);globalThis.addEventListener('pointercancel',release);
 },[]);
 const audio=pressed??hovered,video=audio&&document.instances[audio]?.linkedVideo?owners.get(audio):undefined;
 // The band stands in for the video row only while that row is off screen:
 // scrolled away, inside a folded group, filtered out or hidden.
 const [rowShown,setRowShown]=useState(false);
 useLayoutEffect(()=>{
  const node=rows.current;if(!video||!node){setRowShown(false);return;}
  let scroller:HTMLElement|null=node.parentElement;
  while(scroller&&!/auto|scroll/.test(getComputedStyle(scroller).overflowY))scroller=scroller.parentElement;
  const measure=()=>{
   const row=[...node.querySelectorAll<HTMLElement>('.studio-timeline-row:not([data-property-row])')].find(item=>item.dataset.timelineInstance===video);
   if(!row){setRowShown(false);return;}
   const box=row.getBoundingClientRect(),view=scroller?.getBoundingClientRect(),ruler=scroller?.querySelector('.studio-timeline-ruler-row')?.getBoundingClientRect();
   const top=Math.max(view?.top??-Infinity,ruler?.bottom??-Infinity),bottom=view?.bottom??Infinity;
   setRowShown(box.bottom-4>top&&box.top+4<bottom);
  };
  measure();scroller?.addEventListener('scroll',measure,{passive:true});
  return()=>scroller?.removeEventListener('scroll',measure);
 });
 return {video,pressed:Boolean(pressed&&video),rowShown,linkVideo};
}

/** A strip along the top of the timeline spanning the video a bound sound
 * edits. Its bright ends mark the video's edges; an end that runs past the
 * timeline is simply cut off. */
export function LinkedVideoBand({range,label,view,pressed}:{range:InstanceTimeRange;label:string;view:TimelineState;pressed:boolean}){
 const {text}=useStudioI18n();
 const left=timelineTimeToPixel(view,range.visibleStart),right=timelineTimeToPixel(view,range.visibleEnd);
 if(right<=0||left>=view.width||right<=left)return null;
 return <div className="studio-linked-video-band" data-pressed={pressed||undefined} aria-hidden="true">
  <span className="studio-linked-video-span" style={{left,width:right-left}}/>
  <span className="studio-linked-video-label" style={{left:Math.max(0,left)+8}}>{text(pressed?'正在同步调整视频：{0}':'拖动会同步调整视频：{0}',[label])}</span>
 </div>;
}
