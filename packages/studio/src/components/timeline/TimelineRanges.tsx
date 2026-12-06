import {TimelineRange} from '@motionharness/ui/timeline';
import { useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type PointerEvent } from 'react';
import type { CompositionSchema, InstanceTiming } from '@motionharness/sdk';
import { changeCompositionTimeRange, type CompositionDocument, type InstanceTimeRange } from '@motionharness/core/composition';
import { timelineClientToPixel, timelinePixelDeltaToSeconds, timelineTimeToPixel, type TimelineState } from '../../studio/timeline.js';
import { useStudioI18n } from '../../lib/i18n.js';
import { studioTimeRanges } from '../../studio/time-range-cache.js';
import { prepareTimelineRangeMove, type TimelineRangeMove } from '../../studio/timeline-range-preview.js';
import {useTimelinePointerDrag, useTimelineDragCommit, type TimelineCommitResult} from '../../studio/timeline-drag.js';

export type TimelineGeometry=Pick<TimelineState,'width'|'scroll'|'pixelsPerSecond'>;
type Mode = 'move' | 'start' | 'end';
type Options = { document: CompositionDocument; schema: CompositionSchema; view: TimelineState; context?: string; locked: boolean;snapFrames?:boolean;
  select?(id: string): void; preview?(document?: CompositionDocument, move?: TimelineRangeMove): void;
  commit?(id: string, timing: InstanceTiming, revision: number): Promise<TimelineCommitResult> };
