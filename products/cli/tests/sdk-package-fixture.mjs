import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { command } from './fixtures/registry.mjs';

export async function packSdk(directory) {
  const result = JSON.parse(await command('pnpm', ['--config.ignore-scripts=true', 'pack', '--json', '--pack-destination', directory], {
    cwd: fileURLToPath(new URL('../../sdk/', import.meta.url)),
  }));
  return resolve(directory, result.filename);
}
