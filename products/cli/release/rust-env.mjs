import { createHash } from 'node:crypto';
import { readdir, readFile, rm, stat, utimes } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const rustCoreSourcePaths = [
  'products/cli/core',
  'packages/edit-kernel',
  'packages/managed-assets',
  'packages/project-store',
  'packages/frame-runtime',
  'packages/scene-builder',
  'packages/studio/src/styles',
  'packages/ui/src/styles',
  'packages/ui/src/lib/network-ball.js',
  'products/cli/release/software-update.mjs',
];

async function normalizeEntryMtime(fullPath) {
  let info;
  try { info = await stat(fullPath); } catch { return; }
  if (info.isDirectory()) {
    const entries = await readdir(fullPath, { withFileTypes: true });
    await Promise.all(entries.map(entry => {
      if (entry.name === 'target' || entry.name === 'node_modules') return;
      return normalizeEntryMtime(join(fullPath, entry.name));
    }));
  } else if (info.isFile()) {
    const digest = createHash('sha256').update(await readFile(fullPath)).digest();
    const epoch = 1600000000 + (digest.readUInt32BE(0) % 100000000);
    await utimes(fullPath, epoch, epoch);
  }
}

export async function normalizeRustSourceMtimes(workspace) {
  await Promise.all(rustCoreSourcePaths.map(rel => normalizeEntryMtime(join(workspace, rel))));
}

export function baseRustEnvironment(workspace, cliRoot, env) {
  if (env.RUSTFLAGS && !env.CARGO_ENCODED_RUSTFLAGS) {
    throw new Error('Use CARGO_ENCODED_RUSTFLAGS so custom flags and path remapping remain unambiguous');
  }
  const flags = env.CARGO_ENCODED_RUSTFLAGS?.split('\x1f').filter(Boolean) ?? [];
  for (const [source, target] of [
    [workspace, 'mh-build'],
    [process.env.CARGO_HOME || join(homedir(), '.cargo'), 'cargo'],
    [process.env.RUSTUP_HOME || join(homedir(), '.rustup'), 'rustup'],
    [join(workspace, '.tmp'), 'mh-resources'],
  ]) {
    flags.push(`--remap-path-prefix=${source}=${target}`);
  }
  const cargoTarget = resolve(env.CARGO_TARGET_DIR || join(cliRoot, 'target'));
  const rustEnv = {
    ...env,
    CARGO_TARGET_DIR: cargoTarget,
    CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f'),
  };
  delete rustEnv.RUSTFLAGS;
  return { cargoTarget, rustEnv };
}

export async function pruneCargoTargetForCache(cargoTarget, targetTriple) {
  const dirs = [
    join(cargoTarget, 'release'),
    ...(targetTriple ? [join(cargoTarget, targetTriple, 'release')] : []),
  ];
  for (const dir of dirs) {
    for (const sub of ['incremental', 'examples', 'MotionHarness', 'MotionHarness.exe', 'MotionHarness.d', 'MotionHarness.pdb']) {
      await rm(join(dir, sub), { recursive: true, force: true });
    }
    for (const sub of ['deps', 'build', '.fingerprint']) {
      const folder = join(dir, sub);
      let entries;
      try { entries = await readdir(folder); } catch { continue; }
      for (const name of entries) {
        if (/^(?:MotionHarness|mh[-_]cli)(?:[.-]|$)/.test(name) && !/^mh[-_]cli[-_]core(?:[.-]|$)/.test(name)) {
          await rm(join(folder, name), { recursive: true, force: true });
        }
      }
    }
  }
}
