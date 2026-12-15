import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { cefSources } from './build.mjs';
import { releasePlatforms } from '../platform.mjs';

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const cliRoot = resolve(here, '../..');

export function cefArchiveFilename(platform, version = cefSources.packageVersion) {
  const spec = releasePlatforms[platform];
  assert(spec && Object.hasOwn(cefSources.platforms, platform), `Unsupported CEF platform: ${platform}`);
  return `motionharness-cef-${version}-${platform}.${spec.os === 'win32' ? 'zip' : 'tar.gz'}`;
}

async function sha256File(path) {
  const hash = createHash('sha256');
  await new Promise((resolvePromise, reject) => {
    const stream = createReadStream(path);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolvePromise);
  });
  return hash.digest('hex');
}

export async function packCefRuntime({ runtimeDir, platform, output }) {
  const spec = releasePlatforms[platform];
  assert(spec && Object.hasOwn(cefSources.platforms, platform), `Unsupported CEF platform: ${platform}`);
  const manifestPath = join(runtimeDir, 'manifest.json');
  assert(existsSync(manifestPath), `Missing manifest.json at ${manifestPath}`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.format, 'mh-cef-runtime');
  assert.equal(manifest.platform, platform);

  const version = manifest.version;
  const stem = `motionharness-cef-${version}-${platform}`;
  const filename = cefArchiveFilename(platform, version);
  await mkdir(output, { recursive: true });
  const stageParent = join(output, `.stage-${platform}`);
  const stageDir = join(stageParent, stem);
  await rm(stageParent, { recursive: true, force: true });
  await mkdir(stageDir, { recursive: true });
  await cp(runtimeDir, stageDir, { recursive: true, dereference: false });
  await cp(join(cliRoot, 'LICENSE'), join(stageDir, 'LICENSE'));

  const archivePath = join(output, filename);
  await rm(archivePath, { force: true });
  if (spec.os === 'win32') {
    await execFileAsync('cmake', ['-E', 'tar', 'cf', archivePath, '--format=zip', '--', stem], {
      cwd: stageParent,
      maxBuffer: 32 * 1024 * 1024,
    });
  } else {
    const tarArgs = process.platform === 'darwin'
      ? ['--no-xattrs', '--no-mac-metadata', '-czf', archivePath, '-C', stageParent, stem]
      : ['-czf', archivePath, '-C', stageParent, stem];
    await execFileAsync('tar', tarArgs, {
      env: { ...process.env, COPYFILE_DISABLE: '1' },
      maxBuffer: 32 * 1024 * 1024,
    });
  }
  await rm(stageParent, { recursive: true, force: true });

  const sha256 = await sha256File(archivePath);
  const bytes = (await stat(archivePath)).size;
  await writeFile(`${archivePath}.sha256`, `${sha256}  ${filename}\n`);
  const report = {
    format: 'mh-cef-release',
    formatVersion: 1,
    platform,
    version,
    cefVersion: manifest.cefVersion,
    chromiumVersion: manifest.chromiumVersion,
    protocolVersion: manifest.protocolVersion,
    filename,
    sha256,
    bytes,
  };
  await writeFile(join(output, 'cef-release-artifact.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  let runtimeDir;
  let platform = `${process.platform}-${process.arch}`;
  let output;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--runtime') runtimeDir = resolve(args[++i]);
    else if (arg === '--platform') platform = args[++i];
    else if (arg === '--out') output = resolve(args[++i]);
    else throw new Error(`Unknown CEF pack option: ${arg}`);
  }
  if (!runtimeDir || !output) {
    throw new Error('Usage: node pack.mjs --runtime <dir> --out <dir> [--platform <id>]');
  }
  console.log(JSON.stringify(await packCefRuntime({ runtimeDir, platform, output }), null, 2));
}
