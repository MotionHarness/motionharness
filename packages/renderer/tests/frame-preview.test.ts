// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createFramePreview } from '../src/frame-preview.js';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
function source() { const canvas = document.createElement('canvas'); canvas.width = 3840; canvas.height = 2160; return canvas; }
function setup() {
  const draw = vi.fn(), emit = vi.fn(), callbacks: BlobCallback[] = [], targets: HTMLCanvasElement[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function(this: HTMLCanvasElement, callback) { targets.push(this); callbacks.push(callback); });
  const controller = new AbortController(), preview = createFramePreview({ maxWidth: 240, maxHeight: 405 }, emit, controller.signal);
  return { draw, emit, callbacks, targets, controller, preview };
}
it('bounds thumbnail cadence and reuses one correctly scaled canvas', () => {
  let now = 0; vi.spyOn(performance, 'now').mockImplementation(() => now);
  const { preview, targets, callbacks, emit, draw } = setup(), canvas = source();
  preview.capture(canvas, 1); preview.capture(canvas, 2);
  expect(callbacks).toHaveLength(1); expect(draw).toHaveBeenCalledWith(canvas, 0, 0, 240, 135);
  const blob = new Blob(['preview']); callbacks[0](blob); expect(emit).toHaveBeenCalledWith(blob, 1);
  now = 249; preview.capture(canvas, 3); expect(callbacks).toHaveLength(1);
  now = 250; preview.capture(canvas, 4); expect(targets[1]).toBe(targets[0]);
  preview.dispose(); expect(targets[0].width).toBe(0); callbacks[1](blob); expect(emit).toHaveBeenCalledTimes(1);
});
it('cancels immediately even when conversion never returns and ignores late callbacks', () => {
  const { preview, controller, callbacks, targets, emit } = setup();
  preview.capture(source(), 1); controller.abort();
  expect(targets[0].width).toBe(0); callbacks[0](new Blob(['late']));
  preview.capture(source(), 2); expect(callbacks).toHaveLength(1); expect(emit).not.toHaveBeenCalled();
});
it('keeps a slow conversion bounded and survives observers throwing', () => {
  let now = 0; vi.spyOn(performance, 'now').mockImplementation(() => now);
  const { preview, callbacks, emit } = setup();
  emit.mockImplementation(() => { throw Error('observer'); });
  preview.capture(source(), 1); now = 10000; preview.capture(source(), 2); expect(callbacks).toHaveLength(1);
  expect(() => callbacks[0](new Blob())).not.toThrow(); preview.capture(source(), 3); expect(callbacks).toHaveLength(2); preview.dispose();
});
