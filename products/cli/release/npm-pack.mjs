import { repositoryUrl } from '../../../scripts/repository.mjs';
import { releaseNoticeFiles } from './notices.mjs';
import { parseBuildOptions } from './build-options.mjs';
import assert from 'node:assert/strict';
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import { command, cleanEnvironment } from './process.mjs';
import { auditBinary } from './audit.mjs';
import { sha256 } from './dependencies.mjs';
import { platforms } from './npm-launcher.mjs';
import { releasePlatform, releasePlatforms, selectReleasePlatforms } from './platform.mjs';
import { extractTar } from './tar.mjs';
import { assertPublishedPackageVersions } from '../../../scripts/published-package-versions.mjs';

const workspace = fileURLToPath(new URL('../../../', import.meta.url));
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const powershellQuote = value => "'" + value.replaceAll("'", "''") + "'";

const DEFAULT_PUBLIC_REGISTRY = 'https://registry.npmjs.org/';
function normalizePublishRegistry(value = DEFAULT_PUBLIC_REGISTRY) {
  const parsed = new URL(value);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Publish registry must be an HTTP or HTTPS URL without credentials, query or fragment');
  }
  return parsed.href;
}

/** Package only a previously assembled release. The public entrypoint below
 * always builds it first; exported separately for offline artifact verification. */
