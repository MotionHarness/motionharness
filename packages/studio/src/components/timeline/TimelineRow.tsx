import {TimelinePlayhead,TimelineTrack} from '@motionharness/ui/timeline';
import { Plus } from 'lucide-react';
import { createContext, memo, useContext, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { Button } from '@motionharness/ui/button';
import type { CompositionDocument, InstanceTimeRange } from '@motionharness/core/composition';
import type { KeyframeReference } from '@motionharness/core/composition-keyframes';
import { useStudioI18n } from '../../lib/i18n.js';
import type { TimelineRow } from '../../studio/timeline-rows.js';
import { timelineTimeToPixel } from '../../studio/timeline.js';
import { visibleTimelineKeys } from '../../studio/timeline-window.js';
import { TimelineRangeBar, type TimelineGeometry, type useTimelineRanges } from './TimelineRanges.js';
import type { TimingLock } from '../../studio/timing-lock.js';
import {TimelineGrid} from './TimelineAxis.js';
import type { TimelineRangeMove } from '../../studio/timeline-range-preview.js';
import {pendingLayerDeletions} from '../../studio/pending-deletion.js';
import {PendingDeletionHint} from '../layers/PendingDeletionHint.js';
import {belongsToInstanceGroup,canReorderSibling} from '../../studio/useLayerReorder.js';

type Marker = TimelineRow['markers'][number];
export interface TimelineRowActions {
  effectOver(event: DragEvent<HTMLDivElement>): void;
  effectDrop(event: DragEvent<HTMLDivElement>, instanceId: string): void;
  reorderKey(event: KeyboardEvent<HTMLButtonElement>, instanceId: string): void;
  reorderStart(event: PointerEvent<HTMLButtonElement>, instanceId: string): void;
  reorderMove(event: PointerEvent<HTMLButtonElement>): void;
  reorderEnd(event: PointerEvent<HTMLButtonElement>): void;
  reorderCancel(): void;
  toggleExpanded(instanceId: string): void;
  selectInstance?(instanceId: string, track?: KeyframeReference): void;
  addToTimeline?(instanceId: string): void;
  toggleVisible(instanceId: string): void;
  toggleSolo?(id:string):void;toggleMuted?(id:string):void;
  laneStart(event: PointerEvent<HTMLDivElement>, instanceId: string): void;
  toggleCurve?(): void;
  clearSelection?():void;
  markerMenu(event: MouseEvent<HTMLButtonElement>, marker: Marker): void;
  markerKey(event: KeyboardEvent<HTMLButtonElement>, marker: Marker, position: number): void;
  markerStart(event: PointerEvent<HTMLButtonElement>, instanceId: string, marker: Marker, position: number): void;
  ranges: ReturnType<typeof useTimelineRanges>['handlers'];
  /** Reports a pointed or pressed video bar whose sound is bound to it. */
  linkMedia?(id: string | undefined, pressed?: boolean): void;
}
interface Props {
  pendingDeletion?:boolean;
  temporary?: boolean; canAddToTimeline?: boolean;
  waveform?:ReactNode;retime?:ReactNode;markers?:ReactNode;solo?:boolean;
  row: TimelineRow; ports: RefObject<TimelineRowActions>; geometry: TimelineGeometry; grid: number;
  selectedKeys: ReadonlySet<string>; ghost?: { ids: readonly string[]; delta: number };
  root: boolean; camera: boolean; visible: boolean; selected: boolean; expanded: boolean; labelsOnly: boolean;
  curveCheckbox?(row: TimelineRow): ReactNode;
  curveLegend?(row: TimelineRow): ReactNode;
  locked: boolean; orderDisabled: boolean; canMove: boolean; visibilityDisabled: boolean;
  layerDragging: boolean; dropAllowed: boolean; dropScope: boolean; layerSettled: boolean;
  range?: InstanceTimeRange; rangeDisabled: boolean; rangeSelectionDisabled: boolean; rangeDragging: boolean; rangeLinked?: boolean; rangeLinkSource?: boolean; showRange?: boolean; rangeLock?: TimingLock; keysDisabled: boolean;
  timeShift?: number;
}
export const PlayheadPosition = createContext(0);
/** One playhead spans the layer rows, the audio section and their headings, as
 * in Standard, instead of a segment per row that section headings interrupt. */
export function TimelinePlayheadLayer() {
  const left = useContext(PlayheadPosition);
  return <div className="studio-timeline-playhead-layer" aria-hidden="true"><TimelinePlayhead className="studio-playhead-line" variant="overlay" x={left}/></div>;
}

interface RowsProps extends Pick<Props, 'ports' | 'geometry' | 'grid' | 'selectedKeys' | 'ghost' | 'labelsOnly' | 'curveCheckbox' | 'curveLegend' | 'locked'> {
  renderRetime?(id:string,view:TimelineGeometry):ReactNode;renderAudio?(id:string,view:TimelineGeometry):ReactNode;soloIds?:ReadonlySet<string>;
  renderInstanceMarkers?(id:string,view:TimelineGeometry):ReactNode;
  temporaryInstances?: ReadonlySet<string>; canAddToTimeline?: boolean;
  rows: readonly TimelineRow[]; document: CompositionDocument;
  indexes?: readonly number[]; offsets?: readonly number[];
  selectedInstances: readonly string[]; expanded: ReadonlySet<string>;
  owners: ReadonlyMap<string, string>; movableInstances: ReadonlySet<string>;
  layerDrag?: {source: string; target?: string; blocked?: boolean};
  settledInstance?: string;
  orderDisabled: boolean; visibilityDisabled: boolean;
  ranges: ReadonlyMap<string, InstanceTimeRange>; rangeDisabled: boolean;
  rangeSelectionDisabled: boolean; draggingRange?: string; keysDisabled: boolean;
  rangeMove?: TimelineRangeMove;
  /** The video a pointed or dragged bound sound edits. */
  linkedRange?: string;
  /** Videos with sound bound to them: pointing at their bars shows those sounds. */
  linkSources?: { has(id: string): boolean };
  /** False where the clip itself is drawn elsewhere, such as an audio clip's detail rows. */
  showClips?: boolean;
  /** Why a range is not editable; asked only for ranges that are not. */
  timingLock?(id: string): TimingLock;
}

/** Keep clock ticks out of both row mapping and row rendering. Display inputs
 * are explicit props; the playhead Context still reaches the moving leaves. */
export const TimelineRowsView = memo(function TimelineRowsView({rows, indexes, offsets, document,temporaryInstances,canAddToTimeline,renderAudio,renderRetime,renderInstanceMarkers,soloIds, selectedInstances, expanded, owners,
  movableInstances, layerDrag, settledInstance, orderDisabled, visibilityDisabled, ranges, rangeDisabled,
  rangeSelectionDisabled, draggingRange, keysDisabled, rangeMove, linkedRange, linkSources, showClips = true, timingLock, ...display}: RowsProps) {
  const deletions=pendingLayerDeletions(document,owners);
  const inDropScope = (id: string) => {
    if (!layerDrag) return false;
    for (let current: string | undefined = id; current; current = owners.get(current)) {
      if (canReorderSibling(document, owners, layerDrag.source, current)) return true;
    }
    return false;
  };
  let previousEnd = 0;
  const visibleRows = (indexes ?? rows.map((_,index)=>index)).flatMap(index => {
    const row = rows[index];
    const gap = (offsets?.[index] ?? 0) - previousEnd;
    previousEnd = offsets?.[index+1] ?? 0;
    const id = row.instanceId, canMove = movableInstances.has(id);
    const deletion=deletions.get(id),inheritedDeletion=deletion?.target?.kind==='instance'&&deletion.target.instanceId!==id;
    const layerDragging = belongsToInstanceGroup(id, layerDrag?.source, owners);
    const dropAllowed = Boolean(layerDrag && !row.property && canReorderSibling(document, owners, layerDrag.source, id));
    const dropScope = Boolean(layerDrag && !layerDragging && !dropAllowed && inDropScope(id));
    const content = <TimelineRowView key={row.id} {...display} row={row} retime={!display.labelsOnly&&!row.property?renderRetime?.(id,display.geometry):undefined} solo={soloIds?.has(id)} waveform={showClips&&row.audio&&!row.property?renderAudio?.(id,display.geometry):undefined}
      markers={!display.labelsOnly&&!row.property?renderInstanceMarkers?.(id,display.geometry):undefined}
      temporary={temporaryInstances?.has(id)} canAddToTimeline={canAddToTimeline}
      root={id === document.rootInstanceId} camera={id === document.cameraInstanceId}
      visible={!deletions.has(id)&&document.instances[id].visible !== false} selected={selectedInstances.includes(id)} pendingDeletion={deletions.has(id)}
      expanded={expanded.has(id)} canMove={canMove} orderDisabled={orderDisabled || !canMove}
      visibilityDisabled={visibilityDisabled||inheritedDeletion} layerDragging={layerDragging} dropAllowed={dropAllowed}
      dropScope={dropScope} layerSettled={!row.property && settledInstance === id}
      range={ranges.get(id)} rangeLock={ranges.get(id)?.editable === false ? timingLock?.(id) : undefined} showRange={showClips} rangeDisabled={rangeDisabled} rangeSelectionDisabled={rangeSelectionDisabled}
      rangeDragging={draggingRange === id} rangeLinked={!row.property && linkedRange === id} rangeLinkSource={!row.property && Boolean(linkSources?.has(id))} keysDisabled={keysDisabled} timeShift={rangeMove?.instances.has(id) ? rangeMove.delta : 0}/>;
    return gap > 0 ? [<div key={`space:${row.id}`} aria-hidden="true" style={{height:gap,flexShrink:0}}/>,content] : [content];
  });
  const trailing = (offsets?.at(-1) ?? 0) - previousEnd;
  return <>{visibleRows}{trailing>0&&<div aria-hidden="true" style={{height:trailing,flexShrink:0}}/>}</>;
});

/** An instance's keyframes on its own lane: layer rows, and audio clips, which
 * pass `within` so a lane shared by several sounds shows each sound's keys on its own clip. */
export const TimelineKeyMarkers = memo(function TimelineKeyMarkers({ row, ports, geometry, ghost, selectedKeys, disabled, range, timeShift = 0, within }: {
  row: TimelineRow; ports: RefObject<TimelineRowActions>; geometry: TimelineGeometry; ghost?: { ids: readonly string[]; delta: number };
  selectedKeys: ReadonlySet<string>; disabled: boolean; range?: InstanceTimeRange; timeShift?: number; within?: readonly { start: number; end: number }[];
}) {
  const { text } = useStudioI18n(), { instanceId } = row;
  const keyGeometry = timeShift ? {...geometry,scroll:geometry.scroll-timeShift*geometry.pixelsPerSecond} : geometry;
  return <>{visibleTimelineKeys(row.markers,keyGeometry,ghost).map((marker) => {
          const reference = marker.members[0], frame = { id: reference.keyframeId };
          const holdBoundary = row.holds?.some(hold => Math.abs(marker.time - hold.start) < 1e-9 || Math.abs(marker.time - hold.end) < 1e-9);
          const holdKey = marker.members.every(key => key.easing === 'step-end' && !key.curveSlice);
          const position =
            marker.time + timeShift +
            (ghost?.ids.includes(frame.id) ? ghost.delta : 0);
          const pixel = timelineTimeToPixel(geometry, position);
          if (pixel < 0 || pixel > geometry.width || within && !within.some(span => position >= span.start - 1e-9 && position <= span.end + 1e-9)) return null;
          return (
            <button data-telemetry-id="studio.composition-timeline.button.004"
              key={reference.occurrenceId}
              className="studio-timeline-key"
              data-hold-boundary={holdBoundary || undefined}
              data-keyframe-hold={holdKey || undefined}
              onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); ports.current.toggleCurve?.(); }}
              onContextMenu={event => ports.current.markerMenu(event, marker)}
              data-time-clipped={range && (position < range.visibleStart || position >= range.visibleEnd) || undefined}
              data-keyframe-id={frame.id}
              data-keyframe-members={JSON.stringify(marker.members.map(key => key.keyframeId))}
              data-keyframe-occurrences={JSON.stringify(marker.members.map(({instanceId,parameter,channel,effectId,name,keyframeId,occurrenceTime})=>({instanceId,parameter,channel,effectId,name,keyframeId,occurrenceTime})))}
              disabled={disabled}
              aria-pressed={marker.members.every(key => selectedKeys.has(key.keyframeId)) ? true : marker.members.some(key => selectedKeys.has(key.keyframeId)) ? "mixed" : false}
              aria-label={`Timeline keyframe ${frame.id}`}
              title={`${position.toFixed(3)} s${holdKey ? ` · ${text('冻结帧')}` : ''}${holdBoundary ? ` · ${text('定格区间端点')}` : ''}`}
              style={{ left: pixel }}
              onKeyDown={event => ports.current.markerKey(event, marker, position)}
              onPointerDown={event => ports.current.markerStart(event, instanceId, marker, position)}
            ><i />{marker.members.length > 1 && <b>{marker.members.length}</b>}</button>
          );
  })}</>;
});

