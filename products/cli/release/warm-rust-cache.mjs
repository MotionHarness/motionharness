import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command, cleanEnvironment } from './process.mjs';
import { baseRustEnvironment, normalizeRustSourceMtimes, pruneCargoTargetForCache } from './rust-env.mjs';

const cliRoot = await realpath(fileURLToPath(new URL('../', import.meta.url)));
const workspace = resolve(cliRoot, '../..');
const args = process.argv.slice(2);
let target, pruneOnly = false;
for (let index = 0; index < args.length; index++) {
  if (args[index] === '--target') target = args[++index];
  else if (args[index] === '--prune-only') pruneOnly = true;
  else throw new Error(`Unknown warm-rust-cache option: ${args[index]}`);
}
if (!target) throw new Error('Usage: node warm-rust-cache.mjs --target <triple> [--prune-only]');

const env = cleanEnvironment();
const { cargoTarget, rustEnv } = baseRustEnvironment(workspace, cliRoot, env);
if (!pruneOnly) {
  await normalizeRustSourceMtimes(workspace);
  const cargo = process.env.MH_CARGO || 'cargo';
  await command(cargo, [
    'build', '--release', '--locked', '-p', 'mh-cli-core',
    '--target', target, '--manifest-path', resolve(cliRoot, 'Cargo.toml'),
  ], { cwd: workspace, env: rustEnv, timeoutMs: 1800000 });
}
await pruneCargoTargetForCache(cargoTarget, target);
