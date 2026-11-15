import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import type { CompositionSchema } from '@motionharness/sdk';
import type { CompositionDocument } from '@motionharness/core/composition';
import type { KeyframeReference } from '@motionharness/core/composition-keyframes';
import type { createStudioSession } from '../../studio/session.js';
import { studioKeyframes } from '../../studio/keyframe-index.js';
import { navigationKeyframes } from '../../studio/keyframe-interaction.js';
import { useStudioI18n } from '../../lib/i18n.js';
import type {ProDestination} from '../../studio/pro-navigation.js';

export type KeyframeTrackReference = Pick<KeyframeReference, 'instanceId' | 'channel' | 'parameter' | 'effectId' | 'name'>;
type NavigationContext = { document: CompositionDocument; schema: CompositionSchema; session: ReturnType<typeof createStudioSession>;reveal?(target:ProDestination,time?:number):void };
const Context = createContext<NavigationContext | null>(null);
export function ParameterKeyframeNavigationProvider({ children, ...value }: NavigationContext & { children: ReactNode }) {
  const context = useMemo(() => value, [value.document, value.schema, value.session,value.reveal]);
  return <Context.Provider value={context}>{children}</Context.Provider>;
}

export function ParameterKeyframeNavigation({ tracks, label, disabled, children }: { tracks?: readonly KeyframeTrackReference[]; label: string; disabled?: boolean; children: ReactNode }) {
  const context = useContext(Context);
  return context && tracks?.length ? <Navigation context={context} tracks={tracks} label={label} disabled={disabled}>{children}</Navigation> : children;
}
function Navigation({ context, tracks, label, disabled, children }: { context: NavigationContext; tracks: readonly KeyframeTrackReference[]; label: string; disabled?: boolean; children: ReactNode }) {
  const { text } = useStudioI18n();
  const { session, document, schema } = context;
  const time = useSyncExternalStore(session.subscribe, () => session.read().playback.time, () => session.read().playback.time);
  const signature = JSON.stringify(tracks);
  const keys = useMemo(() => navigationKeyframes(studioKeyframes(document, schema), tracks, [], document.settings.duration), [document, schema, signature]);
  const previous = keys.findLast(key => key.time < time - 1e-9)?.time, next = keys.find(key => key.time > time + 1e-9)?.time;
  const jump = (at: number) => {
    const selected=keys.filter(key => Math.abs(key.time - at) < 1e-9);
    session.dispatch({ type: 'timeline', operation: { type: 'seek', time: at } });
    session.dispatch({ type: 'select', keyframes: { keys: selected } });
    const key=selected[0];if(key)context.reveal?.({instanceId:key.instanceId,...(key.parameter?{parameter:key.parameter}:{})},at);
  };
  return <span className="studio-parameter-keyframe-navigation" data-keyframe-interaction="">
    <Button className="studio-parameter-keyframe-arrow" data-telemetry-id="parameters.keyframe.previous" variant="ghost" size="icon-xs" aria-label={text('上一个{0}关键帧', [label])} title={text('上一个关键帧')} disabled={disabled || previous === undefined} onClick={() => jump(previous!)}><ChevronLeft size={13} /></Button>
    {children}
    <Button className="studio-parameter-keyframe-arrow" data-telemetry-id="parameters.keyframe.next" variant="ghost" size="icon-xs" aria-label={text('下一个{0}关键帧', [label])} title={text('下一个关键帧')} disabled={disabled || next === undefined} onClick={() => jump(next!)}><ChevronRight size={13} /></Button>
  </span>;
}
