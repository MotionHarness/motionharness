import { realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { assert } from './errors.js';
import { digest } from './hash.js';
import type { Artifact, Binding, ResolveMedia } from './model.js';
import type { Store } from './store.js';

export const ofxSourceSchema = z.strictObject({
  path: z.string().min(1).refine(path => isAbsolute(path) && !path.includes('\0'), '需要有效的绝对视频路径。'),
});
type Host = { call<T>(operation: string, params: Record<string, unknown>): Promise<T> };
const canonicalPath = (path: string) => realpath(path).catch(() => resolve(path));

function verifyMetadata(metadata: Record<string, string>, binding: Binding, artifact: Artifact, allowMissing: boolean) {
  if (allowMissing && !metadata?.['motionharness.bridge']) return;
  let link: Record<string, unknown> | undefined;
  try {
    const value: unknown = JSON.parse(metadata?.['motionharness.bridge'] ?? 'null');
    if (value && typeof value === 'object' && !Array.isArray(value)) link = value as Record<string, unknown>;
  } catch { /* A copied or malformed tag never chooses another binding. */ }
  assert(link?.schemaVersion === 1 && link.bindingId === binding.id && link.sourceId === binding.sourceId && link.artifactId === artifact.id,
    'BINDING_CONFLICT', '原素材的关联缺失或与当前视频不一致，请从菜单核对关联。');
}

/** An OFX input identifies a file. Resolve its current media-pool binding once;
 * timeline instances, source content and video integrity are not read gates. */
export class OfxEntry {
  constructor(readonly store: Store, readonly host: Host) {}

  async resolve(input: unknown, management = false) {
    const request = ofxSourceSchema.parse(input), path = await canonicalPath(request.path);
    const catalog = await this.store.read();
    const candidates: { binding: Binding; artifact: Artifact }[] = [];
    for (const binding of Object.values(catalog.bindings)) {
      const artifact = binding.artifactId ? catalog.artifacts[binding.artifactId] : undefined;
      if (artifact && await canonicalPath(this.store.bindingPath(binding, artifact)) === path) candidates.push({ binding, artifact });
    }
    if (!candidates.length) {
      assert(!Object.values(catalog.artifacts).some(artifact => this.store.artifactPath(artifact.relativePath) === path), 'OFX_SOURCE_STALE',
        '侧栏仍提供旧版视频路径。请从「工作区 → 脚本 → Utility → MotionHarness 桥接组件」中的「编辑工程」或「更新到达芬奇」继续。');
    }
    assert(candidates.length === 1, 'BINDING_CONFLICT', candidates.length
      ? '多个关联使用同一视频，侧栏无法确定目标。请使用菜单管理片段。' : '此视频没有唯一的当前桥接关联。');
    const { binding, artifact } = candidates[0]!;
    assert(artifact.sourceId === binding.sourceId, 'BINDING_CONFLICT', '当前视频不属于关联的源工程。');
    const source = catalog.sources[binding.sourceId];
    assert(source, 'SOURCE_MISSING', '当前关联的源工程登记不存在。');
    const scope = { databaseId: binding.resolve.databaseId, projectId: binding.resolve.projectId };
    assert(Object.values(catalog.bindings).filter(item => digest(item.resolve) === digest(binding.resolve)).length === 1,
      'BINDING_CONFLICT', '同一原素材存在多个关联，未猜测目标。');
    const target = await this.host.call<ResolveMedia & { unique: boolean }>('ofx_source_target', { scope, mediaPoolItemId: binding.resolve.mediaPoolItemId, path });
    assert(target?.unique === true && digest(target.scope) === digest(scope) && target.mediaPoolItemId === binding.resolve.mediaPoolItemId
      && typeof target.fingerprint === 'string' && target.fingerprint.length > 0 && await canonicalPath(target.path) === path,
    'VERSION_CONFLICT', '原素材的身份或视频路径已改变，请重新打开入口。');
    verifyMetadata(target.metadata, binding, artifact, management);
    assert(digest((await this.store.read()).bindings[binding.id]) === digest(binding), 'VERSION_CONFLICT', '核对期间关联已更新，请重新点击入口。');
    return { bindingId: binding.id, sourceId: source.id, artifactId: artifact.id,
      expectedRevision: binding.revision, expectedMediaFingerprint: target.fingerprint, target };
  }
}
