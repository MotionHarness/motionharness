import { ChevronLeft, ChevronRight, Diamond } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { useStudioI18n } from '../../lib/i18n.js';
import type { DisplayKeyframe } from '../../studio/keyframe-index.js';

export function KeyframeNavigation({ keys, time, locked, jump, add }: {
  keys: readonly DisplayKeyframe[]; time: number; locked: boolean;
  jump(time: number, keys: readonly DisplayKeyframe[]): void; add?: () => void;
}) {
  const { text } = useStudioI18n();
  const enabled = keys.length > 0;
  const previous = keys.findLast(key => key.time < time - 1e-9)?.time;
  const next = keys.find(key => key.time > time + 1e-9)?.time;
  const at = keys.filter(key => Math.abs(key.time - time) < 1e-9);
  const go = (position: number) => { if (!locked && enabled) jump(position, keys.filter(key => Math.abs(key.time - position) < 1e-9)); };
  return <div className="studio-keyframe-navigation" data-keyframe-interaction="" aria-label={text('关键帧跳转')}>
    <Button className="studio-keyframe-navigation-arrow" data-telemetry-id="timeline.keyframe.previous" variant="ghost" size="icon" aria-label={text('上一个关键帧')} title={text(enabled ? '上一个关键帧' : '先选中图层或关键帧')} disabled={locked || !enabled || previous === undefined} onClick={() => go(previous!)}><ChevronLeft /></Button>
    <Button data-telemetry-id="timeline.keyframe.current" variant="ghost" size="icon" aria-label={text(!enabled ? '关键帧跳转' : at.length ? '选中当前关键帧' : '在当前位置添加关键帧')} title={text(!enabled ? '先选中图层或关键帧' : at.length ? '选中当前关键帧' : '在当前位置添加关键帧')} aria-pressed={enabled && at.length > 0} disabled={locked || !enabled || !at.length && !add} onClick={() => { if (!locked && enabled) at.length ? go(time) : add?.(); }}><Diamond fill={enabled && at.length ? 'currentColor' : 'none'} /></Button>
    <Button className="studio-keyframe-navigation-arrow" data-telemetry-id="timeline.keyframe.next" variant="ghost" size="icon" aria-label={text('下一个关键帧')} title={text(enabled ? '下一个关键帧' : '先选中图层或关键帧')} disabled={locked || !enabled || next === undefined} onClick={() => go(next!)}><ChevronRight /></Button>
  </div>;
}
