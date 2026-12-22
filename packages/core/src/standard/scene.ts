import type { StandardSceneFactory, StandardScene, StandardValues, ThreeLikeCamera, Vec3, Viewport3DCameraReport, Viewport3DPose } from '@motionharness/sdk/standard';
import { createStandardMedia } from './media.js';
import type { StandardConfig } from '@motionharness/project-format';
import { defaultStandardValues, snapshotStandardValues } from './values.js';
import type { Viewport3DReceipt } from './preview-protocol.js';
export interface SceneOptions<V = StandardValues> { config: StandardConfig; buildId: string; createScene: StandardSceneFactory<V>; values?: StandardValues }

function readThreeCamera(camera: ThreeLikeCamera, aspect: number, explicitTarget?: Vec3 | (() => Vec3)): Viewport3DCameraReport | undefined {
  camera.updateMatrixWorld?.(true);
  const px = camera.position.x, py = camera.position.y, pz = camera.position.z;
  if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) return undefined;
  let target: Vec3;
  const resolved = typeof explicitTarget === 'function' ? explicitTarget() : explicitTarget;
  if (resolved && resolved.length === 3 && resolved.every(Number.isFinite)) {
    target = [resolved[0], resolved[1], resolved[2]];
  } else if (camera.getWorldDirection) {
    const dir = camera.getWorldDirection({ x: 0, y: 0, z: -1 });
    const dist = Math.max(1, Math.hypot(px, py, pz));
    target = [px + dir.x * dist, py + dir.y * dist, pz + dir.z * dist];
  } else {
    target = [0, 0, 0];
  }
  const ux = Number.isFinite(camera.up.x) ? camera.up.x : 0;
  const uy = Number.isFinite(camera.up.y) ? camera.up.y : 1;
  const uz = Number.isFinite(camera.up.z) ? camera.up.z : 0;
  const fov = typeof camera.fov === 'number' && Number.isFinite(camera.fov) && camera.fov > 0 && camera.fov < 180 ? camera.fov : 50;
  const near = typeof camera.near === 'number' && Number.isFinite(camera.near) && camera.near > 0 ? camera.near : 0.1;
  const far = typeof camera.far === 'number' && Number.isFinite(camera.far) && camera.far > near ? camera.far : Math.max(1000, near + 100);
  const camAspect = typeof camera.aspect === 'number' && Number.isFinite(camera.aspect) && camera.aspect > 0 ? camera.aspect : aspect;
  return { position: [px, py, pz], target, up: [ux, uy, uz], fov, aspect: camAspect, near, far };
}

function withThreeCameraOverride<T>(camera: ThreeLikeCamera, pose: Viewport3DPose, run: () => T | Promise<T>): Promise<T> {
  const savedPos: Vec3 = [camera.position.x, camera.position.y, camera.position.z];
  const savedUp: Vec3 = [camera.up.x, camera.up.y, camera.up.z];
  const savedQuat = camera.quaternion ? [camera.quaternion.x, camera.quaternion.y, camera.quaternion.z, camera.quaternion.w] as const : undefined;
  const savedFov = camera.fov, savedNear = camera.near, savedFar = camera.far;
  camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
  if (pose.up) camera.up.set(pose.up[0], pose.up[1], pose.up[2]);
  camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
  if (pose.fov !== undefined) camera.fov = pose.fov;
  if (pose.near !== undefined) camera.near = pose.near;
  if (pose.far !== undefined) camera.far = pose.far;
  camera.updateProjectionMatrix?.();
  camera.updateMatrixWorld?.(true);
  return Promise.resolve().then(run).finally(() => {
    camera.position.set(savedPos[0], savedPos[1], savedPos[2]);
    camera.up.set(savedUp[0], savedUp[1], savedUp[2]);
    if (camera.quaternion && savedQuat) camera.quaternion.set(savedQuat[0], savedQuat[1], savedQuat[2], savedQuat[3]);
    camera.fov = savedFov;
    camera.near = savedNear;
    camera.far = savedFar;
    camera.updateProjectionMatrix?.();
    camera.updateMatrixWorld?.(true);
  });
}

