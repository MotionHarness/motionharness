/** Timeline view/playhead state is transient. All stored animation times remain
 * project seconds; FPS is only the stepping/snapping grid. Pixels are CSS pixels. */
export interface TimelineState {
  readonly duration: number; readonly fps: number; readonly width: number;
  readonly pixelsPerSecond: number; readonly scroll: number; readonly time: number;
}
export interface TimelineOptions { duration: number; fps: number; width: number; pixelsPerSecond?: number; scroll?: number; time?: number }
const finite = (...values: number[]) => { if (!values.every(Number.isFinite)) throw new Error('Timeline values must be finite'); };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export function createTimelineState(options: TimelineOptions): Readonly<TimelineState> {
  finite(options.duration, options.fps, options.width);
  if (options.duration <= 0 || options.fps <= 0 || options.width <= 0 || !Number.isSafeInteger(Math.ceil(options.duration * options.fps))) throw new Error('Invalid timeline duration, FPS or viewport width');
  if (options.pixelsPerSecond !== undefined && (!Number.isFinite(options.pixelsPerSecond) || options.pixelsPerSecond <= 0)) throw new Error('Timeline scale must be positive');
  const pixelsPerSecond = Math.max(options.width / options.duration, options.pixelsPerSecond ?? options.width / options.duration);
  finite(pixelsPerSecond, pixelsPerSecond * options.duration, options.scroll ?? 0, options.time ?? 0);
  return Object.freeze({ duration: options.duration, fps: options.fps, width: options.width, pixelsPerSecond,
    scroll: clamp(options.scroll ?? 0, 0, Math.max(0, options.duration * pixelsPerSecond - options.width)), time: clamp(options.time ?? 0, 0, options.duration) });
}
export function timelineTimeToPixel(state: Pick<TimelineState, 'pixelsPerSecond' | 'scroll'>, time: number): number { finite(time); const value = time * state.pixelsPerSecond - state.scroll; finite(value); return value; }
export function timelinePixelToTime(state: TimelineState, pixel: number, bounded = true): number {
  finite(pixel); const time = (pixel + state.scroll) / state.pixelsPerSecond; finite(time); return bounded ? clamp(time, 0, state.duration) : time;
}
export function timelinePixelDeltaToSeconds(state: TimelineState, pixels: number): number { finite(pixels); return pixels / state.pixelsPerSecond; }
/** Map screen coordinates into the timeline's local CSS pixels, including a
 * scaled embedding container. Deltas pass left=0 and their captured width. */
