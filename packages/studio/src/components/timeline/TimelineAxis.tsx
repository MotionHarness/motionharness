import {memo} from 'react';
import {timelineTicks,timelineTickSpacing,type TimelineState,type TimelineTick} from '../../studio/timeline.js';

/** One axis model for both project types, including single-tick viewports. */
export function timelineAxis(view:TimelineState){
 const spacing=timelineTickSpacing(view,90)*view.pixelsPerSecond;
 const ticks=timelineTicks(view,90);
 return {ticks,spacing,minorSpacing:ticks[0]?.frame===undefined?spacing/5:spacing};
}
export const TimelineGrid=memo(function TimelineGrid({spacing,scroll}:{spacing:number;scroll:number}){
 return <i className="studio-time-grid" data-timeline-grid="" aria-hidden="true" style={{backgroundSize:`${spacing}px 100%`,backgroundPositionX:-(scroll%spacing)}}/>;
});
export function TimelineRulerTicks({ticks,spacing,minorSpacing,scroll,duration}:{ticks:readonly TimelineTick[];spacing:number;minorSpacing:number;scroll:number;duration:number}){
 return <>
  <i className="studio-time-subticks" aria-hidden="true" style={{backgroundSize:`${minorSpacing}px 100%`,backgroundPositionX:-(scroll%minorSpacing)}}/>
  {ticks.map(tick=><span key={tick.time} data-tick-time={tick.time} data-end={Math.abs(tick.time-duration)<1e-9||undefined} style={{left:tick.pixel}}>{tick.label}</span>)}
 </>;
}
