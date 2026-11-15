import { mountScene, type SceneOptions } from '@motionharness/core/standard-scene';
export async function mountStandardHost(options: SceneOptions) {
  const pixelRatio = Number(document.querySelector<HTMLMetaElement>('meta[name="mh-pixel-ratio"]')?.content) || devicePixelRatio;
  const scene = await mountScene(options, document.getElementById('root')!, pixelRatio);
  // Same-origin private frame; the owning viewport calls this only sequentially.
  Object.assign(window, { __mhStandard: scene, __mhBuildId: options.buildId });
  addEventListener('pagehide', () => { void scene.dispose(); }, { once: true });
  return { buildId: options.buildId };
}
