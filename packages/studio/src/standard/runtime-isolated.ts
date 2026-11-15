import type { StandardAudioTrack } from '@motionharness/sdk/standard';
import { createSandboxedStandardPreview } from '@motionharness/core/standard-preview';
import type { StandardPreview, StandardPreviewCallbacks, StandardWorkRuntime } from './runtime.js';

export const standardRuntimePage = 'studio/runtime.html';

/**
 * Untrusted template code (web template Studio): the canvas runs in the
 * template's `studio/runtime.html`, served under `runtimeBase` with
 * `sandbox allow-scripts`, and every message from it is validated. Audio
 * declarations come from that page's ready message; there is no export monitor.
 */
export function createIsolatedStandardRuntime({ runtimeBase, audioTimeout = 60000 }: { runtimeBase: string; audioTimeout?: number }): StandardWorkRuntime {
  const base = new URL(runtimeBase);
  if (!/^https?:$/.test(base.protocol) || !base.pathname.endsWith('/') || base.search || base.hash) throw new Error('Template runtime base must be an HTTP directory URL');
  const page = new URL(standardRuntimePage, base).href;
  type Declaration = { tracks?: readonly StandardAudioTrack[]; promise: Promise<readonly StandardAudioTrack[]>; resolve(tracks: readonly StandardAudioTrack[]): void };
  const declarations = new Map<string, Declaration>();
  const declaration = (generation: string) => {
    let entry = declarations.get(generation);
    if (!entry) {
      let resolve!: Declaration['resolve'];
      const promise = new Promise<readonly StandardAudioTrack[]>(accept => { resolve = accept; });
      declarations.set(generation, entry = { promise, resolve });
    }
    return entry;
  };
  return {
    mode: 'isolated',
    capabilities: { exportPreview: false },
    createPreview(container, state, callbacks, options) {
      const create = (parent: HTMLElement, receiver: StandardPreviewCallbacks) => createSandboxedStandardPreview(parent, page, state, {
        ...receiver,
        // The first connected runtime of a generation fixes its declarations.
        declared(tracks) { const entry = declaration(state.generation); if (!entry.tracks) { entry.tracks = tracks; entry.resolve(tracks); } },
      }, { ...options, runtimeBase: base.href });
      return options.doubleBuffered ? bufferedPreview(container, state.document.settings, callbacks, create) : create(container, callbacks);
    },
    audioSources(generation) {
      const entry = declaration(generation);
      if (entry.tracks) return Promise.resolve(entry.tracks);
      let timer: ReturnType<typeof setTimeout>;
      return Promise.race([entry.promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('The template runtime did not report its audio')), audioTimeout); })])
        .finally(() => clearTimeout(timer));
    },
  };
}

/** Each buffer has its own opaque-origin scene so author DOM and global styles cannot affect the front. */
function bufferedPreview(container: HTMLElement, size: {width: number; height: number}, callbacks: StandardPreviewCallbacks,
  create: (parent: HTMLElement, receiver: StandardPreviewCallbacks) => StandardPreview): StandardPreview {
  const element = container.ownerDocument.createElement('div');
  Object.assign(element.style, {position: 'relative', width: `${size.width}px`, height: `${size.height}px`});
  container.append(element);
  const buffers: {preview: StandardPreview; requests: number}[] = [];
  type Target = Parameters<StandardPreview['setTarget']>[0];
  let front = -1, disposed = false, target: Target | undefined;
  let active: {back: number; request: number} | undefined;
  const send = () => {
    if (disposed || active || !target) return;
    const back = front === 0 ? 1 : 0;
    let buffer = buffers[back];
    if (!buffer) {
      const preview = create(element, {
        presented(frame) {
          if (disposed || active?.back !== back || frame.id !== active.request) return;
          active = undefined;
          if (target && frame.epoch === target.epoch && frame.revision === target.revision) {
            for (const [index, entry] of buffers.entries()) entry.preview.element.style.opacity = index === back ? '1' : '0';
            front = back;
            if (frame.time === target.time) target = undefined;
            callbacks.presented(frame);
          }
          send();
        },
        failed(error) { if (!disposed) callbacks.failed(error); },
      });
      Object.assign(preview.element.style, {position: 'absolute', left: '0', top: '0', opacity: '0'});
      buffers[back] = buffer = {preview, requests: 0};
    }
    // Keep new targets here until this frame settles, so the client cannot
    // start another author update on a buffer just made visible.
    active = {back, request: ++buffer.requests};
    buffer.preview.setTarget(target);
  };
  return {
    element,
    setTarget(value) {
      if (disposed) return;
      target = value;
      send();
    },
    invalidate(epoch) { target = undefined; active = undefined; for (const buffer of buffers) buffer.preview.invalidate(epoch); },
    async dispose() {
      if (disposed) return;
      disposed = true;
      element.remove();
      await Promise.all(buffers.map(buffer => buffer.preview.dispose()));
    },
  };
}
