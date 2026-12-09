import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import {
  BUILD_ARTIFACT_VERSION,
  buildSceneArtifact,
  computeProjectSourceHash,
  verifyProjectSdkCompatibility,
} from '../src/artifact.js';

it('computes source hash matching en-US collation and ignoring document.json and state dirs', async () => {
  const temporary = fileURLToPath(new URL('../../../.tmp/builder-tests/', import.meta.url));
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(join(temporary, 'source-hash-'));
  try {
    for (const name of ['a.ts', '_z', 'z', 'é', '你好', '1.ts', '10.ts', '2.ts', 'a-b']) {
      await writeFile(join(root, name), name === 'a.ts' ? 'A.ts' : name);
    }
    const baseline = await computeProjectSourceHash(root);
    expect(baseline).toBe('20ce4d57ef6f1f2c06fe6958879f440945a0a5cd980727001267896d4dc4bfc2');
    await writeFile(join(root, 'document.json'), JSON.stringify({ revision: 9 }));
    await mkdir(join(root, '.mh'), { recursive: true });
    await writeFile(join(root, '.mh', 'state.json'), '{}');
    await mkdir(join(root, '.tmp'), { recursive: true });
    await writeFile(join(root, '.tmp', 'scratch.txt'), 'ignored');
    expect(await computeProjectSourceHash(root)).toBe(baseline);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('reports outdated SDK installations clearly before bundling', async () => {
  const temporary = fileURLToPath(new URL('../../../.tmp/builder-tests/', import.meta.url));
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(join(temporary, 'old-sdk-'));
  try {
    const sdk = join(root, 'node_modules', '@motionharness', 'sdk');
    await mkdir(join(sdk, 'dist'), { recursive: true });
    await writeFile(join(sdk, 'package.json'), JSON.stringify({
      name: '@motionharness/sdk',
      version: '0.0.10',
      exports: { '.': { import: './dist/index.js' }, './host': { import: './dist/host.js' } },
    }));
    await writeFile(join(sdk, 'dist', 'host.js'), 'export const legacyOnly = true;');
    await writeFile(join(sdk, 'dist', 'index.js'), 'export const legacyRoot = true;');
    await expect(verifyProjectSdkCompatibility(root)).rejects.toThrow(/Outdated @motionharness\/sdk@0\.0\.10.*audioContract.*evaluateTimeRemap/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('builds a unified Standard artifact manifest using shared Core capture entries', async () => {
  const temporary = fileURLToPath(new URL('../../../.tmp/builder-tests/', import.meta.url));
  await mkdir(temporary, { recursive: true });
  const root = await mkdtemp(join(temporary, 'artifact-standard-'));
  const output = join(root, '.tmp', 'out');
  try {
    await writeFile(join(root, 'mh.json'), JSON.stringify({
      version: 3,
      projectType: 'standard',
      runtimeVersion: 1,
      entry: 'scene.js',
      width: 320,
      height: 180,
      duration: 2,
      fps: 30,
    }));
    await writeFile(join(root, 'scene.js'), 'export default function() { return { prepareFrame() {}, dispose() {} }; }');
    const manifest = await buildSceneArtifact({ projectRoot: root, directory: output });
    expect(manifest.version).toBe(BUILD_ARTIFACT_VERSION);
    expect(manifest.projectType).toBe('standard');
    expect(manifest.builder).toBe('vite-compat');
    expect(manifest.entries).toEqual({ frame: 'frame.js', capture: 'capture.js' });
    expect(manifest.sourceHash).toHaveLength(64);
    expect(manifest.cacheKey).toHaveLength(64);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
