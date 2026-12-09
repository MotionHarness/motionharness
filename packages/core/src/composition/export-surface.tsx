import { flushSync } from 'react-dom';
import type { Root } from 'react-dom/client';
import { CompositionViewport, type CompositionViewportSource } from './surface.js';
import type { CompositionDocument } from './document.js';
import type { CompositionFrameScope } from './frames.js';
import type { CompositionSchema } from '@motionharness/sdk';
import type { RenderRequest } from '@motionharness/sdk/host/render';

export interface ExportSurfaceOptions {
  schema: CompositionSchema;
  buildId: string;
  document: CompositionDocument;
  request: RenderRequest;
  frames: CompositionFrameScope;
  signal: AbortSignal;
  source: CompositionViewportSource;
}

export interface ExportFrameUpdate {
  document?: CompositionDocument;
  request?: RenderRequest;
  source?: CompositionViewportSource;
}

async function waitForViewportFonts(signal: AbortSignal): Promise<void> {
  if (typeof document === 'undefined') return;
  const viewport = document.querySelector<HTMLIFrameElement>('iframe[data-mh-composition-viewport]')?.contentDocument;
  if (!viewport) return;
  viewport.documentElement?.getBoundingClientRect?.();
  if (!viewport.fonts?.ready) return;
  let abort = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    await Promise.race([viewport.fonts.ready, cancelled]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export function mountExportSurface(root: Root, options: ExportSurfaceOptions) {
  let serial = 0;
  let busy = false;
  let activeDocument = options.document;
  let activeRequest = options.request;
  let activeSource = options.source;
  return async (time: number, update?: ExportFrameUpdate): Promise<Record<string, number>> => {
    options.signal.throwIfAborted();
    if (!Number.isFinite(time) || time < 0) throw new Error('Frame time must be finite and non-negative');
    if (busy) throw new Error('A render surface can prepare only one frame at a time');
    busy = true;
    if (update?.document) activeDocument = update.document;
    if (update?.request) activeRequest = update.request;
    if (update?.source) activeSource = update.source;
    const requestId = ++serial;
    const started = performance.now();
    let committed = started;
    let abort = () => {};
    try {
      await new Promise<void>((resolve, reject) => {
        abort = () => reject(options.signal.reason);
        options.signal.addEventListener('abort', abort, { once: true });
        flushSync(() => root.render(
          <CompositionViewport
            source={activeSource}
            frame={{ document: activeDocument, schema: options.schema, frames: options.frames, time }}
            buildId={options.buildId}
            generation={options.buildId}
            draft={false}
            target={activeRequest}
            transparent={activeRequest.alpha === 'straight'}
            requestId={requestId}
            failed={message => reject(new Error(message))}
            ready={receipt => {
              if (receipt.requestId === requestId) resolve();
            }}
          />,
        ));
        committed = performance.now();
      });
      options.signal.throwIfAborted();
      await waitForViewportFonts(options.signal);
      options.signal.throwIfAborted();
      return {
        prepareMs: performance.now() - started,
        reactMs: committed - started,
        readyMs: performance.now() - committed,
      };
    } finally {
      options.signal.removeEventListener('abort', abort);
      busy = false;
    }
  };
}
