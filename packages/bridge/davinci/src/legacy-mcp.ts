import { access, lstat, mkdir, open, readFile, realpath, rename, rm, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, parse as parsePath, resolve } from 'node:path';
import { parse } from 'smol-toml';
import { z } from 'zod';
import { run } from './adapters/process.js';
import { assert, BridgeError } from './core/errors.js';
import { digest, fileDigest, sha256 } from './core/hash.js';
import type { Store } from './core/store.js';
import { registeredLegacyMigration } from './legacy-entry.js';

const absolute = z.string().min(1).refine(isAbsolute);
const sha = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const serverName = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
export const legacyRetireMcpSchema = z.union([
  z.strictObject({ apply: z.literal(false).default(false), client: z.string().min(1).max(64).default('codex'), serverName, legacyWorkspace: absolute }),
  z.strictObject({ apply: z.literal(true), previewId: z.string().uuid(), expectedPreviewFingerprint: sha }),
]);
export type CodexMcpContext = {
  executable: string; executableSha256: string; version: string;
  configPath: string; configRealPath: string; codexHome: string;
};
export interface CodexMcpAdapter {
  context(): Promise<CodexMcpContext>;
  readConfig(context: CodexMcpContext): Promise<Buffer>;
  get(context: CodexMcpContext, name: string): Promise<unknown>;
  remove(context: CodexMcpContext, name: string): Promise<void>;
}
export interface LegacyMcpGate {
  /** Read the old catalog; reject active/unknown jobs. Do not initialize it. */
  inspect(root: string): Promise<string>;
  /** Hold the existing old operations/catalog locks, recheck idle and the exact
   * fingerprint, then invoke action. This does not change the old catalog. */
  withIdle<T>(root: string, expectedFingerprint: string, action: () => Promise<T>): Promise<T>;
}
export type LegacyMcpDependencies = { store: Store; gate: LegacyMcpGate; adapter?: CodexMcpAdapter };
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
const bytesHash = (bytes: Buffer) => 'sha256:' + sha256(bytes);
function fail(code: string, message: string): never { throw new BridgeError(code, message, 'legacy-mcp'); }
function safeCode(error: unknown) {
  if ((error as NodeJS.ErrnoException | undefined)?.code === 'ELOCKED') return 'TASK_BUSY';
  return error instanceof BridgeError && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : 'LEGACY_MCP_UNAVAILABLE';
}
/** Tag TOML types before hashing. Dates are deliberately retained rather than
 * compared at the parser's lossy millisecond precision. */
function tomlValue(value: unknown): unknown {
  if (typeof value === 'bigint') return ['integer', value.toString()];
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('CODEX_CONFIG_UNSUPPORTED', '配置含无法无损核对的数值，未移除。');
    return ['number', Object.is(value, -0) ? '-0' : String(value)];
  }
  if (typeof value === 'string' || typeof value === 'boolean') return [typeof value, value];
  if (Array.isArray(value)) return ['array', value.map(tomlValue)];
  if (object(value)) return ['table', Object.entries(value).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([key, item]) => [key, tomlValue(item)])];
  return fail('CODEX_CONFIG_UNSUPPORTED', '配置包含本次不能无损核对的值，未移除。');
}
export function readCodexTarget(bytes: Buffer, name: string) {
  if (bytes.length > 1024 * 1024) fail('CODEX_CONFIG_UNSUPPORTED', '配置超出本次读取限制，未移除。');
  let document: Record<string, unknown>;
  try { document = parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), { integersAsBigInt: true, unsafeKeyBehaviour: 'throw', maxDepth: 64 }); }
  catch { return fail('CODEX_CONFIG_INVALID', '无法安全解析用户配置，原配置未修改。'); }
  if (document.mcp_servers !== undefined && !object(document.mcp_servers)) fail('CODEX_CONFIG_UNSUPPORTED', '用户 MCP 配置结构不受支持，未移除。');
  const servers = document.mcp_servers as Record<string, unknown> | undefined;
  const target = servers && Object.hasOwn(servers, name) ? servers[name] : undefined;
  const remainder = Object.assign(Object.create(null), document) as Record<string, unknown>;
  if (servers) {
    const others = Object.assign(Object.create(null), servers) as Record<string, unknown>;
    delete others[name];
    if (Object.keys(others).length) remainder.mcp_servers = others; else delete remainder.mcp_servers;
  }
  const backup = target === undefined ? undefined : tomlValue(target);
  return { target, backup, fileSha256: bytesHash(bytes), targetFingerprint: target === undefined ? null : digest(backup), remainderFingerprint: digest(tomlValue(remainder)) };
}

