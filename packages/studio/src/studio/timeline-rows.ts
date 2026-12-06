import { studioKeyframes } from "./keyframe-index.js";
import { measureMetric } from "@motionharness/core/performance";
declare const __MH_PERF__: boolean;
import type { CompositionSchema } from '@motionharness/sdk';
import { projectTimeIntervalsBatch, type CompositionDocument, type ProjectTimeInterval } from '@motionharness/core/composition';

import { instanceTree, type InstanceNode } from './instance-tree.js';

type Key = ReturnType<typeof studioKeyframes>[number];
export interface TimelineRow {
  id: string;
  instanceId: string;
  label: string;
  depth: number;
  displayDepth: number;
  hiddenGroups: readonly string[];
  group: boolean;
  property: boolean;
  audio?:boolean;
  muted?:boolean;
  muteReadOnly?:boolean;
  parameter?: string;
  keyCount: number;
  trackCount: number;
  markers: { time: number; members: Key[] }[];
  holds?: ProjectTimeInterval[];
}

/** The layer tree owns structure; these rows only disclose an object's tracks. */
function timelineRowsImpl(document: CompositionDocument, schema: CompositionSchema,
  expanded: ReadonlySet<string>, hidden: readonly string[] = [], order: readonly string[] = []) {
  const tree = instanceTree(document, schema);
  const rank = new Map(order.map((id, index) => [id, index]));
  const hiddenSet = new Set(hidden);
  const nodes: { node: InstanceNode; depth: number; displayDepth: number; hiddenGroups: readonly string[] }[] = [];
  const visit = (node: InstanceNode, depth: number, displayDepth: number, hiddenGroups: readonly string[]) => {
    const visible = !hiddenSet.has(node.id);
    if (visible) nodes.push({ node, depth, displayDepth, hiddenGroups });
    const childGroups = visible ? [] : node.id === tree.id ? hiddenGroups : [...hiddenGroups, node.label];
    // Sort siblings only. The entire subtree follows its group's position.
    [...node.children].reverse().sort((a,b)=>{
      const textA=document.instances[a.id].componentId==='mh.text',textB=document.instances[b.id].componentId==='mh.text';
      if(textA!==textB)return textA?-1:1;
      if(textA){const saved=order.length?order:document.layerOrder;return saved?saved.indexOf(a.id)-saved.indexOf(b.id):node.children.indexOf(a)-node.children.indexOf(b);}
      return (rank.get(a.id)??order.length)-(rank.get(b.id)??order.length);
    })
      .forEach(child => visit(child, depth + 1, displayDepth + Number(visible), childGroups));
  };
  visit(tree, 0, 0, []);
  // Project content instants through the shared clock rules. Equal endpoint
  // values alone do not prove a hold: an exact curve slice can move in between.
  // Only expanded time-remap rows need these ranges; parameter keys stay points.
  const holdRequests = nodes.filter(({ node }) => expanded.has(node.id)).flatMap(({ node }) =>
    [...new Set(document.instances[node.id].timeRemap?.keyframes.map(key => key.value) ?? [])]
      .map(start => ({ instanceId: node.id, start })));
  const holds = new Map<string, ProjectTimeInterval[]>();
  if (holdRequests.length) projectTimeIntervalsBatch(document, schema, holdRequests).forEach((ranges, index) => {
    const id = holdRequests[index].instanceId;
    const intervals = ranges.filter(range => range.end > range.start);
    if (intervals.length) holds.set(id, [...(holds.get(id) ?? []), ...intervals]);
  });
  const keys = studioKeyframes(document, schema);
  const byInstance = new Map<string, Key[]>();
  for (const key of keys) { const own = byInstance.get(key.instanceId) ?? []; own.push(key); byInstance.set(key.instanceId, own); }
  const rows: TimelineRow[] = [];
  for (const { node, depth, displayDepth, hiddenGroups } of nodes) {
    const own = byInstance.get(node.id) ?? [];
    const tracks = new Map<string, Key[]>();
    const groups = new Map<number, Key[]>();
    for (const key of own) {
      const track = JSON.stringify([key.channel, key.parameter, key.effectId, key.name]);
      const members = tracks.get(track) ?? []; members.push(key); tracks.set(track, members);
      const group = groups.get(key.time) ?? []; group.push(key); groups.set(key.time, group);
    }
    const binding=schema.components[document.instances[node.id].componentId].audio;
    const base = { audio:Boolean(binding),muted:binding?.muted?document.instances[node.id].values[binding.muted]===true:false,instanceId: node.id, depth, displayDepth, hiddenGroups, group: node.children.length > 0, trackCount: tracks.size };
    rows.push({ ...base, id: node.id, label: node.label, property: false, keyCount: new Set(own.map(k=>k.keyframeId)).size,
      markers: [...groups].sort(([a], [b]) => a - b).map(([time, members]) => ({ time, members })) });
    if (!expanded.has(node.id)) continue;
    for (const [track, members] of tracks) {
      const first = members[0], field = first.channel==='time-remap'?{label:'时间重映射'}:schema.components[document.instances[node.id].componentId].parameters[first.parameter];
      rows.push({ ...base, id: node.id + ':' + track, label: field.label + (first.name ? ' · ' + first.name : ''),
        property: true, parameter: first.parameter, keyCount: new Set(members.map(k=>k.keyframeId)).size,
        ...(first.channel === 'time-remap' ? { holds: holds.get(node.id)?.sort((a, b) => a.start - b.start) } : {}),
        markers: members.map(key => ({ time: key.time, members: [key] })).sort((a,b)=>a.time-b.time) });
    }
  }
  return rows;
}

export function timelineRows(document: CompositionDocument, schema: CompositionSchema, expanded: ReadonlySet<string>, hidden: readonly string[] = [], order: readonly string[] = []) {
  if (typeof __MH_PERF__ !== "undefined" && __MH_PERF__) return measureMetric("studio.timeline-rows", () => timelineRowsImpl(document,schema,expanded,hidden,order));
  return timelineRowsImpl(document,schema,expanded,hidden,order);
}
