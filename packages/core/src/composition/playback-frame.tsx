import { createRoot } from 'react-dom/client';
import { CompositionSurface, type ViewportFrameInput, type ViewportWindow } from './surface.js';
import { createCompositionResources } from './resources.js';
import { createCompositionFrameScope } from './frames.js';
import { compositionAssetReferences } from './assets.js';
import type { Composition, CompositionSchema, ParameterMap } from '@motionharness/sdk';

type FrameOptions<Parameters extends ParameterMap> = {
  root: HTMLElement;
  composition: Composition<Parameters>;
  schema: CompositionSchema;
  buildId: string;
  ready: NonNullable<ViewportWindow['__mhFrameReady']>;
  failed: NonNullable<ViewportWindow['__mhFrameFailed']>;
};

/** Shared author viewport, with playback as its only operation. */
export function createCompositionPlaybackFrame<Parameters extends ParameterMap>(options: FrameOptions<Parameters>) {
  const root = createRoot(options.root);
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
  const renderer = {
    update(next: ViewportFrameInput) {
      if (input?.nativeVideoPlaying && !next.nativeVideoPlaying) frames.stopNativeVideo?.();
      input = next;
      const ticket = ++serial;
      preparing.add(next);
      void (async () => {
        if (next.buildId !== options.buildId || JSON.stringify(next.schema) !== JSON.stringify(options.schema)) throw new Error('Viewport code and document do not match; component declarations must not depend on the browser viewport');
        await resources.prepare(compositionAssetReferences(next.document, options.schema, next.source.assets), options.schema.fonts);
        if (controller.signal.aborted || ticket !== serial) return;
        latestSubmitted = next.document; submitted.add(next.document);
        root.render(<CompositionSurface frame={{composition: options.composition, schema: options.schema, document: next.document, time: next.time, frames, resources, nativeVideoPlaying: next.nativeVideoPlaying}}
          generation={next.generation} buildId={next.buildId} draft={next.draft} requestId={next.requestId}
          retainedDocuments={documents => {
            retainedDocuments = documents;
            if (latestSubmitted && documents.includes(latestSubmitted)) submitted.clear();
            retain();
          }}
          transparent={next.transparent} drawingPixelRatio={next.pixelRatio} doubleBuffered={next.doubleBuffered} ready={receipt => {if (!receipt.nativeVideoPlaying || input?.nativeVideoPlaying) options.ready(receipt);}} failed={options.failed} />);
      })().catch(error => {if (!controller.signal.aborted && ticket === serial) options.failed(String(error));}).finally(() => {preparing.delete(next); retain();});
    },
    async dispose() {
      if (controller.signal.aborted) return;
      controller.abort(); root.unmount();
      try {await frames.dispose();} finally {resources.dispose();}
    },
  };
  return { renderer, resources, signal: controller.signal, current: () => input };
}

export function mountCompositionPlaybackFrame<Parameters extends ParameterMap>(options: FrameOptions<Parameters>) {
  return createCompositionPlaybackFrame(options).renderer;
}
