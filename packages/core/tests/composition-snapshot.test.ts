// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { rasterizeDomTexture } from '../src/composition/dom-texture.js';
import { captureCompositionSnapshot } from '../src/composition/snapshot.js';

vi.mock('../src/composition/dom-texture.js', () => ({ rasterizeDomTexture: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.mocked(rasterizeDomTexture).mockReset(); });

function fixture() {
  const ownerDocument = document.implementation.createHTMLDocument();
  const scene = ownerDocument.createElement('div');
  scene.innerHTML = '<div><div data-mh-owner="child"></div></div>';
  const root = scene.firstElementChild!, child = root.firstElementChild!;
  for (const element of [root, child]) element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 50);
  const source = ownerDocument.createElement('canvas'); source.width = 100; source.height = 50;
  const texture = { source, pixelWidth: 100, pixelHeight: 50 };
  vi.mocked(rasterizeDomTexture).mockResolvedValue(texture as any);
  const draw = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw } as any);
  const controller = new AbortController();
  const options = { instanceId: 'child', rootInstanceId: 'root', revision: 7, time: 1.5,
    width: 320, height: 200, signal: controller.signal, fontCss: async () => '' };
  return { scene, root, child, source, texture, draw, controller, options };
}

it.each(['root', 'child'])('captures the %s in its own document and releases the intermediate texture', async instanceId => {
  const f = fixture();
  const image = await captureCompositionSnapshot(f.scene, { ...f.options, instanceId });
  expect(rasterizeDomTexture).toHaveBeenCalledWith(f[instanceId as 'root' | 'child'], { pixelRatio: 2 },
    expect.objectContaining({ version: 7, time: 1.5, signal: f.controller.signal, sceneRoot: f.scene, fontCss: f.options.fontCss }));
  expect(image.ownerDocument).toBe(f.scene.ownerDocument);
  expect([image.width, image.height]).toEqual([320, 200]);
  expect(f.draw).toHaveBeenCalledWith(f.source, 4, 22, 312, 156);
  expect([f.source.width, f.source.height]).toEqual([0, 0]);
});

it('does no raster work after cancellation', async () => {
  const f = fixture(); f.controller.abort(new Error('cancelled'));
  await expect(captureCompositionSnapshot(f.scene, f.options)).rejects.toThrow('cancelled');
  expect(rasterizeDomTexture).not.toHaveBeenCalled();
});

it('releases a texture that resolves after cancellation without publishing a thumbnail', async () => {
  const f = fixture();
  let finish!: (texture: any) => void;
  vi.mocked(rasterizeDomTexture).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const work = captureCompositionSnapshot(f.scene, f.options);
  f.controller.abort(new Error('cancelled')); finish(f.texture);
  await expect(work).rejects.toThrow('cancelled');
  expect(f.draw).not.toHaveBeenCalled();
  expect([f.source.width, f.source.height]).toEqual([0, 0]);
});

it('releases both canvases when thumbnail drawing fails', async () => {
  const f = fixture();
  let output: HTMLCanvasElement | undefined;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    output = this;
    return { drawImage() { throw new Error('draw failed'); } } as any;
  });
  await expect(captureCompositionSnapshot(f.scene, f.options)).rejects.toThrow('draw failed');
  expect([f.source.width, f.source.height]).toEqual([0, 0]);
  expect([output!.width, output!.height]).toEqual([0, 0]);
});
