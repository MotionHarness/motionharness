import { readFile, realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, basename, relative, isAbsolute } from 'node:path';
import { assertNativeArchitecture, releasePlatform } from './platform.mjs';
import { auditMedia } from './media/build.mjs';
import { assertNativeDependencies, browserExportPackages, filesUnder, installedPackage, sha256 } from './dependencies.mjs';
import { runtimeFiles, allowedRuntimeFiles } from './runtime-files.mjs';

const inside = (root, path) => { const value = relative(root, path); return value !== '' && !value.startsWith('..') && !isAbsolute(value); };
const forbiddenRuntimePackages = new Set(['@motionharness/builder', 'vite', '@motionharness/studio', '@motionharness/ui', 'typescript']);

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
  return results;
}

export async function auditReleaseFile(file, platform, { forbiddenBuffers, firstPartyForbiddenBuffers }) {
  for (const name of browserExportPackages) if (`/${file.path}`.includes(`/node_modules/${name}/`)) throw new Error(`Browser export payload in native release: ${name}`);
  for (const name of forbiddenRuntimePackages) if (`/${file.path}`.includes(`/node_modules/${name}/`)) throw new Error(`Retired Node build chain payload in native release: ${name}`);
  if (!/^(?:node|prebuilt|native|shared|skills|dev-runtime|node_modules|licenses|media)\//.test(file.path) && !['package.json', 'README.md', 'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'release-manifest.json'].includes(file.path)) throw new Error(`Unexpected release root payload: ${file.path}`);
  if (file.path === 'prebuilt/pro/capture.js') throw new Error('Development capture probe cannot ship in a release');
  const bytes = await readFile(file.absolute);
  const firstParty = file.path.startsWith('node_modules/@motionharness/') || file.path.startsWith('node_modules/@motionharness/sdk/');
  if (/(^|\/)(?:\.git|target|\.env)(?:\/|$)/.test(file.path) || /^(?:src|tests|dev-client)\//.test(file.path)) throw new Error(`Source/development payload in release: ${file.path}`);
  if (firstParty && (/\/(?:src|tests)\/|\.map$/.test(file.path) || /\.(?:ts|tsx)$/.test(file.path) && !file.path.endsWith('.d.ts'))) throw new Error(`Private implementation source in release: ${file.path}`);
  if (file.path.startsWith('node_modules/@motionharness/sdk/') && /\.[cm]?js$/.test(file.path) && !file.path.startsWith('node_modules/@motionharness/sdk/dist/')) throw new Error('SDK runtime must be published from dist');
  if (['node', 'node.exe'].includes(basename(file.path))) throw new Error(`Bundled Node executable is forbidden: ${file.path}`);
  if (file.path.startsWith('node/') && !allowedRuntimeFiles.has(file.path.slice(5))) throw new Error(`Legacy or unexpected Node runtime payload: ${file.path}`);
  if (file.path.startsWith('node_modules/playwright-core/')) throw new Error('CDP belongs to the Rust host; Playwright must remain a test dependency');
  const owned = firstParty || !file.path.startsWith('node_modules/');
  for (const needle of forbiddenBuffers) if (bytes.includes(needle)) throw new Error(`Build directory leaked into ${file.path}`);
  if (owned) for (const needle of firstPartyForbiddenBuffers) if (bytes.includes(needle)) throw new Error(`Build directory leaked into ${file.path}`);
  const mode = platform.os === 'win32' ? (file.path.endsWith('.exe') ? 0o700 : 0o600) : (await stat(file.absolute)).mode & 0o777;
  return { path: file.path, size: bytes.length, mode, sha256: sha256(bytes) };
}

export async function auditRelease(root, { forbiddenPaths = [], firstPartyForbiddenPaths = [], requireMedia = false } = {}) {
  root = await realpath(root);
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assertNativeDependencies(Object.keys(manifest.dependencies ?? {}));
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    if (forbiddenRuntimePackages.has(name)) throw new Error(`Retired Node build chain dependency in release: ${name}`);
  }
  const platform = releasePlatform(manifest.os?.[0], manifest.cpu?.[0]);
  if (manifest.bin || manifest.os?.length !== 1 || manifest.cpu?.length !== 1) throw new Error('Release must describe the actually supported native platform');
  if (Object.keys(manifest.scripts ?? {}).length) throw new Error('Installation must not need lifecycle/build/download scripts');
  const from = createRequire(join(root, 'package.json')), dependencies = [];
  for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
    const node = await installedPackage(name, from); if (!node || node.manifest.version !== version || !inside(root, node.root)) throw new Error(`Dependency escaped or differs: ${name}`);
    for (const [field, values] of Object.entries(node.manifest)) if (['dependencies', 'optionalDependencies', 'peerDependencies'].includes(field)) for (const [dependency, wanted] of Object.entries(values)) {
      const actual = await installedPackage(dependency, createRequire(join(node.root, 'package.json')));
      if (!actual || actual.manifest.version !== wanted || !inside(root, actual.root)) throw new Error(`Dependency edge differs: ${name} -> ${dependency}`);
    }
    dependencies.push({ name, version });
  }
  const forbiddenBuffers = forbiddenPaths.filter(Boolean).map(path => Buffer.from(path));
  const firstPartyForbiddenBuffers = firstPartyForbiddenPaths.filter(Boolean).map(path => Buffer.from(path));
  const allFiles = await filesUnder(root);
  const files = await runPool(allFiles, 64, file => auditReleaseFile(file, platform, { forbiddenBuffers, firstPartyForbiddenBuffers }));
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const present = new Set(files.map(file => file.path));
  const requiredFiles = [
    ...Array.from(runtimeFiles.values(), name => `node/${name}`),
    `native/${platform.sceneBuilderLibrary}`,
    'prebuilt/manifest.json',
    'prebuilt/studio-home/studio-home.js',
    'prebuilt/studio-home/studio-home.css',
    'prebuilt/shared/audio-tools.js',
    'prebuilt/shared/image-tools.js',
    'prebuilt/shared/browser-assets.mjs',
    'prebuilt/standard/studio.js',
    'prebuilt/standard/frame.js',
    'prebuilt/standard/execution.js',
    'prebuilt/standard/export.js',
    'prebuilt/standard/preview.js',
    'prebuilt/standard/view.js',
    'prebuilt/pro/studio.js',
    'prebuilt/pro/frame.js',
    'prebuilt/pro/view.js',
    'prebuilt/pro/view-frame.js',
    'prebuilt/pro/execution.js',
    'prebuilt/pro/export.js',
    'prebuilt/hub/standard-scene.js',
    'prebuilt/hub/standard-studio.js',
    'prebuilt/hub/pro-scene.js',
    'prebuilt/hub/pro-panel.js',
    'prebuilt/hub/pro-studio-runtime.js',
    'prebuilt/hub/pro-studio-control.js',
    'prebuilt/hub/ui.css',
    'prebuilt/hub/studio.css',
    'skills/mh-author/SKILL.md',
    'skills/mh-style/SKILL.md',
    'skills/mh-author/pro/guide.md',
    'skills/mh-author/pro/conversion.md',
    'skills/mh-author/pro/assets/selected-title.tsx',
    'skills/mh-author/standard/materials.md',
    'skills/mh-author/standard/audio.md',
    'skills/mh-author/standard/rendering.md',
    'skills/mh-author/hub.md',
    'skills/mh-author/pro/references/authoring.md',
    'skills/mh-author/pro/references/editing.md',
    'skills/mh-author/pro/references/materials.md',
    'skills/mh-author/pro/references/audio.md',
    'skills/mh-author/pro/references/rendering.md',
    'skills/mh-author/pro/references/time-remapping.md',
    'LICENSE',
  ];
  for (const required of requiredFiles) if (!present.has(required)) throw new Error(`Missing release entry ${required}`);
  const typecheckerCandidates = [
    `node_modules/${platform.typecheckerPackage}/lib/${platform.typecheckerBinary}`,
    `native/ts7/lib/${platform.typecheckerBinary}`,
  ];
  if (!typecheckerCandidates.some(candidate => present.has(candidate))) {
    throw new Error(`Missing required TypeScript 7 typechecker binary (${typecheckerCandidates.join(' or ')})`);
  }
  const hasBundledMedia = files.some(file => file.path.startsWith('media/'));
  if ((requireMedia || hasBundledMedia) && platform.os !== 'linux') await auditMedia(root, { platform: `${platform.os}-${platform.cpu}` });
  return { dependencies, files, bytes: files.reduce((sum, file) => sum + file.size, 0), nodeBundled: false, nativeSceneBuilder: true, bundledTypechecker: true };
}

export async function auditBinary(path, { forbiddenPaths = [], platform = releasePlatform() } = {}) {
  const bytes = await readFile(path), metadata = await stat(path);
  assertNativeArchitecture(bytes, platform);
  if (platform.os !== 'win32' && !(metadata.mode & 0o111)) throw new Error('Native CLI lost its executable mode');
  for (const forbidden of forbiddenPaths) if (forbidden && [forbidden, forbidden.replaceAll('\\', '/')].some(value => bytes.includes(Buffer.from(value)) || bytes.includes(Buffer.from(value, 'utf16le')))) throw new Error('Build directory leaked into the binary');
  return { bytes: bytes.length, sha256: sha256(bytes) };
}