/** This adapter never changes HOME/CODEX_HOME, rewrites TOML, starts a server,
 * or forwards child output into a diagnostic. Tests inject another adapter. */
export function codexMcpAdapter(): CodexMcpAdapter {
  const invoke = async (context: Pick<CodexMcpContext, 'executable' | 'configPath'>, args: string[]) => {
    try { return (await run(context.executable, args, { cwd: parsePath(context.configPath).root, timeoutMs: 10000, maxBytes: 1024 * 1024, graceMs: 1000 })).stdout; }
    catch { return fail('CODEX_COMMAND_FAILED', 'Codex 命令未确认完成，请核对原退役回执；没有自动重试移除。'); }
  };
  return {
    async context() {
      const configured = process.env.CODEX_HOME ?? join(homedir(), '.codex');
      if (!isAbsolute(configured)) fail('CODEX_SCOPE_UNSUPPORTED', '仅支持明确的用户级 Codex 配置目录。');
      const codexHome = resolve(configured), configPath = join(codexHome, 'config.toml');
      try {
        const info = await lstat(configPath);
        if (!info.isFile() || info.isSymbolicLink()) fail('CODEX_SCOPE_UNSUPPORTED', '用户配置不是可直接核对的普通文件，未移除。');
        const projectConfig = join(parsePath(configPath).root, '.codex/config.toml');
        if (await lstat(projectConfig).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; }))
          fail('CODEX_SCOPE_UNSUPPORTED', '中性工作目录也包含项目配置，无法确认用户级范围。');
        let executable: string | undefined;
        for (const directory of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
          const candidate = join(directory, process.platform === 'win32' ? 'codex.exe' : 'codex');
          try { await access(candidate, constants.X_OK); if ((await stat(candidate)).isFile()) { executable = await realpath(candidate); break; } }
          catch { /* Continue only across PATH candidates; no shell or package runner. */ }
        }
        if (!executable) fail('CODEX_CLI_MISSING', '找不到 Codex CLI，请安装后重新预览；配置保持原样。');
        const version = (await invoke({ executable, configPath }, ['--version'])).trim();
        if (!/^codex-cli [0-9][0-9A-Za-z.+_-]*$/.test(version)) fail('CODEX_CLI_UNSUPPORTED', 'Codex CLI 版本回执不受支持，未移除。');
        return { executable, executableSha256: await fileDigest(executable), version, configPath, configRealPath: await realpath(configPath), codexHome };
      } catch (error) { return fail(safeCode(error), '无法确认 Codex 用户级安装和配置位置，原配置已保留。'); }
    },
    async readConfig(context) {
      try {
        const info = await lstat(context.configPath);
        if (!info.isFile() || info.isSymbolicLink() || await realpath(context.configPath) !== context.configRealPath)
          fail('VERSION_CONFLICT', '用户配置位置已经改变，未移除。');
        return await readFile(context.configPath);
      } catch (error) { return fail(safeCode(error), '无法读回固定的 Codex 用户配置，原退役回执已保留。'); }
    },
    async get(context, name) {
      const text = await invoke(context, ['mcp', 'get', name, '--json']);
      try { return JSON.parse(text) as unknown; }
      catch { return fail('CODEX_RESPONSE_INVALID', 'Codex 配置查询未返回可核对的 JSON，未移除。'); }
    },
    async remove(context, name) { await invoke(context, ['mcp', 'remove', name]); },
  };
}

