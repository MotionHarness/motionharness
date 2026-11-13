import { createRoot } from 'react-dom/client';
import { captureCompositionSnapshot, CompositionSurface, type ViewportFrameInput, type ViewportWindow } from '@motionharness/core/composition-surface';
import { createCompositionResources } from '@motionharness/core/composition-resources';
import { createCompositionFrameScope } from '@motionharness/core/composition-frames';
import { compositionAssetReferences } from '@motionharness/core/composition-assets';
import type { Composition, CompositionSchema } from '@motionharness/sdk';
import { connectMetrics } from '@motionharness/core/performance';
declare const __MH_PERF__: boolean;

/** This entry and the author module execute in the composition's own realm. */
export function mountCompositionHost(options: { composition: Composition<any>; schema: CompositionSchema; buildId: string }) {
  const host = window as ViewportWindow;
  const root = createRoot(document.getElementById('root')!);
  const frames = createCompositionFrameScope();
  let input: ViewportFrameInput | undefined, serial = 0;
  const resources = createCompositionResources(reference => input!.source.assetUrl(reference));
  const controller = new AbortController();
  let retainedDocuments: ViewportFrameInput['document'][] = [];
  const preparing = new Set<ViewportFrameInput>();
  const submitted = new Set<ViewportFrameInput['document']>();
  let latestSubmitted: ViewportFrameInput['document'] | undefined;
  const retain = () => {
    if (controller.signal.aborted || !input) return;
    const documents = new Set([...retainedDocuments, ...submitted, input.document, ...[...preparing].map(value => value.document)]);
    resources.retain([...documents].flatMap(document => compositionAssetReferences(document, options.schema, input!.source.assets)), options.schema.fonts);
  };
  host.__mhFrameConnect?.({
    ...(typeof __MH_PERF__ !== 'undefined' && __MH_PERF__ ? { metrics: connectMetrics } : {}),
    update(next) {
      input = next; const ticket = ++serial;
      preparing.add(next);
      void (async () => {
        if (next.buildId !== options.buildId || JSON.stringify(next.schema) !== JSON.stringify(options.schema)) throw new Error('Viewport code and document do not match; component declarations must not depend on the browser viewport');
        await resources.prepare(compositionAssetReferences(next.document, options.schema, next.source.assets), options.schema.fonts);
        if (controller.signal.aborted || ticket !== serial) return;
        latestSubmitted = next.document; submitted.add(next.document);
        root.render(<CompositionSurface frame={{ ...options, document: next.document, time: next.time, frames, resources }}
          generation={next.generation} buildId={next.buildId} draft={next.draft} requestId={next.requestId}
          retainedDocuments={documents => {
            retainedDocuments = documents;
            // root.render schedules a commit. Until the latest submission is
            // acknowledged, React may still read any submitted document.
            if (latestSubmitted && documents.includes(latestSubmitted)) submitted.clear();
            retain();
          }}
          transparent={next.transparent} drawingPixelRatio={next.pixelRatio} doubleBuffered={next.doubleBuffered} ready={receipt => host.__mhFrameReady?.(receipt)} failed={message => host.__mhFrameFailed?.(message)} />);
      })().catch(error => { if (!controller.signal.aborted && ticket === serial) host.__mhFrameFailed?.(String(error)); }).finally(() => { preparing.delete(next); retain(); });
    },
    async dispose() {
      if (controller.signal.aborted) return; controller.abort(); root.unmount();
      if (typeof __MH_PERF__ !== 'undefined' && __MH_PERF__) connectMetrics(undefined);
      try { await frames.dispose(); } finally { resources.dispose(); }
    },
    async snapshot(instanceId, width, height) {
      controller.signal.throwIfAborted();
      const scene = document.querySelector<HTMLElement>('[data-mh-preview-buffer="visible"] [data-mh-scene]');
      if (!scene || !input) throw new Error('No snapshot scene');
      return captureCompositionSnapshot(scene, {
        instanceId, rootInstanceId: input.document.rootInstanceId, revision: input.document.revision, time: input.time,
        width, height, signal: controller.signal, fontCss: resources.fontCss,
      });
    },
  });
}
