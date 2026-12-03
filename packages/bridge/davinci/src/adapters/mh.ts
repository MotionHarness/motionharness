import { mkdtemp, mkdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { release } from 'node:os';
import { z } from 'zod';
import { accessSync, constants, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { assert, BridgeError } from '../core/errors.js';
import { digest } from '../core/hash.js';
import type { Observation, OutputSpec } from '../core/model.js';
import { parseJson, run } from './process.js';
import { documentContent, inspectPackage } from './package.js';

const settingsSchema = z.object({ width: z.number().int().positive(), height: z.number().int().positive(), fps: z.number().positive(), duration: z.number().positive() });
const inspectBase = z.object({
  sourceHash: z.string().min(1), sourceCurrent: z.boolean(), preparing: z.boolean().optional(),
  sourceAssets: z.array(z.object({ $asset: z.string(), kind: z.string() }).passthrough()),
  error: z.unknown().optional(), migration: z.unknown().optional(), documentConflict: z.unknown().optional(),
  lifecycle: z.object({ saveError: z.unknown().optional() }).optional(),
}).passthrough();
const documentBase = z.object({ title: z.string().optional(), settings: settingsSchema }).passthrough();
const inspectSchema = z.union([
  inspectBase.extend({ projectType: z.literal('standard'), document: documentBase.extend({ audio: z.array(z.unknown()) }) }),
  inspectBase.extend({ projectType: z.literal('pro').optional(),
    document: documentBase.extend({ instances: z.record(z.string(), z.object({ componentId: z.string() }).passthrough()) }),
    schema: z.object({ components: z.record(z.string(), z.object({ audio: z.unknown().optional() }).passthrough()) }).passthrough() }),
]);

export async function dependencyHash(project: string, required: boolean) {
  const read = (name: string) => readFile(join(project, name), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    if (!required) return null;
    // A Pro project needs its dependency files; say so instead of surfacing a raw ENOENT.
    throw new BridgeError('SOURCE_MISSING', `MotionHarness Pro 工程缺少 ${name}。`, 'inspect', false, { file: name }, '指定完整的 MotionHarness 工程目录；通过公开 mh unpack 恢复工程。');
  });
  const [manifest, lock] = await Promise.all([read('package.json'), read('pnpm-lock.yaml')]);
  return digest({ manifest, lock });
}

export function defaultMhExecutable() {
  if (process.env.MH_BRIDGE_MH) return process.env.MH_BRIDGE_MH;
  // Resolve the public CLI installed beside Bridge before falling back to PATH.
  // Only its package metadata is read; all MotionHarness operations still use its binary.
  try {
    const manifest = createRequire(import.meta.url).resolve('@motionharness/cli/package.json');
    const metadata = JSON.parse(readFileSync(manifest, 'utf8')) as { bin?: string | { mh?: string } };
    const bin = typeof metadata.bin === 'string' ? metadata.bin : metadata.bin?.mh;
    if (bin) { const executable = resolve(dirname(manifest), bin); accessSync(executable, constants.X_OK); return executable; }
  } catch { /* A source checkout may have only the external public CLI. */ }
  return 'mh';
}

const renderStatusSchema = z.object({
  id: z.string(), phase: z.literal('completed'), locked: z.literal(false), saved: z.literal(true),
  // Observed 0.0.20 Three.js renders also report successful browser termination.
  // Saved output, completed frames and an unlocked matching job remain required.
  cleanup: z.enum(['scene-complete', 'browser-terminated']),
});

function parseInspect(raw: unknown) {
  const parsed = inspectSchema.safeParse(raw);
  if (!parsed.success) throw new BridgeError('MH_CONTRACT_UNSUPPORTED', 'mh inspect 返回的公共字段不符合已实现的适配契约。', 'inspect', false, { issues: parsed.error.issues });
  return parsed.data;
}

export function observeState(raw: unknown, cliVersion: string, sdkVersion: string, dependencies: string): Observation {
  return observe(parseInspect(raw), cliVersion, sdkVersion, dependencies);
}

function observe(data: z.infer<typeof inspectSchema>, cliVersion: string, sdkVersion: string, dependencyHash: string): Observation {
  assert(data.sourceCurrent && !data.preparing && !data.error && !data.migration && !data.documentConflict && !data.lifecycle?.saveError, 'BUILD_FAILED', 'MotionHarness 源码、构建、保存或迁移状态尚未就绪。', { sourceCurrent: data.sourceCurrent, preparing: data.preparing, diagnostic: data.error, migration: data.migration, documentConflict: data.documentConflict, saveError: data.lifecycle?.saveError });
  const { revision: _revision, ...document } = data.document;
  const assets = data.sourceAssets.map(a => ({ hash: a.$asset, kind: a.kind })).sort((a, b) => a.hash.localeCompare(b.hash));
  const audioPresent = data.projectType === 'standard' ? data.document.audio.length > 0
    : Object.values(data.document.instances).some(instance => data.schema.components[instance.componentId]?.audio != null);
  return {
    contentVersion: digest({ scheme: 'public-observation-v1', sourceHash: data.sourceHash, document, assets, cliVersion, sdkVersion, dependencyHash }),
    coverage: 'observed-public-state', cliVersion, sdkVersion, settings: data.document.settings, audioPresent, observedAt: new Date().toISOString(),
    ...(data.document.title?.trim() ? { projectTitle: data.document.title.trim() } : {}),
  };
}

export class MhAdapter {
  private readonly videoAudio = new Map<string, boolean>();
  constructor(readonly executable = defaultMhExecutable()) {}
  async projectPath(path: string) {
    try {
      const resolved = await realpath(path);
      assert((await stat(resolved)).isDirectory(), 'SOURCE_MISSING', '工程位置不是目录。');
      await stat(join(resolved, 'mh.json')).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return stat(join(resolved, 'vmg.json'));
      });
      return resolved;
    } catch (error) {
      if (error instanceof BridgeError) throw error;
      throw new BridgeError('SOURCE_MISSING', 'MotionHarness 工程目录或工程配置不存在。', 'inspect', false, {}, '指定完整的 MotionHarness 工程目录；通过公开 mh unpack 恢复工程。');
    }
  }
  async json(args: string[], project?: string, signal?: AbortSignal, timeoutMs?: number) {
    try {
      const result = await run(this.executable, [...args, ...(project ? ['--project', project] : [])], { signal, timeoutMs });
      return parseJson(result.stdout);
    } catch (error) {
      if (error instanceof BridgeError && String(error.details.stderr).includes('incompatible with this CLI')) {
        throw new BridgeError('MH_DAEMON_VERSION_CONFLICT', 'MotionHarness CLI 与当前运行的 daemon 版本不一致，未停止现有会话。', 'mh', false, { executable: this.executable, diagnostic: error.details.stderr }, '使用与当前宿主匹配的主 MotionHarness CLI；如需重启对应 daemon，先保存并处理现有会话，桥接不会自动停止它们。');
      }
      throw error;
    }
  }
  async version() { return (await run(this.executable, ['--version'])).stdout.trim(); }
  async capabilities() {
    const [version, doctor, capabilities] = await Promise.all([this.version(), this.json(['doctor']), this.json(['capabilities'])]);
    const runtime = await this.json(['daemon', 'status']).then(() => ({ available: true }), error => ({ available: false, code: error instanceof BridgeError ? error.code : 'MH_RUNTIME_UNAVAILABLE', message: error instanceof Error ? error.message : String(error) }));
    const actions = z.object({ actions: z.array(z.object({ id: z.string() }).passthrough()) }).parse(capabilities).actions;
    const required = ['inspect', 'render.plan', 'render.status', 'preview'];
    return { version, doctor, runtime, requiredCommands: required.map(id => ({ id, present: actions.some(a => a.id === id) })), compatibility: 'public package evidence, matching CLI/SDK and verified host identity' };
  }
  async inspect(path: string): Promise<Observation> {
    const project = await this.projectPath(path);
    const inspect = () => this.json(['inspect', '--view', 'full'], project);
    const [initial, doctor, version] = await Promise.all([
      inspect(), this.json(['doctor'], project), this.version(),
    ]);
    let state = initial;
    for (let attempt = 0; attempt < 50; attempt++) {
      const status = state as { preparing?: boolean; buildsInFlight?: number; sourceCurrent?: boolean; error?: unknown };
      if (!status.preparing && !status.buildsInFlight && status.sourceCurrent) break;
      await new Promise(resolve => setTimeout(resolve, 100));
      state = await inspect();
    }
    const observed = parseInspect(state);
    const d = doctor as { project?: { sdk?: { version?: string }; dependencies?: { required?: boolean; prepared?: boolean } } };
    const standard = observed.projectType === 'standard';
    const needsDependencies = !standard || d.project?.dependencies?.required !== false;
    // Preserve unknown SDK coverage rather than claiming that host SDK == project SDK.
    const sdkVersion = standard ? 'not-required' : d.project?.sdk?.version ?? 'unknown-project-sdk';
    const observation = observe(observed, version, sdkVersion, await dependencyHash(project, needsDependencies));
    const references = new Map<string, string>();
    const collect = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      const object = value as Record<string, unknown>;
      if (typeof object.$asset === 'string' && (object.kind === 'audio' || object.kind === 'video')) references.set(object.$asset, object.kind);
      for (const child of Object.values(object)) collect(child);
    };
    // assetLibrary also holds intentionally retained, unused originals. Only live
    // instance values and source imports participate in audio support checks.
    if (observed.projectType !== 'standard') collect(observed.document.instances);
    collect(observed.sourceAssets);
    for (const [hash, kind] of references) {
      if (kind === 'audio') { observation.audioPresent = true; continue; }
      if (!this.videoAudio.has(hash)) {
        const info = z.object({ kind: z.literal('video'), streams: z.array(z.unknown()) }).parse(await this.json(['asset', 'info', hash], project));
        this.videoAudio.set(hash, info.streams.length > 0);
      }
      if (this.videoAudio.get(hash)) observation.audioPresent = true;
    }
    const cliVersion = version.split(/\s+/).at(-1)!;
    const runtimeInfo = doctor as { resources?: { payloadSha256?: string }; host?: { versions?: Record<string,string> }; environment?: Record<string,string> };
    const hostIdentity = await this.json(['bridge', 'davinci', 'runtime-identity']).then(value => z.object({ sha256: z.string().min(1) }).parse(value).sha256).catch(() => undefined);
    const payload = runtimeInfo.resources?.payloadSha256 ?? hostIdentity;
    if ((standard ? d.project?.dependencies?.prepared !== true : cliVersion !== sdkVersion) || !payload) return observation;
    const scratch = process.env.MH_BRIDGE_SCRATCH ?? join(project, '.tmp', 'bridge-davinci');
    await mkdir(scratch, { recursive: true, mode: 0o700 });
    const directory = await mkdtemp(join(scratch, 'public-package-'));
    try {
      const output = join(directory, 'current.vmg');
      await this.json(['pack', output], project);
      const evidence = await inspectPackage(output);
      const after = await inspect();
      const latest = observeState(after, version, sdkVersion, await dependencyHash(project, needsDependencies));
      assert(latest.contentVersion === observation.contentVersion && evidence.documentHash === digest(documentContent(observed.document)), 'VERSION_CONFLICT', '公开工程打包期间内容发生变化，无法固定版本。');
      const runtime = z.object({ host: z.object({ versions: z.record(z.string(), z.string()) }), environment: z.record(z.string(), z.string()) }).parse(doctor);
      const daemon = z.object({ running: z.literal(true), instanceId: z.string(), hostIdentity: z.string().nullish(), version: z.literal(cliVersion), sessions: z.array(z.object({ directory: z.string(), sessionId: z.string() }).passthrough()) }).parse(await this.json(['daemon', 'status']));
      if (!hostIdentity || daemon.hostIdentity !== hostIdentity) return observation;
      const session = daemon.sessions.find(s => s.directory === project);
      assert(session, 'VERSION_UNVERIFIED', '公开 daemon 状态没有当前工程会话。');
      const toolchain = { payload, versions: runtime.host.versions, environment: runtime.environment, platform: process.platform, architecture: process.arch, os: release() };
      const runtimeIdentity = digest({ ...toolchain, hostIdentity });
      return { ...observation, coverage: 'public-package-v1', packageEvidence: evidence,
        contentVersion: digest({ scheme: 'public-package-observation-v1', observation: observation.contentVersion, package: evidence.contentHash, toolchain }),
        runtimeIdentity, sessionIdentity: digest({ runtimeIdentity, daemonInstanceId: daemon.instanceId, sessionId: session.sessionId }) };
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
  async openStudio(path: string) { return this.json(['open', '--browser'], await this.projectPath(path)); }
  async plan(path: string, spec: OutputSpec, sourceDuration?: number) {
    const plan = await this.json(['render', 'plan', '--json', JSON.stringify(this.renderOptions(spec, sourceDuration))], path);
    const result = z.object({ frameCount: z.number().int().positive(), request: z.object({ width: z.number(), height: z.number(), fps: z.number(), start: z.number(), duration: z.number() }).passthrough() }).parse(plan);
    assert(result.frameCount === spec.frameCount, 'OUTPUT_SPEC_MISMATCH', 'MotionHarness 采样计划帧数与桥接请求不一致。');
    return result;
  }
  renderOptions(spec: OutputSpec, sourceDuration?: number) {
    return { format: spec.format ?? 'mp4', codec: spec.codec ?? (spec.format === 'mov' ? 'prores-4444' : 'h264'), alpha: spec.alpha, width: spec.width, height: spec.height, fps: spec.fps.num / spec.fps.den,
      start: spec.startFrame * spec.fps.den / spec.fps.num, duration: Math.min(spec.frameCount * spec.fps.den / spec.fps.num, sourceDuration === undefined ? Infinity : sourceDuration - spec.startFrame * spec.fps.den / spec.fps.num), quality: spec.quality };
  }
  async render(path: string, output: string, spec: OutputSpec, signal: AbortSignal, sourceDuration?: number, taskId?: string) {
    const args = ['render', output, '--json', JSON.stringify(this.renderOptions(spec, sourceDuration)), ...(taskId ? ['--owner', `bridge-davinci:${taskId}`] : [])];
    let rendered: unknown;
    try { rendered = await this.json(args, path, signal, 12 * 60 * 60 * 1000); }
    catch (error) {
      let diagnostic: unknown;
      if (error instanceof BridgeError && error.code === 'PROCESS_FAILED') {
        try { diagnostic = JSON.parse(String(error.details.stderr)); } catch { /* Preserve unrecognized process failures. */ }
      }
      if (taskId && z.object({ error: z.literal('Workspace inputs changed during export') }).safeParse(diagnostic).success) {
        // A failed command alone cannot identify the host's current render.
        // Read back only our task's terminal, unsaved export before explaining it.
        const stopped = z.object({ id: z.string(), owner: z.literal(`bridge-davinci:${taskId}`),
          phase: z.enum(['failed', 'cancelled']), locked: z.literal(false), saved: z.literal(false),
          error: z.literal('Workspace inputs changed during export') }).safeParse(await this.json(['render', 'status'], path).catch(() => null));
        if (stopped.success) throw new BridgeError('VERSION_CONFLICT', '渲染期间工程内容已改变，本次渲染未应用到达芬奇。', 'render', false,
          { taskId, renderId: stopped.data.id }, '等待当前工程保存完成，重新确认并更新到达芬奇。');
      }
      throw error;
    }
    const result = z.object({ id: z.string(), rendered: z.literal(true), saved: z.literal(true), output: z.string(), format: z.enum(['mp4','mov']), progress: z.object({ completed: z.number(), total: z.number() }) }).parse(rendered);
    assert(result.format === (spec.format ?? 'mp4'), 'RENDER_RECEIPT_MISMATCH', '导出文件格式与请求不一致。');
    const checked = renderStatusSchema.safeParse(await this.json(['render', 'status'], path));
    if (!checked.success) throw new BridgeError('MH_RENDER_STATUS_UNVERIFIED', 'MotionHarness 未确认本次渲染已完成、保存并释放资源。', 'render', false, { issues: checked.error.issues }, '保留原任务和产物，通过公开 mh render status 核对状态；未核实前不将文件标记为已验证版本。');
    const status = checked.data;
    assert(status.id === result.id && result.output === output && result.progress.completed === spec.frameCount && result.progress.total === spec.frameCount, 'RENDER_RECEIPT_MISMATCH', 'MotionHarness 渲染回执、完成状态或帧数不属于本次请求。');
    return { ...result, status };
  }
  async pack(path: string, output: string) { return this.json(['pack', output], await this.projectPath(path)); }
  async unpack(input: string, directory: string, signal?: AbortSignal) { return this.json(['unpack', input, directory], undefined, signal, 600000); }
  async renderStatus(path: string) { const raw = await this.json(['render', 'status'], path) as Record<string, unknown>; const { preview: _preview, owner: _owner, ...status } = raw ?? {}; return status; }
  async preview(path: string, time: number, output: string) { return this.json(['preview', '--time', String(time), '--output', output], await this.projectPath(path), undefined, 180000); }
}
