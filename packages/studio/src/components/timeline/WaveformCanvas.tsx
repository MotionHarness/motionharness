import {createContext,memo,useLayoutEffect,useMemo,useRef,useState,type CanvasHTMLAttributes} from 'react';
import {useStudioTheme} from '../../lib/theme.js';

/** Display preference only. Peaks and authored audio gain remain unchanged. */
export const WaveformActualAmplitude=createContext(false);
export type WaveformReader=(start:number,end:number,columns:number)=>Float32Array;
const pitch=2;

/** Both timelines draw the same source-normalized envelope. The normalizer is
 * source-wide, never the current viewport or the clip's edited volume. */
export function waveformEnvelope(peaks:Float32Array,height:number,sourcePeak:number,actualAmplitude=false,gain=1){
 const middle=height/2,scale=Math.max(0,middle-2)/(actualAmplitude?1:Math.max(sourcePeak,.02));
 return Array.from({length:peaks.length/2},(_,index)=>[
  index*pitch,middle-(index%2?-1:1)*Math.max(-peaks[index*2],peaks[index*2+1])*gain*scale,
 ] as const);
}

/** A shared, viewport-sized canvas. Playback time is deliberately absent from
 * its inputs; resizing or recolouring reuses the same sampled envelope. */
export const WaveformCanvas=memo(function WaveformCanvas({reader,start,pixelsPerSecond,width,sourcePeak,actualAmplitude=false,gain=1,...attributes}:Omit<CanvasHTMLAttributes<HTMLCanvasElement>,'width'|'height'> & {
 reader?:WaveformReader;start:number;pixelsPerSecond:number;width:number;sourcePeak:number;actualAmplitude?:boolean;gain?:number;
}){
 const canvas=useRef<HTMLCanvasElement>(null),{theme}=useStudioTheme(),[height,setHeight]=useState(40);
 useLayoutEffect(()=>{
  const node=canvas.current;if(!node)return;
  const measure=()=>{if(node.clientHeight>0)setHeight(node.clientHeight);};measure();
  const observer=new ResizeObserver(measure);observer.observe(node);return()=>observer.disconnect();
 },[]);
 const peaks=useMemo(()=>{
  if(!reader||width<=0)return undefined;
  const columns=Math.floor(width/pitch)+1;
  return reader(start-pitch/2/pixelsPerSecond,start+(columns-.5)*pitch/pixelsPerSecond,columns);
 },[reader,start,pixelsPerSecond,width]);
 useLayoutEffect(()=>{
  const node=canvas.current;if(!node||!peaks||width<=0)return;
  const ratio=node.ownerDocument.defaultView?.devicePixelRatio||1;
  node.width=Math.max(1,Math.round(width*ratio));node.height=Math.max(1,Math.round(height*ratio));
  const context=node.getContext('2d');if(!context)return;context.setTransform(ratio,0,0,ratio,0,0);
  const points=waveformEnvelope(peaks,height,sourcePeak,actualAmplitude,gain);
  if(!points.length)return;
  const trace=()=>{
   context.beginPath();context.moveTo(...points[0]);
   for(let i=1;i<points.length;i++){const [x,y]=points[i-1],[nx,ny]=points[i];context.quadraticCurveTo(x,y,(x+nx)/2,(y+ny)/2);}
   context.lineTo(...points.at(-1)!);context.stroke();
  };
  const ink=getComputedStyle(node).getPropertyValue('--studio-wave-ink').trim(),tint=(opacity:number)=>`rgb(${ink} / ${opacity})`;
  context.lineJoin='round';context.strokeStyle=tint(.16);context.lineWidth=1.6;context.shadowColor=tint(.7);context.shadowBlur=5*ratio;trace();
  const shade=context.createLinearGradient(0,0,0,height);shade.addColorStop(0,tint(.5));shade.addColorStop(.5,tint(.95));shade.addColorStop(1,tint(.5));
  context.strokeStyle=shade;context.lineWidth=1/ratio;context.shadowColor=tint(.55);context.shadowBlur=1.5*ratio;trace();
 },[peaks,width,height,sourcePeak,actualAmplitude,gain,theme]);
 return <canvas {...attributes} ref={canvas} data-waveform-amplitude={actualAmplitude?'actual':'normalized'}/>;
});
