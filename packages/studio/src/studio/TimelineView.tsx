import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { timelineTimeToPixel, type TimelineOperation, type TimelineState } from './timeline.js';

export interface TimelineViewSource {
  read(): TimelineState;
  isPlaying(): boolean;
  subscribe(listener: () => void): () => void;
  dispatch(operation: Exclude<TimelineOperation, {type:'configure'}>): void;
}
export interface TimelineViewProps {
  children(view: TimelineState): ReactNode;
  centerPlayheadOnShow?: boolean;
  followPlayback?: boolean;
  rememberPosition?: boolean;
  /** Explicit navigation invalidates the previous position, even while hidden. */
  positionKey?: unknown;
  revealPlayheadOnShow?: boolean;
}

/** Geometry updates are subscribed to by the timeline surfaces themselves. */
export function TimelineView({ source, children, centerPlayheadOnShow = false, followPlayback = false,
  rememberPosition = false, positionKey, revealPlayheadOnShow = false }: TimelineViewProps & { source: TimelineViewSource }) {
  const readPlaying = () => followPlayback && source.isPlaying();
  const timeline = useSyncExternalStore(source.subscribe, source.read, source.read);
  const playing = useSyncExternalStore(source.subscribe, readPlaying, readPlaying);
  const position = useRef<{ source: TimelineViewSource; key: unknown; view: TimelineState }>(undefined);
  useLayoutEffect(() => {
    // Child surfaces measure first. Activity reconnects this effect on each
    // reveal; restore against the current size and duration before painting.
    const saved = rememberPosition && position.current;
    if (saved && saved.source === source && saved.key === positionKey) {
      source.dispatch({
        type: 'zoom', pixelsPerSecond: saved.view.pixelsPerSecond, anchorPixel: 0,
      });
      source.dispatch({
        type: 'scroll', delta: saved.view.scroll - source.read().scroll,
      });
      const view = source.read(), pixel = timelineTimeToPixel(view, view.time);
      if (!revealPlayheadOnShow || pixel >= 0 && pixel <= view.width) return;
    } else if (!centerPlayheadOnShow) return;
    const view = source.read();
    source.dispatch({
      type: 'scroll', delta: timelineTimeToPixel(view, view.time) - view.width / 2,
    });
  }, [source, centerPlayheadOnShow, rememberPosition, positionKey, revealPlayheadOnShow]);
  useLayoutEffect(() => {
    if (!rememberPosition) return;
    // Subscribe only while shown. Incoming surfaces resize the shared session;
    // those changes must never overwrite the outgoing surface's memory.
    const save = () => { position.current = { source, key: positionKey, view: source.read() }; };
    save();
    return source.subscribe(save);
  }, [source, rememberPosition, positionKey]);
  useLayoutEffect(() => {
    if (!followPlayback || !source.isPlaying()) return;
    const view = source.read();
    const pixel = timelineTimeToPixel(view, view.time);
    if (pixel >= 0 && pixel < view.width) return;
    // Keep the viewport fixed within each screen; skipped frames can cross
    // multiple screens, and looping can return the playhead to the left.
    source.dispatch({
      type: 'scroll', delta: Math.floor(pixel / view.width) * view.width,
    });
  }, [source, followPlayback, playing, timeline.time, timeline.width, timeline.pixelsPerSecond]);
  return children(timeline);
}