export function timelineClientToPixel(state:Pick<TimelineState,'width'>,clientX:number,bounds:{left:number;width:number}):number {
  return (clientX-bounds.left)*state.width/(bounds.width||state.width);
}
export function zoomTimeline(state: TimelineState, pixelsPerSecond: number, anchorPixel: number): TimelineState {
  finite(pixelsPerSecond, anchorPixel); if (pixelsPerSecond <= 0) throw new Error('Timeline scale must be positive');
  const time = timelinePixelToTime(state, anchorPixel, false), scale = Math.max(state.width / state.duration, pixelsPerSecond);
  return createTimelineState({ ...state, pixelsPerSecond: scale, scroll: time * scale - anchorPixel });
}
export function resizeTimeline(state: TimelineState, width: number): TimelineState {
  const center = timelinePixelToTime(state, state.width / 2, false);
  const next = createTimelineState({ ...state, width });
  const centered=createTimelineState({ ...next, scroll: center * next.pixelsPerSecond - width / 2 });
  const oldPlayhead=timelineTimeToPixel(state,state.time),newPlayhead=timelineTimeToPixel(centered,state.time);
  // Opening the curve pane must not scroll the selected key/playhead out of view.
  if(oldPlayhead>=0&&oldPlayhead<=state.width&&(newPlayhead<0||newPlayhead>width))
    return createTimelineState({...centered,scroll:state.time*centered.pixelsPerSecond-oldPlayhead/state.width*width});
  return centered;
}
export function snapTimelineTime(state: TimelineState, time: number): number {
  finite(time); return clamp(Math.round(clamp(time, 0, state.duration) * state.fps) / state.fps, 0, state.duration);
}
export function stepTimelineFrame(state: Pick<TimelineState, 'time' | 'fps' | 'duration'>, direction: -1 | 1): number {
  if (direction !== -1 && direction !== 1) throw new Error('Frame direction must be -1 or 1');
  let position = state.time * state.fps; const nearest = Math.round(position);
  if (Math.abs(position - nearest) < 1e-7) position = nearest;
  const frame = direction === 1 ? Math.floor(position) + 1 : Math.ceil(position) - 1;
  return clamp(frame / state.fps, 0, state.duration);
}
export interface TimelineTick { readonly time: number; readonly pixel: number; readonly label: string; readonly frame?: number }
export function timelineTickSpacing(state:TimelineState,minimumPixels=80):number{
  finite(minimumPixels); if (minimumPixels <= 0) throw new Error('Tick spacing must be positive');
  const desired = Math.max(minimumPixels, state.width / 1024) / state.pixelsPerSecond, frameStep = 1 / state.fps;
  const power = 10 ** Math.floor(Math.log10(desired));
  return desired <= frameStep ? frameStep : ([1, 2, 5, 10].find(value => value * power >= desired) ?? 10) * power;
}
export function timelineTicks(state: TimelineState, minimumPixels = 80): readonly TimelineTick[] {
  const step=timelineTickSpacing(state,minimumPixels),frames=step===1/state.fps;
  const start = Math.max(0, Math.ceil(timelinePixelToTime(state, 0) / step - 1e-9));
  const end = Math.floor(timelinePixelToTime(state, state.width) / step + 1e-9);
  const ticks: TimelineTick[] = [];
  for (let index = start; index <= end && ticks.length <= 1024; index++) {
    const time = frames ? index / state.fps : index * step;
    const digits = Math.max(0, Math.ceil(-Math.log10(step)) + 1);
    const label = digits <= 12 ? String(Number(time.toFixed(digits))) : time.toExponential(4);
    ticks.push({ time, pixel: timelineTimeToPixel(state, time), label: label + 's', ...(frames ? { frame: index } : {}) });
  }
  return ticks;
}
export type TimelineOperation =
  | { type: 'seek'; time: number; snap?: boolean }
  | { type: 'step'; direction: -1 | 1 }
  | { type: 'zoom'; pixelsPerSecond: number; anchorPixel: number }
  | { type: 'scroll'; delta: number }
  | { type: 'resize'; width: number }
  | { type: 'configure'; fps?: number; duration?: number }
  | { type: 'fit' };
export function applyTimelineOperation(state: TimelineState, operation: TimelineOperation): TimelineState {
  switch (operation.type) {
    case 'seek': return createTimelineState({ ...state, time: operation.snap ? snapTimelineTime(state, operation.time) : operation.time });
    case 'step': return createTimelineState({ ...state, time: stepTimelineFrame(state, operation.direction) });
    case 'zoom': return zoomTimeline(state, operation.pixelsPerSecond, operation.anchorPixel);
    case 'scroll': finite(operation.delta); return createTimelineState({ ...state, scroll: state.scroll + operation.delta });
    case 'resize': return resizeTimeline(state, operation.width);
    case 'configure': return createTimelineState({ ...state, fps: operation.fps ?? state.fps, duration: operation.duration ?? state.duration });
    case 'fit': return createTimelineState({ ...state, pixelsPerSecond: state.width / state.duration, scroll: 0 });
    default: throw new Error('Unknown timeline operation');
  }
}
export interface TimelineSnapshot { readonly revision: number; readonly view: Readonly<TimelineState> }
export function createTimelineController(options: TimelineOptions, onObserverError?: (error: unknown) => void) {
  let snapshot: TimelineSnapshot = Object.freeze({ revision: 0, view: createTimelineState(options) }), closed = false;
  const observers = new Set<() => void>();
  const active = () => { if (closed) throw new Error('Timeline viewing session is closed'); };
  return {
    read() { active(); return snapshot; },
    dispatch(operation: TimelineOperation, expectedRevision = snapshot.revision) {
      active(); if (expectedRevision !== snapshot.revision) throw new Error('Timeline changed; read the current viewing session');
      const view = applyTimelineOperation(snapshot.view, operation);
      if (Object.keys(view).every(key => view[key as keyof TimelineState] === snapshot.view[key as keyof TimelineState])) return snapshot;
      snapshot = Object.freeze({ revision: snapshot.revision + 1, view });
      for (const observer of [...observers]) try { observer(); } catch (error) { try { onObserverError?.(error); } catch { /* View state was already committed. */ } }
      return snapshot;
    },
    subscribe(observer: () => void) { active(); observers.add(observer); return () => { observers.delete(observer); }; },
    dispose() { closed = true; observers.clear(); },
  };
}
