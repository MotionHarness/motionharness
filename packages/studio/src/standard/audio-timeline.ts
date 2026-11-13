import type {StandardAudioTrack} from '@motionharness/sdk/standard';
import {standardAudioTiming} from '@motionharness/core/standard-audio';

/** Match the player's default duration, stopping non-looping media at its real end. */
export function standardAudioRange(track:StandardAudioTrack,mediaDuration:number,projectDuration:number){
 const {start,playable}=standardAudioTiming(track,mediaDuration);
 return {start:Math.max(0,start),end:Math.min(projectDuration,start+playable)};
}
