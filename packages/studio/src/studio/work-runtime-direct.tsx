import { useLayoutEffect, useRef } from 'react';
import type { Composition } from '@motionharness/sdk';
import { createComponentControl, evaluateComponentAction } from '@motionharness/core/composition-editor';
import { sampleCompositionOutputs } from '@motionharness/core/composition-bake';
import { createCompositionAudio } from '@motionharness/core/composition-audio';
import { CompositionView } from '@motionharness/core/composition-runtime';
import { captureCompositionSnapshot, CompositionViewport, type CompositionViewportSource, type ViewportWindow } from '@motionharness/core/composition-surface';
import { CompositionPreview } from './CompositionPreview.js';
import { domWorkScene } from './work-scene-dom.js';
import type { WorkRuntime, WorkSnapshotSceneProps, WorkViewportProps } from './work-runtime.js';

/** Same-page runtime for trusted local projects. Behaviour matches calling the author module directly. */
export function createDirectWorkRuntime(options: { composition: Composition<any>; viewport?: CompositionViewportSource }): WorkRuntime {
  const { composition, viewport: source } = options;
  function Viewport({ frame, ...props }: WorkViewportProps) {
    return <CompositionPreview {...props} source={source} frame={{ ...frame, composition }} />;
  }
  function SnapshotScene({ frame, buildId, ready, failed }: WorkSnapshotSceneProps) {
    const latest = useRef({ ready, failed }); latest.current = { ready, failed };
    useLayoutEffect(() => {
      if (source) return;
      const controller = new AbortController();
      void frame.frames.wait({ signal: controller.signal }).then(() => {
        if (!controller.signal.aborted) latest.current.ready();
      }, reason => { if (!controller.signal.aborted) latest.current.failed(reason); });
      return () => controller.abort();
    }, [frame.frames]);
    return source
      ? <CompositionViewport frame={frame} source={source} buildId={buildId} generation={buildId} draft={false} ready={() => ready()} failed={failed} />
      : <CompositionView {...frame} composition={composition} />;
  }
  return {
    mode: 'direct',
    capabilities: { inlineControls: true, computedAudio: true, canvasEditing: true, snapshots: true, exportPreview: true },
    Viewport,
    scene: domWorkScene,
    SnapshotScene,
    async snapshot(root, request) {
      if (source) {
        const frame = root.querySelector<HTMLIFrameElement>('iframe[data-mh-composition-viewport]');
        const bridge = (frame?.contentWindow as ViewportWindow | null)?.__mhFrameBridge;
        if (!bridge) throw new Error('Snapshot viewport unavailable');
        const image = await bridge.snapshot(request.instanceId, request.width, request.height);
        if (request.signal.aborted) { image.width = image.height = 0; request.signal.throwIfAborted(); }
        return image;
      }
      const scene = root.querySelector<HTMLElement>('[data-mh-scene]');
      if (!scene) throw new Error('No snapshot scene');
      return captureCompositionSnapshot(scene, {
        instanceId: request.instanceId, rootInstanceId: request.document.rootInstanceId, revision: request.document.revision, time: 0,
        width: request.width, height: request.height, signal: request.signal, fontCss: request.resources.fontCss,
      });
    },
    renderControl: (schema, document, request, port) => createComponentControl(composition, schema, document, request, port),
    evaluateAction: async (schema, document, request) => evaluateComponentAction(composition, schema, document, request),
    sampleOutputs: async (schema, document, request) => sampleCompositionOutputs(composition, schema, document, request),
    createAudio: (document, schema, resources, audio = {}) => createCompositionAudio(document, schema, resources, { ...audio, composition }),
    computed: composition,
  };
}
