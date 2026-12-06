import { flushSync } from 'react-dom';
import type { Root } from 'react-dom/client';
import { CompositionViewport, type CompositionViewportSource } from '@motionharness/core/composition-surface';
import type { CompositionDocument } from '@motionharness/core/composition';
import type { CompositionFrameScope } from '@motionharness/core/composition-frames';
import type { CompositionSchema } from '@motionharness/sdk';
import type { RenderRequest } from '@motionharness/sdk/host/render';

/** The worker requests complete frames from the same surface used by Studio. */
export function mountExportSurface(root: Root, options: {
  schema: CompositionSchema; buildId: string;
  document: CompositionDocument; request: RenderRequest;
  frames: CompositionFrameScope;
  signal: AbortSignal;
  source: CompositionViewportSource;
}) {
  let serial = 0, busy = false;
  return async (time: number): Promise<Record<string, number>> => {
    options.signal.throwIfAborted();
    if (!Number.isFinite(time) || time < 0) throw new Error('Frame time must be finite and non-negative');
    if (busy) throw new Error('A render surface can prepare only one frame at a time');
    busy = true;
    const requestId = ++serial, started = performance.now();
    let committed = started;
    let abort = () => {};
    try {
      await new Promise<void>((resolve, reject) => {
        abort = () => reject(options.signal.reason);
        options.signal.addEventListener('abort', abort, { once: true });
        flushSync(() => root.render(<CompositionViewport
          source={options.source}
          frame={{ document: options.document, schema: options.schema, frames: options.frames, time }}
          buildId={options.buildId} generation={options.buildId} draft={false}
          target={options.request} transparent={options.request.alpha === 'straight'} requestId={requestId}
          failed={message => reject(new Error(message))}
          ready={receipt => { if (receipt.requestId === requestId) resolve(); }}
        />));
        committed = performance.now();
      });
      options.signal.throwIfAborted();
      return { prepareMs: performance.now() - started, reactMs: committed - started, readyMs: performance.now() - committed };
    } finally {
      options.signal.removeEventListener('abort', abort);
      busy = false;
    }
  };
}
