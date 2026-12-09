import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateProjectConfig, type StandardConfig } from '@motionharness/project-format';
import type { BuildArtifactManifest, ProjectType } from '@motionharness/core/frame-protocol';
import { buildReactComposition } from './composition.js';
import { buildStandardProject } from './standard.js';
import { importPath } from './host-path.js';

export const BUILD_ARTIFACT_VERSION = 1 as const;
export const VITE_BUILDER_VERSION = 'vite-compat-1';
export const RUNTIME_ENTRY_VERSION = 'core-frame-session-v1';

const REQUIRED_SDK_HOST_EXPORTS = ['audioContract', 'textContract'] as const;
const SOURCE_COLLATOR = new Intl.Collator('en-US');

export async function computeProjectSourceHash(projectRoot: string): Promise<string> {
  const root = resolve(projectRoot);
  const hash = createHash('sha256');
  async function visit(directory: string) {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => SOURCE_COLLATOR.compare(left.name, right.name));
    for (const item of entries) {
      if (['node_modules', '.git', '.mh', '.tmp'].includes(item.name)) continue;
      const full = join(directory, item.name);
      const rel = importPath(relative(root, full));
      if (rel === 'document.json') continue;
      if (item.isDirectory()) {
        await visit(full);
      } else if (item.isFile()) {
        const bytes = await readFile(full);
        hash.update(JSON.stringify([rel, bytes.length]));
        hash.update(bytes);
      }
    }
  }
  await visit(root);
  return hash.digest('hex');
}

export async function verifyProjectSdkCompatibility(projectRoot: string): Promise<void> {
  const sdkRoot = join(resolve(projectRoot), 'node_modules', '@motionharness', 'sdk');
  const pkgPath = join(sdkRoot, 'package.json');
  if (!existsSync(pkgPath)) {
    throw new Error(`Missing @motionharness/sdk in ${projectRoot}; install project dependencies before building`);
  }
  const manifest = JSON.parse(await readFile(pkgPath, 'utf8')) as {
    version?: string;
    exports?: Record<string, { import?: string }>;
  };
  const version = manifest.version ?? 'unknown';
  const hostExport = manifest.exports?.['./host']?.import;
  if (!hostExport) {
    throw new Error(
      `Outdated @motionharness/sdk@${version} in ${projectRoot}: missing "./host" runtime export (requires evaluateTimeRemap and audioContract). Upgrade @motionharness/sdk to the current workspace version.`,
    );
  }
  const hostEntry = resolve(sdkRoot, hostExport);
  if (!existsSync(hostEntry)) {
    throw new Error(`Incomplete @motionharness/sdk@${version} installation: missing ${hostExport}`);
  }
  const hostText = await readFile(hostEntry, 'utf8');
  const missing: string[] = REQUIRED_SDK_HOST_EXPORTS.filter(
    symbol => !new RegExp(`\\b${symbol}\\b`).test(hostText),
  );
  const rootExport = manifest.exports?.['.']?.import;
  if (!rootExport) {
    missing.push('evaluateTimeRemap');
  } else {
    const rootEntry = resolve(sdkRoot, rootExport);
    const rootText = existsSync(rootEntry) ? await readFile(rootEntry, 'utf8') : '';
    const remapEntry = resolve(sdkRoot, 'dist', 'time-remap.js');
    const remapText = existsSync(remapEntry) ? await readFile(remapEntry, 'utf8') : '';
    const hasTimeRemap = /\bevaluateTimeRemap\b/.test(rootText)
      || (rootText.includes('time-remap') && /\bevaluateTimeRemap\b/.test(remapText));
    if (!hasTimeRemap) missing.push('evaluateTimeRemap');
  }
  if (missing.length > 0) {
    throw new Error(
      `Outdated @motionharness/sdk@${version} in ${projectRoot}: missing required runtime export(s) ${missing.join(', ')}. Upgrade @motionharness/sdk to match this MotionHarness runtime.`,
    );
  }
}

export async function buildSceneArtifact(options: {
  projectRoot: string;
  directory: string;
  performance?: boolean;
  cacheKey?: string;
  runtimeEntryVersion?: string;
  hostEntries?: { frame?: string; capture?: string };
}): Promise<BuildArtifactManifest> {
  const root = resolve(options.projectRoot);
  const directory = resolve(options.directory);
  const configPath = existsSync(join(root, 'mh.json')) ? join(root, 'mh.json') : join(root, 'vmg.json');
  const config = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>;
  const projectType: ProjectType = validateProjectConfig(config);
  const sourceHash = await computeProjectSourceHash(root);
  const runtimeEntryVersion = options.runtimeEntryVersion ?? RUNTIME_ENTRY_VERSION;
  const performance = options.performance ?? false;
  const frameSpecifier = projectType === 'standard'
    ? '@motionharness/core/standard-frame-entry'
    : '@motionharness/core/composition-frame-entry';
  const captureSpecifier = projectType === 'standard'
    ? '@motionharness/core/standard-capture-host'
    : '@motionharness/core/composition-capture-host';
  const hostEntries = {
    frame: options.hostEntries?.frame ?? fileURLToPath(import.meta.resolve(frameSpecifier)),
    capture: options.hostEntries?.capture ?? fileURLToPath(import.meta.resolve(captureSpecifier)),
  };

  if (projectType === 'pro') {
    await verifyProjectSdkCompatibility(root);
    const result = await buildReactComposition({
      projectRoot: root,
      directory,
      entry: String(config.entry),
      hostEntries,
      performance,
    });
    const cacheKey = options.cacheKey ?? createHash('sha256')
      .update(JSON.stringify([sourceHash, 'vite-compat', VITE_BUILDER_VERSION, runtimeEntryVersion, performance]))
      .digest('hex');
    return {
      version: BUILD_ARTIFACT_VERSION,
      projectType,
      buildId: result.buildId,
      cacheKey,
      sourceHash,
      builder: 'vite-compat',
      builderVersion: VITE_BUILDER_VERSION,
      runtimeEntryVersion,
      directory,
      config,
      styles: result.styles,
      assets: result.assets,
      entries: {
        frame: 'frame.js',
        capture: 'capture.js',
        discovery: 'discovery.js',
      },
    };
  }

  const result = await buildStandardProject({
    projectRoot: root,
    directory,
    config: config as unknown as StandardConfig,
    hostEntries,
    performance,
  });
  const cacheKey = options.cacheKey ?? createHash('sha256')
    .update(JSON.stringify([sourceHash, 'vite-compat', VITE_BUILDER_VERSION, runtimeEntryVersion, performance]))
    .digest('hex');
  return {
    version: BUILD_ARTIFACT_VERSION,
    projectType,
    buildId: result.buildId,
    cacheKey,
    sourceHash,
    builder: 'vite-compat',
    builderVersion: VITE_BUILDER_VERSION,
    runtimeEntryVersion,
    directory,
    config,
    styles: result.styles,
    assets: result.assets,
    entries: {
      frame: 'frame.js',
      capture: 'capture.js',
    },
    standardAudioMutable: result.standardAudioMutable,
  };
}
