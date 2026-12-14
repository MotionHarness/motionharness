import type { StandardValues } from '@motionharness/sdk/standard';
import { mountScene, type SceneOptions } from './scene.js';

type StandardHostFrameElement = Element & { __mhInitialValues?: StandardValues };

export async function mountStandardHost(options: SceneOptions) {
  const pixelRatio = Number(document.querySelector<HTMLMetaElement>('meta[name="mh-pixel-ratio"]')?.content) || devicePixelRatio;
  const saved = document.getElementById('mh-standard-values')?.textContent;
  const initialValues = saved ? JSON.parse(saved) : (window.frameElement as StandardHostFrameElement | null)?.__mhInitialValues;
  const scene = await mountScene(options, document.getElementById('root')!, pixelRatio, initialValues);
  Object.assign(window, { __mhStandard: scene, __mhBuildId: options.buildId });
  addEventListener('pagehide', () => {
    void scene.dispose();
  }, { once: true });
  return { buildId: options.buildId };
}
