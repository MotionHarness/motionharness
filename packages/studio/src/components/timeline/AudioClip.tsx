import type {ButtonHTMLAttributes,HTMLAttributes} from 'react';
import {AudioClip as SharedAudioClip} from '@motionharness/ui/audio-clip';
import {audioClipInset} from '../../studio/audio-timeline-layout.js';
import {timelineTimeToPixel} from '../../studio/timeline.js';
import type {TimelineGeometry} from './TimelineRanges.js';

type Control=ButtonHTMLAttributes<HTMLButtonElement>&{'data-telemetry-id'?:string};
/** Supplies the Studio timeline projection and interaction labels to the shared clip. */
export function AudioClip({view,startTime,endTime,move,start,end,style,className='',...props}:HTMLAttributes<HTMLDivElement>&{
 view:TimelineGeometry;startTime:number;endTime:number;move:Control;start?:Control;end?:Control;contentClassName?:string;
}){
 return <SharedAudioClip {...props} className={`studio-audio-clip ${className}`} style={{top:audioClipInset,...style}}
  startPx={timelineTimeToPixel(view,startTime)} endPx={timelineTimeToPixel(view,endTime)} viewportWidth={view.width}
  move={{'data-telemetry-id':'timeline.audio.move',...move,className:`studio-audio-clip-move ${move.className??''}`}}
  start={start&&{'data-telemetry-id':'timeline.audio.start',...start}}
  end={end&&{'data-telemetry-id':'timeline.audio.end',...end}}/>;
}
