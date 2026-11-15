import { digest } from './hash.js';
import type { Catalog, ResolveSelection } from './model.js';

export function selectedSource(catalog: Catalog, selection: ResolveSelection) {
  const unavailable = (status: string, message: string) => ({ selection, fingerprint: selection.fingerprint, canOpen: false as const, status, message, target: null });
  if (!selection.scope || !selection.timelineId) return unavailable('no-timeline', '请打开工程与时间线。');
  if (!selection.selectedCount) return unavailable('no-selection', '请选择一个 MotionHarness 片段。');
  if (selection.selectedCount !== 1 || !selection.item) return unavailable('multiple-selection', '请只选择一个 MotionHarness 片段。');
  let link: { schemaVersion?: unknown; bindingId?: unknown; sourceId?: unknown; artifactId?: unknown };
  try {
    const parsed: unknown = JSON.parse(selection.item.bridgeMetadata ?? 'null');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return unavailable('not-linked', '所选片段未关联 MotionHarness 工程。');
    link = parsed;
  } catch { return unavailable('invalid-link', '片段的 MotionHarness 关联信息无效。'); }
  if (link.schemaVersion !== 1 || typeof link.bindingId !== 'string' || typeof link.sourceId !== 'string') return unavailable('invalid-link', '片段的 MotionHarness 关联信息无效。');
  const binding = Object.hasOwn(catalog.bindings, link.bindingId) ? catalog.bindings[link.bindingId] : undefined;
  const source = Object.hasOwn(catalog.sources, link.sourceId) ? catalog.sources[link.sourceId] : undefined;
  if (!binding || !source) return unavailable('unknown-workspace', '当前桥接工作目录没有这段素材的关联记录。');
  if (binding.sourceId !== source.id || binding.resolve.databaseId !== selection.scope.databaseId
      || binding.resolve.projectId !== selection.scope.projectId || binding.resolve.mediaPoolItemId !== selection.item.mediaPoolItemId
      || binding.artifactId !== link.artifactId) return unavailable('binding-conflict', '片段的关联身份与记录不一致，请检查绑定。');
  if (Object.values(catalog.bindings).filter(item => digest(item.resolve) === digest(binding.resolve)).length !== 1)
    return unavailable('binding-conflict', '同一原素材存在多个关联，请先核对关联记录。');
  const target = { sourceId: source.id, bindingId: binding.id, sourceName: source.name, sourceRevision: source.revision, bindingRevision: binding.revision };
  return { selection, fingerprint: digest({ selection: selection.fingerprint, target }), canOpen: true as const, status: 'linked', message: '已定位对应 MotionHarness 工程。', target };
}
