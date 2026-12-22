import type { StandardValues, Viewport3DPose } from '@motionharness/sdk/standard';
import { previewReceipt, validPreviewTarget, type PreviewReply, type Viewport3DReceipt, type WirePreviewTarget } from './preview-protocol.js';
import { snapshotStandardValues } from './values.js';

export function servePreviewTargets(port: MessagePort, options: {
  buildId: string; generation: string; duration: number;
  initialValues?: StandardValues;
  prepareFrame(time: number, current: () => boolean, nativeVideoPlaying?: boolean, values?: StandardValues, view3d?: Viewport3DPose | null): Promise<boolean>;
  readView3D?(): Viewport3DReceipt | undefined;
  stopNativeVideo?(): void;
  dispose(): void;
}) {
  let pending: WirePreviewTarget | undefined, activeEpoch = 0, activeRevision = -1, latestId = -1, busy = false, closed = false;
  let currentValues: StandardValues | undefined = options.initialValues !== undefined ? snapshotStandardValues(options.initialValues) : undefined;
  let currentView3D: Viewport3DPose | null | undefined;
  const send = (reply: PreviewReply) => { if (!closed) port.postMessage(reply); };
  async function drain() {
    if (busy || closed || !pending) return;
    busy = true;
    try {
      while (pending && !closed) {
        const request = pending; pending = undefined;
        const current = () => !closed && request.epoch === activeEpoch && request.revision === activeRevision;
        try {
          const presented = request.values !== undefined
            ? await options.prepareFrame(request.time, current, request.nativeVideoPlaying, request.values, request.view3dOverride)
            : await options.prepareFrame(request.time, current, request.nativeVideoPlaying, undefined, request.view3dOverride);
          const receipt = previewReceipt(request, presented ? options.readView3D?.() : undefined);
          send({ type: 'frame', frame: receipt, presented });
        } catch (error) {
          const receipt = previewReceipt(request);
          if (current()) send({ type: 'error', frame: receipt, message: error instanceof Error ? error.message : String(error) });
          else send({ type: 'frame', frame: receipt, presented: false });
        }
      }
    } finally { busy = false; }
  }
  const close = () => { if (closed) return; closed = true; port.close(); options.stopNativeVideo?.(); options.dispose(); };
  port.onmessage = event => {
    const message = event.data;
    if (closed) return;
    if (message?.type === 'dispose') { close(); return; }
    if (message?.type === 'invalidate' && Number.isSafeInteger(message.epoch) && message.epoch >= activeEpoch) {
      activeEpoch = message.epoch; pending = undefined; options.stopNativeVideo?.(); return;
    }
    const target = message?.target as WirePreviewTarget;
    if (message?.type !== 'target' || !validPreviewTarget(target) || target.id <= latestId
      || target.epoch < activeEpoch || target.time > options.duration
      || target.buildId !== options.buildId || target.generation !== options.generation) return;
    if (target.epoch > activeEpoch) options.stopNativeVideo?.();
    if (target.values !== undefined) currentValues = snapshotStandardValues(target.values);
    if (target.view3dOverride !== undefined) currentView3D = target.view3dOverride;
    latestId = target.id; activeEpoch = target.epoch; activeRevision = target.revision;
    pending = {
      ...target,
      ...(currentValues !== undefined ? { values: currentValues } : {}),
      ...(currentView3D !== undefined ? { view3dOverride: currentView3D } : {}),
    };
    void drain();
  };
  port.start();
  return { close };
}
