import type { InstanceNode } from './instance-tree.js';

export interface GalleryGroup { node: InstanceNode; path: InstanceNode[]; layerCount: number }

/** The composition is context, while groups and their drawable leaves have separate counts. */
export function layerGalleryModel(tree: InstanceNode, groupId = '', included?: ReadonlySet<string>) {
  const groups: GalleryGroup[] = [];
  function visit(node: InstanceNode, path: InstanceNode[]): number {
    if (!node.children.length) return node.id===tree.id || included && !included.has(node.id) ? 0 : 1;
    const group = node.id === tree.id ? undefined : { node, path: [...path, node], layerCount: 0 };
    if (group) groups.push(group);
    const layerCount = node.children.reduce((sum, child) => sum + visit(child, group?.path ?? []), 0);
    if (group) group.layerCount = layerCount;
    return layerCount;
  }
  const total = visit(tree, []), active = groups.find(group => group.node.id === groupId);
  return {
    groups,
    active,
    layerCount: active?.layerCount ?? total,
    groupCount: active ? groups.filter(group => group.path.some(node => node.id === active.node.id)).length : groups.length,
  };
}
