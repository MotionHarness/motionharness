import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { CompositionDocument } from '@motionharness/core/composition';
import type { CompositionSchema } from '@motionharness/sdk';
import type { KeyframeReference } from '@motionharness/core/composition-keyframes';
import { keyframeTrackIdentity } from './keyframe-index.js';
import { valueCurves, type ValueCurve } from './value-graph.js';
import type { TimelineRow } from './timeline-rows.js';
import type { LayerSearch } from './layer-search.js';
import { useStudioI18n } from '../lib/i18n.js';
import { TimelineCurveLegend } from '../components/timeline/TimelineCurveLegend.js';

export type CurveSelection = [Set<string>, Dispatch<SetStateAction<Set<string>>>];

function belongsTo(curve: ValueCurve, instanceId: string, owners: ReadonlyMap<string, string>) {
  for (let id: string | undefined = curve.instanceId; id; id = owners.get(id)) if (id === instanceId) return true;
  return false;
}

/** Checkboxes and legends share track identity, including effects and retiming. */
export function timelineRowCurves(row: TimelineRow, curves: readonly ValueCurve[], owners: ReadonlyMap<string, string>) {
  const tracks = row.property ? new Set(row.markers.flatMap(marker => marker.members.map(keyframeTrackIdentity))) : undefined;
  return curves.filter(curve => tracks
    ? tracks.has(keyframeTrackIdentity(curve.sourceKeys?.[0] ?? curve.keys[0]))
    : row.group ? belongsTo(curve, row.instanceId, owners) : curve.instanceId === row.instanceId);
}

/** Curve visibility belongs to the timeline, independent of its right-hand view. */
export function useTimelineCurves({ document, schema, active, contextKey, search, hidden, owners, selectedInstances, selectedKeys, locked }: {
  document: CompositionDocument; schema: CompositionSchema; active: boolean; contextKey?: string;
  search: LayerSearch; hidden: readonly string[]; owners: ReadonlyMap<string, string>;
  selectedInstances: readonly string[]; selectedKeys: readonly KeyframeReference[]; locked: boolean;
}) {
  const { text } = useStudioI18n();
  const selection = useState(new Set<string>());
  const [checked, setChecked] = selection;
  const initialized = useRef<{ contextKey?: string }>(undefined);
  const prepared = useMemo(() => active ? valueCurves(document, schema) : [], [active, document, schema]);
  const curves = useMemo(() => prepared.filter(curve => {
    if (!search.result.active) return !hidden.includes(curve.instanceId);
    const tracks = search.result.propertyMatches.get(curve.instanceId);
    const key = curve.sourceKeys?.[0] ?? curve.keys[0];
    return search.result.matches.has(curve.instanceId) && (!tracks || key && tracks.has(keyframeTrackIdentity(key)));
  }), [prepared, search.result, hidden]);
  useEffect(() => {
    if (!active || initialized.current && initialized.current.contextKey === contextKey) return;
    initialized.current = { contextKey };
    const selected = curves.filter(curve => selectedInstances.some(id => belongsTo(curve, id, owners)) ||
      selectedKeys.some(key => keyframeTrackIdentity(key) === keyframeTrackIdentity(curve.sourceKeys?.[0] ?? curve.keys[0])));
    const initial = selected.length ? selected : curves.filter(curve => curve.instanceId === curves[0]?.instanceId);
    setChecked(new Set(initial.map(curve => curve.id)));
  }, [active, contextKey]);
  useEffect(() => {
    if (!active) return;
    const valid = new Set(prepared.map(curve => curve.id));
    setChecked(previous => {
      const next = new Set([...previous].filter(id => valid.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [active, prepared]);
  const checkbox = useCallback((row: TimelineRow) => {
    const tracks = timelineRowCurves(row, curves, owners);
    const count = tracks.filter(curve => checked.has(curve.id)).length;
    return <input className="studio-graph-checkbox" data-telemetry-id="components.timeline.value-graph-editor.input.001" type="checkbox"
      aria-label={text(row.property ? '显示曲线：{0}' : '显示{0}运动曲线', [row.label])} disabled={locked || !tracks.length}
      checked={tracks.length > 0 && count === tracks.length} ref={node => { if (node) node.indeterminate = count > 0 && count < tracks.length; }}
      onChange={event => { const show = event.target.checked; setChecked(previous => {
        const next = new Set(previous); for (const curve of tracks) show ? next.add(curve.id) : next.delete(curve.id); return next;
      }); }}/>
  }, [curves, checked, owners, text, locked]);
  const legend = useCallback((row: TimelineRow) => {
    const visible = timelineRowCurves(row, curves, owners).filter(curve => checked.has(curve.id));
    return visible.length ? <TimelineCurveLegend curves={visible} /> : null;
  }, [curves, checked, owners]);
  return { curves, selection, checkbox, legend };
}
