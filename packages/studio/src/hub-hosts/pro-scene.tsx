import {mountCompositionFrame, type CompositionFrameRenderer} from '@motionharness/core/composition-frame-host';
import {createCompositionAudio, hasCompositionAudio} from '@motionharness/core/composition-audio';
import {createCompositionResources} from '@motionharness/core/composition-resources';
import type {Composition, CompositionSchema} from '@motionharness/sdk';
import type {TemplateTarget} from '@motionharness/core/template-preview';
import {canonical, connectParent, envelope, frameContext, frameIdentity, matchesIdentity, readTarget} from './wire.js';
import {createTemplateAudio} from './audio.js';

export async function mountCompositionHost(options: {composition: Composition; schema: CompositionSchema; buildId: string}) {
  const identity = frameIdentity(options.buildId), manifest = await frameContext();
  if (manifest.projectType !== 'pro' || canonical(manifest.schema) !== canonical(options.schema)) {
    throw new Error('Component declarations changed between build and preview');
  }
  const {port, locale} = await connectParent(identity);
  let target: TemplateTarget | undefined;
  const renderer: CompositionFrameRenderer = mountCompositionFrame({
    ...options,
    root: document.getElementById('root')!,
    ready(receipt) {
      if (!target || receipt.requestId !== target.requestId || receipt.time !== target.time || receipt.revision !== target.revision || receipt.buildId !== identity.buildId) return;
      port.postMessage(envelope(identity, {
        type: 'presented',
        epoch: target.epoch,
        requestId: receipt.requestId,
        time: receipt.time,
        revision: receipt.revision,
      }));
    },
    failed(message) {
      if (target) {
        port.postMessage(envelope(identity, {
          type: 'error',
          epoch: target.epoch,
          requestId: target.requestId,
          time: target.time,
          revision: target.revision,
          message,
        }));
      }
    },
  });
  const source = {
    entry: new URL('frame.js', location.href).href,
    styles: manifest.styles,
    imports: {},
    assets: manifest.assets.map(item => item.reference),
    assetUrl: (reference: {readonly $asset: string}) => {
      const item = manifest.assets.find(entry => entry.reference.$asset === reference.$asset);
      if (!item) throw new Error('The document references an undeclared original');
      return new URL(item.file, location.href).href;
    },
  };
  const audioResources = createCompositionResources(source.assetUrl);
  const audio = createTemplateAudio({
    duration: manifest.settings.duration,
    locale,
    create: async current => {
      if (!current.document || !hasCompositionAudio(current.document, options.schema)) return;
      await audioResources.prepare(manifest.assets.map(item => item.reference));
      return createCompositionAudio(current.document, options.schema, audioResources, {composition: options.composition});
    },
  });
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    port.close();
    await audio.dispose();
    audioResources.dispose();
    await renderer.dispose();
  };
  port.onmessage = async event => {
    if (!matchesIdentity(event.data, identity)) return;
    if (event.data.type === 'target') {
      target = readTarget(event.data.target);
      if (!target.document) throw new Error('Missing Pro document');
      audio.update(target);
      try {
        await audio.prepare(target);
        if (disposed) return;
        renderer.update({
          document: target.document,
          schema: options.schema,
          time: target.time,
          generation: identity.versionId,
          buildId: identity.buildId,
          draft: false,
          requestId: target.requestId,
          pixelRatio: 1,
          doubleBuffered: true,
          source,
        });
      } catch (error) {
        port.postMessage(envelope(identity, {
          type: 'error',
          epoch: target.epoch,
          requestId: target.requestId,
          time: target.time,
          revision: target.revision,
          message: String(error),
        }));
      }
    } else if (event.data.type === 'playback' && event.data.playing === false) {
      audio.pause();
    } else if (event.data.type === 'dispose') {
      void dispose();
    }
  };
  addEventListener('pagehide', () => {
    void dispose();
  }, {once: true});
}
