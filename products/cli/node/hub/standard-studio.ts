import {mountStandardStudioRuntime} from '@motionharness/core/standard-studio-runtime';
import type {SceneOptions} from '@motionharness/core/standard-scene';
import type {StandardAudioTrack} from '@motionharness/sdk/standard';

export function mountStandardHost(options: SceneOptions & {audio?: readonly StandardAudioTrack[]}) {
  return mountStandardStudioRuntime(options);
}
