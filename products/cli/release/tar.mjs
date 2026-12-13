import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { runPool } from './dependencies.mjs';
import { writeTarGzEntries } from './github-release-assets.mjs';

const gunzipAsync = promisify(gunzip);

export async function writeTar(root, files, output, { level = 6 } = {}) {
  const contents = await runPool(files, 64, file => readFile(join(root, file.path)));
  await writeTarGzEntries(files.map((file, index) => ({ path: file.path, mode: file.mode, bytes: contents[index] })), output, { level });
}

export async function extractTar(archive, directory) {
  const tar = await gunzipAsync(await readFile(archive));
  const text = (header, start, size) => header.subarray(start, start + size).toString().split('\0')[0];
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512); if (header.every(b => b === 0)) break;
    const size = parseInt(text(header, 124, 12).trim(), 8);
    const prefix = text(header, 345, 155), name = (prefix ? prefix + '/' : '') + text(header, 0, 100);
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length || name.startsWith('/') || /[\\:\0]/.test(name) || name.split('/').some(p => p === '..' || p === '')) throw new Error('Unsafe local tar entry');
    if (![0, 48, 53].includes(header[156])) throw new Error('Unexpected local tar entry type');
    const path = join(directory, name);
    if (header[156] === 53) await mkdir(path, { recursive: true });
    else { await mkdir(dirname(path), { recursive: true }); await writeFile(path, tar.subarray(offset + 512, offset + 512 + size), { flag: 'wx', mode: parseInt(text(header, 100, 8), 8) }); }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
}
