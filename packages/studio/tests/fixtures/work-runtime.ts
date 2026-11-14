import type { Composition } from '@motionharness/sdk';
import { createDirectWorkRuntime } from '../../src/studio/work-runtime-direct.js';
import type { WorkRuntime } from '../../src/studio/work-runtime.js';

const runtimes = new WeakMap<object, WorkRuntime>();
/** One direct runtime per author composition, so rerenders keep a stable runtime identity. */
export function directRuntime(composition: Composition<any>): WorkRuntime {
  let runtime = runtimes.get(composition);
  if (!runtime) { runtime = createDirectWorkRuntime({ composition }); runtimes.set(composition, runtime); }
  return runtime;
}
