import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import {
  checksumsAssetName,
  githubReleaseAssetNames,
  githubReleaseBridgeFilename,
  githubReleaseStandaloneFilename,
  inspectTarGzArchive,
  inspectZipArchive,
  parseChecksumsFile,
  writeTarGzEntries,
  writeZipEntries,
} from './github-release-assets.mjs';
import { mediaPlatforms, platforms } from './npm-launcher.mjs';
import { sourceLock } from './media/build.mjs';
import { mediaPackageFilename, mediaPackageVersion, mediaStandaloneFilename } from './media/pack.mjs';
import { compareVersions } from './software-update.mjs';
import { assertNativeArchitecture, releasePlatforms, repositoryUrl } from './platform.mjs';
import { command } from './process.mjs';
import { assertPublishedPackageVersions, workspaceRoot } from '../../../scripts/published-package-versions.mjs';

const gunzipAsync = promisify(gunzip);

export const registry = 'https://registry.npmjs.org/';
export { repositoryUrl } from './platform.mjs';
export {
  checksumsAssetName,
  githubReleaseAssetNames,
  githubReleaseBridgeFilename,
  githubReleaseStandaloneFilename,
  inspectTarGzArchive,
  inspectZipArchive,
  parseChecksumsFile,
} from './github-release-assets.mjs';
export const npmVersion = '11.21.0';
export const bridgePackageName = '@motionharness/bridge-davinci';
const entryPackageName = '@motionharness/cli';
const sdkPackageName = '@motionharness/sdk';
const platformIds = Object.keys(releasePlatforms);
const mediaPlatformIds = Object.keys(mediaPlatforms);
const sharedBuildPlatform = 'darwin-arm64';
const cliPackagesFor = platform => platform === sharedBuildPlatform ? [platforms[platform], entryPackageName] : [platforms[platform]];
export const packageNames = [sdkPackageName, ...platformIds.map(id => platforms[id]), entryPackageName, bridgePackageName];
export const bridgeNativeFiles = ['resources/MotionHarnessBridge.app/Contents/MacOS/MotionHarnessBridge',
  'resources/HotionHarness.ofx.bundle/Contents/MacOS/HotionHarness.ofx', 'resources/MotionHarnessInstall'];
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const digest = (bytes, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest(algorithm === 'sha512' ? 'base64' : 'hex');
const filename = (name, version) => `${name.replace('@', '').replace('/', '-')}-${version}.tgz`;
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspaceRoot, encoding: 'utf8' }).trim();
const temporary = path => {
  const target = resolve(path), within = relative(resolve(workspaceRoot, '.tmp'), target);
  if (!within || within.startsWith('..') || isAbsolute(within)) throw new Error('CI outputs must be inside the workspace .tmp directory');
  return target;
};

export function tagVersion(tag) {
  if (typeof tag !== 'string' || !tag.startsWith('v') || !stable.test(tag.slice(1))) throw new Error('Release tag must be a stable vMAJOR.MINOR.PATCH version');
  return tag.slice(1);
}

export async function checkVersion(tag, root = workspaceRoot) {
  const version = tagVersion(tag);
  assert.equal((await assertPublishedPackageVersions(root)).version, version, 'Tag and source versions differ');
  const lock = await readFile(join(root, 'products/cli/Cargo.lock'), 'utf8');
  const locked = /\[\[package\]\]\r?\nname = "mh-cli"\r?\nversion = "([^"]+)"/.exec(lock)?.[1];
  assert.equal(locked, version, 'Tag and Cargo.lock mh-cli version differ');
  return version;
}

const releaseWorkflow = '.github/workflows/release.yml';
const positiveId = /^[1-9]\d*$/;
export const githubReleaseBundleArtifactName = 'github-release-bundle';

export function releaseCandidateTrailer({ runId, attempt, artifactIds }) {
  return `${runId}/${attempt} ${artifactIds.join(',')}`;
}

export function parseReleaseCandidateTrailer(value) {
  const fields = /^([1-9]\d*)\/([1-9]\d*) ([1-9]\d*(?:,[1-9]\d*)*)$/.exec(value);
  assert(fields, 'The tag must name a verified release candidate. Use maintainer-release.mjs promote.');
  const [, runId, attempt, ids] = fields;
  const artifactIds = ids.split(',');
  assert(artifactIds.length === platformIds.length && new Set(artifactIds).size === platformIds.length, 'The tag must pin one artifact per release platform');
  return { runId, attempt, artifactIds };
}

async function githubJson(path) {
  const { stdout } = await command('gh', ['api', '--hostname', 'github.com', path], { capture: true, timeoutMs: 30000 });
  return JSON.parse(stdout);
}

export async function releaseCandidate({ tag, commit, repo, runId, attempt, artifactIds }, read = githubJson) {
  const version = tagVersion(tag);
  assert.match(commit, /^[a-f0-9]{40}$/, 'Invalid release commit');
  assert.match(repo, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, 'Expected owner/repo');
  assert.match(runId, positiveId, 'Expected a release candidate run ID');
  if (attempt !== undefined) assert.match(attempt, positiveId, 'Expected a candidate run attempt');
  const path = `repos/${repo}/actions/runs/${runId}`;
  const run = await read(attempt ? `${path}/attempts/${attempt}` : path);
  const selectedAttempt = String(run.run_attempt);
  assert.equal(String(run.id), runId, 'Candidate run ID differs');
  assert(positiveId.test(selectedAttempt) && (!attempt || selectedAttempt === attempt), 'Candidate attempt differs');
  assert.equal(run.path?.split('@')[0], releaseWorkflow, 'Candidate workflow differs');
  assert.equal(run.event, 'workflow_dispatch', 'Expected a release candidate run');
  assert.equal(run.head_repository?.full_name?.toLowerCase(), repo.toLowerCase(), 'Candidate source repository differs');
  assert.equal(run.head_branch, `release/${version}`, 'Candidate release branch differs');
  assert.equal(run.head_sha, commit, 'Candidate source commit differs');
  assert(run.status === 'completed' && run.conclusion === 'success', 'The release candidate has not succeeded');
  const [{ jobs }, { artifacts }] = await Promise.all([
    read(`${path}/attempts/${selectedAttempt}/jobs?per_page=100`),
    read(`${path}/artifacts?per_page=100`),
  ]);
  const audit = jobs.find(job => job.name === 'audit-candidate' && job.conclusion === 'success');
  assert(audit && Number.isFinite(Date.parse(audit.started_at)), 'The release candidate must pass the package audit');
  const ids = platformIds.map((platform, index) => {
    const matches = artifacts.filter(item => item.name === platform && item.workflow_run?.head_sha === commit &&
      Date.parse(item.created_at) <= Date.parse(audit.started_at));
    const item = matches[0];
    assert(matches.length === 1 && item.expired === false && positiveId.test(String(item.id)), `Expected one usable candidate artifact for ${platform}`);
    const id = String(item.id);
    assert(!artifactIds || id === artifactIds[index], `Pinned candidate artifact differs for ${platform}`);
    return id;
  });
  const bundleMatches = artifacts.filter(item => item.name === githubReleaseBundleArtifactName && item.workflow_run?.head_sha === commit && item.expired === false && positiveId.test(String(item.id)) && (!Number.isFinite(Date.parse(item.created_at)) || Date.parse(item.created_at) >= Date.parse(audit.started_at)))
    .sort((a, b) => Date.parse(b.created_at ?? 0) - Date.parse(a.created_at ?? 0));
  const githubReleaseBundleId = bundleMatches[0] ? String(bundleMatches[0].id) : '';
  return { runId, attempt: selectedAttempt, artifactIds: ids, ...(githubReleaseBundleId ? { githubReleaseBundleId } : {}) };
}