const targetSchema = z.strictObject({
  command: absolute, args: z.tuple([absolute, z.literal('mcp'), z.literal('--workspace'), absolute]),
  env: z.strictObject({ MH_BRIDGE_MH: absolute.optional() }).optional(),
  env_vars: z.array(z.string()).max(0).optional(), cwd: absolute.optional(), enabled: z.boolean().optional(),
  enabled_tools: z.array(z.string()).optional(), disabled_tools: z.array(z.string()).optional(),
  startup_timeout_sec: z.number().finite().nonnegative().optional(), tool_timeout_sec: z.number().finite().nonnegative().optional(),
});
type Target = z.infer<typeof targetSchema>;
function targetConfig(value: unknown): Target {
  if (!object(value)) return fail('CODEX_TARGET_MISSING', '指定的用户级 MCP 配置不存在，未接管其他范围的同名配置。');
  const normalized = { ...value };
  for (const key of ['startup_timeout_sec', 'tool_timeout_sec']) if (typeof normalized[key] === 'bigint') {
    const number = Number(normalized[key]);
    if (!Number.isSafeInteger(number)) fail('CODEX_CONFIG_UNSUPPORTED', 'MCP 配置数值超出支持范围，未移除。');
    normalized[key] = number;
  }
  const parsed = targetSchema.safeParse(normalized);
  if (!parsed.success) return fail('LEGACY_MCP_UNRECOGNIZED', '配置包含未识别的启动方式或自定义字段，已保留。');
  if (!['node', 'node.exe'].includes(basename(parsed.data.command))) return fail('LEGACY_MCP_UNRECOGNIZED', '旧配置不是已知的直接 Node 启动方式，已保留。');
  return parsed.data;
}
function userProfile(target: Target) {
  return { enabled: target.enabled ?? true, transport: { type: 'stdio', command: target.command, args: target.args, env: target.env ?? {}, env_vars: target.env_vars ?? [], cwd: target.cwd ?? null },
    enabled_tools: target.enabled_tools ?? null, disabled_tools: target.disabled_tools ?? null,
    startup_timeout_sec: target.startup_timeout_sec ?? null, tool_timeout_sec: target.tool_timeout_sec ?? null };
}
function effectiveProfile(value: unknown, name: string) {
  const fields = new Set(['name', 'enabled', 'disabled_reason', 'transport', 'enabled_tools', 'disabled_tools', 'startup_timeout_sec', 'tool_timeout_sec']);
  if (!object(value) || value.name !== name || typeof value.enabled !== 'boolean' || value.disabled_reason != null
      || Object.keys(value).some(key => !fields.has(key)) || !object(value.transport)) return fail('CODEX_SCOPE_UNSUPPORTED', 'Codex 有效配置的来源或结构不能确认，已保留。');
  const transport = value.transport;
  if (Object.keys(transport).some(key => !['type', 'command', 'args', 'env', 'env_vars', 'cwd'].includes(key))) return fail('CODEX_SCOPE_UNSUPPORTED', 'Codex 启动配置包含未识别字段，已保留。');
  return { enabled: value.enabled, transport: { type: transport.type, command: transport.command, args: transport.args, env: transport.env ?? {}, env_vars: transport.env_vars ?? [], cwd: transport.cwd ?? null },
    enabled_tools: value.enabled_tools ?? null, disabled_tools: value.disabled_tools ?? null,
    startup_timeout_sec: value.startup_timeout_sec ?? null, tool_timeout_sec: value.tool_timeout_sec ?? null };
}
type LegacyEvidence = { legacyRoot: string; migrationReceipt: string; migrationHash: string; legacyFingerprint: string };
type Ownership = { packageRoot: string; packageVersion: string; packageSha256: string; entryPath: string; entrySha256: string; nodePath: string; environmentKeys: string[] };
type Plan = { client: 'codex'; scope: 'user'; workspace: string; serverName: string; legacy: LegacyEvidence; context: CodexMcpContext;
  configSha256: string; targetFingerprint: string; remainderFingerprint: string; effectiveFingerprint: string; owner: Ownership };
