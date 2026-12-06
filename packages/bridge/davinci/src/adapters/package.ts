import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { Unzip, UnzipInflate } from 'fflate';
import { z } from 'zod';
import { assert } from '../core/errors.js';
import { digest } from '../core/hash.js';

const manifestFiles = z.array(z.object({ path: z.string(), size: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }));
const manifestSchema = z.union([
  z.object({ format: z.enum(['mh-react-project', 'vmg-react-project']), version: z.literal(1), files: manifestFiles }),
  z.object({ format: z.literal('mh-project'), version: z.literal(2), projectType: z.enum(['standard', 'pro']), files: manifestFiles }),
]);
export function documentContent(document: Record<string, unknown>) {
  const { revision: _revision, ...content } = document;
  return content;
}

/** Inspect the public .vmg export, without extracting or reading MotionHarness's private store. */
export async function inspectPackage(path: string) {
  const entries = new Map<string, { size: number; sha256: string }>();
  const json = new Map<string, Buffer[]>();
  let total = 0, failure: Error | undefined;
  const unzip = new Unzip(file => {
    try {
      assert(!entries.has(file.name) && !file.name.startsWith('/') && !file.name.split('/').some(p => p === '..' || p === '') && !file.name.includes('\\'), 'INVALID_PACKAGE', '工程包存在重复或不规范路径。');
      const entry = { size: 0, sha256: '' }, hash = createHash('sha256');
      entries.set(file.name, entry);
      const capture = ['manifest.json', 'work/document.json'].includes(file.name);
      if (capture) json.set(file.name, []);
      file.ondata = (error, chunk, final) => {
        if (failure) return;
        try {
          if (error) throw error;
          total += chunk.length; entry.size += chunk.length;
          assert(total <= 8 * 1024 ** 3 && (!capture || entry.size <= 32 * 1024 ** 2), 'PACKAGE_TOO_LARGE', '工程包超过受支持的完整校验大小。');
          hash.update(chunk);
          if (capture) json.get(file.name)!.push(Buffer.from(chunk));
          if (final) entry.sha256 = hash.digest('hex');
        } catch (error) { failure = error as Error; file.terminate(); }
      };
      file.start();
    } catch (error) { failure = error as Error; }
  });
  unzip.register(UnzipInflate);
  for await (const chunk of createReadStream(path)) {
    if (failure) throw failure;
    unzip.push(chunk as Buffer);
  }
  unzip.push(new Uint8Array(), true);
  if (failure) throw failure;
  const parse = (name: string) => {
    assert(json.has(name), 'INVALID_PACKAGE', '工程包缺少公开清单或作品数据。', { name });
    return JSON.parse(Buffer.concat(json.get(name)!).toString('utf8'));
  };
  const manifest = manifestSchema.parse(parse('manifest.json'));
  assert(entries.size === manifest.files.length + 1 && new Set(manifest.files.map(f => f.path)).size === manifest.files.length, 'INVALID_PACKAGE', '工程包清单覆盖不完整或重复。');
  for (const entry of manifest.files) {
    const actual = entries.get(entry.path);
    const original = /^originals\/([a-f0-9]{64})$/.exec(entry.path);
    assert((entry.path.startsWith('work/') || original?.[1] === entry.sha256) && actual?.size === entry.size && actual.sha256 === entry.sha256, 'INVALID_PACKAGE', '工程包文件校验失败。', { path: entry.path });
  }
  const document = documentContent(parse('work/document.json'));
  const files = manifest.files.filter(f => f.path !== 'work/.gitignore').map(f => ({ path: f.path, sha256: f.path === 'work/document.json' ? digest(document).slice(7) : f.sha256 })).sort((a, b) => a.path.localeCompare(b.path));
  return { contentHash: digest(files), documentHash: digest(document), fileCount: files.length, scheme: 'public-vmg-v1' as const };
}