async function verifyTaggedCandidate(tag) {
  await checkVersion(tag);
  const commit = head(), ref = `refs/tags/${tag}`;
  const git = args => execFileSync('git', args, { cwd: workspaceRoot, encoding: 'utf8' }).trim();
  assert.equal(git(['cat-file', '-t', ref]), 'tag', 'Use an annotated release tag');
  assert.equal(git(['rev-parse', `${ref}^{commit}`]), commit, 'Release tag commit differs');
  const stamp = parseReleaseCandidateTrailer(git(['for-each-ref', '--format=%(trailers:key=Release-Candidate,valueonly)', ref]));
  const candidate = await releaseCandidate({ tag, commit, repo: process.env.GITHUB_REPOSITORY, ...stamp });
  const outputs = [
    `candidate-run=${candidate.runId}`,
    `candidate-artifacts=${candidate.artifactIds.join(',')}`,
    `artifact-github-release-bundle=${candidate.githubReleaseBundleId ?? ''}`,
    ...platformIds.map((platform, index) => `artifact-${platform}=${candidate.artifactIds[index]}`),
  ];
  await writeFile(process.env.GITHUB_OUTPUT, outputs.join('\n') + '\n', { flag: 'a' });
  console.log(`Verified release candidate ${candidate.runId}/${candidate.attempt} for ${tag}`);
}

export async function inspectArchive(path) {
  const bytes = await readFile(path), tar = await gunzipAsync(bytes, { maxOutputLength: 512 * 1024 * 1024 }), files = new Map();
  const text = (header, offset, length) => header.subarray(offset, offset + length).toString().split('\0')[0];
  let ended = false;
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) { ended = true; break; }
    const size = Number.parseInt(text(header, 124, 12).trim(), 8);
    const checksum = Number.parseInt(text(header, 148, 8).trim(), 8);
    assert.equal(header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0), checksum, 'Invalid tar header checksum');
    const prefix = text(header, 345, 155), name = `${prefix ? prefix + '/' : ''}${text(header, 0, 100)}`;
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) throw new Error('Truncated npm archive');
    const directory = header[156] === 53, normalized = directory ? name.replace(/\/$/, '') : name;
    if (normalized === 'package' && directory && size === 0) { offset += 512; continue; }
    if (!normalized.startsWith('package/') || /[\\:\0]/.test(normalized) || normalized.slice(8).split('/').some(part => part === '..' || part === '.' || part === '')) throw new Error('Unsafe npm archive path');
    if (directory) assert.equal(size, 0, 'Directory entries cannot contain payloads');
    if (header[156] === 0 || header[156] === 48) {
      const path = name.slice(8);
      if (files.has(path)) throw new Error(`Duplicate archive file: ${path}`);
      files.set(path, { bytes: tar.subarray(offset + 512, offset + 512 + size), mode: Number.parseInt(text(header, 100, 8).trim(), 8) });
    } else if (header[156] !== 53) throw new Error('Only regular files and directories are allowed in npm artifacts');
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  if (!ended || !files.has('package.json')) throw new Error('Incomplete npm archive');
  return { manifest: JSON.parse(files.get('package.json').bytes), files, sha256: digest(bytes), integrity: `sha512-${digest(bytes, 'sha512')}` };
}

async function describePackage(output, info) {
  const path = join(output, info.filename), actual = await inspectArchive(path);
  return { name: actual.manifest.name, version: actual.manifest.version, filename: info.filename, sha256: actual.sha256, integrity: actual.integrity, manifest: actual.manifest, files: [...actual.files.keys()].sort() };
}

export async function buildArtifacts(tag, output, options = {}) {
  const version = await checkVersion(tag), commit = head();
  const platform = options.targetPlatform ?? process.env.RELEASE_PLATFORM ?? `${process.platform}-${process.arch}`;
  if (!platformIds.includes(platform)) throw new Error(`Build on a supported platform: ${platformIds.join(', ')}`);
  const skipWorkspaceBuild = options.skipWorkspaceBuild ?? process.env.MH_SKIP_WORKSPACE_BUILD === '1';
  const skipDoctor = options.skipDoctor ?? process.env.MH_SKIP_DOCTOR === '1';
  const bundleMedia = options.bundleMedia ?? process.env.MH_BUNDLE_MEDIA === '1';
  output = temporary(output);
  await mkdir(dirname(output), { recursive: true }); await mkdir(output);
  const native = join(output, 'native');
  await command(process.execPath, [
    fileURLToPath(new URL('./build.mjs', import.meta.url)),
    '--out', native,
    '--target-platform', platform,
    ...(skipWorkspaceBuild ? ['--skip-workspace-build'] : []),
    ...(skipDoctor ? ['--skip-doctor'] : []),
    ...(bundleMedia ? ['--bundle-media'] : []),
  ], { cwd: workspaceRoot, timeoutMs: 75 * 60 * 1000 });
  const { packNpmRelease } = await import('./npm-pack.mjs');
  const packed = await packNpmRelease(native);
  const packages = [];
  for (const name of cliPackagesFor(platform)) {
    const item = packed.packages.find(item => item.manifest.name === name);
    assert(item, `Missing assembled package ${name}`);
    await copyFile(join(native, item.filename), join(output, item.filename));
    packages.push(await describePackage(output, item));
  }
  if (platform === sharedBuildPlatform) {
    const [sdkResult, bridgeResult] = await Promise.all([
      command('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', output], { cwd: join(workspaceRoot, 'products/sdk'), capture: true }),
      command(process.execPath, ['packages/bridge/davinci/scripts/package.mjs'], { cwd: workspaceRoot, capture: true, timeoutMs: 10 * 60 * 1000 }),
    ]);
    const sdk = JSON.parse(sdkResult.stdout);
    assert.equal(sdk.length, 1);
    const bridge = JSON.parse(bridgeResult.stdout);
    const bridgeName = basename(bridge.tarball);
    assert.equal(bridgeName, filename(bridgePackageName, version));
    await copyFile(bridge.tarball, join(output, bridgeName));
    const [sdkDescribed, bridgeDescribed, bridgeInspected] = await Promise.all([
      describePackage(output, sdk[0]),
      describePackage(output, { filename: bridgeName }),
      inspectArchive(join(output, bridgeName)),
    ]);
    validateBridgePackage(bridgeInspected, version);
    packages.push(sdkDescribed, bridgeDescribed);
  }
  await Promise.all(packages.map(item => writeFile(join(output, item.filename + '.sha256'), `${item.sha256}  ${item.filename}\n`)));
  const build = await json(join(native, 'build-report.json'));
  await writeFile(join(output, 'release-artifact.json'), JSON.stringify({ format: 'mh-ci-release', tag, version, commit, platform, build, packages }, null, 2) + '\n');
  console.log(`Prepared ${platform}: ${packages.map(item => item.name).join(', ')}`);
}

