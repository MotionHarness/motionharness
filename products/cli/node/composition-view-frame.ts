import { mountCompositionPlaybackFrame } from '@motionharness/core/composition-playback-frame';
import type { ViewportWindow } from '@motionharness/core/composition-surface';
import type { Composition, CompositionSchema, ParameterMap } from '@motionharness/sdk';

export function mountCompositionHost<P extends ParameterMap>(options: { composition: Composition<P>; schema: CompositionSchema; buildId: string }) {
  const host = window as ViewportWindow;
  host.__mhFrameConnect?.(mountCompositionPlaybackFrame({
    ...options, root: document.getElementById('root')!,
    ready: receipt => host.__mhFrameReady?.(receipt),
    failed: message => host.__mhFrameFailed?.(message),
  }));
}
