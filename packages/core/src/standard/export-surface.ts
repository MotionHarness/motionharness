import { createStandardViewport, type StandardState } from './viewport.js';

export function mountStandardExportSurface(
  root: HTMLElement,
  base: string,
  state: StandardState,
  request: { width: number; height: number; alpha?: string },
) {
  const logical = state.document.settings;
  const zoom = (window.visualViewport?.scale ?? 1) * (window.devicePixelRatio || 1);
  document.body.style.background = request.alpha === 'straight' ? 'transparent' : '#000';
  return createStandardViewport(root, base, state, {
    width: request.width / zoom,
    height: request.height / zoom,
    pixelRatio: Math.max(request.width / logical.width, request.height / logical.height),
  });
}
