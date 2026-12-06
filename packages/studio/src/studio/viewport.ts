/** View coordinates are viewport-local CSS pixels, independent of device pixel
 * ratio and export resolution. None of this state belongs to a CompositionDocument. */
export interface ViewPoint { readonly x: number; readonly y: number }
export interface ViewportState { readonly x: number; readonly y: number; readonly scale: number }
export interface ViewSize { readonly width: number; readonly height: number }
export interface ViewBounds extends ViewPoint, ViewSize {}
export interface ZoomLimits { readonly min: number; readonly max: number }
/** Space kept clear at each edge of a viewport, for controls that float over it. */
export interface ViewInsets { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number }
export type ViewportOperation =
  | { type: 'pan'; delta: ViewPoint }
  | { type: 'zoom'; scale: number; anchor: ViewPoint; limits?: ZoomLimits }
  | { type: 'fit'; content: ViewBounds; viewport: ViewSize; padding?: number | ViewInsets; allowUpscale?: boolean }
  | { type: 'reset' };
function finite(...values: number[]) { if (!values.every(Number.isFinite)) throw new Error('Viewport coordinates must be finite'); }
function size(value: ViewSize) { finite(value.width, value.height); if (value.width <= 0 || value.height <= 0) throw new Error('Viewport dimensions must be positive'); }
export function createViewportState(value: ViewportState = { x: 0, y: 0, scale: 1 }): Readonly<ViewportState> {
  finite(value.x, value.y, value.scale); if (value.scale <= 0) throw new Error('Viewport scale must be positive');
  return Object.freeze({ x: value.x, y: value.y, scale: value.scale });
}
export function projectToViewport(state: ViewportState, point: ViewPoint): ViewPoint {
  createViewportState(state); finite(point.x, point.y);
  const result = { x: state.x + point.x * state.scale, y: state.y + point.y * state.scale }; finite(result.x, result.y); return result;
}
export function viewportToProject(state: ViewportState, point: ViewPoint): ViewPoint {
  createViewportState(state); finite(point.x, point.y);
  const result = { x: (point.x - state.x) / state.scale, y: (point.y - state.y) / state.scale }; finite(result.x, result.y); return result;
}
export function panViewport(state: ViewportState, delta: ViewPoint): ViewportState {
  createViewportState(state); finite(delta.x, delta.y); return createViewportState({ ...state, x: state.x + delta.x, y: state.y + delta.y });
}
export function zoomViewport(state: ViewportState, scale: number, anchor: ViewPoint, limits?: ZoomLimits): ViewportState {
  createViewportState(state); finite(scale, anchor.x, anchor.y); if (scale <= 0) throw new Error('Viewport scale must be positive');
  if (limits) { finite(limits.min, limits.max); if (limits.min <= 0 || limits.max < limits.min) throw new Error('Invalid viewport zoom limits'); scale = Math.max(limits.min, Math.min(limits.max, scale)); }
  if (scale === state.scale) return createViewportState(state);
  const point = viewportToProject(state, anchor);
  return createViewportState({ x: anchor.x - point.x * scale, y: anchor.y - point.y * scale, scale });
}
/** The part of a viewport its insets leave clear; a fitted picture is centred there. */
export function viewportSafeArea(viewport: ViewSize, padding: number | ViewInsets = 0): ViewBounds {
  size(viewport);
  const inset = typeof padding === 'number' ? { top: padding, right: padding, bottom: padding, left: padding } : padding;
  finite(inset.top, inset.right, inset.bottom, inset.left);
  const width = viewport.width - inset.left - inset.right, height = viewport.height - inset.top - inset.bottom;
  if (Math.min(inset.top, inset.right, inset.bottom, inset.left) < 0 || width <= 0 || height <= 0) throw new Error('Padding leaves no visible viewport');
  return { x: inset.left, y: inset.top, width, height };
}
export function fitViewport(content: ViewBounds, viewport: ViewSize, padding: number | ViewInsets = 0, allowUpscale = true): ViewportState {
  size(content); finite(content.x, content.y);
  const area = viewportSafeArea(viewport, padding);
  const ratio = Math.min(area.width / content.width, area.height / content.height);
  const scale = allowUpscale ? ratio : Math.min(1, ratio);
  return createViewportState({ x: area.x + (area.width - content.width * scale) / 2 - content.x * scale, y: area.y + (area.height - content.height * scale) / 2 - content.y * scale, scale });
}
export function viewportMatrix(state: ViewportState): readonly [number, number, number, number, number, number] {
  createViewportState(state); return [state.scale, 0, 0, state.scale, state.x, state.y];
}
export function viewportTransform(state: ViewportState): string { return `matrix(${viewportMatrix(state).join(',')})`; }
export function applyViewportOperation(state: ViewportState, operation: ViewportOperation): ViewportState {
  switch (operation.type) {
    case 'pan': return panViewport(state, operation.delta);
    case 'zoom': return zoomViewport(state, operation.scale, operation.anchor, operation.limits);
    case 'fit': return fitViewport(operation.content, operation.viewport, operation.padding, operation.allowUpscale);
    case 'reset': return createViewportState();
    default: throw new Error('Unknown viewport operation');
  }
}
export interface ViewportSnapshot { readonly revision: number; readonly view: Readonly<ViewportState> }
/** One controller per viewing session. Snapshots are stable until a real change;
 * no filesystem, saved-data revision, undo or Checkpoint is involved. */
export function createViewportController(initial = createViewportState(), onObserverError?: (error: unknown) => void) {
  let snapshot: ViewportSnapshot = Object.freeze({ revision: 0, view: createViewportState(initial) }), disposed = false;
  const listeners = new Set<() => void>();
  const active = () => { if (disposed) throw new Error('Viewport session is closed'); };
  return {
    read() { active(); return snapshot; },
    dispatch(operation: ViewportOperation, expectedRevision = snapshot.revision) {
      active(); if (expectedRevision !== snapshot.revision) throw new Error('Viewport changed; read the current viewing session');
      const view = applyViewportOperation(snapshot.view, operation);
      if (view.x === snapshot.view.x && view.y === snapshot.view.y && view.scale === snapshot.view.scale) return snapshot;
      snapshot = Object.freeze({ revision: snapshot.revision + 1, view });
      for (const listener of [...listeners]) try { listener(); } catch (error) { try { onObserverError?.(error); } catch { /* An observer cannot revert a committed view state. */ } }
      return snapshot;
    },
    subscribe(listener: () => void) { active(); listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose() { disposed = true; listeners.clear(); },
  };
}
