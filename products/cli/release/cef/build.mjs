import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs';
import { chmod, copyFile, cp, lstat, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { releasePlatforms } from '../platform.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../..');
const workerSourceDir = join(repoRoot, 'packages', 'cef-worker');
export const cefSources = JSON.parse(readFileSync(join(here, 'sources.json'), 'utf8'));

async function hashFile(path, algorithm) {
  const hash = createHash(algorithm);
  await new Promise((resolvePromise, reject) => {
    const stream = createReadStream(path);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolvePromise);
  });
  return hash.digest('hex');
}

function log(message) {
  process.stderr.write(`[cef-build ${new Date().toISOString()}] ${message}\n`);
}

async function run(program, args, options = {}) {
  log(`run ${program} ${args.join(' ')}`);
  await new Promise((resolvePromise, reject) => {
    const child = spawn(program, args, {
      stdio: ['ignore', process.stderr, process.stderr],
      windowsHide: true,
      ...options,
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${program} failed (${signal ?? code})`));
    });
  });
}

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function infoPlist(name, bundleId) {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    `  <key>CFBundleExecutable</key><string>${escapeXml(name)}</string>`,
    `  <key>CFBundleIdentifier</key><string>${escapeXml(bundleId)}</string>`,
    `  <key>CFBundleName</key><string>${escapeXml(name)}</string>`,
    '  <key>CFBundlePackageType</key><string>APPL</string>',
    '  <key>LSUIElement</key><true/>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

async function assertNoSymlinks(root, current = root) {
  for (const entry of await readdir(current, { withFileTypes: true })) {
    if (entry.name.startsWith('._')) {
      throw new Error(`Unexpected AppleDouble metadata file in CEF runtime: ${join(current, entry.name)}`);
    }
    const full = join(current, entry.name);
    const info = await lstat(full);
    if (info.isSymbolicLink()) {
      throw new Error(`Unexpected symlink in CEF runtime: ${relative(root, full)}`);
    }
    if (info.isDirectory()) {
      await assertNoSymlinks(root, full);
    } else if (!info.isFile()) {
      throw new Error(`Unexpected non-regular entry in CEF runtime: ${relative(root, full)}`);
    }
  }
}

async function ensureSdk({ platform, workDir, sourceCache, sdkDir, cmakeBin }) {
  if (sdkDir) {
    assert(existsSync(join(sdkDir, 'CMakeLists.txt')), `Invalid --sdk directory: ${sdkDir}`);
    return sdkDir;
  }
  const spec = cefSources.platforms[platform];
  await mkdir(sourceCache, { recursive: true });
  const archivePath = join(sourceCache, spec.archive);
  let needDownload = true;
  if (existsSync(archivePath)) {
    const info = await stat(archivePath);
    if (info.size === spec.size && (await hashFile(archivePath, 'sha1')) === spec.sha1) {
      needDownload = false;
    } else {
      await rm(archivePath, { force: true });
    }
  }
  if (needDownload) {
    const url = `${cefSources.baseUrl.replace(/\/$/, '')}/${encodeURIComponent(spec.archive)}`;
    log(`downloading ${spec.archive} (${spec.size} bytes)`);
    const response = await fetch(url, { signal: AbortSignal.timeout(10 * 60 * 1000) });
    if (!response.ok || !response.body) {
      throw new Error(`Failed to download CEF SDK from ${url}: HTTP ${response.status}`);
    }
    const partPath = `${archivePath}.part`;
    await pipeline(Readable.fromWeb(response.body), createWriteStream(partPath));
    const info = await stat(partPath);
    if (info.size !== spec.size) {
      await rm(partPath, { force: true });
      throw new Error(`CEF SDK size mismatch: expected ${spec.size}, got ${info.size}`);
    }
    const digest = await hashFile(partPath, 'sha1');
    if (digest !== spec.sha1) {
      await rm(partPath, { force: true });
      throw new Error(`CEF SDK SHA-1 mismatch: expected ${spec.sha1}, got ${digest}`);
    }
    await rename(partPath, archivePath);
    log(`downloaded and verified ${spec.archive}`);
  } else {
    log(`using cached ${spec.archive}`);
  }
  const extracted = join(workDir, 'sdk');
  if (!existsSync(join(extracted, 'CMakeLists.txt'))) {
    const stage = join(workDir, '.sdk-extract');
    await rm(stage, { recursive: true, force: true });
    await rm(extracted, { recursive: true, force: true });
    await mkdir(stage, { recursive: true });
    log(`extracting ${spec.archive}`);
    await run(cmakeBin, ['-E', 'tar', 'xjf', archivePath], { cwd: stage });
    const entries = await readdir(stage);
    assert.equal(entries.length, 1, `Expected a single top-level directory in ${spec.archive}, got ${entries.join(', ')}`);
    await rename(join(stage, entries[0]), extracted);
    await rm(stage, { recursive: true, force: true });
    log(`extracted ${spec.archive}`);
  }
  return extracted;
}

async function assembleMacos(sdkDir, builtBinary, resultDir) {
  const appName = 'MotionHarness CEF';
  const contents = join(resultDir, `${appName}.app`, 'Contents');
  const frameworks = join(contents, 'Frameworks');
  await mkdir(join(contents, 'MacOS'), { recursive: true });
  await mkdir(frameworks, { recursive: true });
  await cp(
    join(sdkDir, 'Release', 'Chromium Embedded Framework.framework'),
    join(frameworks, 'Chromium Embedded Framework.framework'),
    { recursive: true, dereference: false },
  );
  await writeFile(join(contents, 'Info.plist'), infoPlist(appName, 'top.motionharness.cef'));
  const mainBin = join(contents, 'MacOS', appName);
  await copyFile(builtBinary, mainBin);
  await chmod(mainBin, 0o755);
  const helpers = [
    ['MotionHarness CEF Helper', 'top.motionharness.cef.helper'],
    ['MotionHarness CEF Helper (GPU)', 'top.motionharness.cef.helper.gpu'],
    ['MotionHarness CEF Helper (Renderer)', 'top.motionharness.cef.helper.renderer'],
    ['MotionHarness CEF Helper (Plugin)', 'top.motionharness.cef.helper.plugin'],
    ['MotionHarness CEF Helper (Alerts)', 'top.motionharness.cef.helper.alerts'],
  ];
  for (const [name, bundleId] of helpers) {
    const helperContents = join(frameworks, `${name}.app`, 'Contents');
    await mkdir(join(helperContents, 'MacOS'), { recursive: true });
    await writeFile(join(helperContents, 'Info.plist'), infoPlist(name, bundleId));
    const dest = join(helperContents, 'MacOS', name);
    await copyFile(builtBinary, dest);
    await chmod(dest, 0o755);
  }
}

async function assembleWindows(sdkDir, builtBinary, resultDir) {
  await mkdir(resultDir, { recursive: true });
  await cp(join(sdkDir, 'Release'), resultDir, { recursive: true });
  await cp(join(sdkDir, 'Resources'), resultDir, { recursive: true });
  await copyFile(builtBinary, join(resultDir, 'mh-cef-worker.exe'));
}

async function assembleLinux(sdkDir, builtBinary, resultDir) {
  await mkdir(resultDir, { recursive: true });
  const releaseDir = join(sdkDir, 'Release');
  for (const entry of await readdir(releaseDir, { withFileTypes: true })) {
    const src = join(releaseDir, entry.name);
    const dst = join(resultDir, entry.name);
    if (entry.isDirectory()) {
      await cp(src, dst, { recursive: true });
    } else if (entry.name.startsWith('lib') && (entry.name.endsWith('.so') || entry.name.includes('.so.'))) {
      await run('strip', ['--strip-unneeded', '-o', dst, src]);
      await chmod(dst, 0o755);
    } else {
      await copyFile(src, dst);
      if ((await stat(src)).mode & 0o111) await chmod(dst, 0o755);
    }
  }
  await cp(join(sdkDir, 'Resources'), resultDir, { recursive: true });
  const dstBin = join(resultDir, 'mh-cef-worker');
  await copyFile(builtBinary, dstBin);
  await chmod(dstBin, 0o755);
}

export async function buildCefRuntime({
  platform = `${process.platform}-${process.arch}`,
  workDir,
  sourceCache,
  sdkDir,
  wrapperLib,
  cmakeBin = 'cmake',
  ninjaBin,
  jobs = Math.max(1, availableParallelism()),
}) {
  assert(Object.hasOwn(releasePlatforms, platform), `Unsupported platform: ${platform}`);
  const spec = cefSources.platforms[platform];
  assert(spec, `Missing CEF source lock for platform: ${platform}`);
  await mkdir(workDir, { recursive: true });
  const resolvedSdk = await ensureSdk({ platform, workDir, sourceCache, sdkDir, cmakeBin });
  const generatorArgs = ninjaBin
    ? ['-G', 'Ninja', `-DCMAKE_MAKE_PROGRAM=${ninjaBin}`]
    : ['-G', 'Ninja'];

  let resolvedWrapper = wrapperLib;
  if (!resolvedWrapper) {
    const wrapperBuild = join(workDir, 'wrapper-build');
    resolvedWrapper = join(
      wrapperBuild,
      'libcef_dll_wrapper',
      platform.startsWith('win32-') ? 'libcef_dll_wrapper.lib' : 'libcef_dll_wrapper.a',
    );
    if (!existsSync(resolvedWrapper)) {
      await run(cmakeBin, [
        ...generatorArgs,
        '-S',
        resolvedSdk,
        '-B',
        wrapperBuild,
        '-DCMAKE_BUILD_TYPE=Release',
        '-DUSE_SANDBOX=OFF',
        `-DPROJECT_ARCH=${spec.projectArch}`,
      ]);
      await run(cmakeBin, [
        '--build',
        wrapperBuild,
        '--target',
        'libcef_dll_wrapper',
        '-j',
        String(jobs),
      ]);
    }
  }
  assert(existsSync(resolvedWrapper), `Missing libcef_dll_wrapper at ${resolvedWrapper}`);

  const workerBuild = join(workDir, 'worker-build');
  await rm(workerBuild, { recursive: true, force: true });
  await run(cmakeBin, [
    ...generatorArgs,
    '-S',
    workerSourceDir,
    '-B',
    workerBuild,
    '-DCMAKE_BUILD_TYPE=Release',
    `-DCEF_ROOT=${resolvedSdk}`,
    `-DCEF_WRAPPER_LIB=${resolvedWrapper}`,
    ...(platform === 'darwin-arm64'
      ? ['-DCMAKE_OSX_ARCHITECTURES=arm64']
      : platform === 'darwin-x64'
        ? ['-DCMAKE_OSX_ARCHITECTURES=x86_64']
        : []),
  ]);
  await run(cmakeBin, ['--build', workerBuild, '-j', String(jobs)]);

  const builtBinary = join(
    workerBuild,
    platform.startsWith('win32-') ? 'mh-cef-worker.exe' : 'mh-cef-worker',
  );
  assert(existsSync(builtBinary), `Missing built worker binary at ${builtBinary}`);

  const resultDir = join(workDir, 'result');
  log(`assembling runtime for ${platform}`);
  await rm(resultDir, { recursive: true, force: true });
  if (platform.startsWith('darwin-')) {
    await assembleMacos(resolvedSdk, builtBinary, resultDir);
  } else if (platform.startsWith('win32-')) {
    await assembleWindows(resolvedSdk, builtBinary, resultDir);
  } else {
    await assembleLinux(resolvedSdk, builtBinary, resultDir);
  }

  const licenseDir = join(resultDir, 'licenses', 'cef');
  await mkdir(licenseDir, { recursive: true });
  for (const notice of ['LICENSE.txt', 'CREDITS.html']) {
    const src = join(resolvedSdk, notice);
    if (existsSync(src)) await copyFile(src, join(licenseDir, notice));
  }

  const workerPath = join(resultDir, ...spec.worker.split('/'));
  assert(existsSync(workerPath), `Assembled worker missing at ${workerPath}`);
  const manifest = {
    format: 'mh-cef-runtime',
    formatVersion: 1,
    version: cefSources.packageVersion,
    platform,
    cefVersion: cefSources.cefVersion,
    chromiumVersion: cefSources.chromiumVersion,
    protocolVersion: cefSources.protocolVersion,
    worker: spec.worker,
    workerSha256: await hashFile(workerPath, 'sha256'),
  };
  await writeFile(join(resultDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  await assertNoSymlinks(resultDir);
  return { resultDir, manifest };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  let platform = `${process.platform}-${process.arch}`;
  let workDir;
  let sourceCache;
  let sdkDir;
  let wrapperLib;
  let cmakeBin = 'cmake';
  let ninjaBin;
  let jobs = Math.max(1, availableParallelism());
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--platform') platform = args[++i];
    else if (arg === '--work') workDir = resolve(args[++i]);
    else if (arg === '--source-cache') sourceCache = resolve(args[++i]);
    else if (arg === '--sdk') sdkDir = resolve(args[++i]);
    else if (arg === '--wrapper') wrapperLib = resolve(args[++i]);
    else if (arg === '--cmake') cmakeBin = args[++i];
    else if (arg === '--ninja') ninjaBin = resolve(args[++i]);
    else if (arg === '--jobs') jobs = Number(args[++i]);
    else throw new Error(`Unknown CEF build option: ${arg}`);
  }
  if (!workDir || (!sdkDir && !sourceCache)) {
    throw new Error('Usage: node build.mjs --work <dir> (--source-cache <dir> | --sdk <dir>) [--platform <id>] [--wrapper <path>] [--cmake <bin>] [--ninja <bin>] [--jobs <n>]');
  }
  const output = await buildCefRuntime({ platform, workDir, sourceCache, sdkDir, wrapperLib, cmakeBin, ninjaBin, jobs });
  console.log(JSON.stringify(output, null, 2));
}