type Phase = 'prepared' | 'attempted' | 'removed' | 'retained' | 'outcome-unknown';
type Receipt = { schemaVersion: 1; previewId: string; fingerprint: string; plan: Plan; targetBackup: unknown; phase: Phase };
async function legacyEvidence(store: Store, gate: LegacyMcpGate, requested: string): Promise<LegacyEvidence> {
  const legacyRoot = await realpath(requested);
  const registration = await registeredLegacyMigration(store, digest(legacyRoot));
  assert(registration.origin.legacyRoot === legacyRoot, 'VERSION_CONFLICT', '迁移登记指向不同的旧目录，未移除。');
  const current = await gate.inspect(legacyRoot);
  assert(current === registration.fingerprint, 'VERSION_CONFLICT', '旧工作目录在迁移后发生了变化，需先核对迁移结果。');
  return { legacyRoot, migrationReceipt: registration.key, migrationHash: digest(registration.receipt), legacyFingerprint: current };
}
async function ownership(target: Target, legacy: LegacyEvidence): Promise<Ownership> {
  const entryPath = await realpath(target.args[0]), packageRoot = dirname(dirname(entryPath));
  assert(basename(entryPath) === 'cli.js' && basename(dirname(entryPath)) === 'dist'
    && await realpath(target.args[3]) === legacy.legacyRoot, 'LEGACY_MCP_UNRECOGNIZED', '启动入口或工作目录不属于已登记的旧桥接，未移除。');
  const bytes = await readFile(join(packageRoot, 'package.json'));
  let metadata: Record<string, unknown>;
  try { const value: unknown = JSON.parse(bytes.toString('utf8')); if (!object(value)) throw new Error(); metadata = value; }
  catch { return fail('LEGACY_MCP_UNRECOGNIZED', '旧包身份无法核对，未移除。'); }
  assert(metadata.name === '@motionharness/resolve-bridge' && object(metadata.bin) && metadata.bin['mh-bridge'] === 'dist/cli.js'
    && typeof metadata.version === 'string' && /^[0-9][0-9A-Za-z.+_-]{0,63}$/.test(metadata.version)
    && await realpath(join(packageRoot, 'dist/cli.js')) === entryPath,
  'LEGACY_MCP_UNRECOGNIZED', '启动文件没有已知旧桥接的包身份，未移除。');
  return { packageRoot, packageVersion: metadata.version, packageSha256: bytesHash(bytes), entryPath, entrySha256: await fileDigest(entryPath),
    nodePath: target.command, environmentKeys: Object.keys(target.env ?? {}).sort() };
}
async function capture(deps: LegacyMcpDependencies, adapter: CodexMcpAdapter, name: string, legacy: LegacyEvidence) {
  const context = await adapter.context(), snapshot = readCodexTarget(await adapter.readConfig(context), name);
  const target = targetConfig(snapshot.target), effective = effectiveProfile(await adapter.get(context, name), name);
  assert(digest(effective) === digest(userProfile(target)), 'CODEX_SCOPE_UNSUPPORTED', '有效 MCP 配置不同于指定用户配置，未删除任何范围的同名项。');
  const owner = await ownership(target, legacy);
  const plan: Plan = { client: 'codex', scope: 'user', workspace: await realpath(deps.store.root), serverName: name, legacy, context,
    configSha256: snapshot.fileSha256, targetFingerprint: snapshot.targetFingerprint!, remainderFingerprint: snapshot.remainderFingerprint,
    effectiveFingerprint: digest(effective), owner };
  return { plan, targetBackup: snapshot.backup };
}
const receiptLocator = (id: string) => '.scratch/legacy-mcp-' + id + '.json';
async function writeReceipt(store: Store, receipt: Receipt) {
  const directory = store.path('.scratch');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  assert(info.isDirectory() && !info.isSymbolicLink(), 'RECOVERY_CONFLICT', '退役记录目录已改变，未写入。');
  const destination = store.path(receiptLocator(receipt.previewId)), temporary = destination + '.' + randomUUID() + '.pending';
  try {
    const file = await open(temporary, 'wx', 0o600);
    try { await file.writeFile(JSON.stringify(receipt) + '\n'); await file.sync(); } finally { await file.close(); }
    await rename(temporary, destination);
    const parent = await open(directory, 'r');
    try { await parent.sync(); } finally { await parent.close(); }
  } finally { await rm(temporary, { force: true }); }
}
async function readReceipt(store: Store, id: string, fingerprint: string): Promise<Receipt> {
  let receipt: Receipt;
  try { receipt = JSON.parse(await readFile(store.path(receiptLocator(id)), 'utf8')) as Receipt; }
  catch { return fail('RECOVERY_CONFLICT', '退役预览记录缺失或损坏，未重新执行移除。'); }
  assert(receipt?.schemaVersion === 1 && receipt.previewId === id && receipt.plan?.client === 'codex' && receipt.plan.scope === 'user'
    && receipt.plan.workspace === await realpath(store.root) && receipt.fingerprint === fingerprint && digest(receipt.plan) === fingerprint
    && digest(receipt.targetBackup) === receipt.plan.targetFingerprint
    && ['prepared', 'attempted', 'removed', 'retained', 'outcome-unknown'].includes(receipt.phase),
  'RECOVERY_CONFLICT', '退役回执的身份或内容不匹配，未执行移除。');
  return receipt;
}
function result(receipt: Receipt, reused: boolean, checked: boolean) {
  const removed = receipt.phase === 'removed', retained = receipt.phase === 'retained';
  return { client: 'codex', scope: 'user', previewId: receipt.previewId, expectedPreviewFingerprint: receipt.fingerprint,
    status: receipt.phase, applied: removed, removed, serverName: receipt.plan.serverName,
    reused, historicalReceipt: !checked, currentConfigurationChecked: checked, legacyDataPreserved: true, otherScopesNotTargeted: true,
    otherConfigurationVerified: checked && (removed || retained), reconnectRequired: removed && checked, backupLocator: receiptLocator(receipt.previewId),
    message: !checked ? '这是原退役回执的历史结果；未重新检查当前配置，也未再次执行移除。'
      : removed ? '已移除该用户级旧 Bridge MCP 配置。客户端可能仍缓存旧会话，请重新连接后确认。'
      : retained ? '原用户级配置仍完整保留。本回执不会重复执行移除；可检查原因后重新预览。'
      : '配置发生了其他变化或暂时无法读回；回执已保留，未重复移除或覆盖恢复。' };
}
async function observe(store: Store, adapter: CodexMcpAdapter, receipt: Receipt) {
  try {
    const context = await adapter.context();
    assert(context.configPath === receipt.plan.context.configPath && context.configRealPath === receipt.plan.context.configRealPath
      && context.codexHome === receipt.plan.context.codexHome, 'VERSION_CONFLICT', '用户配置范围已经改变。');
    const actual = readCodexTarget(await adapter.readConfig(context), receipt.plan.serverName);
    receipt.phase = actual.target === undefined && actual.remainderFingerprint === receipt.plan.remainderFingerprint ? 'removed'
      : actual.targetFingerprint === receipt.plan.targetFingerprint && actual.fileSha256 === receipt.plan.configSha256 ? 'retained'
      : 'outcome-unknown';
  } catch { receipt.phase = 'outcome-unknown'; }
  await writeReceipt(store, receipt);
}

