#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const platforms = Object.freeze({
  'darwin-arm64': '@motionharness/cli-darwin-arm64',
  'darwin-x64': '@motionharness/cli-darwin-x64',
  'win32-x64': '@motionharness/cli-win32-x64',
  'linux-x64': '@motionharness/cli-linux-x64',
  'linux-arm64': '@motionharness/cli-linux-arm64',
});

export const mediaPlatforms = Object.freeze({
  'darwin-arm64': '@motionharness/media-darwin-arm64',
  'darwin-x64': '@motionharness/media-darwin-x64',
  'win32-x64': '@motionharness/media-win32-x64',
});

export function resolveBinary(packageJson, platform = process.platform, arch = process.arch) {
  const entry = JSON.parse(readFileSync(packageJson, 'utf8'));
  const supported = Object.keys(platforms).filter(id => Object.hasOwn(entry.optionalDependencies ?? {}, platforms[id]));
  const name = platforms[`${platform}-${arch}`];
  if (!name || !supported.includes(`${platform}-${arch}`)) {
    throw new Error(`MotionHarness ${entry.version} does not support ${platform}-${arch}. Supported platforms for this version: ${supported.join(', ') || 'none'}. Install a version that includes your platform.`);
  }
  let manifestPath, installed;
  try {
    manifestPath = createRequire(packageJson).resolve(`${name}/package.json`);
    installed = JSON.parse(readFileSync(manifestPath, 'utf8'));
  }
  catch (error) {
    if (!['MODULE_NOT_FOUND', 'ENOENT'].includes(error.code)) throw error;
    throw new Error(`Missing ${name}@${entry.version}. Reinstall @motionharness/cli with optional dependencies enabled (npm install -g @motionharness/cli@${entry.version} --include=optional).`);
  }
  if (installed.name !== name || installed.version !== entry.version || entry.optionalDependencies?.[name] !== entry.version)
    throw new Error(`MotionHarness platform package version mismatch: expected ${name}@${entry.version}, found ${installed.name}@${installed.version}. Reinstall @motionharness/cli.`);
  return join(dirname(manifestPath), 'bin', platform==='win32'?'MotionHarness.exe':'MotionHarness');
}

export function resolveMediaRoot(packageJson, platform = process.platform, arch = process.arch) {
  const entry = JSON.parse(readFileSync(packageJson, 'utf8'));
  const name = mediaPlatforms[`${platform}-${arch}`];
  const expectedVersion = name ? entry.optionalDependencies?.[name] : undefined;
  if (!name || !expectedVersion) return undefined;
  let manifestPath, installed;
  try {
    manifestPath = createRequire(packageJson).resolve(`${name}/package.json`);
    installed = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    if (['MODULE_NOT_FOUND', 'ENOENT'].includes(error.code)) return undefined;
    throw error;
  }
  if (installed.name !== name || installed.version !== expectedVersion) return undefined;
  return dirname(manifestPath);
}

if (process.argv[1] && pathToFileURL(realpathSync(resolve(process.argv[1]))).href === import.meta.url) {
  try {
    const manifest = process.argv[2];
    if (!manifest) throw new Error('npm entry manifest is required');
    process.stdout.write(resolveBinary(manifest));
  } catch (error) { console.error(`mh: ${error.message}`); process.exitCode = 1; }
}
