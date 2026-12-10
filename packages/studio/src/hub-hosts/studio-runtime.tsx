import {mountCompositionFrame, type CompositionFrameRenderer} from '@motionharness/core/composition-frame-host';
import {createCompositionAudio, type CompositionAudio} from '@motionharness/core/composition-audio';
import {createCompositionResources} from '@motionharness/core/composition-resources';
import {evaluateComponentAction} from '@motionharness/core/composition-editor';
import {sampleCompositionOutputs} from '@motionharness/core/composition-bake';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {Composition, CompositionSchema} from '@motionharness/sdk';
import {createSceneMirror, finite, integer, matchesIdentity, record, relaySceneEvents, text} from '../work-runtime-sandbox.js';
import {connectStudioPage} from './studio-wire.js';

export async function mountCompositionHost(options: {composition: Composition; schema: CompositionSchema; buildId: string}) {
  const page = await connectStudioPage(options.buildId, options.schema);
  const {identity, role, manifest, port, send} = page;
  const fail = (message: string) => send({type: 'failed', message: message.slice(0, 2000)});
  addEventListener('error', event => fail(event.message));
  addEventListener('unhandledrejection', event => fail(String(event.reason)));
  const source = {
    entry: new URL('../frame.js', location.href).href,
    styles: manifest.styles,
    imports: {},
    assets: manifest.assets.map(item => item.reference),
    assetUrl: page.asset,
  };
  const mirror = createSceneMirror(document);
  const renderer: CompositionFrameRenderer | undefined = role === 'worker' ? undefined : mountCompositionFrame({
    ...options,
    root: document.getElementById('root')!,
    ready(receipt) {
      send({type: 'presented', receipt, mirror: mirror.build()});
    },
    failed: fail,
  });
  const stopRelay = role === 'viewport'
    ? relaySceneEvents(document, mirror, (event, hits) => send({type: 'event', event, ...(hits ? {hits} : {})}))
    : undefined;
  const audioResources = createCompositionResources(page.asset);
  const audios = new Map<string, CompositionAudio>();
  const audioFor = (data: Record<string, unknown>) => {
    const id = text(data.audioId, 'audio id', 64);
    let audio = audios.get(id);
    if (!audio) {
      const solo = Array.isArray(data.solo) ? new Set(data.solo.filter((item): item is string => typeof item === 'string')) : undefined;
      audio = createCompositionAudio(data.document as CompositionDocument, options.schema, audioResources, {composition: options.composition, solo});
      audios.set(id, audio);
      for (const old of audios.keys()) {
        if (audios.size > 4) audios.delete(old);
      }
    }
    return audio;
  };
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    stopRelay?.();
    port.close();
    audios.clear();
    audioResources.dispose();
    await renderer?.dispose();
  };
  const call = async (data: Record<string, unknown>): Promise<{value?: unknown; transfer?: Transferable[]}> => {
    switch (data.type) {
      case 'decoded':
        await Promise.all(
          Array.from(document.images)
            .filter(image => !image.closest('[data-mh-preview-buffer="hidden"]'))
            .map(image => image.decode().catch(() => {})),
        );
        return {};
      case 'snapshot': {
        if (!renderer) throw new Error('No snapshot scene');
        const canvas = await renderer.snapshot(
          text(data.instanceId, 'instance', 256),
          integer(data.width, 'width', 1, 4096),
          integer(data.height, 'height', 1, 4096),
        );
        const bitmap = await createImageBitmap(canvas);
        canvas.width = canvas.height = 0;
        return {value: bitmap, transfer: [bitmap]};
      }
      case 'action':
        return {value: evaluateComponentAction(options.composition, options.schema, data.document as CompositionDocument, record(data.request) as never)};
      case 'bake':
        return {value: sampleCompositionOutputs(options.composition, options.schema, data.document as CompositionDocument, record(data.request) as never)};
      case 'audio-prepare':
        await audioFor(data).prepare();
        return {};
      case 'audio-render': {
        const chunk = await audioFor(data).render(finite(data.start, 'start'), finite(data.duration, 'duration'));
        const channels = chunk.channels.map(channel => channel.slice());
        return {value: {sampleRate: chunk.sampleRate, channels}, transfer: channels.map(channel => channel.buffer)};
      }
      default:
        throw new Error('Unknown runtime request');
    }
  };
  port.onmessage = event => {
    if (disposed || !matchesIdentity(event.data, identity)) return;
    const data = event.data as Record<string, unknown>;
    if (data.type === 'ping') {
      send({type: 'pong', id: data.id});
      return;
    }
    if (data.type === 'update') {
      const input = record(data.input);
      renderer?.update({...input, schema: options.schema, buildId: identity.buildId, source} as never);
      return;
    }
    if (data.type === 'capture') {
      try {
        const pointer = integer(data.pointerId, 'pointer', 0, 2 ** 31);
        if (data.capture === true) document.documentElement.setPointerCapture(pointer);
        else if (document.documentElement.hasPointerCapture(pointer)) document.documentElement.releasePointerCapture(pointer);
      } catch {}
      return;
    }
    if (data.type === 'attribute') {
      if (data.name === 'data-mh-selected' && typeof data.force === 'boolean' && typeof data.node === 'number') {
        mirror.element(data.node)?.toggleAttribute('data-mh-selected', data.force);
      }
      return;
    }
    if (data.type === 'dispose') {
      void dispose();
      return;
    }
    if (typeof data.id !== 'number') return;
    const id = data.id;
    call(data).then(
      ({value, transfer}) => send({type: 'reply', id, ok: true, value}, transfer),
      error => send({type: 'reply', id, ok: false, error: error instanceof Error ? error.message : String(error)}),
    );
  };
  addEventListener('pagehide', () => {
    void dispose();
  }, {once: true});
}
