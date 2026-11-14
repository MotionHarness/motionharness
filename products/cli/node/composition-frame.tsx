import {mountCompositionFrame} from '@motionharness/core/composition-frame-host';
import type {ViewportWindow} from '@motionharness/core/composition-surface';
import {connectMetrics} from '@motionharness/core/performance';
import type {Composition, CompositionSchema, ParameterMap} from '@motionharness/sdk';
declare const __MH_PERF__: boolean;

export function mountCompositionHost<Parameters extends ParameterMap>(options: {composition: Composition<Parameters>; schema: CompositionSchema; buildId: string}) {
  const host = window as ViewportWindow;
  const renderer = mountCompositionFrame({
    ...options, root: document.getElementById('root')!,
    ready: receipt => host.__mhFrameReady?.(receipt),
    failed: message => host.__mhFrameFailed?.(message),
  });
  const performanceEnabled = typeof __MH_PERF__ !== 'undefined' && __MH_PERF__;
  host.__mhFrameConnect?.({
    ...renderer,
    ...(performanceEnabled ? {metrics: connectMetrics} : {}),
    async dispose() {
      if (performanceEnabled) connectMetrics(undefined);
      await renderer.dispose();
    },
  });
}