export async function mountScene<V = StandardValues>(options: SceneOptions<V>, root: HTMLElement, pixelRatio = devicePixelRatio, initialValues?: StandardValues) {
  if (typeof options.createScene !== 'function') throw new Error('Standard entry must export a default scene factory');
  let queuedValues = snapshotStandardValues(initialValues ?? options.values ?? defaultStandardValues(options.config));
  const attribute = 'data-mh-scene-root', previous = root.getAttribute(attribute);
  const id = crypto.getRandomValues(new Uint32Array(4)).join('-'), style = root.ownerDocument.createElement('style');
  root.setAttribute(attribute, id);
  style.textContent = `:where([${attribute}="${id}"]){width:${options.config.width}px;height:${options.config.height}px;overflow:hidden;position:relative;isolation:isolate}`;
  root.ownerDocument.head.append(style);
  const releaseStyle = () => { style.remove(); if (previous === null) root.removeAttribute(attribute); else root.setAttribute(attribute, previous); };
  const cancellation=new AbortController();
  let nativeVideo: AbortController | undefined;
  let nativeFrame: {time: number; signal: AbortSignal} | undefined;
  const media = createStandardMedia(cancellation.signal, () => nativeFrame);
  const stopNativeVideo = () => {
    nativeVideo?.abort(new DOMException('Native preview stopped', 'AbortError'));
    nativeVideo = undefined;
    media.stopNativeVideo();
  };
  let scene: StandardScene<V>;
  try { scene = await options.createScene({ root, width: options.config.width, height: options.config.height, pixelRatio, media, values: queuedValues as Readonly<V> }); }
  catch (error) { cancellation.abort(); releaseStyle(); throw await sceneError(error, 'Scene setup'); }
  if (!scene || typeof scene.prepareFrame !== 'function' || typeof scene.dispose !== 'function') { cancellation.abort(); releaseStyle(); throw new Error('Standard scene must return prepareFrame(time) and dispose()'); }
  const supportsView3D = Boolean(scene.camera || scene.view3d);
  const aspect = options.config.width / options.config.height;
  let lastView3D: Viewport3DReceipt | undefined = supportsView3D ? { supported: true } : undefined;
  let disposed = false, work: Promise<void> = Promise.resolve();
  const adopted = new WeakSet<Animation>();
  return {
    stopNativeVideo,
    view3d(): Viewport3DReceipt | undefined { return lastView3D; },
    prepareFrame(time: number, playNativeVideo = false, values?: StandardValues, view3d?: Viewport3DPose | null) {
      if (!Number.isFinite(time) || time < 0 || time > options.config.duration) return Promise.reject(new Error('Invalid project time'));
      let frameValues: StandardValues;
      try { frameValues = values === undefined ? queuedValues : snapshotStandardValues(values); }
      catch (error) { return Promise.reject(error instanceof Error ? error : new Error(String(error))); }
      queuedValues = frameValues;
      if (!playNativeVideo) stopNativeVideo();
      const frame = playNativeVideo ? (nativeVideo ??= new AbortController()) : undefined;
      const next = work.then(async () => {
        if (disposed) throw new Error('Scene was disposed');
        if (frame?.signal.aborted) return;
        nativeFrame = frame && {time, signal: frame.signal};
        pinBrowserAnimations(root.ownerDocument, time, adopted, true);
        try {
          await scene.prepareFrame(time, frameValues as Readonly<V>, view3d ?? null);
          if (supportsView3D) {
            const custom = typeof scene.view3d === 'object' ? scene.view3d : undefined;
            const reported = custom?.readCamera?.() ?? (scene.camera ? readThreeCamera(scene.camera, aspect, scene.cameraTarget) : undefined);
            lastView3D = reported ? { supported: true, camera: reported } : { supported: true };
            if (scene.render) {
              if (view3d && scene.camera) {
                await withThreeCameraOverride(scene.camera, view3d, () => scene.render!());
              } else {
                custom?.applyView?.(view3d ?? null);
                await scene.render();
              }
            } else if (custom?.applyView) {
              custom.applyView(view3d ?? null);
            }
          } else if (scene.render) {
            await scene.render();
          }
        }
        catch (error) { if (frame?.signal.aborted) return; throw await sceneError(error, `prepareFrame(${time})`); }
        finally { nativeFrame = undefined; }
        if (frame?.signal.aborted) return;
        pinBrowserAnimations(root.ownerDocument, time, adopted, false);
        await Promise.all([...root.querySelectorAll('img')]
          .filter(image => image.checkVisibility({ checkVisibilityCSS: true }))
          .map(async image => {
            try { await image.decode(); }
            catch (error) {
              if (!(error instanceof DOMException && error.name === 'EncodingError')
                || image.currentSrc || image.getAttribute('src')?.trim() || image.getAttribute('srcset')?.trim()) throw error;
            }
          }));
        await document.fonts.ready;
      });
      work = next.catch(() => {});
      return next;
    },
    async dispose() { if (disposed) return; disposed = true; stopNativeVideo(); cancellation.abort(); await work; try { await scene.dispose(); } finally { root.replaceChildren(); releaseStyle(); } },
  };
}

