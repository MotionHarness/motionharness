import type { StandardSceneFactory, StandardScene } from '@motionharness/sdk/standard';
import { createStandardMedia } from './media.js';
import type { StandardConfig } from '@motionharness/project-format';
export interface SceneOptions { config: StandardConfig; buildId: string; createScene: StandardSceneFactory }

/** One persistent author scene per buffer. Frame completion includes ordinary DOM
 * image/font readiness; no per-layer evaluation or React commits. */
export async function mountScene(options: SceneOptions, root: HTMLElement, pixelRatio = devicePixelRatio) {
  if (typeof options.createScene !== 'function') throw new Error('Standard entry must export a default scene factory');
  // Scene defaults belong to the host stylesheet, not to the author's inline
  // declaration. Replacing cssText must not erase the canvas dimensions. Zero
  // specificity preserves ordinary author CSS/inline overrides.
  const attribute = 'data-mh-scene-root', previous = root.getAttribute(attribute);
  // Styling also works in ordinary HTTP/embedded documents, where randomUUID
  // is unavailable but getRandomValues remains part of the Web Crypto API.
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
  let scene: StandardScene;
  try { scene = await options.createScene({ root, width: options.config.width, height: options.config.height, pixelRatio, media }); }
  catch (error) { cancellation.abort(); releaseStyle(); throw await sceneError(error, 'Scene setup'); }
  if (!scene || typeof scene.prepareFrame !== 'function' || typeof scene.dispose !== 'function') { cancellation.abort(); releaseStyle(); throw new Error('Standard scene must return prepareFrame(time) and dispose()'); }
  let disposed = false, work: Promise<void> = Promise.resolve();
  const adopted = new WeakSet<Animation>();
  return {
    stopNativeVideo,
    prepareFrame(time: number, playNativeVideo = false) {
      if (!Number.isFinite(time) || time < 0 || time > options.config.duration) return Promise.reject(new Error('Invalid project time'));
      // Serialize even when callers abandon an outdated request. Author writes
      // cannot overlap or run against a disposed scene.
      if (!playNativeVideo) stopNativeVideo();
      const frame = playNativeVideo ? (nativeVideo ??= new AbortController()) : undefined;
      const next = work.then(async () => {
        if (disposed) throw new Error('Scene was disposed');
        if (frame?.signal.aborted) return;
        nativeFrame = frame && {time, signal: frame.signal};
        // Pin before and after the author's call, so explicit author seeks win and
        // animations started during this frame still follow project time.
        pinBrowserAnimations(root.ownerDocument, time, adopted, true);
        try { await scene.prepareFrame(time); }
        catch (error) { if (frame?.signal.aborted) return; throw await sceneError(error, `prepareFrame(${time})`); }
        finally { nativeFrame = undefined; }
        if (frame?.signal.aborted) return;
        pinBrowserAnimations(root.ownerDocument, time, adopted, false);
        // Hidden DOM does not contribute to this frame. Ignore opacity because
        // the host hides complete scene buffers while preparing them.
        await Promise.all([...root.querySelectorAll('img')]
          .filter(image => image.checkVisibility({ checkVisibilityCSS: true }))
          .map(async image => {
            try { await image.decode(); }
            catch (error) {
              // Empty placeholders have no image to decode. Check after decode:
              // <picture> may select its source asynchronously without img.src.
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

/** CSS animations and Web Animations that nobody controls run on the wall clock,
 * which seeking and export cannot follow. Pin them to project time as if they
 * started at 0. Animations the author pauses stay untouched; `reclaim` re-pins
 * earlier adopted ones before the author's call, whose seeks then still win.
 * Transitions complete at once, as values set for this frame. */
export function pinBrowserAnimations(document: Document, time: number, adopted: WeakSet<Animation>, reclaim: boolean) {
  for (const animation of document.getAnimations?.() ?? []) {
    if (typeof CSSTransition !== 'undefined' && animation instanceof CSSTransition) {
      try { animation.finish(); } catch { /* An endless transition cannot finish; leave it. */ }
      continue;
    }
    // Paused takes precedence over finished, so a finished animation ran on its own.
    const autonomous = animation.playState === 'running' || animation.playState === 'finished';
    if (!autonomous && !(reclaim && adopted.has(animation))) continue;
    adopted.add(animation);
    animation.pause();
    animation.currentTime = time * 1000;
  }
}

/** Author failures name the scene call and the original source location (from
 * the build's source maps), not bundle URLs or protocol records. */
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
/** Source map v3 lookup: the last mapped segment at or before the generated column. */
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
