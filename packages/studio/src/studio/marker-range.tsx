import {createContext,useContext,useEffect,useId,useMemo,useRef,useState,type ReactNode} from 'react';
import type {ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {TimelineGeometry} from '../components/timeline/TimelineRanges.js';
import type {TimelineViewSource} from './TimelineView.js';

export type MarkerRangeDraft={id?:string;start:number;end?:number};
type Preview=MarkerRangeDraft&{owner:string;resize(end:number):void};
type Timeline=Pick<TimelineViewSource,'read'|'dispatch'>;
type RangeContext={
 preview?:Preview;marker?:ListedTimeMarker;
 read():ReturnType<Timeline['read']>;
 register(element:HTMLElement,view:TimelineGeometry):()=>void;
 publish(owner:string,draft?:MarkerRangeDraft,resize?:(end:number)=>void):void;
 reveal(draft:MarkerRangeDraft):void;
};
const Context=createContext<RangeContext|null>(null);

/** Annotation drafts share the visible timeline without changing the saved document. */
export function MarkerRangeProvider({timeline,project,children}:{timeline:Timeline;project(draft:MarkerRangeDraft):ListedTimeMarker|undefined;children:ReactNode}){
 const [drafts,setDrafts]=useState(()=>new Map<string,Preview>());
 const preview=[...drafts.values()].at(-1);
 const lanes=useRef(new Map<HTMLElement,TimelineGeometry>());
 const ports=useRef({timeline,project});ports.current={timeline,project};
 const actions=useMemo(()=>{
  const read=()=>{
   const main=ports.current.timeline.read();
   const visible=[...lanes.current].find(([element])=>element.getBoundingClientRect().width>0);
   return visible?{...main,...visible[1]}:main;
  };
  return {
   read,
   register(element:HTMLElement,{width,scroll,pixelsPerSecond}:TimelineGeometry){
    // Lanes supply geometry; duration and clock come from the current controller.
    lanes.current.set(element,{width,scroll,pixelsPerSecond});return()=>{lanes.current.delete(element);};
   },
   publish(owner:string,draft?:MarkerRangeDraft,resize:(end:number)=>void=()=>{}){setDrafts(current=>{
    if(!draft&&!current.has(owner))return current;
    const next=new Map(current);next.delete(owner);if(draft)next.set(owner,{...draft,owner,resize});return next;
   });},
   reveal(draft:MarkerRangeDraft){
    const view=read(),main=ports.current.timeline.read();
    // A collapsed progress strip shows the entire project and owns no scroll.
    if(view.width!==main.width||view.pixelsPerSecond!==main.pixelsPerSecond)return;
    const projected=draft.id?ports.current.project(draft)?.occurrences:undefined;
    const hit=projected?.find(hit=>hit.end>=view.scroll/view.pixelsPerSecond&&hit.start<=(view.scroll+view.width)/view.pixelsPerSecond)??projected?.[0]??draft;
    const start=hit.start*view.pixelsPerSecond-view.scroll,end=(hit.end??hit.start)*view.pixelsPerSecond-view.scroll;
    const inset=Math.min(24,view.width/20);
    const delta=end>view.width-inset?end-view.width+inset:start<inset?start-inset:0;
    if(delta)ports.current.timeline.dispatch({type:'scroll',delta});
   },
  };
 },[]);
 const marker=preview?.id?project(preview):undefined;
 return <Context.Provider value={{...actions,preview,marker}}>{children}</Context.Provider>;
}
export const useMarkerRangePreview=()=>useContext(Context);

/** A default is sampled only when range is enabled; zooming never retimes a draft. */
export function defaultMarkerRangeDuration(view:TimelineGeometry,start:number,maximum:number){
 return Math.max(0,Math.min(view.width/view.pixelsPerSecond/3,5,maximum-start));
}
type RangeOptions={id?:string;start:number;maximum?:number;duration?:number};
export function useMarkerRangeEditor(options?:RangeOptions){
 const context=useContext(Context),owner=useId();
 const active=Boolean(options);
 const initialStart=options?.start??0,initialDuration=options?.duration??0,initialEnd=initialStart+initialDuration;
 const [start,setStart]=useState(String(initialStart)),[end,setEnd]=useState(String(initialEnd));
 const [enabled,setEnabled]=useState(initialDuration>0),[error,setError]=useState('');
 const [dirtyStart,setDirtyStart]=useState(false),[dirtyEnd,setDirtyEnd]=useState(false);
 const prevInit=useRef({active,id:options?.id,start:initialStart,duration:initialDuration});
 // Re-sync range state when opening a draft, switching edited marker, or moving anchor time before user edits.
 useEffect(()=>{
  const prev=prevInit.current;
  prevInit.current={active,id:options?.id,start:initialStart,duration:initialDuration};
  const identityChanged=prev.active!==active||prev.id!==options?.id;
  if(identityChanged){
   setStart(String(initialStart));
   setEnd(String(initialEnd));
   setEnabled(initialDuration>0);
   setDirtyStart(false);
   setDirtyEnd(false);
   setError('');
   return;
  }
  if(!active)return;
  if(!dirtyStart&&prev.start!==initialStart){
   setStart(String(initialStart));
   if(!dirtyEnd){
    setEnd(String(enabled?initialStart+initialDuration:initialStart));
   }
  }else if(!dirtyEnd&&prev.duration!==initialDuration){
   setEnd(String(initialEnd));
   setEnabled(initialDuration>0);
  }
 },[active,options?.id,initialStart,initialDuration,initialEnd,dirtyStart,dirtyEnd,enabled]);
 const maximum=options?.maximum??context?.read().duration??Infinity;
 const at=Number(start),until=Number(end);
 const changedStart=dirtyStart&&start!==String(initialStart),changedEnd=dirtyEnd&&end!==String(initialEnd);
 const validStart=start.trim()!==''&&Number.isFinite(at)&&(!changedStart||at>=0&&at<=maximum);
 const valid=validStart&&(!enabled||end.trim()!==''&&Number.isFinite(until)&&until>at&&(!changedStart&&!changedEnd||until<=maximum));
 const publish=context?.publish;
 const resize=useMemo(()=>(value:number)=>{setEnd(String(Math.max(Number(start),Math.min(maximum,value))));setEnabled(value>Number(start));setDirtyEnd(true);setError('');},[start,maximum]);
 useEffect(()=>{
  if(options&&publish&&valid)publish(owner,{id:options.id,start:at,...(enabled?{end:until}:{})},resize);
 },[publish,owner,active,options?.id,at,until,enabled,valid,resize]);
 useEffect(()=>{if(options&&publish)return()=>publish(owner);},[publish,owner,active,options?.id]);
 const reset=()=>{setStart(String(initialStart));setEnd(String(initialStart));setEnabled(false);setDirtyStart(false);setDirtyEnd(false);setError('');};
 const setRanged=(next:boolean)=>{
  setError('');
  setDirtyEnd(true);
  if(!next){setEnabled(false);return;}
  if(!validStart){setError('请输入有效的标记起止时间，结束时间应晚于开始时间且不超过工程末尾。');return;}
  const duration=context?defaultMarkerRangeDuration(context.read(),at,maximum):Math.max(0,Math.min(5,maximum-at));
  if(duration<=0){setEnabled(false);setError('已到工程末尾，无法向后添加范围。');return;}
  setEnd(String(at+duration));setEnabled(true);
  context?.reveal({id:options?.id,start:at,end:at+duration});
 };
 const validate=()=>{
  if(valid)return true;
  setError('请输入有效的标记起止时间，结束时间应晚于开始时间且不超过工程末尾。');return false;
 };
 return {owner,start,end,maximum,enabled,error,valid,at,duration:enabled?until-at:0,changedStart,setRanged,reset,validate,
  setStart:(value:string)=>{setError('');setDirtyStart(true);setStart(value);},setEnd:(value:string)=>{setError('');setDirtyEnd(true);setEnd(value);}};
}
export type MarkerRangeEditor=ReturnType<typeof useMarkerRangeEditor>;
