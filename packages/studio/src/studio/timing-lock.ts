import type {CompositionSchema} from '@motionharness/sdk';
import {compositionInstanceNames,compositionInstanceOwners,type CompositionDocument} from '@motionharness/core/composition';

/** An untranslated message and its values, for the caller's `text()`. */
export interface TimingLock {message:string;values:string[]}

/** Why a layer's time range cannot be dragged, in words a creator can act on.
 * Call only for a range the timeline reports as not editable. A sound bound to
 * a video is explained through that video, since it plays on the video's clock. */
export function timingLockReason(document:CompositionDocument,schema:CompositionSchema,id:string):TimingLock{
 const names=compositionInstanceNames(document,schema),name=(at:string)=>names.get(at)??at;
 if(id===document.cameraInstanceId)return {message:'摄影机使用工程时间，不能在时间线上拖动。',values:[]};
 if(id===document.rootInstanceId)return {message:'「{0}」是工程根图层，时间跟随整个工程，不能在时间线上拖动。',values:[name(id)]};
 const video=document.instances[id]?.linkedVideo?compositionInstanceOwners(document,schema).get(id):undefined;
 if(video)return video===document.rootInstanceId
  ?{message:'与视频「{0}」绑定。这段视频是工程根图层，时间跟随整个工程，不能在时间线上拖动。',values:[name(video)]}
  :{message:'与视频「{0}」绑定。这段视频的时间由创作代码固定，不能在时间线上拖动；可修改创作代码中的时间设置，或右键选择“分离视频原声”后单独调整声音。',values:[name(video)]};
 return {message:'「{0}」的时间由创作代码固定，不能在时间线上拖动；可修改创作代码中的时间设置。',values:[name(id)]};
}
