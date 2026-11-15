import {createRoot} from 'react-dom/client';
import {captureCompositionSnapshot, CompositionSurface, type ViewportFrameInput, type ViewportWindow} from './surface.js';
import {createCompositionResources} from './resources.js';
import {createCompositionFrameScope} from './frames.js';
import {compositionAssetReferences} from './assets.js';
import type {Composition, CompositionSchema, ParameterMap} from '@motionharness/sdk';

export type CompositionFrameRenderer = Parameters<NonNullable<ViewportWindow['__mhFrameConnect']>>[0];

export function mountCompositionFrame<Parameters extends ParameterMap>(options: {
  root: HTMLElement;
  composition: Composition<Parameters>;
  schema: CompositionSchema;
  buildId: string;
  ready: NonNullable<ViewportWindow['__mhFrameReady']>;
  failed: NonNullable<ViewportWindow['__mhFrameFailed']>;
}): CompositionFrameRenderer {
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
  return {
    update(next) {
      input = next;
      const ticket = ++serial;
      preparing.add(next);
      void (async () => {
        if (next.buildId !== options.buildId || JSON.stringify(next.schema) !== JSON.stringify(options.schema)) throw new Error('Viewport code and document do not match; component declarations must not depend on the browser viewport');
        await resources.prepare(compositionAssetReferences(next.document, options.schema, next.source.assets), options.schema.fonts);
        if (controller.signal.aborted || ticket !== serial) return;
        latestSubmitted = next.document; submitted.add(next.document);
        root.render(<CompositionSurface frame={{composition: options.composition, schema: options.schema, document: next.document, time: next.time, frames, resources}}
          generation={next.generation} buildId={next.buildId} draft={next.draft} requestId={next.requestId}
          retainedDocuments={documents => {
            retainedDocuments = documents;
            if (latestSubmitted && documents.includes(latestSubmitted)) submitted.clear();
            retain();
          }}
          transparent={next.transparent} drawingPixelRatio={next.pixelRatio} doubleBuffered={next.doubleBuffered} ready={options.ready} failed={options.failed} />);
      })().catch(error => {if (!controller.signal.aborted && ticket === serial) options.failed(String(error));}).finally(() => {preparing.delete(next); retain();});
    },
    async dispose() {
      if (controller.signal.aborted) return;
      controller.abort(); root.unmount();
      try {await frames.dispose();} finally {resources.dispose();}
    },
    async snapshot(instanceId, width, height) {
      controller.signal.throwIfAborted();
      const scene = options.root.querySelector<HTMLElement>('[data-mh-preview-buffer="visible"] [data-mh-scene]');
      if (!scene || !input) throw new Error('No snapshot scene');
      return captureCompositionSnapshot(scene, {instanceId, rootInstanceId: input.document.rootInstanceId, revision: input.document.revision, time: input.time, width, height, signal: controller.signal, fontCss: resources.fontCss});
    },
  };
}
