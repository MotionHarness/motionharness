import {memo,useEffect,useMemo,useState} from 'react';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import {standardAudioPlayback} from '@motionharness/core/standard-audio';
import type {TimelineState} from '../studio/timeline.js';
import {WaveformCanvas,type WaveformReader} from '../components/timeline/WaveformCanvas.js';
import {standardPeakRate as RATE,type StandardAudioCache,type StandardAudioPeaks} from './audio-data.js';

export function standardWaveformReader(track:StandardAudioTrack,data:StandardAudioPeaks):WaveformReader {
  const {bins,duration,peak}=data,count=bins.length/2,clip=standardAudioPlayback(track,duration);
  return (from,to,columns)=>{
   const result=new Float32Array(columns*2);
   for(let x=0;x<columns;x++){
    const a=clip.sourceTime(from+(to-from)*x/columns),b=clip.sourceTime(from+(to-from)*(x+1)/columns);
    let level=0;
    const read=(lo:number,hi:number)=>{for(let i=Math.max(0,Math.floor(lo*RATE));i<Math.min(count,Math.ceil(hi*RATE));i++)level=Math.max(level,-bins[i*2],bins[i*2+1]);};
    if(track.loop&&(to-from)/columns>=duration)level=peak;
    else if(track.loop&&b<a){read(a,duration);read(0,b);}else read(a,b);
    const amplitude=clip.gain(from+(to-from)*(x+.5)/columns-clip.start);
    result[x*2]=-level*amplitude;result[x*2+1]=level*amplitude;
   }
   return result;
  };
}

/** Standard's adapter maps its existing config to the shared waveform display.
 * Source normalization, drawing, resizing and theme updates live in one place. */
export const StandardAudioWaveform=memo(function StandardAudioWaveform({track,index,cache,view,start,end}:{track:StandardAudioTrack;index:number;cache:StandardAudioCache;view:TimelineState;start:number;end:number}){
 const [data,setData]=useState<StandardAudioPeaks>();
 const visibleStart=Math.max(start,view.scroll/view.pixelsPerSecond),visibleEnd=Math.min(end,(view.scroll+view.width)/view.pixelsPerSecond);
 const width=Math.max(0,Math.round((visibleEnd-visibleStart)*view.pixelsPerSecond));
 useEffect(()=>{let live=true;void cache.peaks(track).then(result=>{if(live)setData(result);}).catch(()=>{});return()=>{live=false;};},[track,cache]);
 const reader=useMemo(()=>data?standardWaveformReader(track,data):undefined,[track,data]);
 return width?<WaveformCanvas reader={reader} start={visibleStart} pixelsPerSecond={view.pixelsPerSecond} width={width} sourcePeak={data?.peak??1}
  className="studio-standard-waveform" data-audio-waveform={index} data-waveform-status={data?'ready':'pending'} data-waveform-kind="source" aria-hidden="true" style={{left:0,width}}/>:null;
},(a,b)=>a.track===b.track&&a.index===b.index&&a.cache===b.cache&&a.start===b.start&&a.end===b.end&&a.view.scroll===b.view.scroll&&a.view.pixelsPerSecond===b.view.pixelsPerSecond&&a.view.width===b.view.width);
