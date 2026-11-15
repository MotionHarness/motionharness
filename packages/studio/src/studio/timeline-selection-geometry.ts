import type {ListedTimeMarker} from '@motionharness/core/composition-markers';
import type {TimelineGeometry} from '../components/timeline/TimelineRanges.js';
import {representativeTime} from './project-time-interval.js';
import type {SelectionRect,TimelineSelectable} from './timeline-selection.js';
/** All coordinates are viewport CSS pixels. Input time is always project seconds. */
export function timelineRangeBounds(view:TimelineGeometry,ruler:SelectionRect,start:number,end:number,y:number,height:number):SelectionRect|undefined{
 const left=Math.max(0,start*view.pixelsPerSecond-view.scroll),right=Math.min(view.width,end*view.pixelsPerSecond-view.scroll);if(right<=left||view.width<=0)return;const scale=ruler.width/view.width;return {x:ruler.x+left*scale,y,width:(right-left)*scale,height};
}
export function timelineMarkerItems(markers:readonly ListedTimeMarker[],view:TimelineGeometry,ruler:SelectionRect,lane:(marker:ListedTimeMarker)=>{y:number;height:number}|undefined):TimelineSelectable[]{
 const result:TimelineSelectable[]=[];if(view.width<=0)return result;const scale=ruler.width/view.width;
 for(const marker of markers){const row=lane(marker);if(!row)continue;for(const occurrence of marker.occurrences){const start=occurrence.start*view.pixelsPerSecond-view.scroll,end=occurrence.end*view.pixelsPerSecond-view.scroll;if(end<0||start>view.width)continue;
 const left=occurrence.end>occurrence.start?Math.max(0,start):Math.max(0,start-7),right=occurrence.end>occurrence.start?Math.min(view.width,end):Math.min(view.width,start+7);
 result.push({kind:'marker',marker:{id:marker.id,occurrenceTime:representativeTime(occurrence)},bounds:{x:ruler.x+left*scale,y:row.y,width:Math.max(1,(right-left)*scale),height:row.height}});
 }}return result;
}
