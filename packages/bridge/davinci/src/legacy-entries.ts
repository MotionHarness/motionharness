import { readFile, lstat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import lockfile from 'proper-lockfile';
import { z } from 'zod';
import { assert, BridgeError } from './core/errors.js';
import { digest, sha256 } from './core/hash.js';
import { registeredLegacyMigration } from './legacy-entry.js';
import { finishNativeInstall, publishNativeFiles, readNativeFile, nativeFileState, sameNativeFile, type NativeChange } from './native-transaction.js';
import type { Bridge } from './core/bridge.js';
import type { Catalog } from './core/model.js';
import type { NativeManifest, NativeInstallOptions } from './native-install.js';

const absolute = z.string().min(1).refine(value => isAbsolute(value) && resolve(value) === value);
const fileState = z.strictObject({ sha256: z.string().regex(/^[0-9a-f]{64}$/), mode: z.number().int().min(0).max(0o777) });
const forwarderSchema = z.strictObject({ version: z.literal(1), path: absolute, workspace: absolute, workspaceKey: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  legacyRoot: absolute, migrationReceipt: z.string().regex(/^legacy-migration:[0-9a-f]{64}$/),
  backupLocator: z.string().regex(/^legacy-entry-backups\/[0-9a-f]{64}\.lua$/), before: fileState, after: fileState,
  planFingerprint: z.string().regex(/^sha256:[0-9a-f]{64}$/) });
export type LegacyForwarder = z.infer<typeof forwarderSchema>;
export const legacyRetireEntriesSchema = z.strictObject({ legacyWorkspace: z.string().min(1), launcherPath: absolute.optional(), apply: z.boolean().default(false),
  expectedFingerprint: z.string().regex(/^sha256:[0-9a-f]{64}$/).optional() });
const manifestPath = (root: string) => join(root, 'native-install.json');
const backupLocatorFor = (path: string, beforeSha: string) => `legacy-entry-backups/${sha256(path + '\0' + beforeSha)}.lua`;
function parseManifest(bytes: Buffer): NativeManifest {
  const value = JSON.parse(bytes.toString('utf8')) as NativeManifest;
  assert(value?.version === 1 && Array.isArray(value.files), 'INSTALL_CONFLICT', '原生入口安装记录不完整，请先修复组件。');
  return value;
}
function luaString(value: string) {
  return '"' + value.replace(/[\\"\x00-\x1f\x7f]/g, c => c === '\\' ? '\\\\' : c === '"' ? '\\"' : '\\' + c.charCodeAt(0).toString().padStart(3, '0')) + '"';
}
function render(template: string, literals: Record<string, string>) {
  return template.replace(/@@([A-Z_]+)@@/g, (_token, key: string) => {
    assert(Object.hasOwn(literals, key), 'INSTALL_CONFLICT', '旧入口模板包含未知字段。');
    return luaString(literals[key]!);
  });
}
/** Recognize only the exact legacy generator, not a marker/comment prefix. */
export function recognizeLegacyLauncher(template: string, bytes: Buffer): Record<string, string> {
  const keys: string[] = [];
  const literal = String.raw`"(?:[^"\\\x00-\x1f\x7f]|\\(?:["\\]|[0-9]{3}))*"`;
  const escape = (part: string) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = template.split(/(@@[A-Z_]+@@)/).map(part => {
    if (!/^@@[A-Z_]+@@$/.test(part)) return escape(part);
    keys.push(part.slice(2, -2)); return `(${literal})`;
  }).join('');
  const match = new RegExp(`^${pattern}$`, 'u').exec(bytes.toString('utf8'));
  assert(match && keys.join(',') === 'NODE,CLI,WORKSPACE,MH,NODE_DIR', 'INSTALL_CONFLICT', '旧共享入口不是可核对的原版生成文件，已保留用户内容。');
  const values = Object.fromEntries(keys.map((key, index) => [key, match[index + 1]!.slice(1, -1).replace(/\\(["\\]|[0-9]{3})/g,
    (_all, value: string) => /^[0-9]{3}$/.test(value) ? String.fromCharCode(Number(value)) : value)]));
  assert(Buffer.from(render(template, values)).equals(bytes), 'INSTALL_CONFLICT', '旧入口无法按原生成规则逐字节复原，未接管。');
  assert(isAbsolute(values.WORKSPACE!) && resolve(values.WORKSPACE!) === values.WORKSPACE, 'INSTALL_CONFLICT', '旧入口的工作目录不是可验证的绝对路径。');
  return values;
}
async function renderForwarder(componentRoot: string, helper: string, config: string, workspace: string) {
  return render(await readFile(join(componentRoot, 'resources/legacy-forwarder.lua'), 'utf8'), { HELPER: helper, CONFIG: config, WORKSPACE: workspace });
}
async function registeredFiles(configRoot: string, manifest: NativeManifest, allowMissing = false) {
  if (!manifest.legacyForwarder) return undefined;
  const record = forwarderSchema.parse(manifest.legacyForwarder);
  assert(record.backupLocator === backupLocatorFor(record.path, record.before.sha256), 'INSTALL_CONFLICT', '旧入口备份路径与登记不符。');
  const owners = manifest.files.filter(file => file.path === record.path);
  assert(owners.length === 1 && owners[0]!.sha256 === 'sha256:' + record.after.sha256 && owners[0]!.mode === record.after.mode,
    'INSTALL_CONFLICT', '旧入口归属记录不一致，未覆盖。');
  const backup = await readNativeFile(join(configRoot, record.backupLocator));
  assert(backup && backup.sha256 === record.before.sha256 && backup.mode === 0o600, 'INSTALL_CONFLICT', '旧入口原始备份缺失或已改变，未继续修改。');
  const current = await readNativeFile(record.path);
  assert((allowMissing && !current) || sameNativeFile(current, record.after), 'INSTALL_CONFLICT', '用户修改或移除了旧入口转发器，原文件和备份已保留。', { path: record.path });
  return { record, backup, current };
}
/** Only an explicit previous retirement is eligible for ordinary repair. */
export async function prepareRegisteredForwarder(options: NativeInstallOptions, manifest: NativeManifest, helper: string | undefined, nativeConfig: string) {
  const existing = await registeredFiles(options.configRoot, manifest, true);
  if (!existing) return undefined;
  assert(helper, 'INSTALL_CONFLICT', '已有旧入口正在使用原生状态窗口；请先卸载并恢复旧入口，再安装不含该窗口的组件包。');
  const bytes = await renderForwarder(options.componentRoot, helper, nativeConfig, existing.record.workspace);
  const after = { sha256: sha256(bytes), mode: existing.record.after.mode };
  return { record: { ...existing.record, after }, file: { path: existing.record.path, bytes, mode: after.mode } };
}
/** Restore before removing the helper; a modified forwarder blocks uninstall. */
export async function restoreRegisteredForwarder(configRoot: string) {
  const before = await readNativeFile(manifestPath(configRoot));
  if (!before) return { restored: false };
  const manifest = parseManifest(before.bytes), existing = await registeredFiles(configRoot, manifest);
  if (!existing) return { restored: false };
  const next: NativeManifest = { ...manifest, files: manifest.files.filter(file => file.path !== existing.record.path) };
  delete next.legacyForwarder;
  await publishNativeFiles(configRoot, [
    { path: existing.record.path, bytes: existing.backup.bytes, mode: existing.record.before.mode, expectedBefore: existing.record.after },
    { path: manifestPath(configRoot), bytes: JSON.stringify(next), mode: before.mode, expectedBefore: nativeFileState(before) },
  ]);
  return { restored: true, path: existing.record.path, backup: join(configRoot, existing.record.backupLocator) };
}

type RetireOptions = { bridge: Bridge; cliPath: string; componentRoot: string; configRoot: string };
type Blocker = { code: string; message: string; taskIds?: string[]; locks?: string[] };
type ForwardPlan = { workspace: string; oldRoot: string; launcher: string; backup: string; migrationReceipt: string;
  fingerprint: string; alreadyForwarded: boolean; blockers: Blocker[]; changes: NativeChange[] };
async function ownedImage(manifest: NativeManifest, path: string) {
  const owners = manifest.files.filter(file => file.path === path), current = await readNativeFile(path);
  assert(owners.length === 1 && current && owners[0]!.sha256 === 'sha256:' + current.sha256 && owners[0]!.mode === current.mode,
    'INSTALL_CONFLICT', '组件文件缺失或已被修改，请先修复组件后再迁移旧入口。', { path });
  return current;
}
async function forwardingPlan(options: RetireOptions, request: z.infer<typeof legacyRetireEntriesSchema>, checkLocks: boolean): Promise<ForwardPlan> {
  assert(process.platform === 'darwin', 'CAPABILITY_UNAVAILABLE', '旧共享 Lua 入口转发目前仅验证了 macOS 安装布局。');
  const workspace = await realpath(options.bridge.store.root), beforeManifest = await readNativeFile(manifestPath(options.configRoot));
  assert(beforeManifest, 'INSTALL_CONFLICT', '请先安装或修复达芬奇桥接组件。');
  const manifest = parseManifest(beforeManifest.bytes), existing = await registeredFiles(options.configRoot, manifest);
  const launcher = request.launcherPath ?? existing?.record.path ?? join(homedir(), 'Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Utility/MHBridgeInspector.lua');
  assert(!existing || existing.record.path === launcher && existing.record.workspace === workspace,
    'INSTALL_CONFLICT', '已有旧入口转发属于另一目标目录，未改向；请先卸载恢复旧入口。');
  const current = existing?.current ?? await readNativeFile(launcher);
  assert(current, 'LEGACY_ENTRY_MISSING', '没有找到旧版共享 Lua 入口。', { path: launcher });
  assert(existing || !manifest.files.some(file => file.path === launcher) && launcher !== manifestPath(options.configRoot),
    'INSTALL_CONFLICT', '所选旧入口路径已属于其他组件文件，未覆盖。');
  const template = await readFile(join(options.componentRoot, 'resources/legacy-inspector-v1.lua'), 'utf8');
  const original = existing?.backup ?? current, values = recognizeLegacyLauncher(template, original.bytes);
  const oldRoot = await realpath(request.legacyWorkspace);
  assert(await realpath(values.WORKSPACE!) === oldRoot, 'VERSION_CONFLICT', '旧共享入口指向另一个工作目录，未接管。');
  const workspaceKey = digest(values.WORKSPACE), migration = await registeredLegacyMigration(options.bridge.store, workspaceKey);
  assert(migration.origin.legacyRoot === oldRoot, 'VERSION_CONFLICT', '旧入口的迁移登记与所选旧目录不符。');
  assert(!existing || existing.record.workspaceKey === workspaceKey && existing.record.legacyRoot === oldRoot && existing.record.migrationReceipt === migration.key,
    'INSTALL_CONFLICT', '已登记的旧入口迁移身份发生变化，未改向。');
  // nativeConfig is written by normal installation; never infer it from the
  // default workspace or configRoot, because macOS can place it elsewhere.
  assert(typeof manifest.nativeConfig === 'string' && isAbsolute(manifest.nativeConfig), 'INSTALL_CONFLICT', '原生配置位置尚未登记，请先修复组件。');
  const helper = manifest.statusExecutable ?? join(options.configRoot, 'bin/HotionHarnessStatus');
  assert(typeof helper === 'string' && isAbsolute(helper), 'INSTALL_CONFLICT', '状态窗口位置尚未登记，请先修复组件。');
  const configImage = await ownedImage(manifest, manifest.nativeConfig), helperImage = await ownedImage(manifest, helper);
  const config = JSON.parse(configImage.bytes.toString('utf8'));
  assert(config.statusExecutable === helper && config.cliPath === options.cliPath && (helperImage.mode & 0o111) !== 0,
    'INSTALL_CONFLICT', '原生入口未连接到当前主 CLI，请先修复组件。');
  if (existing) return { workspace, oldRoot, launcher, backup: join(options.configRoot, existing.record.backupLocator), migrationReceipt: migration.key,
    fingerprint: existing.record.planFingerprint, alreadyForwarded: true, blockers: [], changes: [] };

  const oldCatalog = JSON.parse(await readFile(join(oldRoot, 'catalog.json'), 'utf8')) as Catalog;
  assert(oldCatalog?.schemaVersion === 1 && Number.isSafeInteger(oldCatalog.revision) && ['sources','bindings','artifacts','jobs','idempotency'].every(key => {
    const value = (oldCatalog as unknown as Record<string, unknown>)[key]; return value !== null && typeof value === 'object' && !Array.isArray(value);
  }), 'CATALOG_SCHEMA_UNSUPPORTED', '旧工作目录清单不完整，未接管入口。');
  const rows = Object.entries(oldCatalog.jobs), unknown = rows.filter(([,job]) => job?.phase === 'outcome-unknown').map(([id]) => id);
  const active = rows.filter(([,job]) => !['completed','failed','cancelled','outcome-unknown'].includes(job?.phase)).map(([id]) => id);
  const blockers: Blocker[] = [
    ...(unknown.length ? [{ code:'APPLY_OUTCOME_UNKNOWN',message:'旧任务有结果不明的记录，请先在旧版本中核对。',taskIds:unknown }] : []),
    ...(active.length ? [{ code:'TASK_BUSY',message:'旧目录仍有任务运行，未接管入口。',taskIds:active }] : []),
    ...(digest(oldCatalog) !== migration.fingerprint ? [{ code:'VERSION_CONFLICT',message:'旧目录在数据迁移后发生变化，需先核对新增记录，未接管入口。' }] : []),
  ];
  const lockDirectory = await lstat(join(oldRoot, 'locks')).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (!lockDirectory?.isDirectory() || lockDirectory.isSymbolicLink()) blockers.push({ code:'LEGACY_LOCKS_MISSING',message:'旧目录缺少可核对的协作锁目录。' });
  else if (checkLocks) {
    const names = ['operations','catalog'];
    const held = await Promise.all(names.map(name => lockfile.check(join(oldRoot, 'locks', name), { realpath:false,stale:15000 })));
    const busy = names.filter((_,index) => held[index]);
    if (busy.length) blockers.push({ code:'TASK_BUSY',message:'旧目录正在使用，未中断旧操作。',locks:busy });
  }
  const bytes = await renderForwarder(options.componentRoot, helper, manifest.nativeConfig, workspace), after = { sha256:sha256(bytes),mode:current.mode };
  const backupLocator = backupLocatorFor(launcher, current.sha256), backup = join(options.configRoot, backupLocator), oldBackup = await readNativeFile(backup);
  assert(!oldBackup || oldBackup.sha256 === current.sha256 && oldBackup.mode === 0o600, 'INSTALL_CONFLICT', '旧入口备份路径已有其他内容，未覆盖。');
  const fingerprint = digest({ operation:'legacy-retire-entries',workspace,oldRoot,launcher,workspaceKey,migrationReceipt:migration.key,
    manifest:nativeFileState(beforeManifest),original:nativeFileState(current),config:nativeFileState(configImage),helper:nativeFileState(helperImage),backup:nativeFileState(oldBackup),
    catalog:digest(migration.catalog),receipt:digest(migration.receipt),legacyFingerprint:digest(oldCatalog),after });
  const record: LegacyForwarder = { version:1,path:launcher,workspace,workspaceKey,legacyRoot:oldRoot,migrationReceipt:migration.key,
    backupLocator,before:nativeFileState(current)!,after,planFingerprint:fingerprint };
  const next: NativeManifest = { ...manifest, legacyForwarder:record,
    files:[...manifest.files,{path:launcher,sha256:'sha256:'+after.sha256,mode:after.mode}] };
  const changes: NativeChange[] = [
    ...(!oldBackup ? [{ path:backup,bytes:current.bytes,mode:0o600,expectedBefore:null }] : []),
    { path:launcher,bytes,mode:after.mode,expectedBefore:nativeFileState(current) },
    { path:manifestPath(options.configRoot),bytes:JSON.stringify(next),mode:beforeManifest.mode,expectedBefore:nativeFileState(beforeManifest) },
  ];
  return { workspace,oldRoot,launcher,backup,migrationReceipt:migration.key,fingerprint,alreadyForwarded:false,blockers,changes };
}
async function withLegacyEntryLocks<T>(root: string, action: () => Promise<T>) {
  const take = async (name: string) => {
    try { return await lockfile.lock(join(root,'locks',name),{realpath:false,stale:15000,update:3000,retries:0}); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ELOCKED') throw new BridgeError('TASK_BUSY','旧目录正在使用，未中断原操作。');
      throw error;
    }
  };
  const releaseOperations=await take('operations');
  try { const releaseCatalog=await take('catalog');try { return await action(); } finally { await releaseCatalog(); } }
  finally { await releaseOperations(); }
}
function view(plan: ForwardPlan, applied: boolean, reused = false) {
  return { applied,reused,alreadyForwarded:plan.alreadyForwarded,canApply:plan.blockers.length===0,blockers:plan.blockers,
    fingerprint:plan.fingerprint,workspace:plan.workspace,legacyWorkspace:plan.oldRoot,launcher:plan.launcher,backup:plan.backup,
    migrationReceipt:plan.migrationReceipt,projectsPreserved:true,legacyWorkspacePreserved:true,mcpRetired:false };
}
/** apply is called only under the main CLI's exclusive installation lease. */
export async function retireLegacyEntries(options: RetireOptions, input: unknown) {
  const request=legacyRetireEntriesSchema.parse(input);
  if (request.apply) await finishNativeInstall(options.configRoot);
  const planned=await forwardingPlan(options,request,true);
  if (!request.apply) return view(planned,false);
  assert(request.expectedFingerprint === planned.fingerprint,'VERSION_CONFLICT','需要与最新预览一致的 expectedFingerprint，未接管旧入口。');
  assert(!planned.blockers.length,planned.blockers[0]?.code ?? 'TASK_BUSY',planned.blockers[0]?.message ?? '旧入口尚不能迁移。',{blockers:planned.blockers});
  if (planned.alreadyForwarded) return view(planned,true,true);
  return options.bridge.store.withLock('operations',()=>withLegacyEntryLocks(planned.oldRoot,()=>options.bridge.store.withLock('catalog',async()=>{
    const latest=await forwardingPlan(options,request,false);
    assert(latest.fingerprint===planned.fingerprint && !latest.alreadyForwarded,'VERSION_CONFLICT','旧入口、目录或安装状态在预览后发生变化，请重新预览。');
    assert(!latest.blockers.length,latest.blockers[0]?.code ?? 'TASK_BUSY',latest.blockers[0]?.message ?? '旧目录仍不可接管。',{blockers:latest.blockers});
    await publishNativeFiles(options.configRoot,latest.changes);
    return view(latest,true);
  },0)),0).catch(error=>{
    if ((error as NodeJS.ErrnoException).code === 'ELOCKED') throw new BridgeError('TASK_BUSY','迁移目标正在使用，请稍后重新预览。');
    throw error;
  });
}
