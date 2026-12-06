import type { StandardAudioTrack } from '@motionharness/sdk/standard';
import { createStandardPreview } from '@motionharness/core/standard-preview';
import type { StandardPlaybackRuntime } from './source.js';

/** Use the local host's read-only preview page, not its Studio page. */
export function createDirectStandardPlaybackRuntime({ base, previewOrigin }: { base: string; previewOrigin?: string }): StandardPlaybackRuntime {
  let built: { generation: string; tracks: Promise<readonly StandardAudioTrack[]> } | undefined;
  return {
    createPreview: (container, state, callbacks, options) => createStandardPreview(container, base, state, callbacks, { ...options, previewOrigin }),
    audioSources(generation) {
      if (built?.generation !== generation) built = {
        generation, tracks: import(/* @vite-ignore */ `${base}/build/${generation}/project.js`).then(module => module.audio ?? []),
      };
      return built.tracks;
    },
  };
}
