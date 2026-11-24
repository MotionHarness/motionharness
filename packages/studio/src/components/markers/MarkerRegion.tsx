import {MarkerRegion as SharedMarkerRegion} from '@motionharness/ui/marker';
import type {MarkerAnchor} from '@motionharness/sdk';
import {useEffect,useRef,useState,type CSSProperties} from 'react';
import type {ViewportState} from '../../studio/viewport.js';
import {markerTone} from './MarkerToken.js';

type RegionProps={anchor?:MarkerAnchor;viewport:ViewportState;color:string;id?:string;style?:CSSProperties;leaving?:boolean};
/** Keep a cancelled selection just long enough to fade, without retaining a hit target. */
export function MarkerRegion(props:RegionProps){
 const visible=props.anchor?.width!==undefined,last=useRef<RegionProps|undefined>(undefined),[,redraw]=useState(0);
 if(visible)last.current=props;
 useEffect(()=>{
  if(visible||!last.current)return;
  const timer=setTimeout(()=>{last.current=undefined;redraw(value=>value+1);},120);
  return()=>clearTimeout(timer);
 },[visible]);
 const value=visible?props:last.current;if(!value?.anchor||value.anchor.width===undefined)return null;
 const {anchor,viewport,color,id,style,leaving}=value;
 const fading=leaving||!visible;
 return <SharedMarkerRegion className={`studio-marker-region${fading?' studio-marker-region-leaving':''}`} leaving={fading} data-marker-region={id??'draft'} style={{left:viewport.x+anchor.x*viewport.scale,top:viewport.y+anchor.y*viewport.scale,width:anchor.width*viewport.scale,height:anchor.height*viewport.scale,color:markerTone(color),...style}}/>;
}