export async function packNpmRelease(output, { platforms: platformIds, registry } = {}) {
  output = resolve(output);
  const targetRegistry = normalizePublishRegistry(registry);
  const cliRoot = join(workspace, 'products/cli');
  const notices = await releaseNoticeFiles(cliRoot);
  const { version } = await assertPublishedPackageVersions(workspace);
  const report = await json(join(output, 'build-report.json'));
  const source = await json(new URL('../package.json', import.meta.url));
  assert.equal(source.version, version);
  assert.equal(report.cliVersion, source.version);
  if (source.version.split('+')[0].includes('-') && new URL(targetRegistry).hostname === 'registry.npmjs.org') {
    throw new Error(`Refusing to pack prerelease version ${source.version} for public npm registry; specify a non-public --registry`);
  }
  const platform=releasePlatform(report.platform.os,report.platform.cpu);
  const selectedPlatforms = selectReleasePlatforms(platformIds, `${platform.os}-${platform.cpu}`);
  assert.equal(report.filename,platform.filename);
  const binary = join(output, report.filename);
  const audited = await auditBinary(binary, { forbiddenPaths: [workspace.replace(/\/$/, ''), homedir() + '/'], platform });
  assert.equal(audited.sha256, report.sha256);
  const stage = await mkdtemp(join(output, '.npm-assembly-'));
  const artifacts = [];
  try {
    const shared = { version: source.version, license: source.license, type: 'module', engines: source.engines,
      author: 'MotionHarness contributors',
      homepage: 'https://github.com/MotionHarness/motionharness#readme',
      bugs: { url: 'https://github.com/MotionHarness/motionharness/issues' },
      keywords: ['motion-graphics', 'animation', 'video', 'cli', 'motionharness'],
      repository: { type: 'git', url: repositoryUrl, directory: 'products/cli' },
      publishConfig: { access: 'public', registry: targetRegistry } };
    const platformName = platforms[`${platform.os}-${platform.cpu}`];
    const manifests = [
      { ...shared, name: platformName, description: `MotionHarness native binary for ${platform.description}`, os: [platform.os], cpu: [platform.cpu], ...(platform.libc ? { libc: [platform.libc] } : {}), files: [`bin/${platform.binary}`, 'README.md', ...notices] },
      { ...shared, name: '@motionharness/cli', description: 'MotionHarness motion graphics CLI', bin: { mh: 'bin/mh' }, scripts: { postinstall: 'node bin/install-studio.mjs' },
        os: [...new Set(selectedPlatforms.map(id => releasePlatforms[id].os))],
        cpu: [...new Set(selectedPlatforms.map(id => releasePlatforms[id].cpu))],
        optionalDependencies: Object.fromEntries(selectedPlatforms.map(id => [platforms[id], source.version])), files: ['bin/mh', 'bin/install-studio.mjs', 'bin/npm-resolve.mjs', 'bin/windows-update.mjs', 'README.md', ...notices] },
    ];
    const env = { ...cleanEnvironment(), npm_config_cache: join(stage, 'cache'), npm_config_userconfig: join(stage, 'npmrc') };
    await writeFile(env.npm_config_userconfig, '');
    for (const [index, manifest] of manifests.entries()) {
      const root = join(stage, String(index)); await mkdir(join(root, 'bin'), { recursive: true });
      await writeFile(join(root, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
      for (const name of notices) await cp(join(cliRoot, name), join(root, name));
      await cp(new URL('./npm-README.md', import.meta.url), join(root, 'README.md'));
      const program = index===0?`bin/${platform.binary}`:'bin/mh';
      await cp(index === 0 ? binary : new URL('./npm-entry.mjs', import.meta.url), join(root, program));
      await chmod(join(root, program), 0o755);
      if (index === 1) { await cp(new URL('./npm-install-studio.mjs', import.meta.url), join(root, 'bin/install-studio.mjs')); await cp(new URL('./npm-launcher.mjs', import.meta.url), join(root, 'bin/npm-resolve.mjs')); await cp(new URL('./windows-update.mjs',import.meta.url),join(root,'bin/windows-update.mjs')); }
      const expectedFilename = `${manifest.name.replace('@', '').replace('/', '-')}-${manifest.version}.tgz`;
      const archive = join(output, expectedFilename);
      // Exclusive reservation prevents overwriting a previous reviewed tarball.
      await writeFile(archive, '', { flag: 'wx' }); artifacts.push(archive);
      const packed = JSON.parse((await command('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', root], { cwd: root, env, capture: true })).stdout);
      assert.equal(packed.length, 1);
      const info = packed[0]; assert.equal(info.filename, expectedFilename);
      assert.equal(info.name, manifest.name); assert.equal(info.version, manifest.version);
      assert.deepEqual(info.files.map(file => file.path).sort(), ['package.json', ...manifest.files].sort());
      if(platform.os!=='win32') assert.equal(info.files.find(file => file.path === program).mode & 0o111, 0o111);
      assert.equal(info.bundled.length, 0);
      await cp(join(root, info.filename), archive);
      const extracted = join(stage, `extracted-${index}`); await mkdir(extracted);
      await extractTar(archive,extracted);
      assert.deepEqual(await json(join(extracted, 'package/package.json')), manifest);
      assert.deepEqual(await readFile(join(extracted, 'package', program)), await readFile(join(root, program)));
      if (index === 0) assert.equal((await auditBinary(join(extracted, 'package',program),{platform})).sha256, audited.sha256);
      const digest = sha256(await readFile(archive));
      await writeFile(archive + '.sha256', `${digest}  ${info.filename}\n`, { flag: 'wx' }); artifacts.push(archive + '.sha256');
      manifests[index] = { manifest, filename: info.filename, sha256: digest, integrity: info.integrity, bytes: info.size, files: info.files };
    }
    const npmReport = { format: 'mh-cli-npm', formatVersion: 1, authEnabled: report.authEnabled ?? true, version: source.version, releasePlatforms: selectedPlatforms, binarySha256: audited.sha256, packages: manifests, published: false };
    await writeFile(join(output, 'npm-report.json'), JSON.stringify(npmReport, null, 2) + '\n', { flag: 'wx' }); artifacts.push(join(output, 'npm-report.json'));
    const [platformPackage, entry] = manifests;
    assert.equal(platformPackage.manifest.version, version);
    assert.equal(entry.manifest.version, version);
    assert.equal(entry.manifest.optionalDependencies[platformName], version);
    const otherPlatforms = selectedPlatforms.map(id => platforms[id]).filter(name => name !== platformName)
      .map(name => `${name.replace('@', '').replace('/', '-')}-${version}.tgz`);
    const publicationFiles = [platformPackage.filename, ...otherPlatforms, entry.filename];
    const publicationCommands = platform.os === 'win32'
      ? `\`\`\`powershell\n${publicationFiles.map(filename => `npm publish ${powershellQuote(join(output, filename))} --access public --registry ${targetRegistry}\nif ($LASTEXITCODE -ne 0) { throw 'Package publication failed' }`).join('\n')}\n\`\`\``
      : `\`\`\`sh\n${publicationFiles.map(filename => `npm publish ${quote(join(output, filename))} --access public --registry ${quote(targetRegistry)}`).join(' &&\n')}\n\`\`\``;
    const preparation = otherPlatforms.length
      ? `Build the same version and source revision on each selected platform with the same --platforms selection, then copy the other selected platform's reviewed tarball (${otherPlatforms.join(', ')}) and checksum into this directory.`
      : 'This single-platform release can be built and published on one matching machine; no other platform tarball is required.';
    const instructions = `# Manual npm publication\n\nSelected release platforms: ${selectedPlatforms.join(', ')}.\n\nReview the build and npm package reports for every selected platform before publishing. ${preparation} Publish the shared entry package once, after all selected platform packages. The entry package only supports the selected platforms for this version; adding another platform after entry publication requires a new version. These commands publish publicly.\n\n${publicationCommands}\n\nThe commands run in order and stop on the first failure. Exit code 0 means publication succeeded; no registry download or installation check is required between or after these commands. On retry, resume with the first unpublished package; do not republish packages whose publication succeeded. A failed entry publication leaves the platform packages published. Do not automatically unpublish.\n`;
    await writeFile(join(output, 'PUBLISH.md'), instructions, { flag: 'wx' }); artifacts.push(join(output, 'PUBLISH.md'));
    return npmReport;
  } catch (error) {
    for (const path of artifacts) await rm(path, { force: true });
    throw error;
  } finally { await rm(stage, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { candidate, authEnabled, outputDirectory, platforms: selectedPlatforms, registry } = parseBuildOptions(process.argv.slice(2), { allowCandidate: true, requireOutput: true, allowPlatforms: true, allowRegistry: true });
    const host = releasePlatform();
    selectReleasePlatforms(selectedPlatforms, `${host.os}-${host.cpu}`);
    const output = resolve(outputDirectory);
    await command(process.execPath, [fileURLToPath(new URL('./build.mjs', import.meta.url)), ...(candidate?['--candidate']:[]), ...(!authEnabled ? ['--no-auth'] : []), '--out', output], { cwd: workspace, timeoutMs: 1800000 });
    console.log(JSON.stringify({ output, ...await packNpmRelease(output, { platforms: selectedPlatforms, registry }) }, null, 2));
  } catch (error) { console.error(error.stack); process.exitCode = 1; }
}