/** Display props are independent of playback time. The single command port is
 * refreshed at commit, so cached rows never retain an old command or seek time. */
export const TimelineRowView = memo(function TimelineRowView({ waveform,retime,markers,solo,temporary,canAddToTimeline,row, ports, geometry, grid, selectedKeys, ghost,
  pendingDeletion=false,
  root, camera, visible, selected, expanded, labelsOnly, curveCheckbox, curveLegend, locked, orderDisabled, canMove, visibilityDisabled,
  layerDragging, dropAllowed, dropScope, layerSettled, range, showRange = true, rangeLock, rangeDisabled, rangeSelectionDisabled, rangeDragging, rangeLinked, rangeLinkSource, keysDisabled, timeShift = 0 }: Props) {
  const { text } = useStudioI18n(), { instanceId, label, property } = row, { width } = geometry;
  const legend = curveLegend?.(row);
  const keyGeometry = timeShift ? {...geometry,scroll:geometry.scroll-timeShift*geometry.pixelsPerSecond} : geometry;
  const selectHeading = () => property ? ports.current.selectInstance?.(instanceId, row.markers[0]?.members[0]) : ports.current.selectInstance?.(instanceId);
  const holdEndpoint = (time: number) => time + (ghost && row.markers.some(marker =>
    Math.abs(marker.time - time) < 1e-9 && ghost.ids.includes(marker.members[0].keyframeId)) ? ghost.delta : 0);
  const rangeHandlers: TimelineRowActions['ranges'] = (id, mode,occurrence) => ({
    onPointerDown: event => ports.current.ranges(id, mode,occurrence).onPointerDown(event),
    onClick: event => ports.current.ranges(id, mode,occurrence).onClick(event),
    onKeyDown: event => ports.current.ranges(id, mode,occurrence).onKeyDown(event),
  });
  return (

    <PendingDeletionHint pending={pendingDeletion}><div key={row.id} className="studio-timeline-row" data-pending-deletion={pendingDeletion||undefined} data-temporary-layer={!property && temporary || undefined} data-retime-open={Boolean(retime)||undefined} data-audio-row={!property&&row.audio||undefined} data-property-row={property || undefined} data-tracks-expanded={!property && expanded || undefined} data-has-time-range={!labelsOnly || undefined}
      style={{ "--timeline-depth": row.displayDepth } as CSSProperties} data-node-depth={row.depth}
      data-group-row={!property && row.group || undefined}
      data-timeline-row-id={row.id} data-timeline-instance={instanceId} data-layer-dragging={layerDragging || undefined}
      data-layer-drop-allowed={dropAllowed || undefined} data-layer-drop-scope={dropScope || undefined}
      data-layer-settled={layerSettled || undefined} data-effect-drop-instance={instanceId}
      onDragOver={event => ports.current.effectOver(event)}
      onDrop={event => ports.current.effectDrop(event, instanceId)}
      data-selected={selected || undefined}>
      <div className="studio-timeline-track-heading" data-telemetry-id="timeline.heading.clear-background" onClick={event=>{if(event.target instanceof Element&&!event.target.closest('button,input,select,[role="checkbox"]'))ports.current.clearSelection?.();}}>
        {curveCheckbox?.(row)}
        {!property && temporary && canAddToTimeline ? <button className="studio-layer-add-timeline" data-telemetry-id="timeline.layer.add"
          aria-label={text('将{0}加入时间线', [label])} title={text('临时显示；点击加入时间线，清除查找后仍保留。')} onClick={event => {
            event.stopPropagation();
            event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[data-telemetry-id="timeline.layer.select"]')?.focus({preventScroll:true});
            ports.current.addToTimeline?.(instanceId);
          }}><Plus size={14}/></button> : !property && <button data-telemetry-id="timeline.layer.reorder" className="studio-layer-drag-handle" aria-label={text("调整{0}前后顺序", [label])}
          title={text(root ? "工程根容器固定" : camera ? "摄影机不参与图层排序" : !canMove ? "当前组内没有其他可排序图层" : row.group ? "拖动调整整组前后顺序，子图层一起移动" : "拖动调整同组前后顺序；上方显示在前景")}
          disabled={locked || orderDisabled}
          onKeyDown={event => ports.current.reorderKey(event, instanceId)}
          onPointerDown={event => ports.current.reorderStart(event, instanceId)}
          onPointerMove={event => ports.current.reorderMove(event)}
          onPointerUp={event => ports.current.reorderEnd(event)}
          onPointerCancel={() => ports.current.reorderCancel()} onLostPointerCapture={() => ports.current.reorderCancel()}><svg viewBox="0 0 12 18" aria-hidden="true">{[4, 9, 14].flatMap(y => [3, 8].map(x => <circle key={`${x}:${y}`} cx={x} cy={y} r="1.15" />))}</svg></button>}
        <div className="studio-timeline-title-group">
          {!property && (row.trackCount > 0 ? <button data-telemetry-id="studio.composition-timeline.button.002" className="studio-timeline-expand"
            aria-label={text(expanded ? "收起{0}属性轨道" : "展开{0}属性轨道", [label])}
            aria-expanded={expanded} onClick={() => ports.current.toggleExpanded(instanceId)}><svg viewBox="0 0 12 12" aria-hidden="true"><path transform="translate(1.035 11.66) scale(1 -1)" d="M2.189 3.2V8.12Q2.189 8.242 2.275 8.323Q2.361 8.404 2.478 8.429Q2.594 8.454 2.695 8.404L7.586 5.984Q7.707 5.923 7.743 5.792Q7.778 5.66 7.743 5.528Q7.707 5.397 7.596 5.336L2.705 2.916Q2.604 2.865 2.483 2.886Q2.361 2.906 2.275 2.992Q2.189 3.078 2.189 3.2Z" /></svg></button> : <span className="studio-timeline-expand-spacer" />)}
          <Button data-telemetry-id="timeline.layer.select" variant="ghost" className="studio-timeline-heading" aria-label={text("选择{0}", [label])}
            title={label} data-has-curve-legend={Boolean(legend) || undefined} onClick={selectHeading}>
            {(!property || legend) && <small className="studio-timeline-type">{!property && <><span>{row.audio ? "AUDIO" : root ? "PROJECT" : camera ? "CAM" : row.group ? "GROUP" : "COMP"}</span>{row.hiddenGroups.length > 0 && <span className="studio-timeline-group-path" title={text("所属组：{0}", [row.hiddenGroups.join(' / ')])}>· {row.hiddenGroups.join(' / ')}</span>}</>}{legend}</small>}
            <b>{label}</b><small>{text(property ? "{0} 帧" : "{0} 帧 · {1} 属性", [row.keyCount, row.trackCount])}</small>
          </Button>
        </div>
        {!property && !camera && !row.audio && <button data-telemetry-id="studio.composition-timeline.button.003" className="studio-timeline-visibility"
          aria-label={text(!visible ? "显示{0}" : "隐藏{0}", [label])} aria-pressed={visible}
          title={text(pendingDeletion?'取消删除并显示图层':!visible ? "在画面和导出中显示" : "在画面和导出中隐藏")}
          disabled={locked || visibilityDisabled}
          onClick={() => ports.current.toggleVisible(instanceId)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z" /><circle cx="12" cy="12" r="2.8" />{!visible && <path d="M4 4 20 20" />}</svg>
        </button>}
        {!property&&row.audio&&<span className="studio-timeline-audio-controls"><Button data-telemetry-id="timeline.audio.mute" size="icon-sm" variant="ghost" aria-label={text('作品静音：{0}',[label])} aria-pressed={row.muted||pendingDeletion} disabled={locked||row.muteReadOnly||pendingDeletion} onClick={()=>ports.current.toggleMuted?.(instanceId)}>M</Button><Button data-telemetry-id="timeline.audio.solo" size="icon-sm" variant="ghost" aria-label={text('临时独奏：{0}',[label])} aria-pressed={solo} disabled={locked} onClick={()=>ports.current.toggleSolo?.(instanceId)}>S</Button></span>}
      </div>
      <TimelineTrack
        className="studio-timeline-lane"
        data-instance={instanceId}
        data-testid={property ? `timeline-property-${row.id}` : `timeline-${instanceId}`}
        onPointerDown={event => ports.current.laneStart(event, instanceId)}
      >
        <TimelineGrid spacing={grid} scroll={geometry.scroll}/>
        {!labelsOnly&&waveform}
        {!labelsOnly&&markers}
        {!labelsOnly && !property && showRange && range && <TimelineRangeBar id={instanceId} label={label} range={range} group={row.group && !root} depth={row.depth} selected={selected} disabled={locked || rangeDisabled || !range.editable} selectionDisabled={locked || rangeSelectionDisabled} dragging={rangeDragging} linked={rangeLinked} linkHandlers={rangeLinkSource && range?.editable && !(locked || rangeDisabled) ? {onPointerEnter: () => ports.current.linkMedia?.(instanceId), onPointerLeave: () => ports.current.linkMedia?.(undefined), onPointerDownCapture: event => { if (event.button === 0) ports.current.linkMedia?.(instanceId, true); }} : undefined} lockReason={rangeLock && text(rangeLock.message, rangeLock.values)} view={geometry} handlers={rangeHandlers} />}
        {!labelsOnly && row.holds?.map((hold, index) => {
          const start = holdEndpoint(hold.start), end = holdEndpoint(hold.end);
          const left = Math.max(0, timelineTimeToPixel(geometry, start));
          const right = Math.min(width, timelineTimeToPixel(geometry, end));
          if (right <= left) return null;
          return <span key={index} className="studio-timeline-hold" data-hold-start={start} data-hold-end={end}
            role="img" aria-label={`${text('定格')} · ${start.toFixed(3)}–${end.toFixed(3)} s`}
            title={`${text('定格')} · ${start.toFixed(3)}–${end.toFixed(3)} s`} style={{ left, width: right - left }} />;
        })}
        {!(!property && expanded) && <TimelineKeyMarkers row={row} ports={ports} geometry={geometry} ghost={ghost} selectedKeys={selectedKeys} disabled={locked || keysDisabled} range={range} timeShift={timeShift}/>}
      </TimelineTrack>
      {retime&&<div className="studio-timeline-retime">{retime}</div>}
    </div></PendingDeletionHint>
  );
});
