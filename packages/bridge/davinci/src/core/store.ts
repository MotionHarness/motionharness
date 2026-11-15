import { mkdir, readFile, realpath, rename, open, rm, copyFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import lockfile from 'proper-lockfile';
import { BridgeError } from './errors.js';
import { fileDigest } from './hash.js';
import type { Artifact, Binding, Catalog } from './model.js';

export class Store {
  root: string;
  constructor(root: string) { this.root = resolve(root); }
  path(locator: string) { return resolve(this.root, locator); }
  locate(path: string) { return relative(this.root, resolve(path)) || '.'; }
  artifactPath(locator: string) {
    const path = this.path(locator);
    const rel = relative(this.path('artifacts'), path);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) throw new BridgeError('INVALID_ARTIFACT_PATH', '产物必须位于工作目录的 artifacts 内。');
    return path;
  }
  bindingPath(binding: Pick<Binding, 'id' | 'mediaRelativePath'>, artifact: Artifact) {
    if (binding.mediaRelativePath && binding.mediaRelativePath !== this.stableLocator(binding.id, artifact))
      throw new BridgeError('INVALID_ARTIFACT_PATH', '固定视频路径与关联身份不一致。');
    return this.artifactPath(binding.mediaRelativePath ?? artifact.relativePath);
  }
  stableLocator(bindingId: string, artifact: Artifact) {
    if (!/^binding-[a-zA-Z0-9-]+$/.test(bindingId)) throw new BridgeError('INVALID_ARGUMENT', '关联 ID 无效。');
    return `artifacts/media/${bindingId}/${artifact.relativePath.split('/').at(-1)}`;
  }
  /** New imports get their own file; never hard-link mutable playback to history. */
  async createPlayback(bindingId: string, artifact: Artifact) {
    const locator = this.stableLocator(bindingId, artifact), output = this.artifactPath(locator);
    await mkdir(resolve(output, '..'), { recursive: true });
    const existing = await fileDigest(output).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (existing === artifact.sha256) return locator;
    if (existing !== null) throw new BridgeError('ARTIFACT_CHANGED', '固定视频位置已有不同内容，未覆盖。');
    const pending = `${output}.${randomUUID()}.pending`;
    try {
      await copyFile(this.artifactPath(artifact.relativePath), pending);
      if (await fileDigest(pending) !== artifact.sha256) throw new BridgeError('ARTIFACT_CHANGED', '视频副本与历史产物不同。');
      const handle = await open(pending, 'r'); try { await handle.sync(); } finally { await handle.close(); }
      await rename(pending, output);
    } finally { await rm(pending, { force: true }); }
    return locator;
  }
  async initialize() {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    this.root = await realpath(this.root);
    await mkdir(this.path('artifacts'), { recursive: true });
    await mkdir(this.path('locks'), { recursive: true });
    await mkdir(this.path('logs'), { recursive: true, mode: 0o700 });
  }
  async withLock<T>(name: string, action: () => Promise<T>, retries = 100): Promise<T> {
    await this.initialize();
    const release = await lockfile.lock(this.path(`locks/${name}`), { realpath: false, stale: 15000, update: 3000, retries: { retries, minTimeout: 20, maxTimeout: 200, factor: 1.1 } });
    try { return await action(); } finally { await release(); }
  }
  async read(): Promise<Catalog> {
    try {
      const data = JSON.parse(await readFile(this.path('catalog.json'), 'utf8')) as Catalog;
      if (data.schemaVersion !== 1 || !data.sources || !data.bindings || !data.jobs || !data.artifacts || !data.idempotency) throw new BridgeError('CATALOG_SCHEMA_UNSUPPORTED', '清单版本不受支持，原文件已保留。');
      return data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      return { schemaVersion: 1, revision: 0, sources: {}, bindings: {}, artifacts: {}, jobs: {}, idempotency: {} };
    }
  }
  async mutate<T>(action: (catalog: Catalog) => T | Promise<T>): Promise<T> {
    return this.withLock('catalog', async () => {
      const catalog = await this.read();
      const result = await action(catalog);
      catalog.revision++;
      const temp = this.path(`.catalog-${randomUUID()}.tmp`);
      try {
        const handle = await open(temp, 'wx', 0o600);
        try { await handle.writeFile(JSON.stringify(catalog, null, 2) + '\n'); await handle.sync(); } finally { await handle.close(); }
        await rename(temp, this.path('catalog.json'));
        const directory = await open(this.root, 'r');
        try { await directory.sync(); } finally { await directory.close(); }
      } finally { await rm(temp, { force: true }); }
      return structuredClone(result);
    });
  }
}
