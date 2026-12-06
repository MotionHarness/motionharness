import { rasterizeDomTexture } from './dom-texture.js';
import type { CompositionResources } from './resources.js';

/** Capture in the scene's own realm; the caller owns the returned thumbnail. */
export async function captureCompositionSnapshot(scene: HTMLElement, options: {
  instanceId: string;
  rootInstanceId: string;
  revision: number;
  time: number;
  width: number;
  height: number;
  signal: AbortSignal;
  fontCss: CompositionResources['fontCss'];
}): Promise<HTMLCanvasElement> {
  const { instanceId, rootInstanceId, revision, time, width, height, signal, fontCss } = options;
  signal.throwIfAborted();
  const target = instanceId === rootInstanceId ? scene.firstElementChild :
    [...scene.querySelectorAll<HTMLElement>('[data-mh-owner],[data-mh-layer],[data-mh-geometry]')]
      .find(element => (element.dataset.mhOwner ?? element.dataset.mhLayer ?? element.dataset.mhGeometry) === instanceId);
  if (!target) throw new Error('No visual boundary');
  const bounds = target.getBoundingClientRect();
  if (bounds.width <= 0 || bounds.height <= 0) throw new Error('No visible bounds');
  const texture = await rasterizeDomTexture(target,
    { pixelRatio: Math.min(2, width / bounds.width, height / bounds.height) },
    { version: revision, time, pixelRatio: 1, signal, sceneRoot: scene, fontCss });
  const image = scene.ownerDocument.createElement('canvas');
  try {
    signal.throwIfAborted();
    image.width = width; image.height = height;
    const context = image.getContext('2d');
    if (!context) throw new Error('Snapshot canvas unavailable');
    const scale = Math.min((width - 8) / texture.pixelWidth, (height - 8) / texture.pixelHeight);
    const w = texture.pixelWidth * scale, h = texture.pixelHeight * scale;
    context.drawImage(texture.source, (width - w) / 2, (height - h) / 2, w, h);
    return image;
  } catch (error) {
    image.width = image.height = 0;
    throw error;
  } finally { texture.source.width = texture.source.height = 0; }
}