export function useTimelineRanges(options: Options) {
  const [draft, setDraft] = useState<{document: CompositionDocument; context?: string; move?: TimelineRangeMove}>(), [error, setError] = useState('');
  // The layer pressed whose time is fixed. Pressing it again restarts the notice.
  const [notice, setNotice] = useState<{id: string; serial: number}>();
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(undefined), 5000); return () => clearTimeout(timer); }, [notice]);
  const explain = (id?: string) => setNotice(previous => id === undefined ? undefined : {id, serial: (previous?.serial ?? 0) + 1});
  const gesture = useRef<{id: string; mode: Mode; x: number; clientX: number; moved: boolean; width: number; view: TimelineState; origin: number;
    base: CompositionDocument; schema: CompositionSchema; range: InstanceTimeRange; occurrence?: InstanceTimeRange; context?: string;
    timing?: InstanceTiming; move?: ReturnType<typeof prepareTimelineRangeMove>} | null>(null);
  const frame = useRef<number | undefined>(undefined);
  const latest = useRef(options); useLayoutEffect(() => {latest.current = options;});
  const published = useRef(false);
  const preview = (next?:CompositionDocument, move?:TimelineRangeMove) => {
    const hadPreview=published.current;published.current=next!==undefined;
    if(next!==undefined)latest.current.preview?.(next, move);
    else if(hadPreview)latest.current.preview?.(undefined);
  };
  const cancelFrame = () => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
  };
  const clear = () => {
    gesture.current=null; cancelFrame(); setDraft(undefined); preview();
  };
  const commit = useTimelineDragCommit({revision:options.document.revision,context:options.context,disabled:options.locked,
    clear,error:cause=>setError(cause instanceof Error?cause.message:String(cause))});
  const currentDraft=draft?.document.revision===options.document.revision&&draft.context===options.context&&!options.locked?draft:undefined;
  const shown = currentDraft?.document ?? options.document;
  const ranges = currentDraft?.move?.ranges ?? studioTimeRanges(shown, options.schema);
  const save = (id: string, timing: InstanceTiming, base: CompositionDocument) => {
    if (!options.commit || JSON.stringify(timing)===JSON.stringify(base.instances[id].timing)) return;
    setError('');
    return commit.run(()=>options.commit!(id,timing,base.revision),base.revision);
  };
  const change = async (id: string, mode: Mode, projectTime: number,occurrence?:InstanceTimeRange) => save(id, changeCompositionTimeRange(options.document, options.schema, id, mode, projectTime,occurrence), options.document);
  const calculate = (active: NonNullable<typeof gesture.current>, clientX: number) => {
    const options = latest.current;
    if (active.context !== options.context || active.base.revision !== options.document.revision || options.locked) return;
    const range = active.occurrence ?? active.range;
    const delta = timelinePixelDeltaToSeconds(active.view,timelineClientToPixel(active.view,clientX-active.x,{left:0,width:active.width}));
    const frame = active.schema.components[active.base.instances[active.id].componentId].audio?1/48000:1/active.base.settings.fps;
    let next = options.snapFrames?Math.round((active.origin+delta)*active.base.settings.fps)/active.base.settings.fps:active.origin+delta;
    if (active.mode === 'start') next = Math.min(next, range.end - frame);
    if (active.mode === 'end') next = Math.max(next, range.start + frame);
    // A round trip must preserve inherited duration and optional timing fields.
    if (next === active.origin) return active.base.instances[active.id].timing;
    try{return changeCompositionTimeRange(active.base, active.schema, active.id, active.mode, next, active.occurrence, active.range);}catch(cause){setError(String(cause));return undefined;}
  };
  const show = (active: NonNullable<typeof gesture.current>, timing: InstanceTiming) => {
    if (JSON.stringify(timing) === JSON.stringify(active.timing)) return;
    active.timing = timing;
    const base = active.base;
    const next = {...base, instances: {...base.instances, [active.id]: {...base.instances[active.id], timing}}};
    const move = active.move?.(timing.start - base.instances[active.id].timing.start);
    setDraft({document:next,context:active.context,move}); preview(next,move);
  };
  const pointer = useTimelinePointerDrag({revision:options.document.revision,context:options.context,disabled:options.locked,
    cancel:clear,
    move(event) {
      const active = gesture.current;
      if (!active) return;
      active.clientX = event.clientX;
      active.moved ||= Math.abs(event.clientX - active.x) >= 3;
      if (!active.moved || frame.current !== undefined) return;
      // Keep the latest pointer position per display frame. Release calculates
      // its own final position even when this frame has not run yet.
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined;
        if (gesture.current !== active) return;
        const timing = calculate(active, active.clientX);
        if (timing) show(active, timing);
      });
    },
    end(event) {
      const active = gesture.current;
      if (!active) return;
      cancelFrame();
      const timing = active.moved || Math.abs(event.clientX - active.x) >= 3 ? calculate(active, event.clientX) : undefined;
      const changed = timing && JSON.stringify(timing) !== JSON.stringify(active.base.instances[active.id].timing);
      if (changed) show(active, timing);
      gesture.current=null;
      if (changed) void save(active.id, timing, active.base); else clear();
    },
  });
  /** `selectId` is the layer the user pressed; it differs from `id` when a
   * sound bound to a video edits that video's time range. */
  const handlers = (id: string, mode: Mode,occurrence?:InstanceTimeRange,selectId=id) => ({
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      if (event.button !== 0 || options.locked || gesture.current || commit.isPending()) return;
      event.preventDefault(); event.stopPropagation(); setError(''); options.select?.(selectId);
      event.currentTarget.focus({preventScroll:true});
      if (!options.commit) return;
      if (!ranges.get(id)?.editable) { explain(selectId); return; }
      explain();
      const lane = event.currentTarget.closest('.studio-timeline-lane') as HTMLElement;
      const range = occurrence??ranges.get(id)!;
      gesture.current = {id, mode, x: event.clientX, clientX: event.clientX, moved: false, width: lane.getBoundingClientRect().width || options.view.width,
        view: options.view, range: ranges.get(id)!, occurrence, origin: mode === 'end' ? range.end : range.start, base: options.document, schema: options.schema, context: options.context,
        move: mode === 'move' ? prepareTimelineRangeMove(options.document, options.schema, id, ranges) : undefined};
      pointer.start(event);
    },
    onClick(event: React.MouseEvent<HTMLButtonElement>) {
      event.stopPropagation();
      if (event.detail === 0 && !options.locked) options.select?.(selectId);
    },
    onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key) || commit.isPending() || options.locked || !options.commit) return;
      if (!ranges.get(id)?.editable) { explain(selectId); return; }
      event.preventDefault(); event.stopPropagation();
      const range = occurrence??ranges.get(id)!, frame = 1 / options.document.settings.fps;
      let next = (mode === 'end' ? range.end : range.start) + (event.key === 'ArrowRight' ? frame : -frame);
      if (mode === 'start') next = Math.min(next, range.end - frame);
      if (mode === 'end') next = Math.max(next, range.start + frame);
      void change(id, mode, next,occurrence).catch(cause => setError(String(cause)));
    },
  });
  return { shown, ranges, move: currentDraft?.move, pending:commit.pending, active: Boolean(currentDraft), draggingId: currentDraft ? gesture.current?.id : undefined, error, handlers,
    /** The pressed layer whose time cannot be dragged, while its explanation shows. */
    notice: options.locked ? undefined : notice?.id, dismissNotice: () => explain() };
}
export function TimelineRangeBar({id, label, range, group, depth, selected, disabled, selectionDisabled, dragging, linked, linkHandlers, lockReason, view, handlers}: {
  id: string; label: string; range: InstanceTimeRange; group: boolean; depth: number; selected: boolean; disabled: boolean; selectionDisabled?: boolean; dragging?: boolean;
  /** A bound sound is being pointed at or dragged; this video follows it. */
  linked?: boolean;
  /** Pointer handlers that report this bar's bound sounds while pointed at or dragged. */
  linkHandlers?: Pick<HTMLAttributes<HTMLDivElement>, 'onPointerEnter' | 'onPointerLeave' | 'onPointerDownCapture'>;
  /** Why this range cannot be dragged, shown in its tooltip. */
  lockReason?: string; view: TimelineGeometry;
  handlers: ReturnType<typeof useTimelineRanges>['handlers'];
}) {
  const {text} = useStudioI18n();
  if(range.intervals)return <>{range.intervals.map((interval,index)=><TimelineRangeBar key={index} {...{id,label,group,depth,selected,selectionDisabled,dragging,linked,linkHandlers,lockReason,view,handlers}} disabled={disabled} range={{...range,intervals:undefined,start:interval.start,end:interval.end,visibleStart:interval.start,visibleEnd:interval.end}}/>)}</>;
  const start = timelineTimeToPixel(view, range.start), end = timelineTimeToPixel(view, range.end);
  if (end <= 0 || start >= view.width || end <= start) return null;
  const left = Math.max(0,start), right = Math.min(view.width,end), width = right-left;
  const visibleStart = Math.max(left,Math.min(right,timelineTimeToPixel(view,range.visibleStart)));
  const visibleEnd = Math.max(visibleStart,Math.min(right,timelineTimeToPixel(view,range.visibleEnd)));
  const clipped = range.visibleStart > range.start || range.visibleEnd < range.end;
  const detail = `${label} · ${range.start.toFixed(2)}–${range.end.toFixed(2)} s${clipped ? ' · '+text('超出组或工程时间范围的部分已淡化，关键帧仍保留') : ''}${lockReason ? `\n${lockReason}` : ''}`;
  return <TimelineRange className="studio-time-range" data-group={group||undefined} data-selected={selected||undefined}
    data-locked={disabled||undefined} data-dragging={dragging||undefined} data-linked={linked||undefined} title={detail} {...linkHandlers}
    position={{left,width}} visible={{left:visibleStart-left,width:visibleEnd-visibleStart}} depth={depth}
    move={{'data-telemetry-id':'components.timeline.timeline-ranges.button.001','aria-label':text(disabled?'选择图层：{0}':'整体移动{0}',[label]),'aria-pressed':selected,disabled:selectionDisabled,...handlers(id,'move',range)}}
    start={start>=0?{'data-telemetry-id':'components.timeline.timeline-ranges.button.002','aria-label':text('调整{0}开始时间',[label]),disabled,...handlers(id,'start',range)}:undefined}
    end={end<=view.width?{'data-telemetry-id':'components.timeline.timeline-ranges.button.003','aria-label':text('调整{0}结束时间',[label]),disabled,...handlers(id,'end',range)}:undefined}/>;
}
