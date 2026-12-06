import {useCallback,useLayoutEffect,useMemo,useState,type RefObject} from 'react';
import type {CompositionDocument,InstanceTimeRange} from '@motionharness/core/composition';
import {timelineTimeToPixel,type TimelineState} from './timeline.js';
import {useStudioI18n} from '../lib/i18n.js';

/** A video and its bound sounds move together. Pointing at or pressing either
 * side reports the other: a sound clip names its video, a video bar its sounds.
 * Pressing outlasts leaving the clip, so a drag keeps its feedback until release. */
export function useLinkedVideo({document,owners,rows}:{document:CompositionDocument;owners:ReadonlyMap<string,string>;rows:RefObject<HTMLElement|null>}){
 const [hovered,setHovered]=useState<string>(),[pressed,setPressed]=useState<string>();
 const linkVideo=useCallback((audio:string|undefined,press=false)=>{
  if(!press){setHovered(audio);return;}
  setPressed(audio);
  const release=()=>{setPressed(undefined);globalThis.removeEventListener('pointerup',release);globalThis.removeEventListener('pointercancel',release);};
  globalThis.addEventListener('pointerup',release);globalThis.addEventListener('pointercancel',release);
 },[]);
 // Each video with sound bound to it, and those sounds.
 const bound=useMemo(()=>{const map=new Map<string,string[]>();for(const [id,instance] of Object.entries(document.instances)){const video=instance.linkedVideo?owners.get(id):undefined;if(video)map.set(video,[...(map.get(video)??[]),id]);}return map;},[document,owners]);
 const source=pressed??hovered,fromSound=Boolean(source&&document.instances[source]?.linkedVideo);
 const video=fromSound?owners.get(source!):source&&bound.has(source)?source:undefined;
 const sounds=video&&!fromSound?bound.get(video)!:[];
 // The band stands in for the other side only while none of it is on screen:
 // scrolled away, inside a folded group, filtered out or hidden.
 const [rowShown,setRowShown]=useState(false),targets=fromSound?(video?[video]:[]):sounds;
 useLayoutEffect(()=>{
  const node=rows.current;if(!targets.length||!node){setRowShown(false);return;}
  let scroller:HTMLElement|null=node.parentElement;
  while(scroller&&!/auto|scroll/.test(getComputedStyle(scroller).overflowY))scroller=scroller.parentElement;
  const root=scroller??node;
  const measure=()=>{
   const elements=fromSound
    ?[...node.querySelectorAll<HTMLElement>('.studio-timeline-row:not([data-property-row])')].filter(item=>item.dataset.timelineInstance===video)
    // The clip box itself: its wrapper has no height of its own.
    :[...root.querySelectorAll<HTMLElement>('[data-audio-clip-id]')].filter(item=>targets.includes(item.dataset.audioClipId!)).map(item=>item.querySelector<HTMLElement>('[data-slot="audio-clip"]')??item);
   const view=scroller?.getBoundingClientRect(),ruler=scroller?.querySelector('.studio-timeline-ruler-row')?.getBoundingClientRect();
   const top=Math.max(view?.top??-Infinity,ruler?.bottom??-Infinity),bottom=view?.bottom??Infinity;
   setRowShown(elements.some(item=>{const box=item.getBoundingClientRect();return box.bottom-4>top&&box.top+4<bottom;}));
  };
  measure();scroller?.addEventListener('scroll',measure,{passive:true});
  return()=>scroller?.removeEventListener('scroll',measure);
 });
 return {video,sounds,direction:(fromSound?'video':'sounds') as 'video'|'sounds',sources:bound,pressed:Boolean(pressed&&video),rowShown,linkVideo};
}

/** A strip along the top of the timeline spanning the bound video, shown for
 * whichever side of the link is off screen. Its bright ends mark the video's
 * edges; an end that runs past the timeline is simply cut off. */
export function LinkedVideoBand({range,label,view,pressed,direction='video'}:{range:InstanceTimeRange;label:string;view:TimelineState;pressed:boolean;direction?:'video'|'sounds'}){
 const {text}=useStudioI18n();
 const left=timelineTimeToPixel(view,range.visibleStart),right=timelineTimeToPixel(view,range.visibleEnd);
 if(right<=0||left>=view.width||right<=left)return null;
 return <div className="studio-linked-video-band" data-pressed={pressed||undefined} aria-hidden="true">
  <span className="studio-linked-video-span" style={{left,width:right-left}}/>
  <span className="studio-linked-video-label" style={{left:Math.max(0,left)+8}}>{direction==='video'?text(pressed?'正在同步调整视频：{0}':'拖动会同步调整视频：{0}',[label]):text(pressed?'正在同步移动声音：{0}':'拖动会同步移动声音：{0}',[label])}</span>
 </div>;
}
