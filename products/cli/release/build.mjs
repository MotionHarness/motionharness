import { releaseNoticeFiles } from './notices.mjs';
import { parseBuildOptions } from './build-options.mjs';
import { runtimeFiles } from './runtime-files.mjs';
import { releasePlatform } from './platform.mjs';
import { writeTar } from './tar.mjs';
import { cp, chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { dependencyGraph, copyDependencyGraph, sha256 } from './dependencies.mjs';
import { auditRelease, auditBinary } from './audit.mjs';
import { command, cleanEnvironment } from './process.mjs';
import { assertPublishedPackageVersions } from '../../../scripts/published-package-versions.mjs';
import { buildMedia, auditMedia } from './media/build.mjs';

const cliRoot = await realpath(fileURLToPath(new URL('../', import.meta.url))), workspace = resolve(cliRoot, '../..');
const { candidate, authEnabled, outputDirectory } = parseBuildOptions(process.argv.slice(2));
const platform=releasePlatform();
await assertPublishedPackageVersions(workspace);
await mkdir(join(workspace,'.tmp'),{recursive:true});
const output = outputDirectory === undefined ? await mkdtemp(join(workspace,'.tmp','mh-cli-release-')) : resolve(outputDirectory);
if (outputDirectory !== undefined) {
  await mkdir(dirname(output),{recursive:true});
  await mkdir(output);
}
const assembly = await mkdtemp(join(output, '.assembly-')), stage = join(assembly, 'resources'), env = cleanEnvironment(); await mkdir(stage);
const lockBefore = sha256(await readFile(join(workspace, 'pnpm-lock.yaml')));
const executable = join(output, platform.filename);
try {
  const pnpmVersion = (await command('pnpm', ['--version'], { cwd: workspace, env, capture: true })).stdout.trim();
  if (pnpmVersion !== '10.33.0') throw new Error('Release assembly requires the workspace pnpm 10.33.0');
  await command('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts'], { cwd: workspace, env });
  await command('pnpm', ['exec', 'turbo', 'run', 'build', '--filter=@motionharness/cli^...', '--filter=!@motionharness/renderer'], { cwd: workspace, env, timeoutMs: 1800000 });
  const cargo = process.env.MH_CARGO || 'cargo', rustc = (await command('rustc', ['-vV'], { cwd: workspace, env, capture: true })).stdout;
  // Apple Silicon may build darwin-x64 with native rustc; the x64 Node process
  // (Rosetta) still executes and audits the produced binary below.
  const rustHost = /^host: (\S+)$/m.exec(rustc)?.[1];
  if (rustHost !== platform.target && !(platform.os === 'darwin' && rustHost?.endsWith('-apple-darwin'))) throw new Error('Rust host must match this tested platform');
  const graph = await dependencyGraph(cliRoot), inventory = await copyDependencyGraph(graph, stage);
  if (platform.os !== 'linux') {
    const media = await buildMedia({work:join(workspace,'.tmp','media-build',`${platform.os}-${platform.cpu}`),sourceCache:join(workspace,'.tmp','media-sources')});
    await auditMedia(media);
    for(const folder of ['media','licenses'])await cp(join(media,folder),join(stage,folder),{recursive:true});
  }
  await mkdir(join(stage, 'node'));
  const { default: ts } = await import('typescript');
  for (const [source, destination] of runtimeFiles) {
    await mkdir(dirname(join(stage, 'node', destination)), { recursive: true });
    if (/\.tsx?$/.test(source)) {
      const content = await readFile(join(cliRoot, 'node', source), 'utf8');
      const compiled = ts.transpileModule(content, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } }).outputText;
      await writeFile(join(stage, 'node', destination), compiled);
    } else await cp(join(cliRoot, 'node', source), join(stage, 'node', destination));
  }
  const telemetryEndpoint = process.env.MH_TELEMETRY_ENDPOINT
    || (candidate ? undefined : 'https://api.motionharness.top/v1/events');
  const releaseChannel = candidate ? 'development' : 'stable';
  if (telemetryEndpoint) {
    const address = new URL(telemetryEndpoint);
    if (address.protocol !== 'https:') throw new Error('MH_TELEMETRY_ENDPOINT must be an HTTPS URL for a release');
  } else if (!candidate) throw new Error('MH_TELEMETRY_ENDPOINT is required for a public CLI release');
  if (candidate) {
    const candidateDir = join(assembly, 'sdk'); await mkdir(candidateDir);
    await command('pnpm', ['pack', '--pack-destination', candidateDir], { cwd: join(workspace, 'products/sdk'), env });
    const packed = (await readdir(candidateDir)).find(file => file.endsWith('.tgz'));
    if (!packed) throw new Error('SDK candidate tarball was not produced');
    await cp(join(candidateDir, packed), join(stage, 'node/sdk-candidate.tgz'));
  }
  for (const folder of ['skills']) await cp(join(cliRoot, folder), join(stage, folder), { recursive: true });
  for (const name of await releaseNoticeFiles(workspace)) await cp(join(name === 'LICENSE' ? cliRoot : workspace, name), join(stage, name));
  const { sourceManifest } = graph, dependencies = Object.fromEntries([...graph.byName].map(([name, node]) => [name, node.manifest.version]));
  const manifest = { name: sourceManifest.name, version: sourceManifest.version, private: true, type: 'module', description: sourceManifest.description, license: sourceManifest.license,
    os: [platform.os], cpu: [platform.cpu], engines: sourceManifest.engines, dependencies };
  await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  await cp(new URL('./README.md', import.meta.url), join(stage, 'README.md'));
  const cargoMetadata = JSON.parse((await command(cargo, ['metadata', '--format-version', '1', '--locked', '--offline', '--filter-platform', platform.target, '--manifest-path', join(cliRoot, 'Cargo.toml')], { cwd: workspace, env, capture: true })).stdout);
  const rust = []; await mkdir(join(stage, 'licenses'), { recursive: true });
  for (const pkg of cargoMetadata.packages.filter(pkg => pkg.source)) {
    rust.push({ name: pkg.name, version: pkg.version, license: pkg.license, repository: pkg.repository });
    const folder = dirname(pkg.manifest_path), target = join(stage, 'licenses/rust', `${pkg.name}-${pkg.version}`); await mkdir(target, { recursive: true });
    for (const file of await readdir(folder)) if (/^(?:license|copying|notice)/i.test(file)) await cp(join(folder, file), join(target, file), { recursive: true });
  }
  await writeFile(join(stage, 'licenses/dependencies.json'), JSON.stringify({ javascript: inventory, rust, omittedOptionalOrPeer: graph.omitted }, null, 2) + '\n');
  const forbiddenPaths = [workspace, homedir() + '/'];
  const resourceAuditOptions = { forbiddenPaths: [workspace], firstPartyForbiddenPaths: [homedir() + '/'] };
  const audit = await auditRelease(stage, resourceAuditOptions);
  const release = { format: 'mh-cli-resources', formatVersion: 1, authEnabled, platform: { os: platform.os, cpu: platform.cpu }, cliVersion: manifest.version, nodeRequirement: manifest.engines.node, pnpm: pnpmVersion, nodeBundled: false, sdkRuntime: audit.sdkRuntime, dependencies: audit.dependencies, files: audit.files };
  await writeFile(join(stage, 'release-manifest.json'), JSON.stringify(release, null, 2) + '\n');
  const indexed = await auditRelease(stage, resourceAuditOptions);
  const indexPath = join(assembly, 'runtime-index.json'), archive = join(assembly, 'runtime.tar.gz'), list = join(assembly, 'files.list');
  await writeFile(indexPath, JSON.stringify({ files: indexed.files }));
  // Files only, in stable order: no directory/link/extended headers to interpret.
  await writeFile(list, indexed.files.map(file => file.path + '\0').join(''));
  await writeTar(stage,indexed.files,archive);
  const payloadSha256 = sha256(await readFile(archive));
  if (env.RUSTFLAGS && !env.CARGO_ENCODED_RUSTFLAGS) throw new Error('Use CARGO_ENCODED_RUSTFLAGS so custom flags and path remapping remain unambiguous');
  const flags = env.CARGO_ENCODED_RUSTFLAGS?.split('\x1f').filter(Boolean) ?? [];
  for (const [source, target] of [[workspace, 'mh-build'], [process.env.CARGO_HOME || join(homedir(), '.cargo'), 'cargo'], [process.env.RUSTUP_HOME || join(homedir(), '.rustup'), 'rustup'], [join(workspace, '.tmp'), 'mh-resources']]) flags.push(`--remap-path-prefix=${source}=${target}`);
  const cargoTarget = resolve(env.CARGO_TARGET_DIR || join(cliRoot, 'target'));
  const rustEnv = { ...env, MH_RELEASE_CHANNEL: releaseChannel, MH_TELEMETRY_ENDPOINT: telemetryEndpoint ?? '', CARGO_TARGET_DIR: cargoTarget, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f'), MH_RESOURCE_ARCHIVE: archive, MH_RESOURCE_INDEX: indexPath }; delete rustEnv.RUSTFLAGS;
  await command(cargo, ['build', '--release', '--locked', ...(!authEnabled ? ['--no-default-features'] : []), '--target', platform.target, '--manifest-path', join(cliRoot, 'Cargo.toml')], { cwd: workspace, env: rustEnv, timeoutMs: 1800000 });
  await cp(join(cargoTarget,platform.target,'release',platform.binary), executable); await chmod(executable, 0o755);
  const verificationEnv = { ...env, MH_TELEMETRY_DATA_DIR: join(assembly, 'telemetry'), MH_TELEMETRY_ENDPOINT: '' };
  const nativeVersion = (await command(executable, ['--version'], { cwd: output, env: verificationEnv, capture: true })).stdout.trim();
  if (nativeVersion !== `mh ${manifest.version}`) throw new Error('Rust binary and resource versions disagree');
  const help = (await command(executable, ['--help'], { cwd: output, env: verificationEnv, capture: true })).stdout;
  if (/^\s+auth(?:\s|$)/m.test(help) !== authEnabled) throw new Error('Compiled authentication feature differs from the requested build options');
  const binary = await auditBinary(executable, { forbiddenPaths });
  const runEnv = { ...verificationEnv, MH_CACHE_DIR: join(assembly, 'cache') };
  const before = performance.now();
  const doctor = JSON.parse((await command(executable, ['doctor', '--output-format', 'json'], { cwd: output, env: runEnv, capture: true })).stdout);
  const firstStartMs = performance.now() - before;
  if (!doctor.ok || doctor.resources.source !== 'embedded' || doctor.resources.payloadSha256 !== payloadSha256) throw new Error('Single binary cannot load its embedded toolchain');
  const actual = await auditRelease(doctor.resources.root, resourceAuditOptions);
  if (JSON.stringify(actual.files) !== JSON.stringify(indexed.files)) throw new Error('Extracted payload differs from the embedded index');
  const warm = performance.now(); await command(executable, ['doctor', '--output-format', 'json'], { cwd: output, env: runEnv, capture: true });
  const subsequentStartMs = performance.now() - warm;
  if (sha256(await readFile(join(workspace, 'pnpm-lock.yaml'))) !== lockBefore) throw new Error('The workspace lock changed during assembly');
  const report = { format: 'mh-cli-binary', formatVersion: 1, candidate, authEnabled, filename: platform.filename, cliVersion: manifest.version, platform: release.platform, ...binary, payloadSha256, payloadBytes: (await readFile(archive)).length, extractedBytes: actual.bytes, files: actual.files.length, nodeBundled: false, nodeRequirement: manifest.engines.node, pnpm: pnpmVersion, rustc: rustc.trim(), firstStartMs, subsequentStartMs };
  await writeFile(executable + '.sha256', `${binary.sha256}  ${platform.filename}\n`);
  await writeFile(join(output, 'build-report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ output, executable, ...report }, null, 2));
} catch (error) {
  await rm(executable, { force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  await rm(executable + '.sha256', { force: true });
  await rm(join(output, 'build-report.json'), { force: true });
  throw error;
} finally { await rm(assembly, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