export async function verifyBinaryArtifact(tag, platform, artifactsDirectory, { env = process.env } = {}) {
  const version = await checkVersion(tag);
  const commit = head();
  assert(platformIds.includes(platform), `Unknown release platform: ${platform}`);
  const spec = releasePlatforms[platform];
  assert.equal(`${process.platform}-${process.arch}`, platform, `Binary verification for ${platform} must run on ${platform}`);
  const verified = await verifyArtifacts(artifactsDirectory, { tag, commit, platforms: [platform] });
  const platformPkg = verified.packages.find(item => item.name === platforms[platform]);
  assert(platformPkg, `Missing verified platform package for ${platform}`);
  const inspected = await inspectArchive(platformPkg.path);
  const binaryEntry = inspected.files.get(`bin/${spec.binary}`);
  assert(binaryEntry, `Missing binary bin/${spec.binary}`);
  const report = await json(join(resolve(artifactsDirectory), platform, 'release-artifact.json'));
  const workRoot = temporary(join(workspaceRoot, '.tmp/verify-binary', platform));
  await rm(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await mkdir(workRoot, { recursive: true });
  const executable = join(workRoot, spec.binary);
  try {
    await writeFile(executable, binaryEntry.bytes, { mode: 0o755 });
    await chmod(executable, 0o755);
    const runEnv = {
      ...env,
      MH_CACHE_DIR: join(workRoot, 'cache'),
      MH_TELEMETRY_DATA_DIR: join(workRoot, 'telemetry'),
      MH_TELEMETRY_ENDPOINT: '',
      MH_MEDIA_AUTO_DOWNLOAD: '0',
    };
    const nativeVersion = (await command(executable, ['--version'], { cwd: workRoot, env: runEnv, capture: true })).stdout.trim();
    assert.equal(nativeVersion, `mh ${version}`, 'Verified binary version differs');
    const help = (await command(executable, ['--help'], { cwd: workRoot, env: runEnv, capture: true })).stdout;
    assert.equal(/^\s+auth(?:\s|$)/m.test(help), Boolean(report.build.authEnabled), 'Verified binary auth feature differs');
    const doctor = JSON.parse((await command(executable, ['doctor', '--output-format', 'json'], { cwd: workRoot, env: runEnv, capture: true })).stdout);
    assert.equal(doctor.ok, true, `Doctor failed for ${platform}: ${JSON.stringify(doctor)}`);
    assert.equal(doctor.resources?.source, 'embedded', 'Doctor did not load embedded resources');
    if (report.build.payloadSha256) assert.equal(doctor.resources?.payloadSha256, report.build.payloadSha256, 'Doctor payloadSha256 differs');
    if (doctor.browser?.executable) assert.equal(doctor.browser?.launch?.ok, true, `Browser launch failed on ${platform}: ${JSON.stringify(doctor.browser)}`);
    console.log(`Verified ${platform} binary on native runner (${version})`);
    return doctor;
  } finally {
    await rm(workRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

export function validateBridgePackage({ manifest, files }, version) {
  assert.equal(manifest.name, bridgePackageName); assert.equal(manifest.version, version);
  assert.deepEqual(manifest.os, ['darwin']); assert.deepEqual([...manifest.cpu].sort(), ['arm64', 'x64']);
  assert.equal(manifest.exports?.['.'], './dist/runner.mjs');
  for (const key of ['scripts', 'dependencies', 'devDependencies']) assert.equal(Object.keys(manifest[key] ?? {}).length, 0, `Bridge must not ship ${key}`);
  const required = ['bridge-manifest.json', 'dist/runner.mjs', 'resources/menu-entry.py', 'OPENFX_LICENSE',
    ...['resolve_rpc', 'inspector_runtime', 'intrinsic_runtime', 'instance_runtime', 'legacy_conversion', 'runtime_io'].map(name => `dist/${name}.py`),
    ...bridgeNativeFiles, 'resources/MotionHarnessBridge.app/Contents/Info.plist', 'resources/HotionHarness.ofx.bundle/Contents/Info.plist'];
  for (const path of required) assert(files.get(path)?.bytes.length, `Missing bridge resource: ${path}`);
  const record = JSON.parse(files.get('bridge-manifest.json').bytes);
  assert.equal(record.schemaVersion, 1); assert.equal(record.protocol, 1);
  assert.equal(record.name, bridgePackageName); assert.equal(record.version, version); assert.equal(record.cliVersion, version);
  assert.deepEqual(Object.keys(record.cliRange ?? {}).sort(), ['maxExclusive', 'minInclusive'], 'Bridge must declare cliRange');
  assert(compareVersions(record.cliRange.minInclusive, version) <= 0 && compareVersions(version, record.cliRange.maxExclusive) < 0, 'Bridge cliRange must include its own CLI version');
  assert.equal(new Set(record.files.map(file => file.path)).size, record.files.length, 'Duplicate bridge resources');
  assert.deepEqual([...files.keys()].sort(), ['package.json', 'bridge-manifest.json', ...record.files.map(file => file.path)].sort(), 'Bridge inventory differs');
  for (const file of record.files) {
    assert(!/(?:^|\/)(?:node_modules|\.tmp|tests|src|__pycache__)(?:\/|$)|\.(?:log|jsonl|map|pyc)$/.test(file.path), `Development artifact in bridge: ${file.path}`);
    const actual = files.get(file.path);
    assert.equal(digest(actual.bytes), file.sha256, `Bridge resource digest differs: ${file.path}`);
    if (file.executable) assert(actual.mode & 0o111, `Bridge resource lost executable mode: ${file.path}`);
    assert(!actual.bytes.includes(Buffer.from(workspaceRoot)), `Bridge resource contains checkout path: ${file.path}`);
  }
  for (const path of bridgeNativeFiles) {
    const { bytes, mode } = files.get(path);
    assert(mode & 0o111, `Bridge native entry lost executable mode: ${path}`);
    assert(bytes.length >= 48 && bytes.readUInt32BE(0) === 0xcafebabe && bytes.readUInt32BE(4) === 2, `Expected universal Mach-O: ${path}`);
    const architectures = [];
    for (const index of [0, 1]) {
      const at = 8 + index * 20, cpu = bytes.readUInt32BE(at), offset = bytes.readUInt32BE(at + 8), size = bytes.readUInt32BE(at + 12);
      assert(offset >= 48 && size >= 8 && offset + size <= bytes.length, `Invalid Mach-O slice: ${path}`);
      assert(bytes.readUInt32LE(offset) === 0xfeedfacf && bytes.readUInt32LE(offset + 4) === cpu, `Mach-O slice architecture differs: ${path}`);
      architectures.push(cpu);
    }
    assert.deepEqual(architectures.sort(), [0x01000007, 0x0100000c], `Missing bridge architecture: ${path}`);
  }
}

function expectedEntryOptionalDependencies(version, build) {
  const base = Object.fromEntries(platformIds.map(id => [platforms[id], version]));
  if (build?.mediaBundled === false) {
    const mediaVersion = build.mediaPackageVersion ?? sourceLock.packageVersion;
    for (const id of mediaPlatformIds) base[mediaPlatforms[id]] = mediaVersion;
  }
  return base;
}

function validatePackage(actual, item, build, platform) {
  const { manifest, files } = actual;
  assert.deepEqual(manifest, item.manifest, `Archive manifest differs: ${item.name}`);
  assert.deepEqual([...files.keys()].sort(), item.files, `Archive file list differs: ${item.name}`);
  assert.equal(actual.sha256, item.sha256, `Archive checksum differs: ${item.name}`);
  assert.equal(actual.integrity, item.integrity, `Archive integrity differs: ${item.name}`);
  assert.equal(manifest.name, item.name); assert.equal(manifest.version, item.version);
  assert.equal(manifest.repository?.type, 'git'); assert.equal(manifest.repository?.url, repositoryUrl, 'Package repository must match the trusted publisher');
  assert.equal(manifest.license, item.name === sdkPackageName ? 'MIT' : 'GPL-3.0-only'); assert(files.has('LICENSE'), 'Missing package license');
  assert(!manifest.private, 'Cannot publish a private workspace manifest');
  if (item.name === sdkPackageName) {
    assert(files.has('dist/index.js') && files.has('dist/index.d.ts'), 'SDK runtime or declarations missing');
    for (const entry of Object.values(manifest.exports ?? {})) for (const path of Object.values(entry)) {
      assert(typeof path === 'string' && path.startsWith('./dist/') && files.has(path.slice(2)), 'Missing SDK export');
    }
    for (const path of files.keys()) assert(path.startsWith('dist/') || ['package.json', 'README.md', 'LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md'].includes(path), `Unexpected SDK payload: ${path}`);
  } else if (item.name === bridgePackageName) {
    validateBridgePackage(actual, item.version);
  } else {
    if (item.name === entryPackageName) {
      assert.deepEqual(manifest.scripts, { postinstall: 'node bin/install-studio.mjs' }, 'Unexpected CLI lifecycle scripts');
      assert.deepEqual(manifest.optionalDependencies, expectedEntryOptionalDependencies(item.version, build));
      assert.deepEqual([...manifest.os].sort(), ['darwin', 'linux', 'win32']); assert.deepEqual([...manifest.cpu].sort(), ['arm64', 'x64']);
      assert.equal(manifest.bin.mh, 'bin/mh');
      for (const path of ['bin/mh', 'bin/install-studio.mjs', 'bin/npm-resolve.mjs', 'bin/windows-update.mjs']) assert(files.has(path), `Missing entry file ${path}`);
      assert(files.get('bin/mh').mode & 0o111, 'CLI entry lost executable mode');
    } else {
      assert.equal(Object.keys(manifest.scripts ?? {}).length, 0, 'Native packages must not execute lifecycle scripts');
      const binary = `bin/${platform.binary}`;
      assert.deepEqual(manifest.os, [platform.os]); assert.deepEqual(manifest.cpu, [platform.cpu]);
      assert.deepEqual(manifest.libc, platform.libc ? [platform.libc] : undefined);
      assert(files.has(binary), 'Native binary missing');
      const bytes = files.get(binary).bytes;
      assert.equal(digest(bytes), build.sha256, 'Native payload differs from the audited binary');
      assert.equal(bytes.length, build.bytes, 'Native binary size differs');
      assertNativeArchitecture(bytes, platform);
      if (platform.os !== 'win32') assert(files.get(binary).mode & 0o111, 'Native binary lost executable mode');
    }
    assert.deepEqual([...files.keys()].sort(), ['package.json', ...manifest.files].sort(), 'Unexpected CLI package payload');
  }
}

export async function verifyArtifacts(directory, { tag, commit, platforms: selectedPlatforms = platformIds, archiveCache } = {}) {
  const version = tagVersion(tag);
  assert.match(commit, /^[a-f0-9]{40}$/, 'Invalid release commit');
  assert(selectedPlatforms.length && selectedPlatforms.every(id => platformIds.includes(id)) && new Set(selectedPlatforms).size === selectedPlatforms.length, 'Invalid release platform selection');
  const perPlatform = await Promise.all(selectedPlatforms.map(async platform => {
    const root = join(resolve(directory), platform), report = await json(join(root, 'release-artifact.json'));
    assert.equal(report.format, 'mh-ci-release'); assert.equal(report.platform, platform);
    assert.equal(report.tag, tag); assert.equal(report.version, version); assert.equal(report.commit, commit, 'Artifact commit differs');
    assert.equal(report.build.format, 'mh-cli-binary'); assert.equal(report.build.formatVersion, 1);
    assert.equal(report.build.candidate, false, 'Candidate artifacts cannot be published');
    assert.equal(report.build.authEnabled, true, 'Official releases must include authentication and Hub commands');
    assert.equal(report.build.cliVersion, version);
    assert.equal(report.build.pnpm, '10.33.0'); assert.equal(report.build.nodeBundled, false);
    assert.deepEqual([report.build.platform.os, report.build.platform.cpu], platform.split('-'));
    const expected = cliPackagesFor(platform);
    if (platform === sharedBuildPlatform) expected.push(sdkPackageName, bridgePackageName);
    assert.deepEqual(report.packages.map(item => item.name).sort(), expected.sort(), 'Incorrect platform artifact packages');
    const verifiedItems = await Promise.all(report.packages.map(async item => {
      assert.equal(item.version, version); assert.equal(item.filename, filename(item.name, version));
      const path = join(root, item.filename);
      const actual = await inspectArchive(path);
      if (archiveCache) archiveCache.set(path, actual);
      validatePackage(actual, item, report.build, releasePlatforms[platform]);
      assert.equal((await readFile(path + '.sha256', 'utf8')).trim(), `${actual.sha256}  ${item.filename}`, 'Checksum file differs');
      return { ...item, path };
    }));
    return verifiedItems;
  }));
  const packages = perPlatform.flat();
  const expected = selectedPlatforms.flatMap(platform => [...cliPackagesFor(platform), ...(platform === sharedBuildPlatform ? [sdkPackageName, bridgePackageName] : [])]);
  assert.deepEqual(packages.map(item => item.name).sort(), expected.sort());
  return { format: 'mh-ci-publication', tag, version, commit, packages };
}

function compareRegistryLatestToRelease(a, b) {
  const parsed = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(a);
  const numeric = /^(0|[1-9]\d*)$/;
  const identifiers = (value, prerelease) => !value || value.split('.').every(part =>
    /^[0-9A-Za-z-]+$/.test(part) && (!prerelease || !/^\d+$/.test(part) || numeric.test(part)));
  if (!stable.test(b) || !parsed || !parsed.slice(1, 4).every(part => numeric.test(part)) ||
    !identifiers(parsed[4], true) || !identifiers(parsed[5], false)) throw new Error('Registry latest must be a valid SemVer');
  const left = parsed.slice(1, 4).map(BigInt), right = b.split('.').map(BigInt);
  for (let index = 0; index < 3; index++) if (left[index] !== right[index]) return left[index] > right[index] ? 1 : -1;
  return parsed[4] ? -1 : 0;
}

async function registryVersion(name, version, { registryUrl, fetcher, timeoutMs = 30000 }) {
  let response;
  try {
    response = await fetcher(new URL(`${encodeURIComponent(name)}/${version}`, registryUrl), {
      headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) { throw new Error(`Registry query failed for ${name}@${version}: ${error.cause?.code ?? error.message}`, { cause: error }); }
  if (response.status === 404) { await response.body?.cancel(); return undefined; }
  if (!response.ok) throw new Error(`Registry query failed for ${name}@${version}: HTTP ${response.status}`);
  const value = await response.json();
  assert.equal(value.name, name); assert(typeof value.version === 'string', 'Invalid registry version');
  return value;
}

export async function verifyMediaDependencies(entryManifest, { registryUrl = registry, fetcher = fetch, timeoutMs = 30000 } = {}) {
  const mediaDeps = Object.entries(entryManifest?.optionalDependencies ?? {}).filter(([name]) => Object.values(mediaPlatforms).includes(name));
  if (!mediaDeps.length) return [];
  return Promise.all(mediaDeps.map(async ([name, version]) => {
    const published = await registryVersion(name, version, { registryUrl, fetcher, timeoutMs });
    if (!published) {
      throw new Error(`Missing required media package on npm: ${name}@${version}. Run the Prepare release media workflow with publish=true first.`);
    }
    assert.equal(published.version, version, `Media registry version differs: ${name}`);
    assert.equal(typeof published.dist?.tarball, 'string', `Missing media registry tarball: ${name}`);
    return { name, version, tarball: published.dist.tarball, integrity: published.dist.integrity };
  }));
}

export async function planPublication(artifacts, { registryUrl = registry, fetcher = fetch } = {}) {
  const view = (name, version) => registryVersion(name, version, { registryUrl, fetcher });
  const packages = await Promise.all(artifacts.packages.map(async item => {
    const [published, latest] = await Promise.all([view(item.name, item.version), view(item.name, 'latest')]);
    if (published) {
      assert.equal(published.version, item.version);
      assert.equal(published.dist?.integrity, item.integrity, `Published content conflicts: ${item.name}`);
    } else if (latest && compareRegistryLatestToRelease(latest.version, item.version) > 0) throw new Error(`Refusing to downgrade latest for ${item.name}`);
    return { ...item, status: published ? 'already-published' : 'pending' };
  }));
  return { ...artifacts, packages };
}

export async function verifyRegistryTarball(item, dist, request) {
  assert.equal(typeof dist?.tarball, 'string', `Missing registry tarball: ${item.name}`);
  const response = await request(new URL(dist.tarball));
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 404) return false;
    throw new Error(`Registry tarball download failed for ${item.name}: HTTP ${response.status}`);
  }
  assert(response.body, `Empty registry tarball: ${item.name}`);
  const hash = createHash('sha512');
  for await (const chunk of response.body) hash.update(chunk);
  assert.equal(`sha512-${hash.digest('base64')}`, item.integrity, `Downloaded tarball integrity conflict: ${item.name}`);
  return true;
}

async function waitForDownloads(items, { registryUrl, fetcher, availabilityTimeoutMs, availabilityPollMs, log }) {
  const deadline = Date.now() + availabilityTimeoutMs;
  const requestTimeout = max => Math.max(1, Math.min(max, deadline - Date.now()));
  const pending = new Set(items);
  while (Date.now() < deadline) {
    const checks = await Promise.allSettled([...pending].map(async item => {
      const published = await registryVersion(item.name, item.version, { registryUrl, fetcher, timeoutMs: requestTimeout(30000) });
      if (!published) return;
      assert.equal(published.version, item.version, `Registry version differs: ${item.name}`);
      assert.equal(published.dist?.integrity, item.integrity, `Registry integrity conflict: ${item.name}`);
      const verified = await verifyRegistryTarball(item, published.dist, url => {
        assert.equal(url.origin, new URL(registryUrl).origin, `Unexpected tarball registry: ${item.name}`);
        return fetcher(url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(requestTimeout(180000)) });
      });
      if (verified) {
        pending.delete(item);
        log(`[${item.name}] registry tarball verified`);
      }
    }));
    const failure = checks.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
    if (!pending.size) return;
    const remaining = deadline - Date.now();
    if (remaining > 0) await delay(Math.min(availabilityPollMs, remaining));
  }
  throw new Error(`Timed out waiting for npm downloads: ${[...pending].map(item => `${item.name}@${item.version}`).join(', ')}`);
}

export const publicationStages = ['all', 'prerequisites', 'entry'];

export function provenanceArgument(env = process.env) {
  const visibility = env.MH_RELEASE_REPOSITORY_VISIBILITY;
  assert(['public', 'private', 'internal'].includes(visibility), 'MH_RELEASE_REPOSITORY_VISIBILITY must name the source repository visibility');
  return visibility === 'public' ? '--provenance' : '--provenance=false';
}

export async function publishPackages(plan, output, { stage = 'all', env = process.env, npmCli = process.env.MH_RELEASE_NPM_CLI, registryUrl = registry,
  run = command, timeoutMs = 30 * 60 * 1000, fetcher = fetch, availabilityTimeoutMs = 45 * 60 * 1000, availabilityPollMs = 15000, log = console.log } = {}) {
  assert(publicationStages.includes(stage), 'Invalid publication stage');
  assert.equal(plan.format, 'mh-ci-publication');
  assert.equal(plan.version, tagVersion(plan.tag));
  assert(Number.isSafeInteger(availabilityTimeoutMs) && availabilityTimeoutMs > 0
    && Number.isSafeInteger(availabilityPollMs) && availabilityPollMs > 0, 'Invalid registry download wait');
  const names = plan.packages.map(item => item.name);
  if (stage === 'prerequisites') {
    assert(names.length && new Set(names).size === names.length && names.every(name => name !== entryPackageName && packageNames.includes(name)), 'Invalid prerequisite publication plan');
  } else assert.deepEqual([...names].sort(), [...packageNames].sort());
  for (const item of plan.packages) {
    assert.equal(item.version, plan.version);
    assert(['pending', 'already-published'].includes(item.status), 'Invalid publication state');
    assert.equal(basename(item.path), filename(item.name, plan.version));
  }
  output = temporary(output);
  const entry = plan.packages.find(item => item.name === entryPackageName);
  const prerequisites = plan.packages.filter(item => item !== entry);
  const publishable = stage === 'entry' ? [entry] : plan.packages;
  if (publishable.some(item => item.status === 'pending')) {
    assert.equal(env.GITHUB_ACTIONS, 'true', 'Publication requires GitHub Actions OIDC');
    assert(env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, 'GitHub OIDC is unavailable; grant id-token: write to the publication job');
    assert(npmCli, 'MH_RELEASE_NPM_CLI must point to the pinned npm CLI');
    npmCli = resolve(npmCli);
    const installed = await json(resolve(dirname(npmCli), '../package.json'));
    assert.equal(installed.name, 'npm'); assert.equal(installed.version, npmVersion, 'Publication requires the pinned npm OIDC CLI');
    await readFile(npmCli);
  }
  const provenance = publishable.some(item => item.status === 'pending') ? provenanceArgument(env) : undefined;
  await Promise.all(plan.packages.map(async item => {
    const bytes = await readFile(item.path);
    assert.equal(digest(bytes), item.sha256, `Artifact changed before publication: ${item.name}`);
    assert.equal(`sha512-${digest(bytes, 'sha512')}`, item.integrity);
  }));
  await mkdir(output, { recursive: true });
  const npmrc = join(output, 'npmrc'), globalconfig = join(output, 'global-npmrc');
  await writeFile(npmrc, '', { mode: 0o600 }); await writeFile(globalconfig, '', { mode: 0o600 });
  const redact = value => {
    let text = String(value ?? '');
    for (const secret of [env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, env.NPM_ID_TOKEN, env.NPM_TOKEN, env.NODE_AUTH_TOKEN].filter(Boolean)) text = text.replaceAll(secret, '[REDACTED]');
    return text.replace(/\bnpm_[A-Za-z0-9_-]+\b/g, '[REDACTED]').replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED]');
  };
  const publish = async item => {
    if (item.status === 'already-published') return { name: item.name, status: item.status };
    assert.equal(item.status, 'pending');
    const cache = join(output, item.name.replace(/[@/]/g, '_'), 'cache'); await mkdir(cache, { recursive: true });
    const childEnv = { ...env };
    for (const key of Object.keys(childEnv)) if (/^(?:NPM_TOKEN|NODE_AUTH_TOKEN|NPM_ID_TOKEN|NPM_CONFIG_)/i.test(key)) delete childEnv[key];
    Object.assign(childEnv, { CI: 'true', npm_config_userconfig: npmrc, npm_config_globalconfig: globalconfig, npm_config_cache: cache, npm_config_update_notifier: 'false' });
    try {
      log(`[${item.name}] publishing`);
      const result = await run(process.execPath, [resolve(npmCli), 'publish', item.path, '--access', 'public', '--tag', 'latest', '--ignore-scripts', provenance, '--fetch-retries=0', `--registry=${registryUrl}`], { cwd: output, env: childEnv, capture: true, timeoutMs });
      const outputText = redact(`${result.stdout}\n${result.stderr}`);
      await writeFile(join(dirname(cache), 'publish.log'), outputText);
      log(`[${item.name}] published\n${outputText}`);
      return { name: item.name, status: 'published' };
    } catch (error) {
      const detail = redact(error.message);
      await writeFile(join(dirname(cache), 'publish.log'), detail);
      log(`[${item.name}] failed\n${detail}`);
      throw new Error(detail);
    }
  };
  const publishResult = async item => {
    try { return await publish(item); }
    catch (error) { return { name: item.name, status: 'failed', error: redact(error.message) }; }
  };
  let first, entryResult;
  if (stage === 'entry') {
    first = prerequisites.map(item => item.status === 'already-published' ? { name: item.name, status: item.status }
      : { name: item.name, status: 'failed', error: 'Not yet verified as downloadable' });
  } else first = await Promise.all(prerequisites.map(publishResult));
  if (stage !== 'prerequisites') {
    const failed = first.filter(item => item.status === 'failed');
    try {
      if (stage === 'all' && failed.length) throw new Error(`Prerequisite publication failed: ${failed.map(item => item.name).join(', ')}`);
      await verifyMediaDependencies(entry.manifest, { registryUrl, fetcher });
      log(`[${entry.name}] waiting for all ${prerequisites.length} prerequisite downloads`);
      await waitForDownloads(prerequisites, { registryUrl, fetcher, availabilityTimeoutMs, availabilityPollMs, log });
      if (stage === 'entry') first = first.map(item => item.status === 'failed' ? { name: item.name, status: 'published' } : item);
      entryResult = await publishResult(entry);
    } catch (error) {
      const detail = redact(error.message);
      log(`[${entry.name}] publication gate failed: ${detail}`);
      entryResult = { name: entry.name, status: 'failed', error: `CLI entry publication gate failed: ${detail}` };
    }
  }
  const byName = new Map([...first, ...(entryResult ? [entryResult] : [])].map(item => [item.name, item]));
  const results = plan.packages.map(item => ({ ...byName.get(item.name), integrity: item.integrity }));
  const report = { tag: plan.tag, commit: plan.commit, version: plan.version, passed: results.every(item => item.status !== 'failed'), packages: results };
  await writeFile(join(output, 'publication-report.json'), JSON.stringify(report, null, 2) + '\n');
  if (process.env.GITHUB_STEP_SUMMARY) await writeFile(process.env.GITHUB_STEP_SUMMARY, `## npm ${plan.version}\n\n| Package | Result |\n| --- | --- |\n${results.map(item => `| ${item.name} | ${item.status} |`).join('\n')}\n`, { flag: 'a' });
  return report;
}

const noticeFilenames = ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md'];

export async function prepareGithubReleaseAssets(artifactsDirectory, output, { tag, commit, verifiedArtifacts, archiveCache } = {}) {
  const version = tagVersion(tag);
  const cache = archiveCache ?? new Map();
  const artifacts = verifiedArtifacts ?? await verifyArtifacts(artifactsDirectory, { tag, commit, archiveCache: cache });
  output = temporary(output);
  const assetsDirectory = join(output, 'assets');
  await rm(assetsDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await mkdir(assetsDirectory, { recursive: true });

  const getArchive = async path => cache.get(path) ?? inspectArchive(path);
  const platformArchives = await Promise.all(platformIds.map(async platform => {
    const spec = releasePlatforms[platform];
    const report = await json(join(resolve(artifactsDirectory), platform, 'release-artifact.json'));
    const platformPackage = artifacts.packages.find(item => item.name === platforms[platform]);
    assert(platformPackage, `Missing verified platform package: ${platforms[platform]}`);
    const source = await getArchive(platformPackage.path);
    const binarySource = source.files.get(`bin/${spec.binary}`);
    assert(binarySource, `Missing verified native binary for ${platform}`);
    const notices = noticeFilenames.filter(name => source.files.has(name));
    assert(notices.includes('LICENSE'), `Missing package license for ${platform}`);

    const stem = `motionharness-${version}-${platform}`;
    const entries = [
      { path: `${stem}/`, directory: true, mode: 0o755 },
      ...[spec.binary, ...notices].sort().map(name => ({
        path: `${stem}/${name}`,
        bytes: name === spec.binary ? binarySource.bytes : source.files.get(name).bytes,
        mode: name === spec.binary && spec.os !== 'win32' ? 0o755 : 0o644,
      })),
    ];
    const assetFilename = githubReleaseStandaloneFilename(platform, version);
    const assetPath = join(assetsDirectory, assetFilename);
    const isZip = spec.os === 'win32';
    if (isZip) await writeZipEntries(entries, assetPath, { level: 1 });
    else await writeTarGzEntries(entries, assetPath, { level: 1 });

    const audited = isZip ? await inspectZipArchive(assetPath) : await inspectTarGzArchive(assetPath);
    assert.deepEqual([...audited.directories].sort(), [`${stem}/`], `Unexpected archive directories: ${assetFilename}`);
    const expectedFiles = [spec.binary, ...notices].map(name => `${stem}/${name}`).sort();
    assert.deepEqual([...audited.entries.keys()].sort(), expectedFiles, `Unexpected archive inventory: ${assetFilename}`);
    const auditedBinary = audited.entries.get(`${stem}/${spec.binary}`);
    assert.equal(digest(auditedBinary.bytes), report.build.sha256, `Standalone binary digest differs: ${assetFilename}`);
    assert.equal(auditedBinary.bytes.length, report.build.bytes, `Standalone binary size differs: ${assetFilename}`);
    assertNativeArchitecture(auditedBinary.bytes, spec);
    if (spec.os !== 'win32') assert.equal(auditedBinary.mode & 0o111, 0o111, `Standalone binary lost executable mode: ${assetFilename}`);
    for (const notice of notices) {
      assert.deepEqual(audited.entries.get(`${stem}/${notice}`).bytes, source.files.get(notice).bytes, `Standalone notice differs: ${assetFilename}:${notice}`);
    }
    return {
      filename: assetFilename,
      kind: 'standalone-cli',
      platform,
      format: isZip ? 'zip' : 'tar.gz',
      binary: spec.binary,
      binarySha256: report.build.sha256,
      sha256: audited.sha256,
      bytes: audited.bytes,
      path: assetPath,
    };
  }));

  const bridgePackage = artifacts.packages.find(item => item.name === bridgePackageName);
  assert(bridgePackage, `Missing verified bridge package: ${bridgePackageName}`);
  const bridgeFilename = githubReleaseBridgeFilename(version);
  assert.equal(bridgePackage.filename, bridgeFilename, 'Bridge release filename differs');
  const bridgePath = join(assetsDirectory, bridgeFilename);
  await copyFile(bridgePackage.path, bridgePath);
  const bridgeBytes = await readFile(bridgePath);
  assert.equal(digest(bridgeBytes), bridgePackage.sha256, 'Copied bridge archive checksum differs');
  validateBridgePackage(await getArchive(bridgePackage.path), version);

  const archives = [
    ...platformArchives,
    {
      filename: bridgeFilename,
      kind: 'optional-component',
      component: bridgePackageName,
      platform: 'darwin-universal',
      format: 'tgz',
      sha256: bridgePackage.sha256,
      bytes: bridgeBytes.length,
      path: bridgePath,
    },
  ];

  const byFilename = (left, right) => (left.filename < right.filename ? -1 : left.filename > right.filename ? 1 : 0);
  archives.sort(byFilename);
  const checksumsText = archives.map(item => `${item.sha256}  ${item.filename}\n`).join('');
  const checksumsPath = join(assetsDirectory, checksumsAssetName);
  await writeFile(checksumsPath, checksumsText);
  const readBackChecksums = await readFile(checksumsPath, 'utf8');
  const parsedChecksums = parseChecksumsFile(readBackChecksums);
  assert.deepEqual([...parsedChecksums.keys()].sort(), archives.map(item => item.filename), 'SHA256SUMS.txt file list differs');
  for (const item of archives) {
    assert.equal(parsedChecksums.get(item.filename), item.sha256, `SHA256SUMS.txt digest differs: ${item.filename}`);
  }
  const checksumsBytes = Buffer.from(readBackChecksums, 'utf8');
  const assets = [
    ...archives,
    {
      filename: checksumsAssetName,
      kind: 'checksums',
      format: 'sha256sums',
      sha256: digest(checksumsBytes),
      bytes: checksumsBytes.length,
      path: checksumsPath,
    },
  ].sort(byFilename);
  assert.deepEqual(assets.map(item => item.filename), githubReleaseAssetNames(version), 'Unexpected GitHub Release asset set');

  const manifest = {
    format: 'mh-github-release-assets',
    formatVersion: 1,
    tag,
    version,
    commit,
    assets: assets.map(({ path: _path, ...item }) => item),
  };
  await writeFile(join(output, 'github-release-assets.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { ...manifest, assets };
}

export async function verifyPreparedGithubReleaseAssets(bundleDirectory, artifactsDirectory, output, { tag, commit }) {
  const version = tagVersion(tag);
  assert.match(commit, /^[a-f0-9]{40}$/, 'Invalid release commit');
  const bundleRoot = resolve(bundleDirectory);
  const manifest = await json(join(bundleRoot, 'github-release-assets.json'));
  assert.equal(manifest.format, 'mh-github-release-assets');
  assert.equal(manifest.formatVersion, 1);
  assert.equal(manifest.tag, tag, 'Prepared GitHub Release tag differs');
  assert.equal(manifest.version, version, 'Prepared GitHub Release version differs');
  assert.equal(manifest.commit, commit, 'Prepared GitHub Release commit differs');
  assert.deepEqual(manifest.assets.map(item => item.filename).sort(), githubReleaseAssetNames(version), 'Incomplete prepared GitHub Release bundle');

  if (artifactsDirectory) {
    const reports = await Promise.all(platformIds.map(async platform => {
      const report = await json(join(resolve(artifactsDirectory), platform, 'release-artifact.json'));
      assert.equal(report.commit, commit, `Platform artifact commit differs: ${platform}`);
      assert.equal(report.version, version, `Platform artifact version differs: ${platform}`);
      return [platform, report];
    }));
    const reportByPlatform = new Map(reports);
    for (const platform of platformIds) {
      const expectedBinarySha = reportByPlatform.get(platform).build.sha256;
      const asset = manifest.assets.find(item => item.filename === githubReleaseStandaloneFilename(platform, version));
      assert.equal(asset?.binarySha256, expectedBinarySha, `Prepared standalone asset does not match pinned binary: ${platform}`);
    }
    const bridgePkg = reportByPlatform.get(sharedBuildPlatform).packages.find(item => item.name === bridgePackageName);
    const bridgeAsset = manifest.assets.find(item => item.filename === githubReleaseBridgeFilename(version));
    assert.equal(bridgeAsset?.sha256, bridgePkg?.sha256, 'Prepared bridge asset does not match pinned bridge package');
  }

  const assetsDirectory = join(bundleRoot, 'assets');
  const verifiedAssets = await Promise.all(manifest.assets.map(async item => {
    const assetPath = join(assetsDirectory, item.filename);
    const bytes = await readFile(assetPath);
    assert.equal(bytes.length, item.bytes, `Prepared asset size differs: ${item.filename}`);
    assert.equal(digest(bytes), item.sha256, `Prepared asset checksum differs: ${item.filename}`);
    return { ...item, path: assetPath };
  }));
  const checksumsItem = verifiedAssets.find(item => item.filename === checksumsAssetName);
  const parsed = parseChecksumsFile(await readFile(checksumsItem.path, 'utf8'));
  const nonChecksums = verifiedAssets.filter(item => item.filename !== checksumsAssetName);
  assert.deepEqual([...parsed.keys()].sort(), nonChecksums.map(item => item.filename).sort(), 'Prepared SHA256SUMS.txt file list differs');
  for (const item of nonChecksums) assert.equal(parsed.get(item.filename), item.sha256, `Prepared SHA256SUMS.txt digest differs: ${item.filename}`);

  output = temporary(output);
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'github-release-assets.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { ...manifest, assets: verifiedAssets };
}

export async function publishGithubRelease(prepared, { run = command, env = process.env, timeoutMs = 15 * 60 * 1000, log = console.log } = {}) {
  assert.equal(prepared.format, 'mh-github-release-assets');
  assert.equal(prepared.formatVersion, 1);
  assert.equal(prepared.version, tagVersion(prepared.tag));
  assert.match(prepared.commit, /^[a-f0-9]{40}$/, 'Invalid release commit');
  assert.deepEqual(prepared.assets.map(item => item.filename).sort(), githubReleaseAssetNames(prepared.version), 'Incomplete GitHub Release asset plan');
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  assert(token, 'GitHub Release publication requires GH_TOKEN');
  const redact = value => String(value ?? '').replaceAll(token, '[REDACTED]');

  await Promise.all(prepared.assets.map(async item => {
    const bytes = await readFile(item.path);
    assert.equal(bytes.length, item.bytes, `GitHub Release asset changed before upload: ${item.filename}`);
    assert.equal(digest(bytes), item.sha256, `GitHub Release asset changed before upload: ${item.filename}`);
  }));

  const repoArgs = env.GITHUB_REPOSITORY ? ['--repo', env.GITHUB_REPOSITORY] : [];
  const ghEnv = { ...env, GH_TOKEN: token };
  const gh = async args => {
    try {
      return await run('gh', [...args, ...repoArgs], { cwd: workspaceRoot, env: ghEnv, capture: true, timeoutMs });
    } catch (error) {
      throw new Error(redact(error.message));
    }
  };
  const assetArgument = item => {
    const insideWorkspace = relative(workspaceRoot, item.path);
    const argument = insideWorkspace && !insideWorkspace.startsWith('..') && !isAbsolute(insideWorkspace)
      ? insideWorkspace.replaceAll('\\', '/')
      : item.path;
    assert(!argument.includes('#'), `GitHub Release asset path must not contain '#': ${argument}`);
    return argument;
  };
  const viewRelease = async () => {
    try {
      const result = await gh(['release', 'view', prepared.tag, '--json', 'tagName,isDraft,isPrerelease,url,publishedAt,assets']);
      return JSON.parse(result.stdout);
    } catch (error) {
      if (/release not found/i.test(error.message)) return undefined;
      throw error;
    }
  };
  const mapAssets = list => {
    assert(Array.isArray(list), 'GitHub Release response must include an assets array');
    const byName = new Map();
    for (const asset of list) {
      assert(!byName.has(asset.name), `Duplicate GitHub Release asset: ${asset.name}`);
      byName.set(asset.name, asset);
    }
    return byName;
  };

  let created = false;
  let uploaded = [];
  let skipped = [];
  const existing = await viewRelease();
  if (!existing) {
    log(`[github-release] creating ${prepared.tag} with ${prepared.assets.length} assets`);
    await gh(['release', 'create', prepared.tag, ...prepared.assets.map(assetArgument), '--verify-tag', '--title', prepared.tag, '--generate-notes']);
    created = true;
    uploaded = prepared.assets.map(item => item.filename);
  } else {
    assert.equal(existing.tagName, prepared.tag, 'GitHub Release tag differs');
    assert.equal(existing.isPrerelease, false, 'Expected a stable GitHub Release');
    const byName = mapAssets(existing.assets);
    const toUpload = [];
    for (const item of prepared.assets) {
      const actual = byName.get(item.filename);
      const matches = actual?.state === 'uploaded' && actual.size === item.bytes && actual.digest === `sha256:${item.sha256}`;
      if (matches) {
        skipped.push(item.filename);
      } else if (actual?.state === 'uploaded' && !existing.isDraft) {
        throw new Error(`GitHub Release asset conflict: ${item.filename}`);
      } else {
        toUpload.push(item);
      }
    }
    if (toUpload.length) {
      log(`[github-release] uploading ${toUpload.length} assets to ${prepared.tag}: ${toUpload.map(item => item.filename).join(', ')}`);
      await gh(['release', 'upload', prepared.tag, ...toUpload.map(assetArgument), '--clobber']);
      uploaded = toUpload.map(item => item.filename);
    }
    if (existing.isDraft) {
      log(`[github-release] publishing draft release ${prepared.tag}`);
      await gh(['release', 'edit', prepared.tag, '--draft=false']);
    }
  }

  const verified = await viewRelease();
  assert(verified, `GitHub Release ${prepared.tag} could not be read back after publication`);
  assert.equal(verified.tagName, prepared.tag, 'GitHub Release tag differs');
  assert.equal(verified.isDraft, false, 'GitHub Release remained a draft');
  assert.equal(verified.isPrerelease, false, 'Expected a stable GitHub Release');
  assert(typeof verified.url === 'string' && verified.url.length > 0, 'GitHub Release has no URL');
  assert(typeof verified.publishedAt === 'string' && Number.isFinite(Date.parse(verified.publishedAt)), 'GitHub Release has no publication date');
  const verifiedAssets = mapAssets(verified.assets);
  for (const item of prepared.assets) {
    const actual = verifiedAssets.get(item.filename);
    assert(actual, `Missing GitHub Release asset after upload: ${item.filename}`);
    assert.equal(actual.state, 'uploaded', `GitHub Release asset is not uploaded: ${item.filename}`);
    assert.equal(actual.size, item.bytes, `GitHub Release asset size differs: ${item.filename}`);
    assert.equal(actual.digest, `sha256:${item.sha256}`, `GitHub Release asset digest differs: ${item.filename}`);
  }

  const summaryPath = env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    const rows = prepared.assets.map(item => `| ${item.filename} | ${item.bytes} | \`${item.sha256}\` |`).join('\n');
    await writeFile(summaryPath, `## GitHub Release ${prepared.tag}\n\n| Asset | Bytes | SHA-256 |\n| --- | ---: | --- |\n${rows}\n`, { flag: 'a' });
  }
  log(`[github-release] verified ${prepared.tag} (${verified.url}) with ${prepared.assets.length} assets`);
  return {
    tag: prepared.tag,
    version: prepared.version,
    commit: prepared.commit,
    url: verified.url,
    publishedAt: verified.publishedAt,
    created,
    uploaded,
    skipped,
    assets: prepared.assets.map(({ path: _path, ...item }) => item),
  };
}

export async function publishMediaRelease(mediaArtifactsDirectory, output, { env = process.env, npmCli = process.env.MH_RELEASE_NPM_CLI, registryUrl = registry, run = command, fetcher = fetch, log = console.log } = {}) {
  const version = mediaPackageVersion;
  const tag = `media-v${version}`;
  output = temporary(output);
  await mkdir(output, { recursive: true });
  const reports = await Promise.all(mediaPlatformIds.map(async platform => {
    const root = join(resolve(mediaArtifactsDirectory), platform);
    const report = await json(join(root, 'media-release-artifact.json'));
    assert.equal(report.format, 'mh-media-release');
    assert.equal(report.platform, platform);
    assert.equal(report.version, version);
    const npmPath = join(root, report.npmPackage.filename);
    const standalonePath = join(root, report.standaloneArchive.filename);
    assert.equal(report.npmPackage.filename, mediaPackageFilename(platform, version));
    assert.equal(report.standaloneArchive.filename, mediaStandaloneFilename(platform, version));
    const [npmBytes, standaloneBytes] = await Promise.all([readFile(npmPath), readFile(standalonePath)]);
    assert.equal(digest(npmBytes), report.npmPackage.sha256, `Media npm checksum differs: ${platform}`);
    assert.equal(`sha512-${digest(npmBytes, 'sha512')}`, report.npmPackage.integrity, `Media npm integrity differs: ${platform}`);
    assert.equal(digest(standaloneBytes), report.standaloneArchive.sha256, `Media standalone checksum differs: ${platform}`);
    return { platform, report, npmPath, standalonePath };
  }));

  const npmResults = await Promise.all(reports.map(async ({ report, npmPath }) => {
    const pkg = report.npmPackage;
    const published = await registryVersion(pkg.name, pkg.version, { registryUrl, fetcher });
    if (published) {
      assert.equal(published.dist?.integrity, pkg.integrity, `Published media content conflicts: ${pkg.name}@${pkg.version}`);
      return { name: pkg.name, version: pkg.version, status: 'already-published', integrity: pkg.integrity };
    }
    assert.equal(env.GITHUB_ACTIONS, 'true', 'Media npm publication requires GitHub Actions OIDC');
    assert(env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, 'GitHub OIDC is unavailable');
    assert(npmCli, 'MH_RELEASE_NPM_CLI must point to the pinned npm CLI');
    const provenance = provenanceArgument(env);
    const work = join(output, pkg.name.replace(/[@/]/g, '_'));
    const cache = join(work, 'cache');
    await mkdir(cache, { recursive: true });
    const npmrc = join(work, 'npmrc'), globalconfig = join(work, 'global-npmrc');
    await writeFile(npmrc, '', { mode: 0o600 }); await writeFile(globalconfig, '', { mode: 0o600 });
    const childEnv = { ...env };
    for (const key of Object.keys(childEnv)) if (/^(?:NPM_TOKEN|NODE_AUTH_TOKEN|NPM_ID_TOKEN|NPM_CONFIG_)/i.test(key)) delete childEnv[key];
    Object.assign(childEnv, { CI: 'true', npm_config_userconfig: npmrc, npm_config_globalconfig: globalconfig, npm_config_cache: cache, npm_config_update_notifier: 'false' });
    log(`[${pkg.name}] publishing ${pkg.version}`);
    await run(process.execPath, [resolve(npmCli), 'publish', npmPath, '--access', 'public', '--tag', 'latest', '--ignore-scripts', provenance, '--fetch-retries=0', `--registry=${registryUrl}`], { cwd: work, env: childEnv, capture: true, timeoutMs: 30 * 60 * 1000 });
    return { name: pkg.name, version: pkg.version, status: 'published', integrity: pkg.integrity };
  }));

  const ghAssetsDir = join(output, 'github-assets');
  await mkdir(ghAssetsDir, { recursive: true });
  const standaloneFiles = [];
  for (const { report, standalonePath } of reports) {
    const target = join(ghAssetsDir, report.standaloneArchive.filename);
    await copyFile(standalonePath, target);
    standaloneFiles.push({ filename: report.standaloneArchive.filename, sha256: report.standaloneArchive.sha256, path: target });
  }
  standaloneFiles.sort((a, b) => a.filename.localeCompare(b.filename));
  const sumsPath = join(ghAssetsDir, checksumsAssetName);
  await writeFile(sumsPath, standaloneFiles.map(item => `${item.sha256}  ${item.filename}\n`).join(''));
  const uploadPaths = [...standaloneFiles.map(item => item.path), sumsPath];

  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (token) {
    const repoArgs = env.GITHUB_REPOSITORY ? ['--repo', env.GITHUB_REPOSITORY] : [];
    const ghEnv = { ...env, GH_TOKEN: token };
    const gh = args => run('gh', [...args, ...repoArgs], { cwd: workspaceRoot, env: ghEnv, capture: true, timeoutMs: 15 * 60 * 1000 });
    let exists = false;
    try { await gh(['release', 'view', tag, '--json', 'tagName']); exists = true; } catch (error) { if (!/release not found/i.test(error.message)) throw error; }
    if (!exists) {
      await gh(['release', 'create', tag, ...uploadPaths, '--title', `MotionHarness Media ${version}`, '--notes', `Audited GPL FFmpeg/ffprobe standalone tools and corresponding sources for MotionHarness media v${version}.`]);
    } else {
      await gh(['release', 'upload', tag, ...uploadPaths, '--clobber']);
    }
  }
  const summary = { format: 'mh-media-publication', version, tag, packages: npmResults };
  await writeFile(join(output, 'media-publication-report.json'), JSON.stringify(summary, null, 2) + '\n');
  return summary;
}

async function verifyAndPublish(tag, artifactsDirectory, output, { platform, stage }) {
  await checkVersion(tag);
  const artifacts = await verifyArtifacts(artifactsDirectory, { tag, commit: head(), ...(platform ? { platforms: [platform] } : {}) });
  if (stage === 'prerequisites') artifacts.packages = artifacts.packages.filter(item => item.name !== entryPackageName);
  const plan = await planPublication(artifacts), directory = temporary(output); await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'publication-plan.json'), JSON.stringify(plan, null, 2) + '\n');
  console.log(`Verified ${plan.packages.length} packages for ${tag}${platform ? ` (${platform})` : ''}`);
  const report = await publishPackages(plan, directory, { stage });
  if (!report.passed) process.exitCode = 1;
}

async function main([operation, ...args]) {
  const [tag] = args;
  if (operation === 'check' && args.length === 1) { await checkVersion(tag); console.log(`Validated ${tag}`); return; }
  if (operation === 'build' && args.length === 2) { await buildArtifacts(tag, args[1]); return; }
  if (operation === 'verify' && (args.length === 2 || args.length === 3)) {
    await checkVersion(tag);
    const commit = head();
    const archiveCache = new Map();
    const artifacts = await verifyArtifacts(args[1], { tag, commit, archiveCache });
    await planPublication(artifacts);
    const entry = artifacts.packages.find(item => item.name === entryPackageName);
    if (process.env.MH_VERIFY_MEDIA_REGISTRY !== '0') await verifyMediaDependencies(entry.manifest);
    const bundleOutput = args[2] ?? join(workspaceRoot, '.tmp/github-release-audit', tag);
    const githubAssets = await prepareGithubReleaseAssets(args[1], bundleOutput, { tag, commit, verifiedArtifacts: artifacts, archiveCache });
    console.log(`Verified all ${artifacts.packages.length} release candidate packages and ${githubAssets.assets.length} GitHub Release assets for ${tag}`);
    return;
  }
  if (operation === 'verify-binary' && args.length === 3) {
    await verifyBinaryArtifact(tag, args[1], args[2]);
    return;
  }
  if (operation === 'verify-tag-candidate' && args.length === 1) { await verifyTaggedCandidate(tag); return; }
  if (operation === 'publish-platform' && args.length === 4) {
    const [, platform, artifactsDirectory, output] = args;
    if (!platformIds.includes(platform)) throw new Error(`Unknown release platform: ${platform}`);
    await verifyAndPublish(tag, artifactsDirectory, output, { platform, stage: 'prerequisites' }); return;
  }
  if (operation === 'prepare-github-release' && args.length === 3) {
    await checkVersion(tag);
    const prepared = await prepareGithubReleaseAssets(args[1], args[2], { tag, commit: head() });
    console.log(`Prepared ${prepared.assets.length} GitHub Release assets for ${tag}`);
    return;
  }
  if (operation === 'publish-github-release' && (args.length === 3 || args.length === 4)) {
    await checkVersion(tag);
    const commit = head();
    const bundleDir = args[3];
    const hasBundle = bundleDir && await stat(join(resolve(bundleDir), 'github-release-assets.json')).then(() => true, () => false);
    const prepared = hasBundle
      ? await verifyPreparedGithubReleaseAssets(bundleDir, args[1], args[2], { tag, commit })
      : await prepareGithubReleaseAssets(args[1], args[2], { tag, commit });
    console.log(`Prepared ${prepared.assets.length} GitHub Release assets for ${tag}`);
    await publishGithubRelease(prepared);
    return;
  }
  if (operation === 'publish-entry' && args.length === 3) {
    await verifyAndPublish(tag, args[1], args[2], { stage: 'entry' });
    return;
  }
  if (operation === 'publish-media' && args.length === 2) {
    await publishMediaRelease(args[0], args[1]);
    return;
  }
  throw new Error('Usage: ci-release.mjs check <tag> | build <tag> <new-output> | verify <tag> <artifacts> [bundle-out] | verify-binary <tag> <platform> <artifacts> | verify-tag-candidate <tag> | publish-platform <tag> <platform> <artifacts> <output> | publish-entry <tag> <artifacts> <output> | prepare-github-release <tag> <artifacts> <output> | publish-github-release <tag> <artifacts> <output> [prebuilt-bundle] | publish-media <media-artifacts> <output>');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try { await main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
