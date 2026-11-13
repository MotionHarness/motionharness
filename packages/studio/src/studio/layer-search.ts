import { useMemo, useState } from 'react';
import type { CompositionSchema } from '@motionharness/sdk';
import type { CompositionDocument } from '@motionharness/core/composition';
import { animationDocument } from './animation-document.js';
import { instanceTree, type InstanceNode } from './instance-tree.js';
import { layerGalleryModel } from './layer-gallery.js';
import { studioKeyframeIndex, keyframeTrackIdentity } from './keyframe-index.js';
import { studioTimeRanges } from './time-range-cache.js';
import { containsProjectTime } from './project-time-interval.js';

export interface LayerSearchFilter {
  query: string;
  groupId: string;
  kind: 'all' | 'audio' | 'video' | 'camera' | 'group';
  keys: 'all' | 'with' | 'without';
  state: 'all' | 'selected' | 'hidden';
  currentTime: boolean;
}
export const emptyLayerSearch: LayerSearchFilter = { query: '', groupId: '', kind: 'all', keys: 'all', state: 'all', currentTime: false };
export function layerFilterCount(filter: LayerSearchFilter) {
  return Number(Boolean(filter.groupId)) + Number(filter.kind !== 'all') + Number(filter.keys !== 'all') + Number(filter.state !== 'all') + Number(filter.currentTime);
}
const normalize = (value: string) => value.normalize('NFKC').toLowerCase();

/** Matches never change membership or visibility. Ancestors are retained as context. */
export function searchLayers(document: CompositionDocument, schema: CompositionSchema, tree: InstanceNode,
  filter: LayerSearchFilter, selected: readonly string[], time: number, searchProperties = false) {
  const tokens = normalize(filter.query).trim().split(/\s+/).filter(Boolean);
  const active = tokens.length > 0 || layerFilterCount(filter) > 0;
  const matches = new Set<string>(), included = new Set<string>();
  const propertyMatches = new Map<string, Set<string>>();
  const keys = filter.keys !== 'all' || searchProperties && tokens.length ? studioKeyframeIndex(document, schema).sourceKeys : [];
  const keyed = new Set(keys.map(key => key.instanceId));
  const tracks = new Map<string, { id: string; text: string }[]>();
  if (searchProperties && tokens.length) for (const key of keys) {
    const field = key.parameter ? schema.components[document.instances[key.instanceId].componentId].parameters[key.parameter] : undefined;
    const id = keyframeTrackIdentity(key), entries = tracks.get(key.instanceId) ?? [];
    if (!entries.some(entry => entry.id === id)) entries.push({ id, text: normalize([
      key.parameter, field?.label, ...Object.values(field?.labelTranslations ?? {}), key.name,
      key.channel === 'time-remap' ? '时间重映射 time remap' : '',
    ].join(' ')) });
    tracks.set(key.instanceId, entries);
  }
  const ranges = filter.currentTime ? studioTimeRanges(document, schema) : undefined;
  const selectedSet = new Set(selected);
  function visit(node: InstanceNode, ancestors: InstanceNode[], inGroup: boolean) {
    const instance = document.instances[node.id], component = schema.components[instance.componentId];
    const scope = inGroup || node.id === filter.groupId;
    const ownText = normalize(`${node.label} ${node.id} ${instance.componentId}`);
    const ownMatch = tokens.every(token => ownText.includes(token));
    const properties = ownMatch ? [] : (tracks.get(node.id) ?? []).filter(track => tokens.every(token => `${ownText} ${track.text}`.includes(token)));
    const range = ranges?.get(node.id);
    const inTime = !filter.currentTime || Boolean(range && (range.intervals
      ? range.intervals.some(interval => containsProjectTime(interval, time))
      : time >= range.visibleStart && time < range.visibleEnd));
    const kindMatch = filter.kind === 'all' || filter.kind === 'audio' && Boolean(component.audio)
      || filter.kind === 'video' && Boolean(component.video) || filter.kind === 'camera' && node.id === document.cameraInstanceId
      || filter.kind === 'group' && node.id !== tree.id && node.children.length > 0;
    if (scope && (ownMatch || properties.length > 0) && kindMatch && inTime
      && (filter.keys === 'all' || keyed.has(node.id) === (filter.keys === 'with'))
      && (filter.state === 'all' || filter.state === 'selected' && selectedSet.has(node.id) || filter.state === 'hidden' && instance.visible === false)) {
      matches.add(node.id);
      included.add(node.id);
      for (const ancestor of ancestors) included.add(ancestor.id);
      if (properties.length) propertyMatches.set(node.id, new Set(properties.map(track => track.id)));
    }
    for (const child of node.children) visit(child, [...ancestors, node], scope);
  }
  visit(tree, [], !filter.groupId);
  return { active, matches, included, propertyMatches, count: matches.size - Number(matches.has(tree.id)) };
}

export function useLayerSearch(document: CompositionDocument, schema: CompositionSchema, selected: readonly string[], time: number, searchProperties = false) {
  const [filter, setFilter] = useState<LayerSearchFilter>(emptyLayerSearch);
  const snapshot = animationDocument(document, schema);
  const tree = instanceTree(snapshot, schema);
  const groups = useMemo(() => layerGalleryModel(tree).groups, [tree]);
  // Deleted groups must not leave an invisible, stale scope active.
  const groupId = groups.some(group => group.node.id === filter.groupId) ? filter.groupId : '';
  const effective = useMemo(() => ({ ...filter, groupId }), [filter, groupId]);
  const selectedSignature = effective.state === 'selected' ? JSON.stringify(selected) : '[]';
  const at = effective.currentTime ? time : 0;
  const result = useMemo(() => searchLayers(snapshot, schema, tree, effective, JSON.parse(selectedSignature), at, searchProperties),
    [snapshot, schema, tree, effective, selectedSignature, at, searchProperties]);
  return { filter: effective, setFilter, tree, groups, result, signature: JSON.stringify(effective) };
}
export type LayerSearch = ReturnType<typeof useLayerSearch>;
