import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { z } from 'zod';
import { assert } from './core/errors.js';
import { digest } from './core/hash.js';
import { selectedSource } from './core/selection.js';
import type { Bridge } from './core/bridge.js';
import type { Catalog } from './core/model.js';
import type { Store } from './core/store.js';
const sha = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const identity = z.string().min(1).max(200).refine(value => !['__proto__', 'constructor', 'prototype'].includes(value));
export const legacyEntrySchema = z.strictObject({ action: z.enum(['edit', 'more']), workspaceKey: sha, sourceId: identity, bindingId: identity, clicked: z.strictObject({ projectId: identity, timelineId: identity, itemId: identity }).optional() });
export const legacyEntryRegistrationSchema = z.strictObject({ schemaVersion: z.literal(1), legacyRoot: z.string().refine(isAbsolute), workspaceKeys: z.array(sha).min(1).max(16) });
export function legacyEntryRegistration(legacyRoot: string, requestedWorkspace: string) {
  // The migration caller has proved that the lexical path resolves to this root.
  // Old inspector-only installations could retain a symbolic-link spelling.
  return { schemaVersion: 1 as const, legacyRoot, workspaceKeys: [...new Set([digest(resolve(requestedWorkspace)), digest(legacyRoot)])] };
}
const own = <T>(values: Record<string, T>, key: string) => Object.hasOwn(values, key) ? values[key] : undefined;

/** Read a unique migrated workspace identity and its retained catalog proof. */
export async function registeredLegacyMigration(store: Store, workspaceKey: string) {
  const catalog = await store.read();
  const registrations = Object.entries(catalog.idempotency).flatMap(([key, receipt]) => {
    if (!key.startsWith('legacy-migration:')) return [];
    const parsed = legacyEntryRegistrationSchema.safeParse(receipt.result.legacyEntry);
    return parsed.success && parsed.data.workspaceKeys.includes(workspaceKey) ? [{ key, receipt, origin: parsed.data }] : [];
  });
  assert(registrations.length === 1, 'LEGACY_ENTRY_UNREGISTERED', registrations.length ? '旧入口对应多个迁移记录，未选择其中之一。' : '该旧入口尚未登记到当前桥接目录，请先预览并登记旧入口迁移。');
  const { key, receipt, origin } = registrations[0]!, fingerprint = receipt.result.legacyFingerprint;
  assert(typeof fingerprint === 'string' && sha.safeParse(fingerprint).success && receipt.result.applied === true
    && origin.workspaceKeys.includes(digest(origin.legacyRoot)), 'RECOVERY_CONFLICT', '旧入口的迁移登记不完整。');
  const expectedKey = 'legacy-migration:' + digest({ root: origin.legacyRoot, fingerprint }).slice(7);
  assert(key === expectedKey && receipt.hash === digest({ operation: 'legacy-migration', root: origin.legacyRoot, fingerprint }), 'RECOVERY_CONFLICT', '旧入口的迁移身份不匹配。');
  const backupLocator = `migration-${key.slice('legacy-migration:'.length)}.json`;
  assert(receipt.result.backupLocator === backupLocator, 'RECOVERY_CONFLICT', '旧入口的备份位置不匹配。');
  const backup = JSON.parse(await readFile(store.path(backupLocator), 'utf8')) as Catalog;
  assert(backup?.schemaVersion === 1 && backup.sources && backup.bindings && digest(backup) === fingerprint, 'MIGRATION_BACKUP_CONFLICT', '旧入口的迁移备份不可核对，未打开其他工程。');
  return { catalog, key, receipt, origin, fingerprint, backup };
}

/** Resolve the clicked old entry without opening the source or changing Resolve. */
export async function resolveLegacyEntry(bridge: Bridge, input: unknown) {
  const request = legacyEntrySchema.parse(input);
  const { catalog, key, receipt, backup } = await registeredLegacyMigration(bridge.store, request.workspaceKey);
  const importedBinding = own(backup.bindings, request.bindingId), importedSource = own(backup.sources, request.sourceId);
  const binding = own(catalog.bindings, request.bindingId), source = own(catalog.sources, request.sourceId);
  assert(importedBinding && importedSource && binding && source && importedBinding.id === request.bindingId && importedSource.id === request.sourceId
    && binding.id === request.bindingId && source.id === request.sourceId && importedBinding.sourceId === request.sourceId && binding.sourceId === request.sourceId
    && digest(importedBinding.resolve) === digest(binding.resolve), 'VERSION_CONFLICT', '旧入口的源或原生媒体身份已改变，未重定向。');
  const native = await bridge.host.selection(), selected = selectedSource(catalog, native);
  assert(selected.canOpen && selected.target, 'SELECTION_UNAVAILABLE', selected.message);
  if (request.clicked) assert(native.scope?.projectId === request.clicked.projectId && native.timelineId === request.clicked.timelineId && native.item?.id === request.clicked.itemId,
    'VERSION_CONFLICT', '点击旧入口后所选实例已改变，未改用后来的选择。');
  assert(selected.target.bindingId === request.bindingId && selected.target.sourceId === request.sourceId, 'VERSION_CONFLICT', '当前所选片段与点击的旧入口不同，请重新选择。');
  const { scope, timelineId, item } = native;
  assert(scope && timelineId && item?.mediaPoolItemId && binding.artifactId, 'SELECTION_UNAVAILABLE', '所选旧片段缺少完整原生身份。');
  const latest = await bridge.store.read();
  assert(digest(latest.idempotency[key]) === digest(receipt) && digest(own(latest.bindings, binding.id)) === digest(binding)
    && digest(own(latest.sources, source.id)) === digest(source), 'VERSION_CONFLICT', '解析旧入口期间关联已改变，请重新点击。');
  const selection = { scope, timelineId, itemId: item.id, mediaPoolItemId: item.mediaPoolItemId, bindingId: binding.id, sourceId: source.id, artifactId: binding.artifactId };
  return { resolved: true, action: request.action === 'more' ? 'manage' : 'edit', migrationReceipt: key, selectionFingerprint: selected.fingerprint,
    request: request.action === 'more' ? { selection } : { bindingId: binding.id, selection } };
}
