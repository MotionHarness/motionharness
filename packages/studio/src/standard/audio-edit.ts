import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import {standardAudioTiming} from '@motionharness/core/standard-audio';
export type StandardAudioPatch=Partial<Pick<StandardAudioTrack,'start'|'offset'|'duration'|'volume'|'fadeIn'|'fadeOut'>>;
export function editStandardAudioTime(track:StandardAudioTrack,mediaDuration:number,projectDuration:number,mode:'move'|'start'|'end',delta:number):StandardAudioPatch {
 if(delta===0)return {};
 const {start,offset,duration:length,remaining,playable}=standardAudioTiming(track,mediaDuration),min=1/48000;
 if(mode==='move')return {start:Math.max(0,Math.min(projectDuration-min,start+delta))};
 if(mode==='start'){
  const cut=Math.max(-Math.min(start,offset),Math.min(length-min,delta));
  return {start:start+cut,offset:offset+cut,duration:length-cut};
 }
 const available=track.loop?Math.max(length,projectDuration-start):remaining;
 const next=Math.max(min,Math.min(available,playable+delta));
 return next===playable?{}:{duration:next};
}