/** One local, synchronous maintenance action. Codex is the only configuration
 * writer. An attempted receipt is observed, never used to invoke remove twice. */
export async function retireLegacyMcp(input: unknown, deps: LegacyMcpDependencies) {
  const parsed = legacyRetireMcpSchema.safeParse(input);
  if (!parsed.success) return fail('INVALID_REQUEST', '退役请求不完整或包含未支持字段。');
  const request = parsed.data, adapter = deps.adapter ?? codexMcpAdapter();
  if (!request.apply) {
    if (request.client !== 'codex') return { supported: false, canApply: false, applied: false, preserved: true, client: request.client,
      reason: { code: 'MCP_CLIENT_UNSUPPORTED', message: '当前只支持 Codex 用户级配置，其他客户端保持原样。' } };
    try {
      const legacy = await legacyEvidence(deps.store, deps.gate, request.legacyWorkspace);
      const captured = await capture(deps, adapter, request.serverName, legacy), fingerprint = digest(captured.plan);
      const receipt: Receipt = { schemaVersion: 1, previewId: randomUUID(), fingerprint, ...captured, phase: 'prepared' };
      await writeReceipt(deps.store, receipt);
      return { supported: true, canApply: true, applied: false, client: 'codex', scope: 'user', previewId: receipt.previewId,
        expectedPreviewFingerprint: fingerprint, serverName: request.serverName, legacyWorkspace: legacy.legacyRoot,
        configPath: captured.plan.context.configPath, codex: { executable: captured.plan.context.executable, version: captured.plan.context.version },
        target: { packageRoot: captured.plan.owner.packageRoot, packageVersion: captured.plan.owner.packageVersion,
          entryPath: captured.plan.owner.entryPath, environmentKeys: captured.plan.owner.environmentKeys },
        remove: { command: captured.plan.context.executable, args: ['mcp', 'remove', request.serverName] },
        backupLocator: receiptLocator(receipt.previewId), legacyDataPreserved: true, otherScopesPreserved: true,
        message: '仅移除这条已验证的用户级旧 Bridge MCP 配置；旧包、工作目录和其他 MCP 配置保留。' };
    } catch (error) {
      return { supported: true, canApply: false, applied: false, preserved: true, client: 'codex', scope: 'user',
        reason: { code: safeCode(error), message: '无法确认该用户级配置及旧桥接迁移状态，原配置已保留。' } };
    }
  }
  try {
    return await deps.store.withLock('legacy-mcp-' + request.previewId, async () => {
      const receipt = await readReceipt(deps.store, request.previewId, request.expectedPreviewFingerprint);
      if (receipt.phase === 'removed' || receipt.phase === 'retained') return result(receipt, true, false);
      if (receipt.phase !== 'prepared') { await observe(deps.store, adapter, receipt); return result(receipt, true, true); }
      return deps.gate.withIdle(receipt.plan.legacy.legacyRoot, receipt.plan.legacy.legacyFingerprint, async () => {
        const legacy = await legacyEvidence(deps.store, deps.gate, receipt.plan.legacy.legacyRoot);
        const current = await capture(deps, adapter, receipt.plan.serverName, legacy);
        assert(digest(current.plan) === receipt.fingerprint, 'VERSION_CONFLICT', '预览后的配置、旧包、工具位置或迁移登记已改变，请重新预览。');
        receipt.phase = 'attempted';
        await writeReceipt(deps.store, receipt);
        try { await adapter.remove(current.plan.context, receipt.plan.serverName); }
        catch { /* No raw stdout/stderr or adapter error text enters the receipt. */ }
        await observe(deps.store, adapter, receipt);
        return result(receipt, false, true);
      });
    }, 0);
  } catch (error) {
    return fail(safeCode(error), '退役操作未能确认完成，请保留并核对原 previewId；不要重新提交移除。');
  }
}
