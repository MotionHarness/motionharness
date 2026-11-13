import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import {standardAudioTiming} from '@motionharness/core/standard-audio';
export type StandardAudioPatch=Partial<Pick<StandardAudioTrack,'start'|'offset'|'duration'|'volume'|'fadeIn'|'fadeOut'>>;
/** Standard plays at source speed. A cut changes source offset and clip duration;
 * a move changes only its project start. Array index identifies the reference. */
export function editStandardAudioTime(track:StandardAudioTrack,mediaDuration:number,projectDuration:number,mode:'move'|'start'|'end',delta:number):StandardAudioPatch {
 if(delta===0)return {};
 const {start,offset,duration:length,remaining,playable}=standardAudioTiming(track,mediaDuration),min=1/48000;
 if(mode==='move')return {start:Math.max(0,Math.min(projectDuration-min,start+delta))};
 if(mode==='start'){
  const cut=Math.max(-Math.min(start,offset),Math.min(length-min,delta));
  return {start:start+cut,offset:offset+cut,duration:length-cut};
 }
 // The right grip sits at the playable source end. A configured silent tail
 // must not make that grip unresponsive, or be discarded by a clamped no-op.
 const available=track.loop?Math.max(length,projectDuration-start):remaining;
 const next=Math.max(min,Math.min(available,playable+delta));
 return next===playable?{}:{duration:next};
}
