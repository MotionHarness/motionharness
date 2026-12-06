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
