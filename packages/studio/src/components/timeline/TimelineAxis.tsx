import {timelineTicks,timelineTickSpacing,type TimelineState} from '../../studio/timeline.js';

export function timelineAxis(view:TimelineState){
 const spacing=timelineTickSpacing(view,90)*view.pixelsPerSecond;
 const ticks=timelineTicks(view,90);
 return {ticks,spacing,minorSpacing:ticks[0]?.frame===undefined?spacing/5:spacing};
}
export {TimelineGrid,TimelineRulerTicks} from '@motionharness/ui/timeline';
