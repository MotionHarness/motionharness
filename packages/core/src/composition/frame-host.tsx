import type { ParameterMap } from '@motionharness/sdk';
import { createCompositionPlaybackFrame } from './playback-frame.js';
import { captureCompositionSnapshot } from './snapshot.js';
import type { ViewportFrameBridge } from './viewport-host.js';

export type CompositionFrameRenderer = ViewportFrameBridge & Required<Pick<ViewportFrameBridge, 'snapshot'>>;

/** Editing viewport: playback plus snapshot, under the same resource lifetime. */
export function mountCompositionFrame<Parameters extends ParameterMap>(options: ParametersOfFrame<Parameters>): CompositionFrameRenderer {
  const { renderer, resources, signal, current } = createCompositionPlaybackFrame(options);
  return {
    ...renderer,
    async snapshot(instanceId, width, height) {
      signal.throwIfAborted();
      const input = current();
      const scene = options.root.querySelector<HTMLElement>('[data-mh-preview-buffer="visible"] [data-mh-scene]');
      if (!scene || !input) throw new Error('No snapshot scene');
      if (input.nativeVideoPlaying) throw new Error('Pause playback before capturing the frame');
      return captureCompositionSnapshot(scene, {instanceId, rootInstanceId: input.document.rootInstanceId, revision: input.document.revision, time: input.time, width, height, signal, fontCss: resources.fontCss});
    },
  };
}

type ParametersOfFrame<P extends ParameterMap> = Parameters<typeof createCompositionPlaybackFrame<P>>[0];
