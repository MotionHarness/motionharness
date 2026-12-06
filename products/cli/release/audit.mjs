import { readFile, realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, basename, resolve, relative, isAbsolute } from 'node:path';
import { assertNativeArchitecture, releasePlatform } from './platform.mjs';
import { auditMedia } from './media/build.mjs';
const inside=(root,path)=>{const value=relative(root,path);return value!==''&&!value.startsWith('..')&&!isAbsolute(value);};
import { assertNativeDependencies, browserExportPackages, filesUnder, installedPackage, sha256 } from './dependencies.mjs';
import { runtimeFiles, allowedRuntimeFiles } from './runtime-files.mjs';

export async function auditRelease(root, { forbiddenPaths = [], firstPartyForbiddenPaths = [], requireMedia = true } = {}) {
  root = await realpath(root);
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assertNativeDependencies(Object.keys(manifest.dependencies ?? {}));
  const platform=releasePlatform(manifest.os?.[0],manifest.cpu?.[0]);
  if (manifest.bin || manifest.os?.length!==1 || manifest.cpu?.length!==1) throw new Error('Release must describe the actually supported native platform');
  if (Object.keys(manifest.scripts ?? {}).length) throw new Error('Installation must not need lifecycle/build/download scripts');
  const from = createRequire(join(root, 'package.json')), dependencies = [];
  for (const [name, version] of Object.entries(manifest.dependencies)) {
    const node = await installedPackage(name, from); if (!node || node.manifest.version !== version || !inside(root,node.root)) throw new Error(`Dependency escaped or differs: ${name}`);
    for (const [field, values] of Object.entries(node.manifest)) if (['dependencies', 'optionalDependencies', 'peerDependencies'].includes(field)) for (const [dependency, wanted] of Object.entries(values)) {
      const actual = await installedPackage(dependency, createRequire(join(node.root, 'package.json')));
      if (!actual || actual.manifest.version !== wanted || !inside(root,actual.root)) throw new Error(`Dependency edge differs: ${name} -> ${dependency}`);
    }
    dependencies.push({ name, version });
  }
  const sdk = await installedPackage('@motionharness/sdk', from);
  if (!sdk?.manifest.exports?.['.']?.types) throw new Error('Missing SDK declarations');
  for (const [name, entry] of Object.entries(sdk.manifest.exports)) {
    if (!entry || Object.keys(entry).some(key => !['types', 'import'].includes(key)) || !entry.types?.endsWith('.d.ts') || entry.import !== undefined && !entry.import.endsWith('.js')) throw new Error(`Malformed SDK export: ${name}`);
    for (const path of Object.values(entry)) {
      const target = resolve(sdk.root, path); if (!inside(join(sdk.root,'dist'),target)) throw new Error('SDK export path escapes its dist directory'); await readFile(target);
    }
  }
  const files = [];
  for (const file of await filesUnder(root)) {
    for (const name of browserExportPackages) if (`/${file.path}`.includes(`/node_modules/${name}/`)) throw new Error(`Browser export payload in native release: ${name}`);
    if (!/^(?:node|shared|skills|dev-runtime|node_modules|licenses|media)\//.test(file.path) && !['package.json', 'README.md', 'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md', 'release-manifest.json'].includes(file.path)) throw new Error(`Unexpected release root payload: ${file.path}`);
    const bytes = await readFile(file.absolute), firstParty = file.path.startsWith('node_modules/@motionharness/') || file.path.startsWith('node_modules/@motionharness/sdk/');
    if (/(^|\/)(?:\.git|target|\.env)(?:\/|$)/.test(file.path) || /^(?:src|tests|dev-client)\//.test(file.path)) throw new Error(`Source/development payload in release: ${file.path}`);
    if (firstParty && (/\/(?:src|tests)\/|\.map$/.test(file.path) || /\.(?:ts|tsx)$/.test(file.path) && !file.path.endsWith('.d.ts'))) throw new Error(`Private implementation source in release: ${file.path}`);
    if (file.path.startsWith('node_modules/@motionharness/sdk/') && /\.[cm]?js$/.test(file.path) && !file.path.startsWith('node_modules/@motionharness/sdk/dist/')) throw new Error('SDK runtime must be published from dist');
    if (['node', 'node.exe'].includes(basename(file.path))) throw new Error(`Bundled Node executable is forbidden: ${file.path}`);
    if (file.path.startsWith('node/') && !allowedRuntimeFiles.has(file.path.slice(5))) throw new Error(`Legacy or unexpected Node runtime payload: ${file.path}`);
    if (file.path.startsWith('node_modules/playwright-core/')) throw new Error('CDP belongs to the Rust host; Playwright must remain a test dependency');
    // Upstream native dependencies may contain their own public runner home paths.
    // Our actual workspace stays forbidden in every file; home paths additionally
    // stay forbidden in our resources and packages without rewriting vendor bytes.
    const owned = firstParty || !file.path.startsWith('node_modules/');
    for (const path of [...forbiddenPaths, ...(owned ? firstPartyForbiddenPaths : [])]) if (path && bytes.includes(Buffer.from(path))) throw new Error(`Build directory leaked into ${file.path}`);
    files.push({ path: file.path, size: bytes.length, mode: platform.os==='win32'?(file.path.endsWith('.exe')?0o700:0o600):(await stat(file.absolute)).mode & 0o777, sha256: sha256(bytes) });
  }
  for (const required of [...Array.from(runtimeFiles.values(), name => `node/${name}`), 'node_modules/@motionharness/studio/dist/studio/CompositionStudio.js', 'node_modules/@motionharness/ui/dist/styles.css', 'node_modules/@motionharness/ui/dist/components/dialog.js', 'skills/mh-author/SKILL.md', 'skills/mh-style/SKILL.md', 'skills/mh-author/pro/guide.md', 'skills/mh-author/pro/conversion.md', 'skills/mh-author/pro/assets/selected-title.tsx', 'skills/mh-author/standard/materials.md', 'skills/mh-author/standard/audio.md', 'skills/mh-author/standard/rendering.md', 'skills/mh-author/hub.md', 'skills/mh-author/pro/references/authoring.md', 'skills/mh-author/pro/references/editing.md', 'skills/mh-author/pro/references/materials.md', 'skills/mh-author/pro/references/audio.md', 'skills/mh-author/pro/references/rendering.md', 'skills/mh-author/pro/references/time-remapping.md', 'LICENSE']) if (!files.some(file => file.path === required)) throw new Error(`Missing release entry ${required}`);
  if (requireMedia && platform.os !== 'linux') await auditMedia(root, { platform: `${platform.os}-${platform.cpu}` });
  return { dependencies, files, bytes: files.reduce((sum, file) => sum + file.size, 0), nodeBundled: false, sdkRuntime: Boolean(sdk.manifest.exports['.'].import) };
}

export async function auditBinary(path, { forbiddenPaths = [], platform=releasePlatform() } = {}) {
  const bytes = await readFile(path), metadata = await stat(path);
  assertNativeArchitecture(bytes, platform);
  if (platform.os !== 'win32' && !(metadata.mode & 0o111)) throw new Error('Native CLI lost its executable mode');
  for (const forbidden of forbiddenPaths) if (forbidden && [forbidden, forbidden.replaceAll('\\','/')].some(value=>bytes.includes(Buffer.from(value)) || bytes.includes(Buffer.from(value,'utf16le')))) throw new Error('Build directory leaked into the binary');
  return { bytes: bytes.length, sha256: sha256(bytes) };
}
