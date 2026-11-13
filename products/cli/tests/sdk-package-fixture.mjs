import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { command } from './fixtures/registry.mjs';

// Use pnpm's actual artifact name; version bumps must not strand browser/export
// verification on a tarball filename from an earlier SDK release.
// Workspace checks build the SDK first. Skip prepack here so a browser gate does
// not clear shared dist files while another local session is using them.
export async function packSdk(directory) {
  const result = JSON.parse(await command('pnpm', ['--config.ignore-scripts=true', 'pack', '--json', '--pack-destination', directory], {
    cwd: fileURLToPath(new URL('../../sdk/', import.meta.url)),
  }));
  return resolve(directory, result.filename);
}
