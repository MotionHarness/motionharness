import { collectRustCrateNotices, releaseNoticeFiles } from './notices.mjs';
import { parseBuildOptions } from './build-options.mjs';
import { runtimeFiles } from './runtime-files.mjs';
import { releasePlatform } from './platform.mjs';
import { writeTar } from './tar.mjs';
import { cp, chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { dependencyGraph, copyDependencyGraph, sha256 } from './dependencies.mjs';
import { auditRelease, auditReleaseFile, auditBinary } from './audit.mjs';
import { baseRustEnvironment, normalizeRustSourceMtimes } from './rust-env.mjs';
import { command, cleanEnvironment } from './process.mjs';
import { assertPublishedPackageVersions } from '../../../scripts/published-package-versions.mjs';
import { buildMedia, auditMedia, sourceLock } from './media/build.mjs';

const cliRoot = await realpath(fileURLToPath(new URL('../', import.meta.url))), workspace = resolve(cliRoot, '../..');
const {
  candidate,
  authEnabled,
  outputDirectory,
  skipWorkspaceBuild = false,
  skipDoctor = false,
  bundleMedia = false,
  targetPlatform,
} = parseBuildOptions(process.argv.slice(2));
const [targetOs, targetCpu] = targetPlatform ? targetPlatform.split('-') : [process.platform, process.arch];
const platform = releasePlatform(targetOs, targetCpu);
const platformId = `${platform.os}-${platform.cpu}`;
await assertPublishedPackageVersions(workspace);
await mkdir(join(workspace, '.tmp'), { recursive: true });
const output = outputDirectory === undefined ? await mkdtemp(join(workspace, '.tmp', 'mh-cli-release-')) : resolve(outputDirectory);
if (outputDirectory !== undefined) {
  await mkdir(dirname(output), { recursive: true });
  await mkdir(output);
}
const assembly = await mkdtemp(join(output, '.assembly-')), stage = join(assembly, 'resources'), env = cleanEnvironment();
await mkdir(stage);
const lockBefore = sha256(await readFile(join(workspace, 'pnpm-lock.yaml')));
const executable = join(output, platform.filename);
try {
  const pnpmVersion = (await command('pnpm', ['--version'], { cwd: workspace, env, capture: true })).stdout.trim();
  if (pnpmVersion !== '10.33.0') throw new Error('Release assembly requires the workspace pnpm 10.33.0');
  if (!skipWorkspaceBuild) {
    await command('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], { cwd: workspace, env });
    await command('pnpm', ['exec', 'turbo', 'run', 'build', '--filter=@motionharness/cli^...', '--filter=!@motionharness/renderer'], { cwd: workspace, env, timeoutMs: 1800000 });
  } else if (process.env.MH_SKIP_PNPM_INSTALL !== '1') {
    await command('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--prefer-offline'], { cwd: workspace, env });
  }
  const cargo = process.env.MH_CARGO || 'cargo', rustc = (await command('rustc', ['-vV'], { cwd: workspace, env, capture: true })).stdout;
  const rustHost = /^host: (\S+)$/m.exec(rustc)?.[1];
  if (rustHost !== platform.target && !(platform.os === 'darwin' && rustHost?.endsWith('-apple-darwin'))) throw new Error('Rust host must match this tested platform');

  if (process.env.CI === 'true' || process.env.MH_NORMALIZE_RUST_MTIMES === '1') {
    await normalizeRustSourceMtimes(workspace);
  }
  const { cargoTarget, rustEnv: baseRustEnv } = baseRustEnvironment(workspace, cliRoot, env);

  const coreBuildPromise = command(cargo, ['build', '--release', '--locked', '-p', 'mh-cli-core', ...(!authEnabled ? ['--no-default-features'] : []), '--target', platform.target, '--manifest-path', join(cliRoot, 'Cargo.toml')], { cwd: workspace, env: baseRustEnv, timeoutMs: 1800000 });
  const sceneBuilderBuildPromise = command(cargo, ['build', '--release', '--locked', '--target', platform.target, '--manifest-path', join(workspace, 'packages/scene-builder/Cargo.toml')], { cwd: workspace, env: baseRustEnv, timeoutMs: 1800000 });

  const graph = await dependencyGraph(cliRoot, { os: platform.os, cpu: platform.cpu });
  const inventory = await copyDependencyGraph(graph, stage);

  let verifiedMediaRoot;
  if (platform.os !== 'linux') {
    const configuredMedia = process.env.MH_MEDIA_ROOT ? resolve(process.env.MH_MEDIA_ROOT) : undefined;
    const defaultMedia = join(workspace, '.tmp', 'media-build', platformId, 'result');
    const hasDefaultMedia = await stat(join(defaultMedia, 'media-build.json')).then(() => true, () => false);
    if (bundleMedia) {
      const media = configuredMedia ?? await buildMedia({ work: join(workspace, '.tmp', 'media-build', platformId), sourceCache: join(workspace, '.tmp', 'media-sources') });
      await auditMedia(media, { platform: platformId });
      for (const folder of ['media', 'licenses']) await cp(join(media, folder), join(stage, folder), { recursive: true });
      verifiedMediaRoot = media;
    } else if (configuredMedia) {
      await auditMedia(configuredMedia, { platform: platformId });
      verifiedMediaRoot = configuredMedia;
    } else if (hasDefaultMedia) {
      await auditMedia(defaultMedia, { platform: platformId });
      verifiedMediaRoot = defaultMedia;
    }
  }

  if (runtimeFiles.size > 0 || candidate) {
    await mkdir(join(stage, 'node'), { recursive: true });
    await Promise.all([...runtimeFiles.entries()].map(async ([source, destination]) => {
      await mkdir(dirname(join(stage, 'node', destination)), { recursive: true });
      await cp(join(cliRoot, 'node', source), join(stage, 'node', destination));
    }));
  }

  let prebuilt;
  const prebuiltSource = join(cliRoot, 'prebuilt');
  const prebuiltManifestPath = join(prebuiltSource, 'manifest.json');
  if (skipWorkspaceBuild && await stat(prebuiltManifestPath).then(() => true, () => false)) {
    const manifest = JSON.parse(await readFile(prebuiltManifestPath, 'utf8'));
    if (manifest.release !== true || typeof manifest.digest !== 'string' || !manifest.digest) {
      throw new Error('Prebuilt shells must be built with --release when --skip-workspace-build is set');
    }
    await cp(prebuiltSource, join(stage, 'prebuilt'), { recursive: true });
    prebuilt = manifest;
  } else {
    const { buildPrebuiltShells } = await import('../scripts/build-prebuilt-shells.mjs');
    prebuilt = await buildPrebuiltShells({ outDir: join(stage, 'prebuilt'), release: true });
  }
  await sceneBuilderBuildPromise;
  await mkdir(join(stage, 'native'), { recursive: true });
  const sceneBuilderPath = join(cargoTarget, platform.target, 'release', platform.sceneBuilderLibrary);
  const stagedSceneBuilder = join(stage, 'native', platform.sceneBuilderLibrary);
  await cp(sceneBuilderPath, stagedSceneBuilder);
  if (platform.os === 'darwin' && process.platform === 'darwin') {
    await command('install_name_tool', ['-id', `@loader_path/${platform.sceneBuilderLibrary}`, stagedSceneBuilder], { cwd: output, env });
    await command('strip', ['-x', stagedSceneBuilder], { cwd: output, env });
    await command('codesign', ['--force', '--sign', '-', stagedSceneBuilder], { cwd: output, env });
  }
  if (process.env.MH_TYPECHECKER_ROOT) {
    await cp(resolve(process.env.MH_TYPECHECKER_ROOT), join(stage, 'native/ts7'), { recursive: true });
  }

  const telemetryEndpoint = process.env.MH_TELEMETRY_ENDPOINT ?? '';
  const releaseChannel = candidate ? 'development' : 'stable';
  if (telemetryEndpoint) {
    const address = new URL(telemetryEndpoint);
    if (address.protocol !== 'https:') throw new Error('MH_TELEMETRY_ENDPOINT must be an HTTPS URL for a release');
  }
  if (candidate) {
    const candidateDir = join(assembly, 'sdk'); await mkdir(candidateDir);
    await command('pnpm', ['pack', '--pack-destination', candidateDir], { cwd: join(workspace, 'products/sdk'), env });
    const packed = (await readdir(candidateDir)).find(file => file.endsWith('.tgz'));
    if (!packed) throw new Error('SDK candidate tarball was not produced');
    await cp(join(candidateDir, packed), join(stage, 'node/sdk-candidate.tgz'));
  }
  for (const folder of ['skills']) await cp(join(cliRoot, folder), join(stage, folder), { recursive: true });
  for (const name of await releaseNoticeFiles(cliRoot)) await cp(join(cliRoot, name), join(stage, name));
  const { sourceManifest } = graph, dependencies = Object.fromEntries([...graph.byName].map(([name, node]) => [name, node.manifest.version]));
  const manifest = {
    name: sourceManifest.name, version: sourceManifest.version, private: true, type: 'module', description: sourceManifest.description, license: sourceManifest.license,
    os: [platform.os], cpu: [platform.cpu], engines: sourceManifest.engines, dependencies,
  };
  await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  await cp(new URL('./README.md', import.meta.url), join(stage, 'README.md'));
  const readCargoMetadata = async (target, manifestPath) => {
    const base = ['metadata', '--format-version', '1', '--locked', '--filter-platform', target, '--manifest-path', manifestPath];
    try {
      return await command(cargo, [...base, '--offline'], { cwd: workspace, env, capture: true });
    } catch {
      return await command(cargo, base, { cwd: workspace, env, capture: true });
    }
  };
  const [cargoMetadataResult, wasmMetadataResult, sceneBuilderMetadataResult] = await Promise.all([
    readCargoMetadata(platform.target, join(cliRoot, 'Cargo.toml')),
    readCargoMetadata('wasm32-unknown-unknown', join(workspace, 'packages/edit-kernel/Cargo.toml')),
    readCargoMetadata(platform.target, join(workspace, 'packages/scene-builder/Cargo.toml')),
  ]);
  const cargoMetadata = JSON.parse(cargoMetadataResult.stdout);
  const wasmMetadata = JSON.parse(wasmMetadataResult.stdout);
  const sceneBuilderMetadata = JSON.parse(sceneBuilderMetadataResult.stdout);
  await mkdir(join(stage, 'licenses'), { recursive: true });
  const rust = await collectRustCrateNotices([...cargoMetadata.packages, ...wasmMetadata.packages, ...sceneBuilderMetadata.packages], join(stage, 'licenses/rust'));
  await writeFile(join(stage, 'licenses/dependencies.json'), JSON.stringify({ javascript: inventory, rust, omittedOptionalOrPeer: graph.omitted }, null, 2) + '\n');

  const forbiddenPaths = [workspace, homedir() + '/'];
  const resourceAuditOptions = { forbiddenPaths: [workspace], firstPartyForbiddenPaths: [homedir() + '/'], requireMedia: bundleMedia };
  const audit = await auditRelease(stage, resourceAuditOptions);
  const release = { format: 'mh-cli-resources', formatVersion: 1, authEnabled, mediaBundled: bundleMedia, mediaPackageVersion: sourceLock.packageVersion, platform: { os: platform.os, cpu: platform.cpu }, cliVersion: manifest.version, nodeRequirement: manifest.engines.node, pnpm: pnpmVersion, nodeBundled: false, builder: 'rust-rolldown', prebuiltShellsDigest: prebuilt.digest, sceneBuilderLibrary: `native/${platform.sceneBuilderLibrary}`, dependencies: audit.dependencies, files: audit.files };
  const releaseManifestPath = join(stage, 'release-manifest.json');
  await writeFile(releaseManifestPath, JSON.stringify(release, null, 2) + '\n');
  const manifestEntry = await auditReleaseFile(
    { path: 'release-manifest.json', absolute: releaseManifestPath },
    platform,
    { forbiddenBuffers: [Buffer.from(workspace)], firstPartyForbiddenBuffers: [Buffer.from(homedir() + '/')] },
  );
  const indexedFiles = [...audit.files, manifestEntry].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const indexedBytes = audit.bytes + manifestEntry.size;

  const indexPath = join(assembly, 'runtime-index.json'), archive = join(assembly, 'runtime.tar.gz'), list = join(assembly, 'files.list');
  await writeFile(indexPath, JSON.stringify({ files: indexedFiles }));
  await writeFile(list, indexedFiles.map(file => file.path + '\0').join(''));
  await Promise.all([
    writeTar(stage, indexedFiles, archive, { level: 6 }),
    coreBuildPromise,
  ]);
  const archiveBytes = await readFile(archive);
  const payloadSha256 = sha256(archiveBytes);
  const rustEnv = {
    ...baseRustEnv,
    MH_RELEASE_CHANNEL: releaseChannel,
    MH_TELEMETRY_ENDPOINT: telemetryEndpoint ?? '',
    MH_RESOURCE_ARCHIVE: archive,
    MH_RESOURCE_INDEX: indexPath,
  };
  await command(cargo, ['build', '--release', '--locked', '--bin', 'MotionHarness', ...(!authEnabled ? ['--no-default-features'] : []), '--target', platform.target, '--manifest-path', join(cliRoot, 'Cargo.toml')], { cwd: workspace, env: rustEnv, timeoutMs: 1800000 });
  await cp(join(cargoTarget, platform.target, 'release', platform.binary), executable);
  await chmod(executable, 0o755);
  if (platform.os === 'darwin' && process.platform === 'darwin') {
    await command('strip', [executable], { cwd: output, env });
    await command('codesign', ['--force', '--sign', '-', executable], { cwd: output, env });
  }

  const binary = await auditBinary(executable, { forbiddenPaths, platform });
  let firstStartMs = null, subsequentStartMs = null, extractedBytes = indexedBytes;
  if (!skipDoctor) {
    const verificationEnv = {
      ...env,
      MH_TELEMETRY_DATA_DIR: join(assembly, 'telemetry'),
      MH_TELEMETRY_ENDPOINT: '',
      MH_MEDIA_AUTO_DOWNLOAD: '0',
      MH_BROWSER_AUTO_DOWNLOAD: '0',
      MH_PNPM_AUTO_DOWNLOAD: '0',
      ...(verifiedMediaRoot && !bundleMedia ? { MH_MEDIA_ROOT: verifiedMediaRoot } : {}),
    };
    const nativeVersion = (await command(executable, ['--version'], { cwd: output, env: verificationEnv, capture: true })).stdout.trim();
    if (nativeVersion !== `mh ${manifest.version}`) throw new Error('Rust binary and resource versions disagree');
    const help = (await command(executable, ['--help'], { cwd: output, env: verificationEnv, capture: true })).stdout;
    if (/^\s+auth(?:\s|$)/m.test(help) !== authEnabled) throw new Error('Compiled authentication feature differs from the requested build options');
    const runEnv = { ...verificationEnv, MH_CACHE_DIR: join(assembly, 'cache') };
    const before = performance.now();
    const doctor = JSON.parse((await command(executable, ['doctor', '--output-format', 'json'], { cwd: output, env: runEnv, capture: true })).stdout);
    firstStartMs = performance.now() - before;
    if (!doctor.ok || doctor.resources.source !== 'embedded' || doctor.resources.payloadSha256 !== payloadSha256) throw new Error('Single binary cannot load its embedded toolchain');
    const actual = await auditRelease(doctor.resources.root, resourceAuditOptions);
    if (JSON.stringify(actual.files) !== JSON.stringify(indexedFiles)) throw new Error('Extracted payload differs from the embedded index');
    extractedBytes = actual.bytes;
    const warm = performance.now();
    await command(executable, ['doctor', '--output-format', 'json'], { cwd: output, env: runEnv, capture: true });
    subsequentStartMs = performance.now() - warm;
  }

  if (sha256(await readFile(join(workspace, 'pnpm-lock.yaml'))) !== lockBefore) throw new Error('The workspace lock changed during assembly');
  const report = {
    format: 'mh-cli-binary', formatVersion: 1, candidate, authEnabled, mediaBundled: bundleMedia, mediaPackageVersion: sourceLock.packageVersion,
    ...(skipDoctor ? { doctorDeferred: true } : {}),
    filename: platform.filename, cliVersion: manifest.version, platform: release.platform, ...binary,
    payloadSha256, payloadBytes: archiveBytes.length, extractedBytes, files: indexedFiles.length,
    nodeBundled: false, nodeRequirement: manifest.engines.node, pnpm: pnpmVersion, rustc: rustc.trim(), firstStartMs, subsequentStartMs,
  };
  await writeFile(executable + '.sha256', `${binary.sha256}  ${platform.filename}\n`);
  await writeFile(join(output, 'build-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ output, executable, ...report }, null, 2));
} catch (error) {
  await rm(executable, { force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  await rm(executable + '.sha256', { force: true });
  await rm(join(output, 'build-report.json'), { force: true });
  throw error;
} finally { await rm(assembly, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
