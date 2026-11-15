import type {ButtonHTMLAttributes,CSSProperties,HTMLAttributes} from 'react';
import {audioClipHeight,audioClipInset} from '../../studio/audio-timeline-layout.js';
import {timelineTimeToPixel} from '../../studio/timeline.js';
import type {TimelineGeometry} from './TimelineRanges.js';

type Control=ButtonHTMLAttributes<HTMLButtonElement>&{'data-telemetry-id'?:string};
/** One display box owns the frame, waveform, tools and trim grips. The caller
 * supplies its project's own time editing handlers; no edit semantics live here. */
export function AudioClip({view,startTime,endTime,move,start,end,contentClassName,children,style,className='',...props}:HTMLAttributes<HTMLDivElement>&{
 view:TimelineGeometry;startTime:number;endTime:number;move:Control;start?:Control;end?:Control;contentClassName?:string;
}){
 const from=timelineTimeToPixel(view,startTime),to=timelineTimeToPixel(view,endTime),left=Math.max(0,from),right=Math.min(view.width,to);
 if(right<=left)return null;
 const clippedStart=from<0,clippedEnd=to>view.width;
 return <div {...props} data-clipped-start={clippedStart||undefined} data-clipped-end={clippedEnd||undefined} className={`studio-audio-clip ${className}`} style={{top:audioClipInset,...style,left,width:right-left,height:audioClipHeight,'--audio-clip-left':`${left}px`} as CSSProperties}>
  <span className="studio-audio-clip-frame" aria-hidden="true"/>
  <button type="button" data-telemetry-id="timeline.audio.move" {...move} className={`studio-audio-clip-move ${move.className??''}`}/>
  <div className={`studio-audio-clip-content ${contentClassName??''}`}>{children}</div>
  {start&&!clippedStart&&<button type="button" data-telemetry-id="timeline.audio.start" {...start} data-edge="start" className={`studio-audio-clip-edge ${start.className??''}`}/>}
  {end&&!clippedEnd&&<button type="button" data-telemetry-id="timeline.audio.end" {...end} data-edge="end" className={`studio-audio-clip-edge ${end.className??''}`}/>}
 </div>;
}
