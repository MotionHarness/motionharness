import { useMemo } from 'react';
import type { createStudioSession } from './session.js';
import { TimelineView, type TimelineViewProps, type TimelineViewSource } from './TimelineView.js';

export function TimelineSessionView({ session, ...props }: TimelineViewProps & { session: ReturnType<typeof createStudioSession> }) {
  const source = useMemo<TimelineViewSource>(() => ({
    read: () => session.read().timeline,
    isPlaying: () => session.read().playback.playing,
    subscribe: session.subscribe,
    dispatch: operation => { session.dispatch({ type: 'timeline', operation }); },
  }), [session]);
  return <TimelineView source={source} {...props}/>;
}
