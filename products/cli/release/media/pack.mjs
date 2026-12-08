import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { auditMedia, sourceLock } from './build.mjs';
import { filesUnder } from '../dependencies.mjs';
import { writeTarGzEntries, writeZipEntries } from '../github-release-assets.mjs';
import { mediaPlatforms } from '../npm-launcher.mjs';
import { releasePlatforms, repositoryUrl } from '../platform.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const cliRoot = resolve(here, '../..');
const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');
const sha512Integrity = bytes => `sha512-${createHash('sha512').update(bytes).digest('base64')}`;

export const mediaPackageVersion = sourceLock.packageVersion;

export function mediaPackageFilename(platform, version = mediaPackageVersion) {
  const name = mediaPlatforms[platform];
  assert(name, `Unsupported media package platform: ${platform}`);
  return `${name.replace('@', '').replace('/', '-')}-${version}.tgz`;
}

export function mediaStandaloneFilename(platform, version = mediaPackageVersion) {
  const spec = releasePlatforms[platform];
  assert(spec && Object.hasOwn(mediaPlatforms, platform), `Unsupported media archive platform: ${platform}`);
  return `motionharness-media-${version}-${platform}.${spec.os === 'win32' ? 'zip' : 'tar.gz'}`;
}

export async function packMediaRelease({ mediaDir, platform, output, registry = 'https://registry.npmjs.org/', includeStandalone = true }) {
  assert(Object.hasOwn(mediaPlatforms, platform), `Unsupported media package platform: ${platform}`);
  const spec = releasePlatforms[platform];
  const manifestData = await auditMedia(mediaDir, { platform });
  const version = mediaPackageVersion;
  const packageName = mediaPlatforms[platform];
  await mkdir(output, { recursive: true });

  const mediaFiles = await filesUnder(join(mediaDir, 'media'));
  const licenseFiles = await filesUnder(join(mediaDir, 'licenses'));
  const licenseBytes = await readFile(join(cliRoot, 'LICENSE'));
  const readmeBytes = await readFile(join(here, 'README.md'));
  const packageManifest = {
    name: packageName,
    version,
    description: `MotionHarness audited GPL FFmpeg and ffprobe tools for ${spec.description}`,
    license: 'GPL-2.0-or-later',
    author: 'MotionHarness contributors',
    homepage: 'https://github.com/MotionHarness/motionharness#readme',
    bugs: { url: 'https://github.com/MotionHarness/motionharness/issues' },
    repository: { type: 'git', url: repositoryUrl, directory: 'products/cli/release/media' },
    os: [spec.os],
    cpu: [spec.cpu],
    files: ['media', 'licenses', 'LICENSE', 'README.md'],
    publishConfig: { access: 'public', registry },
  };
  const packageJsonBytes = Buffer.from(JSON.stringify(packageManifest, null, 2) + '\n');

  const payloadEntries = [
    ...(await Promise.all(mediaFiles.map(async file => ({
      rel: `media/${file.path}`,
      bytes: await readFile(file.absolute),
      mode: spec.os === 'win32' ? 0o644 : ((await stat(file.absolute)).mode & 0o777) || 0o755,
    })))),
    ...(await Promise.all(licenseFiles.map(async file => ({
      rel: `licenses/${file.path}`,
      bytes: await readFile(file.absolute),
      mode: 0o644,
    })))),
  ].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const npmEntries = [
    { path: 'package/package.json', bytes: packageJsonBytes, mode: 0o644 },
    { path: 'package/LICENSE', bytes: licenseBytes, mode: 0o644 },
    { path: 'package/README.md', bytes: readmeBytes, mode: 0o644 },
    ...payloadEntries.map(item => ({ path: `package/${item.rel}`, bytes: item.bytes, mode: item.mode })),
  ];
  const npmFilename = mediaPackageFilename(platform, version);
  const npmPath = join(output, npmFilename);
  await writeTarGzEntries(npmEntries, npmPath, { level: 1 });
  const npmBytes = await readFile(npmPath);
  const npmSha256 = sha256Hex(npmBytes);
  const npmIntegrity = sha512Integrity(npmBytes);
  await writeFile(`${npmPath}.sha256`, `${npmSha256}  ${npmFilename}\n`);

  let standaloneArchive;
  if (includeStandalone) {
    const stem = `motionharness-media-${version}-${platform}`;
    const standaloneEntries = [
      { path: `${stem}/`, directory: true, mode: 0o755 },
      { path: `${stem}/LICENSE`, bytes: licenseBytes, mode: 0o644 },
      { path: `${stem}/README.md`, bytes: readmeBytes, mode: 0o644 },
      ...payloadEntries.map(item => ({ path: `${stem}/${item.rel}`, bytes: item.bytes, mode: item.mode })),
    ];
    const standaloneFilename = mediaStandaloneFilename(platform, version);
    const standalonePath = join(output, standaloneFilename);
    if (spec.os === 'win32') await writeZipEntries(standaloneEntries, standalonePath, { level: 1 });
    else await writeTarGzEntries(standaloneEntries, standalonePath, { level: 1 });
    const standaloneBytes = await readFile(standalonePath);
    const standaloneSha256 = sha256Hex(standaloneBytes);
    await writeFile(`${standalonePath}.sha256`, `${standaloneSha256}  ${standaloneFilename}\n`);
    standaloneArchive = {
      filename: standaloneFilename,
      path: standalonePath,
      sha256: standaloneSha256,
      bytes: standaloneBytes.length,
    };
  }

  const report = {
    format: 'mh-media-release',
    formatVersion: 1,
    platform,
    version,
    recipeHash: manifestData.recipeHash,
    binaries: manifestData.binaries,
    npmPackage: {
      name: packageName,
      version,
      filename: npmFilename,
      sha256: npmSha256,
      integrity: npmIntegrity,
      bytes: npmBytes.length,
      manifest: packageManifest,
    },
    ...(standaloneArchive ? { standaloneArchive: { filename: standaloneArchive.filename, sha256: standaloneArchive.sha256, bytes: standaloneArchive.bytes } } : {}),
  };
  await writeFile(join(output, 'media-release-artifact.json'), JSON.stringify(report, null, 2) + '\n');
  return { ...report, npmPath, standalonePath: standaloneArchive?.path };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  let mediaDir, platform = `${process.platform}-${process.arch}`, output, registry;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--media') mediaDir = args[++i];
    else if (args[i] === '--platform') platform = args[++i];
    else if (args[i] === '--out') output = args[++i];
    else if (args[i] === '--registry') registry = args[++i];
    else throw new Error(`Unknown media pack option: ${args[i]}`);
  }
  if (!mediaDir || !output) throw new Error('Usage: node pack.mjs --media <dir> --out <dir> [--platform <id>] [--registry <url>]');
  console.log(JSON.stringify(await packMediaRelease({ mediaDir: resolve(mediaDir), platform, output: resolve(output), ...(registry ? { registry } : {}) }), null, 2));
}
