// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { prepareSurfaceFrame } from '../src/composition/surface-ready.js';
import type { CompositionFrameScope } from '../src/composition/frames.js';

it('waits for the frame work before decoding only that frame’s images', async () => {
  const root = document.createElement('div'), image = document.createElement('img');
  root.append(image);
  let prepared!: () => void, decoded!: () => void;
  const scope = { wait: () => new Promise<void>(resolve => { prepared = resolve; }) } as CompositionFrameScope;
  image.decode = vi.fn(() => new Promise<void>(resolve => { decoded = resolve; }));
  const ready = vi.fn();
  const work = prepareSurfaceFrame(scope, () => root, new AbortController().signal).then(ready);
  expect(image.decode).not.toHaveBeenCalled();
  prepared(); await Promise.resolve();
  expect(image.decode).toHaveBeenCalledOnce(); expect(ready).not.toHaveBeenCalled();
  decoded(); await work; expect(ready).toHaveBeenCalledOnce();
});

it('rejects cancellation while a plain DOM image is still decoding', async () => {
  const root = document.createElement('div'), image = document.createElement('img'), controller = new AbortController();
  root.append(image); image.decode = () => new Promise(() => {});
  const work = prepareSurfaceFrame(undefined, () => root, controller.signal);
  const failure = expect(work).rejects.toThrow('cancelled');
  controller.abort(new Error('cancelled')); await failure;
});

it('reports broken image decoding instead of publishing an incomplete frame', async () => {
  const root = document.createElement('div'), image = document.createElement('img');
  root.append(image); image.decode = async () => { throw new Error('broken image'); };
  await expect(prepareSurfaceFrame(undefined, () => root, new AbortController().signal)).rejects.toThrow('broken image');
});

it('flushes document layout before awaiting document fonts readiness', async () => {
  const root = document.createElement('div');
  const order: string[] = [];
  const originalRect = document.documentElement.getBoundingClientRect;
  const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
  document.documentElement.getBoundingClientRect = () => {
    order.push('layout');
    return originalRect.call(document.documentElement);
  };
  Object.defineProperty(document, 'fonts', {
    configurable: true,
    get() {
      order.push('fonts');
      return { ready: Promise.resolve() };
    },
  });
  try {
    await prepareSurfaceFrame(undefined, () => root, new AbortController().signal);
    expect(order).toEqual(['layout', 'fonts']);
  } finally {
    document.documentElement.getBoundingClientRect = originalRect;
    if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
    else delete (document as unknown as { fonts?: unknown }).fonts;
  }
});