export function pinBrowserAnimations(document: Document, time: number, adopted: WeakSet<Animation>, reclaim: boolean) {
  for (const animation of document.getAnimations?.() ?? []) {
    if (typeof CSSTransition !== 'undefined' && animation instanceof CSSTransition) {
      try { animation.finish(); } catch { }
      continue;
    }
    const autonomous = animation.playState === 'running' || animation.playState === 'finished';
    if (!autonomous && !(reclaim && adopted.has(animation))) continue;
    adopted.add(animation);
    animation.pause();
    animation.currentTime = time * 1000;
  }
}

export async function sceneError(error: unknown, call: string): Promise<Error> {
  const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const frames = error instanceof Error ? [...(error.stack ?? '').matchAll(/(https?:\/\/[^\s()]+?):(\d+):(\d+)/g)].slice(0, 6) : [];
  const locations = (await Promise.all(frames.map(([, url, line, column]) => originalLocation(url!, Number(line), Number(column)).catch(() => undefined))))
    .filter((location): location is string => Boolean(location));
  const location = locations.find(location => !location.includes('node_modules/')) ?? locations[0];
  const failure = new Error(`${call} failed${location ? ` at ${location}` : ''}: ${reason}`);
  failure.name = 'SceneError';
  return failure;
}

type SourceMap = { sources: string[]; mappings: string };
const sourceMaps = new Map<string, Promise<SourceMap | undefined>>();
async function originalLocation(url: string, line: number, column: number) {
  let map = sourceMaps.get(url);
  if (!map) sourceMaps.set(url, map = fetch(`${url}.map`).then(response => response.ok ? response.json() as Promise<SourceMap> : undefined, () => undefined));
  const value = await map;
  const position = value && sourcePosition(value.mappings, line - 1, column - 1);
  return position && `${value.sources[position.source]}:${position.line + 1}:${position.column + 1}`;
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function sourcePosition(mappings: string, line: number, column: number) {
  let source = 0, originalLine = 0, originalColumn = 0;
  let found: { source: number; line: number; column: number } | undefined;
  const lines = mappings.split(';');
  for (let index = 0; index <= line && index < lines.length; index++) {
    let generated = 0;
    for (const segment of lines[index]!.split(',')) {
      if (!segment) continue;
      const fields: number[] = [];
      let value = 0, shift = 0;
      for (const char of segment) {
        const digit = BASE64.indexOf(char);
        value += (digit & 31) << shift;
        if (digit & 32) shift += 5;
        else { fields.push(value & 1 ? -(value >>> 1) : value >>> 1); value = 0; shift = 0; }
      }
      generated += fields[0]!;
      if (fields.length < 4) continue;
      source += fields[1]!; originalLine += fields[2]!; originalColumn += fields[3]!;
      if (index === line && generated <= column) found = { source, line: originalLine, column: originalColumn };
    }
  }
  return found;
}
