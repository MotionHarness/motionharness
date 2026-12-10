import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { unzipSync } from 'fflate';
import { parse } from 'yaml';
import { writeTar } from './tar.mjs';
import {
  bridgeNativeFiles,
  bridgePackageName,
  checkVersion,
  checksumsAssetName,
  githubReleaseAssetNames,
  githubReleaseBridgeFilename,
  githubReleaseStandaloneFilename,
  inspectArchive,
  inspectTarGzArchive,
  inspectZipArchive,
  npmVersion,
  packageNames,
  parseChecksumsFile,
  planPublication,
  prepareGithubReleaseAssets,
  provenanceArgument,
  publishGithubRelease,
  publishPackages,
  repositoryUrl,
  tagVersion,
  validateBridgePackage,
  verifyArtifacts,
  verifyMediaDependencies,
  verifyPreparedGithubReleaseAssets,
} from './ci-release.mjs';
import { mediaPlatforms } from './npm-launcher.mjs';
import { sourceLock } from './media/build.mjs';
import { writeTarGzEntries, writeZipEntries } from './github-release-assets.mjs';

const version = '0.0.18', tag = `v${version}`, commit = 'a'.repeat(40), requestToken = 'mock-github-request-token';
const entryName = '@motionharness/cli', prerequisiteNames = packageNames.filter(name => name !== entryName);
const sdkName = '@motionharness/sdk', intelName = '@motionharness/cli-darwin-x64';
const nativeNames = ['@motionharness/cli-darwin-arm64', intelName, '@motionharness/cli-win32-x64', '@motionharness/cli-linux-x64', '@motionharness/cli-linux-arm64'];
const idToken = [JSON.stringify({ alg: 'RS256' }), JSON.stringify({ repository_visibility: 'private' }), 'mock-signature'].map(value => Buffer.from(value).toString('base64url')).join('.');
const npmCli = process.env.MH_RELEASE_NPM_CLI;
const oidcEnv = registryUrl => ({ ...process.env, GITHUB_ACTIONS: 'true', ACTIONS_ID_TOKEN_REQUEST_URL: registryUrl + 'oidc', ACTIONS_ID_TOKEN_REQUEST_TOKEN: requestToken, MH_RELEASE_REPOSITORY_VISIBILITY: 'public' });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const file = async (root, path, contents) => { await mkdir(dirname(join(root, path)), { recursive: true }); await writeFile(join(root, path), contents); };
const json = (root, path, value) => file(root, path, JSON.stringify(value, null, 2));
async function temporary(action) {
  const parent = resolve('.tmp/release-ci/tests'); await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, 'case-'));
  try { return await action(root); } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
async function versions(root) {
  await json(root, 'products/sdk/package.json', { version }); await json(root, 'products/cli/package.json', { version });
  await file(root, 'products/cli/Cargo.toml', `[package]\nname = "mh-cli"\nversion = "${version}"\n`);
  await file(root, 'products/cli/Cargo.lock', `[[package]]\nname = "mh-cli"\nversion = "${version}"\n`);
  await json(root, 'packages/bridge/davinci/package.json', { name: bridgePackageName, version });
  await file(root, 'packages/bridge/davinci/src/version.ts', `export const BRIDGE_VERSION = '${version}';\n`);
}
function universalBinary() {
  const bytes = Buffer.alloc(112);
  bytes.writeUInt32BE(0xcafebabe, 0); bytes.writeUInt32BE(2, 4);
  for (const [index, cpu] of [0x01000007, 0x0100000c].entries()) {
    const at = 8 + index * 20, offset = 48 + index * 32;
    bytes.writeUInt32BE(cpu, at); bytes.writeUInt32BE(offset, at + 8); bytes.writeUInt32BE(32, at + 12);
    bytes.writeUInt32LE(0xfeedfacf, offset); bytes.writeUInt32LE(cpu, offset + 4);
  }
  return bytes;
}
async function fixtures(root, { intelCpu = 0x01000007, linuxMachine = 62, linuxArmMachine = 183 } = {}) {
  for (const platform of ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64', 'linux-arm64']) {
    const [os, cpu] = platform.split('-'), mac = os === 'darwin', binary = Buffer.alloc(128);
    if (mac) { binary.writeUInt32LE(0xfeedfacf, 0); binary.writeUInt32LE(cpu === 'arm64' ? 0x0100000c : intelCpu, 4); }
    else if (os === 'linux') { binary.writeUInt32BE(0x7f454c46, 0); binary[4] = 2; binary[5] = 1; binary.writeUInt16LE(3, 16); binary.writeUInt16LE(cpu === 'arm64' ? linuxArmMachine : linuxMachine, 18); }
    else { binary.writeUInt16LE(0x5a4d, 0); binary.writeUInt32LE(64, 0x3c); binary.writeUInt32LE(0x4550, 64); binary.writeUInt16LE(0x8664, 68); binary.writeUInt16LE(0x20b, 88); }
    const native = `@motionharness/cli-${platform}`;
    const names = platform === 'darwin-arm64' ? [sdkName, native, entryName, bridgePackageName] : [native], packages = [];
    for (const name of names) {
      const sdk = name === sdkName, entry = name === entryName;
      const contents = { 'LICENSE': 'MotionHarness\nAll rights reserved.\n', 'README.md': 'fixture\n' };
      const manifest = { name, version, license: name === '@motionharness/sdk' ? 'MIT' : 'GPL-3.0-only', type: 'module', files: ['LICENSE', 'README.md'], repository: { type: 'git', url: repositoryUrl } };
      if (sdk) {
        manifest.exports = { '.': { import: './dist/index.js', types: './dist/index.d.ts' } };
        contents['dist/index.js'] = 'export const fixture = true;\n'; contents['dist/index.d.ts'] = 'export declare const fixture: boolean;\n';
        manifest.files.push('dist');
      } else if (entry) {
        Object.assign(manifest, { os: ['darwin', 'linux', 'win32'], cpu: ['arm64', 'x64'], bin: { mh: 'bin/mh' }, scripts: {postinstall: 'node bin/install-studio.mjs'}, optionalDependencies: Object.fromEntries(nativeNames.map(name => [name, version])) });
        for (const path of ['bin/mh', 'bin/install-studio.mjs', 'bin/npm-resolve.mjs', 'bin/windows-update.mjs']) { contents[path] = '#!/usr/bin/env node\n'; manifest.files.push(path); }
      } else if (name === bridgePackageName) {
        Object.assign(manifest, { os: ['darwin'], cpu: ['arm64', 'x64'], exports: { '.': './dist/runner.mjs' } });
        contents['dist/runner.mjs'] = 'export const fixture = true;\n'; contents['OPENFX_LICENSE'] = 'OpenFX fixture license\n';
        for (const name of ['resolve_rpc', 'inspector_runtime', 'intrinsic_runtime', 'instance_runtime', 'legacy_conversion', 'runtime_io']) contents[`dist/${name}.py`] = '# fixture\n';
        contents['resources/menu-entry.py'] = '# menu fixture\n';
        for (const path of bridgeNativeFiles) contents[path] = universalBinary();
        for (const path of ['resources/MotionHarnessBridge.app/Contents/Info.plist', 'resources/HotionHarness.ofx.bundle/Contents/Info.plist']) contents[path] = '<plist/>\n';
        contents['bridge-manifest.json'] = JSON.stringify({ schemaVersion: 1, protocol: 1, name, version, cliVersion: version, cliRange: { minInclusive: '0.0.1', maxExclusive: '0.1.0-0' },
          files: Object.entries(contents).map(([path, bytes]) => ({ path, sha256: hash(bytes), ...(bridgeNativeFiles.includes(path) ? { executable: true } : {}) })) });
        manifest.files.push('dist', 'resources', 'bridge-manifest.json', 'OPENFX_LICENSE');
      } else {
        Object.assign(manifest, { os: [os], cpu: [cpu], ...(os === 'linux' ? { libc: ['glibc'] } : {}) });
        const path = `bin/${os === 'win32' ? 'MotionHarness.exe' : 'MotionHarness'}`; contents[path] = binary; manifest.files.push(path);
      }
      contents['package.json'] = JSON.stringify(manifest);
      const source = join(root, 'sources', name.split('/')[1]);
      for (const [path, bytes] of Object.entries(contents)) await file(source, `package/${path}`, bytes);
      const filename = `${name.slice(1).replace('/', '-')}-${version}.tgz`, output = join(root, platform);
      await mkdir(output, { recursive: true });
      await writeTar(source, Object.keys(contents).map(path => ({ path: `package/${path}`, mode: path.startsWith('bin/') || bridgeNativeFiles.includes(path) ? 0o755 : 0o644 })), join(output, filename));
      const actual = await inspectArchive(join(output, filename));
      packages.push({ name, version, filename, manifest, files: [...actual.files.keys()].sort(), sha256: actual.sha256, integrity: actual.integrity });
      await file(output, filename + '.sha256', `${actual.sha256}  ${filename}\n`);
    }
    await json(root, `${platform}/release-artifact.json`, { format: 'mh-ci-release', tag, version, commit, platform, packages,
      build: { format: 'mh-cli-binary', formatVersion: 1, candidate: false, authEnabled: true, cliVersion: version, platform: { os, cpu }, sha256: hash(binary), bytes: binary.length, pnpm: '10.33.0', nodeBundled: false } });
  }
  return verifyArtifacts(root, { tag, commit });
}

function servePublished(state, manifest, bytes) {
  state.manifests.set(`${manifest.name}@${manifest.version}`, manifest);
  state.latest.set(manifest.name, manifest.version);
  const path = decodeURIComponent(new URL(manifest.dist.tarball).pathname).slice(1);
  state.tarballs.set(path, { name: manifest.name, bytes });
}

async function mockRegistry(action) {
  const state = { manifests: new Map(), latest: new Map(), puts: [], waiting: [], barrier: 1, reject: undefined, queryError: false,
    tarballs: new Map(), delayDownloads: new Map(), events: [], auth: [], oidcRequests: 0, exchanges: [] };
  const respond = (response, code, value) => { response.writeHead(code, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost'), path = decodeURIComponent(url.pathname).slice(1);
      if (request.method === 'GET' && path === 'oidc') {
        assert.equal(request.headers.authorization, `Bearer ${requestToken}`); assert.equal(url.searchParams.get('audience'), 'npm:127.0.0.1');
        state.oidcRequests++; respond(response, 200, { value: idToken }); return;
      }
      if (request.method === 'POST' && path.startsWith('-/npm/v1/oidc/token/exchange/package/')) {
        const name = path.slice('-/npm/v1/oidc/token/exchange/package/'.length);
        assert(packageNames.includes(name)); assert.equal(request.headers.authorization, `Bearer ${idToken}`);
        state.exchanges.push(name); respond(response, 201, { token: 'npm_mock_' + name.replace(/[@/]/g, '_') }); return;
      }
      if (request.method === 'GET') {
        if (state.queryError) { respond(response, 503, { error: 'mock unavailable' }); return; }
        if (path.includes('/-/')) {
          const archive = state.tarballs.get(path), remaining = state.delayDownloads.get(archive?.name) ?? 0;
          if (remaining > 0) state.delayDownloads.set(archive.name, remaining - 1);
          const status = archive && remaining === 0 ? 200 : 404;
          state.events.push({ operation: 'download', name: archive?.name, status });
          if (status === 404) respond(response, status, { error: 'archive not available' });
          else { response.writeHead(status, { 'Content-Type': 'application/octet-stream' }); response.end(archive.bytes); }
          return;
        }
        const split = path.lastIndexOf('/'), name = path.slice(0, split), wanted = path.slice(split + 1);
        const actual = wanted === 'latest' ? state.latest.get(name) : wanted;
        const manifest = state.manifests.get(`${name}@${actual}`);
        respond(response, manifest ? 200 : 404, manifest ?? { error: 'not found' }); return;
      }
      if (request.method !== 'PUT') { respond(response, 400, { error: 'unexpected operation' }); return; }
      let body = ''; for await (const chunk of request) body += chunk;
      const value = JSON.parse(body), manifest = value.versions[version];
      assert.equal(path, manifest.name); state.auth.push({ name: manifest.name, value: request.headers.authorization }); state.puts.push(manifest.name);
      state.events.push({ operation: 'publish', name: manifest.name });
      const [attachment] = Object.values(value._attachments);
      state.waiting.push(() => {
        if (manifest.name === state.reject) respond(response, 403, { error: 'mock publication rejected' });
        else { servePublished(state, manifest, Buffer.from(attachment.data, 'base64')); respond(response, 201, { ok: true }); }
      });
      if (state.waiting.length === state.barrier) for (const release of state.waiting.splice(0)) release();
    } catch (error) { respond(response, 500, { error: error.message }); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await action(state, `http://127.0.0.1:${server.address().port}/`); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

test('stable tags and every source version including Cargo.lock must agree', () => temporary(async root => {
  for (const invalid of ['0.0.18', 'v01.0.18', 'v0.0.18-beta.1', 'v0.0.18+build', 'v0.0.18/evil']) assert.throws(() => tagVersion(invalid));
  await versions(root); assert.equal(await checkVersion(tag, root), version);
  for (const path of ['products/sdk/package.json', 'products/cli/package.json', 'products/cli/Cargo.toml', 'products/cli/Cargo.lock', 'packages/bridge/davinci/package.json', 'packages/bridge/davinci/src/version.ts']) {
    const before = await readFile(join(root, path), 'utf8'); await file(root, path, before.replace(version, '0.0.17'));
    await assert.rejects(checkVersion(tag, root)); await file(root, path, before);
  }
}));

test('bridge audit rejects missing runtimes, wrong CLI compatibility, native slices and development artifacts', () => temporary(async root => {
  const artifacts = await fixtures(root), original = await inspectArchive(artifacts.packages.find(item => item.name === bridgePackageName).path);
  const mutations = [
    ({ files }) => files.delete('dist/runtime_io.py'),
    (_archive, record) => { record.cliVersion = '0.0.17'; },
    (_archive, record) => { delete record.cliRange; },
    (_archive, record) => { record.cliRange = { minInclusive: '0.0.19', maxExclusive: '0.1.0-0' }; },
    ({ files }, record) => { const file = files.get(bridgeNativeFiles[0]); file.bytes.writeUInt32BE(1, 4); record.files.find(item => item.path === bridgeNativeFiles[0]).sha256 = hash(file.bytes); },
    ({ files }) => { files.get(bridgeNativeFiles[1]).mode = 0o644; },
    ({ files }, record) => { files.set('resources/validation.log', { bytes: Buffer.from('temporary validation'), mode: 0o644 }); record.files.push({ path: 'resources/validation.log', sha256: hash('temporary validation') }); },
    ({ manifest }) => { manifest.dependencies = { fixture: '1.0.0' }; },
  ];
  for (const mutate of mutations) {
    const archive = { manifest: structuredClone(original.manifest), files: new Map([...original.files].map(([path, item]) => [path, { ...item, bytes: Buffer.from(item.bytes) }])) };
    const record = JSON.parse(archive.files.get('bridge-manifest.json').bytes);
    mutate(archive, record); archive.files.get('bridge-manifest.json').bytes = Buffer.from(JSON.stringify(record));
    assert.throws(() => validateBridgePackage(archive, version));
  }
}));

test('actual tarballs, commit, platform, file inventory, checksums and exact entry dependencies are verified', () => temporary(async root => {
  await fixtures(root);
  const reportPath = join(root, 'darwin-arm64/release-artifact.json'), original = JSON.parse(await readFile(reportPath));
  const mutations = [
    value => { value.commit = 'b'.repeat(40); }, value => { value.version = '0.0.17'; },
    value => { value.build.authEnabled = false; },
    value => { value.build.candidate = true; }, value => { value.build.platform.cpu = 'x64'; },
    value => { value.packages.pop(); }, value => { value.packages[0].files.push('dist/private.js'); },
    value => { value.packages[0].sha256 = '0'.repeat(64); }, value => { value.packages[0].integrity = 'sha512-invalid'; },
    value => { value.packages[2].manifest.optionalDependencies[intelName] = '^0.0.18'; },
  ];
  for (const mutate of mutations) { const value = structuredClone(original); mutate(value); await writeFile(reportPath, JSON.stringify(value)); await assert.rejects(verifyArtifacts(root, { tag, commit })); }
  await writeFile(reportPath, JSON.stringify(original));
  const checksum = join(root, 'darwin-arm64', original.packages[0].filename + '.sha256');
  await writeFile(checksum, 'wrong\n'); await assert.rejects(verifyArtifacts(root, { tag, commit }), /Checksum/);
}));

test('publication requires an Intel artifact containing an x64 binary', () => temporary(async root => {
  await assert.rejects(fixtures(root, { intelCpu: 0x0100000c }), /x64 Mach-O/);
  await rm(join(root, 'darwin-x64/release-artifact.json'));
  await assert.rejects(verifyArtifacts(root, { tag, commit }), /darwin-x64/);
}));

test('a Linux artifact cannot publish an ARM executable labeled x64', () => temporary(async root => {
  await assert.rejects(fixtures(root, { linuxMachine: 183 }), /x64 ELF/);
}));

test('Linux Arm64 requires its own artifact and rejects x64 ELF payloads', () => temporary(async root => {
  await assert.rejects(fixtures(root, { linuxArmMachine: 62 }), /arm64 ELF/);
  await rm(join(root, 'linux-arm64/release-artifact.json'));
  await assert.rejects(verifyArtifacts(root, { tag, commit }), /linux-arm64/);
}));

test('registry failures, conflicting content and latest downgrade block the entire publication batch', () => temporary(root => mockRegistry(async (state, registryUrl) => {
  const artifacts = await fixtures(root), options = { registryUrl };
  state.queryError = true; await assert.rejects(planPublication(artifacts, options), /Registry query failed/); state.queryError = false;
  const sdk = artifacts.packages.find(item => item.name === sdkName);
  state.manifests.set(`${sdk.name}@${version}`, { name: sdk.name, version, dist: { integrity: 'sha512-conflict' } });
  await assert.rejects(planPublication(artifacts, options), /conflicts/); state.manifests.clear();
  state.latest.set(sdk.name, '0.0.19'); state.manifests.set(`${sdk.name}@0.0.19`, { name: sdk.name, version: '0.0.19' });
  await assert.rejects(planPublication(artifacts, options), /downgrade/);
  assert.equal(state.puts.length, 0);
})));

test('npm staging placeholders and prereleases retain semantic latest downgrade protection', () => temporary(root => mockRegistry(async (state, registryUrl) => {
  const artifacts = await fixtures(root), name = intelName;
  for (const latest of ['0.0.0-stage', '0.0.18-rc.1', '0.0.18+build.01']) {
    state.latest.set(name, latest); state.manifests.set(`${name}@${latest}`, { name, version: latest });
    assert((await planPublication(artifacts, { registryUrl })).packages.every(item => item.status === 'pending'));
  }
  for (const latest of ['0.0.19-rc.1', '1.0.0+build.1']) {
    state.latest.set(name, latest); state.manifests.set(`${name}@${latest}`, { name, version: latest });
    await assert.rejects(planPublication(artifacts, { registryUrl }), /downgrade/);
  }
  for (const latest of ['0.0.18-01', '00.0.18', '0.0.18-rc..1', '0.0.18+build..1', 'invalid']) {
    state.latest.set(name, latest); state.manifests.set(`${name}@${latest}`, { name, version: latest });
    await assert.rejects(planPublication(artifacts, { registryUrl }), /valid SemVer/);
  }
  assert.equal(state.puts.length, 0);
})));

test('a changed tarball or invalid plan prevents every publish process from starting', () => temporary(async root => {
  const artifacts = await fixtures(root), plan = { ...artifacts, packages: artifacts.packages.map(item => ({ ...item, status: 'pending' })) };
  const fakeCli = join(root, 'npm/bin/npm-cli.js'); await file(root, 'npm/bin/npm-cli.js', ''); await json(root, 'npm/package.json', { name: 'npm', version: npmVersion });
  let starts = 0; const options = { env: oidcEnv('http://127.0.0.1/'), npmCli: fakeCli, run: async () => { starts++; }, log: () => {} };
  const invalid = structuredClone(plan); invalid.packages[3].status = 'unknown';
  await assert.rejects(publishPackages(invalid, join(root, 'invalid'), options));
  await writeFile(plan.packages[3].path, 'changed archive');
  await assert.rejects(publishPackages(plan, join(root, 'changed'), options), /Artifact changed/);
  assert.equal(starts, 0);
}));

test('provenance follows the source repository visibility', () => {
  assert.equal(provenanceArgument({ MH_RELEASE_REPOSITORY_VISIBILITY: 'public' }), '--provenance');
  assert.equal(provenanceArgument({ MH_RELEASE_REPOSITORY_VISIBILITY: 'private' }), '--provenance=false');
  assert.equal(provenanceArgument({ MH_RELEASE_REPOSITORY_VISIBILITY: 'internal' }), '--provenance=false');
  assert.throws(() => provenanceArgument({}), /MH_RELEASE_REPOSITORY_VISIBILITY/);
});

test('missing OIDC blocks publication and long-lived credentials never reach a publish process', () => temporary(root => mockRegistry(async (state, registryUrl) => {
  const artifacts = await fixtures(root), plan = { ...artifacts, packages: artifacts.packages.map(item => ({ ...item, status: 'pending' })) };
  let starts = 0;
  await assert.rejects(publishPackages(plan, join(root, 'missing'), { env: {}, run: async () => { starts++; } }), /GitHub Actions OIDC/);
  assert.equal(starts, 0);
  const fakeCli = join(root, 'npm/bin/npm-cli.js'); await file(root, 'npm/bin/npm-cli.js', ''); await json(root, 'npm/package.json', { name: 'npm', version: npmVersion });
  const env = { ...oidcEnv(registryUrl), NPM_TOKEN: 'old-token', NODE_AUTH_TOKEN: 'old-token', NPM_ID_TOKEN: 'static-id-token', NPM_CONFIG_USERCONFIG: 'outside-workspace' }, logs = [];
  const report = await publishPackages(plan, join(root, 'clean'), { env, npmCli: fakeCli, registryUrl, log: value => logs.push(value), run: async (program, args, options) => {
    starts++; assert.equal(program, process.execPath); assert.equal(args[1], 'publish');
    assert(args.includes('--provenance')); assert(!args.includes('--provenance=false'));
    assert.equal(options.env.NPM_TOKEN, undefined); assert.equal(options.env.NODE_AUTH_TOKEN, undefined); assert.equal(options.env.NPM_ID_TOKEN, undefined);
    assert.equal(options.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN, requestToken);
    assert.equal(await readFile(options.env.npm_config_userconfig, 'utf8'), '');
    const item = plan.packages.find(item => item.path === args[2]);
    const tarball = new URL(`${item.name}/-/${item.filename}`, registryUrl).href;
    servePublished(state, { name: item.name, version, dist: { tarball, integrity: item.integrity } }, await readFile(item.path));
    return { stdout: `${requestToken} npm_mock_exchanged ${idToken}`, stderr: '' };
  } });
  assert.equal(report.passed, true); assert.equal(starts, packageNames.length);
  for (const item of report.packages) assert.equal(item.integrity, plan.packages.find(source => source.name === item.name).integrity);
  assert(logs.every(value => !value.includes(requestToken) && !value.includes(idToken) && !value.includes('npm_mock_exchanged')));
})));

test('prerequisites publish concurrently and a retried Intel package must be downloadable before the entry is published', { timeout: 90000, skip: !npmCli && 'Set MH_RELEASE_NPM_CLI to npm 11.21.0 installed under .tmp' }, () => temporary(root => mockRegistry(async (state, registryUrl) => {
  const artifacts = await fixtures(root), plan = await planPublication(artifacts, { registryUrl });
  state.barrier = prerequisiteNames.length; state.reject = intelName;
  const logs = [], options = { env: { ...oidcEnv(registryUrl), MH_RELEASE_REPOSITORY_VISIBILITY: 'private' }, npmCli, registryUrl, timeoutMs: 20000,
    availabilityTimeoutMs: 10000, availabilityPollMs: 10, log: value => logs.push(value) };
  const first = await publishPackages(plan, join(root, 'first'), options);
  assert.equal(first.passed, false); assert.equal(state.puts.length, prerequisiteNames.length);
  assert.deepEqual(new Set(state.puts), new Set(prerequisiteNames));
  assert.equal(state.oidcRequests, prerequisiteNames.length); assert.deepEqual(new Set(state.exchanges), new Set(prerequisiteNames));
  assert(state.auth.every(item => item.value === 'Bearer npm_mock_' + item.name.replace(/[@/]/g, '_')));
  assert.equal(first.packages.filter(item => item.status === 'published').length, prerequisiteNames.length - 1);
  assert.equal(first.packages.find(item => item.name === intelName).status, 'failed');
  assert.match(first.packages.find(item => item.name === entryName).error, /Prerequisite publication failed/);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'first/publication-report.json'))), first);
  assert.equal(logs.some(value => value.includes(requestToken) || value.includes(idToken) || value.includes('npm_mock_')), false);
  assert.equal((await readdir(join(root, 'first'))).filter(name => name.startsWith('_motionharness')).length, prerequisiteNames.length);
  for (const name of packageNames) assert(logs.some(value => value.includes(`[${name}]`)));
  const retry = await planPublication(artifacts, { registryUrl });
  assert.equal(retry.packages.filter(item => item.status === 'already-published').length, prerequisiteNames.length - 1);
  state.barrier = 1; state.reject = undefined;
  state.delayDownloads.set(intelName, 2);
  const second = await publishPackages(retry, join(root, 'retry'), options);
  assert.equal(second.passed, true); assert.deepEqual(state.puts.slice(prerequisiteNames.length), [intelName, entryName]);
  const entryAt = state.events.findIndex(event => event.operation === 'publish' && event.name === entryName);
  const downloads = state.events.slice(0, entryAt).filter(event => event.operation === 'download');
  assert.equal(downloads.filter(event => event.name === intelName && event.status === 404).length, 2);
  assert.deepEqual(new Set(downloads.filter(event => event.status === 200).map(event => event.name)), new Set(prerequisiteNames));
  const complete = await planPublication(artifacts, { registryUrl });
  assert.equal((await publishPackages(complete, join(root, 'complete'), { ...options, env: {} })).passed, true);
  assert.equal(state.puts.length, packageNames.length + 1);
})));

test('missing or corrupt public archives block the CLI entry even when all prerequisites are registered', () => temporary(root => mockRegistry(async (state, registryUrl) => {
  const artifacts = await fixtures(root);
  const target = intelName;
  for (const item of artifacts.packages.filter(item => item.name !== entryName)) {
    const tarball = new URL(`${item.name}/-/${item.filename}`, registryUrl).href;
    servePublished(state, { name: item.name, version, dist: { tarball, integrity: item.integrity } },
      item.name === target ? Buffer.from('wrong bytes') : await readFile(item.path));
  }
  const plan = await planPublication(artifacts, { registryUrl });
  const npmCli = join(root, 'npm/bin/npm-cli.js'); await file(root, 'npm/bin/npm-cli.js', ''); await json(root, 'npm/package.json', { name: 'npm', version: npmVersion });
  let starts = 0;
  const options = { env: oidcEnv(registryUrl), npmCli, registryUrl, run: async () => { starts++; }, log: () => {} };
  const corrupt = await publishPackages(plan, join(root, 'corrupt'), options);
  assert.equal(corrupt.passed, false);
  assert.match(corrupt.packages.find(item => item.name === entryName).error, /Downloaded tarball integrity conflict/);
  state.delayDownloads.set(target, Infinity);
  const missing = await publishPackages(plan, join(root, 'missing'), { ...options, availabilityTimeoutMs: 250, availabilityPollMs: 1000 });
  assert.equal(missing.passed, false);
  assert.match(missing.packages.find(item => item.name === entryName).error, /Timed out waiting for npm downloads: @motionharness\/cli-darwin-x64/);
  assert.equal(starts, 0);
})));

test('one platform is verified alone and must contain exactly its own packages', () => temporary(async root => {
  await fixtures(root);
  const shared = await verifyArtifacts(root, { tag, commit, platforms: ['darwin-arm64'] });
  assert.deepEqual(shared.packages.map(item => item.name).sort(), ['@motionharness/cli-darwin-arm64', entryName, sdkName, bridgePackageName].sort());
  assert.deepEqual((await verifyArtifacts(root, { tag, commit, platforms: ['win32-x64'] })).packages.map(item => item.name), ['@motionharness/cli-win32-x64']);
  await rm(join(root, 'linux-x64/release-artifact.json'));
  assert.equal((await verifyArtifacts(root, { tag, commit, platforms: ['win32-x64'] })).packages.length, 1);
  await assert.rejects(verifyArtifacts(root, { tag, commit, platforms: ['linux-x64'] }), /linux-x64/);
  await assert.rejects(verifyArtifacts(root, { tag, commit, platforms: ['solaris-x64'] }), /platform selection/);
}));

test('platform stages publish only their prerequisites and the entry stage publishes only the entry after every download', () => temporary(root => mockRegistry(async (state, registryUrl) => {
  const artifacts = await fixtures(root);
  const fakeCli = join(root, 'npm/bin/npm-cli.js'); await file(root, 'npm/bin/npm-cli.js', ''); await json(root, 'npm/package.json', { name: 'npm', version: npmVersion });
  const published = [];
  const options = { env: oidcEnv(registryUrl), npmCli: fakeCli, registryUrl, availabilityTimeoutMs: 2000, availabilityPollMs: 10, log: () => {}, run: async (_program, args) => {
    const item = artifacts.packages.find(item => item.path === args[2]); published.push(item.name);
    servePublished(state, { name: item.name, version, dist: { tarball: new URL(`${item.name}/-/${item.filename}`, registryUrl).href, integrity: item.integrity } }, await readFile(item.path));
    return { stdout: '', stderr: '' };
  } };
  const stagePlan = async (names, stage) => planPublication({ ...artifacts, packages: artifacts.packages.filter(item => names.includes(item.name)) }, { registryUrl }).then(plan => ({ plan, stage }));
  const entryPlan = await planPublication(artifacts, { registryUrl });
  await assert.rejects(publishPackages({ ...entryPlan }, join(root, 'mixed'), { ...options, stage: 'prerequisites' }), /Invalid prerequisite/);
  await assert.rejects(publishPackages(entryPlan, join(root, 'unknown'), { ...options, stage: 'later' }), /Invalid publication stage/);
  const early = await publishPackages(entryPlan, join(root, 'early'), { ...options, stage: 'entry', availabilityTimeoutMs: 100 });
  assert.equal(early.passed, false); assert.deepEqual(published, []);
  assert.match(early.packages.find(item => item.name === entryName).error, /CLI entry publication gate failed: (?:Timed out waiting for npm downloads|Registry query failed)/);
  const shared = ['@motionharness/cli-darwin-arm64', sdkName, bridgePackageName];
  const first = await stagePlan(shared, 'prerequisites');
  const sharedReport = await publishPackages(first.plan, join(root, 'darwin-arm64'), { ...options, stage: first.stage });
  assert.equal(sharedReport.passed, true); assert.deepEqual(published.sort(), [...shared].sort());
  assert.deepEqual(sharedReport.packages.map(item => item.name).sort(), [...shared].sort());
  for (const name of nativeNames.filter(name => !shared.includes(name))) {
    const { plan } = await stagePlan([name], 'prerequisites');
    assert.equal((await publishPackages(plan, join(root, name.split('/')[1]), { ...options, stage: 'prerequisites' })).passed, true);
  }
  assert.deepEqual(new Set(published), new Set(prerequisiteNames));
  const report = await publishPackages(entryPlan, join(root, 'entry'), { ...options, stage: 'entry' });
  assert.equal(report.passed, true); assert.deepEqual(published.slice(prerequisiteNames.length), [entryName]);
  assert.deepEqual(report.packages.map(item => item.name).sort(), [...packageNames].sort());
  assert(report.packages.every(item => ['published', 'already-published'].includes(item.status) && item.integrity));
  const rerun = await publishPackages(await planPublication(artifacts, { registryUrl }), join(root, 'rerun'), { ...options, stage: 'entry', env: {} });
  assert.equal(rerun.passed, true); assert(rerun.packages.every(item => item.status === 'already-published'));
  assert.equal(published.length, packageNames.length);
})));

test('workflow builds candidates before a tag and publishes their pinned artifacts on tag pushes', async () => {
  const workflow = parse(await readFile(new URL('../../../.github/workflows/release.yml', import.meta.url), 'utf8'));
  const cacheWorkflow = parse(await readFile(new URL('../../../.github/workflows/release-cache.yml', import.meta.url), 'utf8'));
  const mediaWorkflow = parse(await readFile(new URL('../../../.github/workflows/media-cache.yml', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch', 'push']);
  assert.deepEqual(workflow.on.push, { tags: ['v[0-9]+.[0-9]+.[0-9]+'] });
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  assert.equal(workflow.env.MH_RELEASE_REPOSITORY_VISIBILITY, '${{ github.event.repository.visibility }}');
  const platforms = ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64', 'linux-arm64'];
  const matrixPlatforms = ['darwin-arm64', 'win32-x64', 'linux-x64', 'linux-arm64'];
  const runners = { 'darwin-arm64': 'macos-15', 'win32-x64': 'windows-2022', 'linux-x64': 'ubuntu-24.04', 'linux-arm64': 'ubuntu-24.04-arm' };
  const targets = { 'darwin-arm64': 'aarch64-apple-darwin', 'win32-x64': 'x86_64-pc-windows-msvc', 'linux-x64': 'x86_64-unknown-linux-gnu', 'linux-arm64': 'aarch64-unknown-linux-gnu' };
  assert.deepEqual(Object.keys(workflow.jobs), ['preflight', 'typecheck', 'build', 'build-darwin-x64', 'verify-darwin-x64', 'audit-candidate', 'verify-candidate', ...platforms.map(id => `publish-${id}`), 'publish', 'github-release']);
  for (const name of ['preflight', 'typecheck', 'build', 'build-darwin-x64', 'verify-darwin-x64', 'audit-candidate']) {
    const job = workflow.jobs[name];
    assert.equal(job.if, "github.event_name == 'workflow_dispatch'");
    assert.equal(job.permissions?.['id-token'], undefined);
    assert.notEqual(job.permissions?.contents, 'write');
  }
  const workspaceDistUpload = workflow.jobs.preflight.steps.find(step => step.uses?.startsWith('actions/upload-artifact@') && step.with?.name === 'workspace-dist');
  assert(workspaceDistUpload);
  assert(workspaceDistUpload.with.path.includes('products/cli/prebuilt'));
  assert(workflow.jobs.preflight.steps.some(step => step.run?.includes('build-prebuilt-shells.mjs --release --out products/cli/prebuilt')));
  const buildScriptSource = await readFile(new URL('./build.mjs', import.meta.url), 'utf8');
  assert(!/^\s*import\b.*build-prebuilt-shells\.mjs/m.test(buildScriptSource));
  assert.equal(workflow.jobs.typecheck.needs, 'preflight');
  assert.equal(workflow.jobs.build.needs, 'preflight');
  assert.equal(workflow.jobs['build-darwin-x64'].needs, 'preflight');
  assert.equal(workflow.jobs['build-darwin-x64']['runs-on'], 'macos-15');
  assert.equal(workflow.jobs['verify-darwin-x64'].needs, 'build-darwin-x64');
  assert.equal(workflow.jobs['verify-darwin-x64']['runs-on'], 'macos-15-intel');
  assert(workflow.jobs['verify-darwin-x64'].steps.some(step => step.run?.includes('ci-release.mjs verify-binary')));
  const candidateAudit = workflow.jobs['audit-candidate'];
  assert.deepEqual(candidateAudit.needs, ['typecheck', 'build', 'build-darwin-x64', 'verify-darwin-x64']);
  assert(candidateAudit.steps.some(step => step.run?.includes('ci-release.mjs verify ')));
  assert(candidateAudit.steps.some(step => step.uses?.startsWith('actions/upload-artifact@') && step.with?.name === 'github-release-bundle'));
  const candidate = workflow.jobs['verify-candidate'];
  assert.equal(candidate.if, "github.event_name == 'push'");
  assert.equal(candidate.needs, undefined);
  assert.deepEqual(candidate.permissions, { contents: 'read', actions: 'read' });
  assert(candidate.steps.some(step => step.run?.includes('ci-release.mjs verify-tag-candidate')));
  const buildSteps = workflow.jobs.build.steps;
  assert.equal(workflow.jobs.build.strategy['fail-fast'], true);
  assert.equal(workflow.jobs.build['runs-on'], '${{ matrix.runner }}');
  for (const platform of matrixPlatforms) {
    assert.deepEqual(workflow.jobs.build.strategy.matrix.include.find(item => item.platform === platform),
      { platform, runner: runners[platform], target: targets[platform] });
  }
  for (const platform of platforms) {
    const publish = workflow.jobs[`publish-${platform}`];
    assert.equal(publish.needs, 'verify-candidate'); assert.equal(publish['runs-on'], 'ubuntu-24.04');
    assert.deepEqual(publish.strategy.matrix.platform, [platform]); assert.equal(publish.permissions['id-token'], 'write');
    assert.equal(publish.permissions.actions, 'read');
    const download = publish.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
    assert.equal(download.with['github-token'], '${{ github.token }}');
    assert.equal(download.with['run-id'], '${{ needs.verify-candidate.outputs.run }}');
    assert.equal(download.with['artifact-ids'], "${{ needs.verify-candidate.outputs[format('artifact-{0}', matrix.platform)] }}");
    assert(publish.steps.some(step => step.run?.includes('ci-release.mjs publish-platform')));
  }
  const publish = workflow.jobs.publish;
  assert.deepEqual(publish.needs, ['verify-candidate', ...platforms.map(id => `publish-${id}`)]);
  assert.deepEqual(publish.steps.filter(step => step.uses?.startsWith('actions/download-artifact@')).map(step => step.with), [{
    'github-token': '${{ github.token }}', 'run-id': '${{ needs.verify-candidate.outputs.run }}',
    'artifact-ids': '${{ needs.verify-candidate.outputs.artifacts }}', path: '.tmp/release-artifacts',
  }]);
  assert(publish.steps.some(step => step.run?.includes('ci-release.mjs publish-entry')));
  const githubRelease = workflow.jobs['github-release'];
  assert.equal(githubRelease.needs, 'verify-candidate');
  assert.equal(githubRelease['runs-on'], 'ubuntu-24.04');
  assert.equal(githubRelease['timeout-minutes'], 30);
  assert.deepEqual(githubRelease.permissions, { contents: 'write', actions: 'read' });
  assert.equal(githubRelease.permissions['id-token'], undefined);
  assert.deepEqual(githubRelease.steps.filter(step => step.uses?.startsWith('actions/download-artifact@')).map(step => step.with), [
    {
      'github-token': '${{ github.token }}', 'run-id': '${{ needs.verify-candidate.outputs.run }}',
      'artifact-ids': '${{ needs.verify-candidate.outputs.artifacts }}', path: '.tmp/release-artifacts',
    },
    {
      'github-token': '${{ github.token }}', 'run-id': '${{ needs.verify-candidate.outputs.run }}',
      'artifact-ids': '${{ needs.verify-candidate.outputs.artifact-github-release-bundle }}', path: '.tmp/github-release-bundle',
    },
  ]);
  const githubReleasePublishStep = githubRelease.steps.find(step => step.run?.includes('ci-release.mjs publish-github-release'));
  assert(githubReleasePublishStep);
  assert.equal(githubReleasePublishStep.env.GH_TOKEN, '${{ github.token }}');
  const githubReleaseManifestUpload = githubRelease.steps.find(step => step.uses?.startsWith('actions/upload-artifact@'));
  assert.equal(githubReleaseManifestUpload.if, 'always()');
  assert.equal(githubReleaseManifestUpload.with.name, 'github-release-assets');
  assert.equal(githubReleaseManifestUpload.with.path, '.tmp/github-release/github-release-assets.json');
  const sdk = buildSteps.find(step => step.with?.repository === 'AcademySoftwareFoundation/openfx');
  assert.equal(sdk.if, "matrix.platform == 'darwin-arm64'");
  assert.match(sdk.with.ref, /^[a-f0-9]{40}$/); assert.equal(sdk.with['persist-credentials'], false);
  assert.equal(sdk.with.path, '.tmp/bridge-davinci/openfx/OpenFX-1.4');
  assert.equal(publish['runs-on'], 'ubuntu-24.04'); assert.equal(publish.strategy, undefined);
  const allSteps = [...Object.values(workflow.jobs), ...Object.values(cacheWorkflow.jobs), ...Object.values(mediaWorkflow.jobs)].flatMap(job => job.steps);
  assert.equal(allSteps.filter(step => JSON.stringify(step).includes('secrets.')).length, 0);
  assert.equal(workflow.permissions['id-token'], undefined); assert.equal(publish.permissions['id-token'], 'write');
  assert(allSteps.some(step => step.run?.includes('npm@' + npmVersion)));
  const browserChecks = buildSteps.filter(step => step.run?.includes('node --test'));
  assert.equal(browserChecks.length, 1);
  assert.equal(browserChecks[0].if, "matrix.platform == 'linux-arm64'");
  assert.equal(browserChecks[0].run, 'node --test products/cli/tests/native-studio-export-delivery.test.mjs');
  assert(allSteps.every(step => !step.run || !/pnpm check|test:run/.test(step.run)));
  assert(workflow.jobs.typecheck.steps.some(step => step.run?.includes("'@motionharness/studio#typecheck'") && step.run?.includes('--only')));
  assert(buildSteps.every(step => !step.run?.includes('#typecheck')));
  assert.equal(cacheWorkflow.permissions?.['id-token'], undefined);
  assert.equal(cacheWorkflow.jobs['warm-rust'].strategy.matrix.include.length, 5);
  assert.equal(mediaWorkflow.jobs['publish-media'].permissions['id-token'], 'write');
  assert.equal(mediaWorkflow.jobs['publish-media'].permissions.contents, 'write');
  assert(mediaWorkflow.jobs['publish-media'].steps.some(step => step.run?.includes('ci-release.mjs publish-media')));
  for (const wf of [workflow, cacheWorkflow, mediaWorkflow]) {
    assert(!JSON.stringify(wf.env ?? {}).includes('runner.'), 'Workflow-level env cannot reference runner context');
    for (const [jobName, job] of Object.entries(wf.jobs)) {
      assert(!JSON.stringify(job.env ?? {}).includes('runner.'), `Job-level env in ${jobName} cannot reference runner context`);
    }
  }
});

test('prepareGithubReleaseAssets builds deterministic standalone archives, bridge tgz, and SHA256SUMS.txt', () => temporary(async root => {
  const artifacts = await fixtures(root);
  const first = await prepareGithubReleaseAssets(root, join(root, 'gh-1'), { tag, commit });
  const second = await prepareGithubReleaseAssets(root, join(root, 'gh-2'), { tag, commit });
  assert.deepEqual(first.assets.map(item => item.filename), githubReleaseAssetNames(version));
  assert.deepEqual(await readdir(join(root, 'gh-1/assets')).then(list => list.sort()), githubReleaseAssetNames(version));
  assert.deepEqual(
    first.assets.map(({ filename, sha256, bytes }) => ({ filename, sha256, bytes })),
    second.assets.map(({ filename, sha256, bytes }) => ({ filename, sha256, bytes })),
  );
  const savedManifest = JSON.parse(await readFile(join(root, 'gh-1/github-release-assets.json'), 'utf8'));
  assert.equal(savedManifest.format, 'mh-github-release-assets');
  assert.equal(savedManifest.formatVersion, 1);
  assert.equal(savedManifest.tag, tag);
  assert.equal(savedManifest.commit, commit);
  assert(savedManifest.assets.every(item => !('path' in item)));

  for (const platform of ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64']) {
    const filename = githubReleaseStandaloneFilename(platform, version);
    const asset = first.assets.find(item => item.filename === filename);
    assert.equal(asset.format, 'tar.gz');
    const inspected = await inspectTarGzArchive(asset.path);
    const stem = `motionharness-${version}-${platform}`;
    assert.deepEqual([...inspected.directories], [`${stem}/`]);
    assert.deepEqual([...inspected.entries.keys()].sort(), [`${stem}/LICENSE`, `${stem}/MotionHarness`]);
    assert.equal(inspected.entries.get(`${stem}/MotionHarness`).mode & 0o111, 0o111);
    assert.equal(hash(inspected.entries.get(`${stem}/MotionHarness`).bytes), asset.binarySha256);
    assert(!inspected.entries.has(`${stem}/package.json`));
  }

  const winAsset = first.assets.find(item => item.filename === githubReleaseStandaloneFilename('win32-x64', version));
  assert.equal(winAsset.format, 'zip');
  const winInspected = await inspectZipArchive(winAsset.path);
  const winStem = `motionharness-${version}-win32-x64`;
  assert.deepEqual([...winInspected.directories], [`${winStem}/`]);
  assert.deepEqual([...winInspected.entries.keys()].sort(), [`${winStem}/LICENSE`, `${winStem}/MotionHarness.exe`]);
  assert.equal(hash(winInspected.entries.get(`${winStem}/MotionHarness.exe`).bytes), winAsset.binarySha256);
  const externalZip = unzipSync(new Uint8Array(await readFile(winAsset.path)));
  assert.equal(hash(externalZip[`${winStem}/MotionHarness.exe`]), winAsset.binarySha256);
  assert.equal(Buffer.from(externalZip[`${winStem}/LICENSE`]).toString('utf8'), 'MotionHarness\nAll rights reserved.\n');

  const bridgeAsset = first.assets.find(item => item.filename === githubReleaseBridgeFilename(version));
  const npmBridge = artifacts.packages.find(item => item.name === bridgePackageName);
  assert.equal(bridgeAsset.sha256, npmBridge.sha256);
  assert.deepEqual(await readFile(bridgeAsset.path), await readFile(npmBridge.path));

  const sumsAsset = first.assets.find(item => item.filename === checksumsAssetName);
  const sums = parseChecksumsFile(await readFile(sumsAsset.path, 'utf8'));
  const archiveAssets = first.assets.filter(item => item.filename !== checksumsAssetName);
  assert.deepEqual([...sums.keys()].sort(), archiveAssets.map(item => item.filename).sort());
  for (const item of archiveAssets) assert.equal(sums.get(item.filename), item.sha256);
}));

test('standalone archive and checksum inspectors reject corruption, traversal, symlinks and malformed lines', () => temporary(async root => {
  const zipPath = join(root, 'valid.zip');
  await writeZipEntries([
    { path: 'pkg/', directory: true, mode: 0o755 },
    { path: 'pkg/hello.txt', bytes: Buffer.from('hello motionharness\n'), mode: 0o644 },
  ], zipPath);
  const validZipBytes = await readFile(zipPath);

  const corruptZip = join(root, 'corrupt.zip');
  const mutated = Buffer.from(validZipBytes);
  const localHeaderNameLen = mutated.readUInt16LE(26);
  mutated[30 + localHeaderNameLen] ^= 0xff;
  await writeFile(corruptZip, mutated);
  await assert.rejects(inspectZipArchive(corruptZip));

  const truncatedZip = join(root, 'truncated.zip');
  await writeFile(truncatedZip, validZipBytes.subarray(0, validZipBytes.length - 5));
  await assert.rejects(inspectZipArchive(truncatedZip));

  const symlinkZip = join(root, 'symlink.zip');
  const withSymlink = Buffer.from(validZipBytes);
  const eocdOffset = withSymlink.length - 22;
  const cdOffset = withSymlink.readUInt32LE(eocdOffset + 16);
  withSymlink.writeUInt32LE(((0o120777 << 16) >>> 0), cdOffset + 38);
  await writeFile(symlinkZip, withSymlink);
  await assert.rejects(inspectZipArchive(symlinkZip), /Symlinks are not allowed/);

  await assert.rejects(writeZipEntries([{ path: '../escape.txt', bytes: Buffer.from('x') }], join(root, 'bad.zip')), /Unsafe archive path/);
  await assert.rejects(writeTarGzEntries([{ path: '../escape.txt', bytes: Buffer.from('x') }], join(root, 'bad.tar.gz')), /Unsafe archive path/);

  const tarPath = join(root, 'valid.tar.gz');
  await writeTarGzEntries([{ path: 'pkg/hello.txt', bytes: Buffer.from('hello\n'), mode: 0o644 }], tarPath);
  const badTar = join(root, 'bad-checksum.tar.gz');
  const rawTar = Buffer.alloc(1536);
  rawTar.write('pkg/hello.txt', 0, 100);
  rawTar.write('0000644\0', 100, 8);
  rawTar.write('00000000000\0', 124, 12);
  rawTar.write('000000\0 ', 148, 8);
  rawTar[156] = 48;
  const { gzipSync } = await import('node:zlib');
  await writeFile(badTar, gzipSync(rawTar));
  await assert.rejects(inspectTarGzArchive(badTar), /Invalid tar header checksum/);

  for (const invalid of ['', 'not-a-hash  file.tgz\n', `${'a'.repeat(64)}  file.tgz`, `${'a'.repeat(64)}  ../file.tgz\n`, `${'a'.repeat(64)}  a.tgz\n${'b'.repeat(64)}  a.tgz\n`]) {
    assert.throws(() => parseChecksumsFile(invalid));
  }
}));

test('publishGithubRelease creates, verifies, resumes drafts, backfills missing assets, and refuses published conflicts', () => temporary(async root => {
  await fixtures(root);
  const prepared = await prepareGithubReleaseAssets(root, join(root, 'gh'), { tag, commit });
  const token = 'ghs_secret_release_token';
  const summaryPath = join(root, 'summary.md');
  const baseEnv = { ...process.env, GH_TOKEN: token, GITHUB_REPOSITORY: 'MotionHarness/motionharness', GITHUB_STEP_SUMMARY: summaryPath };
  const releaseAssetFor = item => ({ name: item.filename, state: 'uploaded', size: item.bytes, digest: `sha256:${item.sha256}` });
  const baseRelease = (overrides = {}) => ({
    tagName: tag,
    isDraft: false,
    isPrerelease: false,
    url: `https://github.com/MotionHarness/motionharness/releases/tag/${tag}`,
    publishedAt: '2026-12-06T19:04:41Z',
    assets: prepared.assets.map(releaseAssetFor),
    ...overrides,
  });

  await assert.rejects(publishGithubRelease(prepared, { env: {}, run: async () => { throw new Error('should not run'); }, log: () => {} }), /GH_TOKEN/);

  const createCalls = [];
  let state = undefined;
  const created = await publishGithubRelease(prepared, {
    env: baseEnv,
    log: () => {},
    run: async (program, args) => {
      assert.equal(program, 'gh');
      createCalls.push(args);
      if (args[1] === 'view') {
        if (!state) throw new Error('gh failed (1): release not found');
        return { stdout: JSON.stringify(state), stderr: '' };
      }
      if (args[1] === 'create') {
        assert(args.includes('--verify-tag'));
        assert(args.includes('--generate-notes'));
        assert(args.includes('--repo') && args.includes('MotionHarness/motionharness'));
        for (const item of prepared.assets) assert(args.some(arg => arg.endsWith(`/${item.filename}`)));
        state = baseRelease();
        return { stdout: state.url, stderr: '' };
      }
      throw new Error(`Unexpected gh invocation: ${args.join(' ')}`);
    },
  });
  assert.equal(created.created, true);
  assert.equal(created.uploaded.length, prepared.assets.length);
  assert.deepEqual(created.skipped, []);
  assert.deepEqual(createCalls.map(args => args[1]), ['view', 'create', 'view']);
  assert.match(await readFile(summaryPath, 'utf8'), new RegExp(`## GitHub Release ${tag}`));

  const skipCalls = [];
  const skipped = await publishGithubRelease(prepared, {
    env: baseEnv,
    log: () => {},
    run: async (_program, args) => {
      skipCalls.push(args[1]);
      return { stdout: JSON.stringify(baseRelease()), stderr: '' };
    },
  });
  assert.equal(skipped.created, false);
  assert.deepEqual(skipped.uploaded, []);
  assert.equal(skipped.skipped.length, prepared.assets.length);
  assert.deepEqual(skipCalls, ['view', 'view']);

  const draftCalls = [];
  let draftState = baseRelease({
    isDraft: true,
    publishedAt: '',
    assets: [
      releaseAssetFor(prepared.assets[0]),
      { ...releaseAssetFor(prepared.assets[1]), digest: `sha256:${'0'.repeat(64)}` },
    ],
  });
  const resumed = await publishGithubRelease(prepared, {
    env: baseEnv,
    log: () => {},
    run: async (_program, args) => {
      draftCalls.push(args);
      if (args[1] === 'view') return { stdout: JSON.stringify(draftState), stderr: '' };
      if (args[1] === 'upload') {
        assert(args.includes('--clobber'));
        assert(!args.some(arg => arg.endsWith(`/${prepared.assets[0].filename}`)));
        assert(args.some(arg => arg.endsWith(`/${prepared.assets[1].filename}`)));
        draftState = { ...draftState, assets: prepared.assets.map(releaseAssetFor) };
        return { stdout: '', stderr: '' };
      }
      if (args[1] === 'edit') {
        assert(args.includes('--draft=false'));
        draftState = baseRelease();
        return { stdout: '', stderr: '' };
      }
      throw new Error(`Unexpected gh invocation: ${args.join(' ')}`);
    },
  });
  assert.equal(resumed.created, false);
  assert.deepEqual(resumed.skipped, [prepared.assets[0].filename]);
  assert.equal(resumed.uploaded.length, prepared.assets.length - 1);
  assert.deepEqual(draftCalls.map(args => args[1]), ['view', 'upload', 'edit', 'view']);

  const backfillCalls = [];
  let emptyPublished = baseRelease({ assets: [] });
  const backfilled = await publishGithubRelease(prepared, {
    env: baseEnv,
    log: () => {},
    run: async (_program, args) => {
      backfillCalls.push(args[1]);
      if (args[1] === 'view') return { stdout: JSON.stringify(emptyPublished), stderr: '' };
      if (args[1] === 'upload') { emptyPublished = baseRelease(); return { stdout: '', stderr: '' }; }
      throw new Error(`Unexpected gh invocation: ${args.join(' ')}`);
    },
  });
  assert.equal(backfilled.uploaded.length, prepared.assets.length);
  assert.deepEqual(backfillCalls, ['view', 'upload', 'view']);

  let uploadCalled = false;
  await assert.rejects(publishGithubRelease(prepared, {
    env: baseEnv,
    log: () => {},
    run: async (_program, args) => {
      if (args[1] === 'upload') uploadCalled = true;
      return { stdout: JSON.stringify(baseRelease({ assets: [{ ...releaseAssetFor(prepared.assets[0]), digest: `sha256:${'f'.repeat(64)}` }] })), stderr: '' };
    },
  }), /GitHub Release asset conflict/);
  assert.equal(uploadCalled, false);

  const apiError = await publishGithubRelease(prepared, {
    env: baseEnv,
    log: () => {},
    run: async (_program, args) => {
      assert.equal(args[1], 'view');
      throw new Error(`HTTP 500 with ${token}`);
    },
  }).catch(error => error);
  assert(apiError instanceof Error);
  assert(!apiError.message.includes(token));
  assert(apiError.message.includes('[REDACTED]'));

  await writeFile(prepared.assets[0].path, 'tampered');
  let calledAfterTamper = false;
  await assert.rejects(publishGithubRelease(prepared, {
    env: baseEnv,
    log: () => {},
    run: async () => { calledAfterTamper = true; return { stdout: '', stderr: '' }; },
  }), /changed before upload/);
  assert.equal(calledAfterTamper, false);
}));

test('verifyPreparedGithubReleaseAssets validates prebuilt candidate bundles and rejects tampered assets', () => temporary(async root => {
  await fixtures(root);
  const bundleDir = join(root, 'bundle');
  const prepared = await prepareGithubReleaseAssets(root, bundleDir, { tag, commit });
  const verified = await verifyPreparedGithubReleaseAssets(bundleDir, root, join(root, 'out'), { tag, commit });
  assert.deepEqual(verified.assets.map(item => item.filename), prepared.assets.map(item => item.filename));
  await assert.rejects(verifyPreparedGithubReleaseAssets(bundleDir, root, join(root, 'out-2'), { tag, commit: 'b'.repeat(40) }), /commit differs/);
  await writeFile(join(bundleDir, 'assets', prepared.assets[0].filename), 'corrupt');
  await assert.rejects(verifyPreparedGithubReleaseAssets(bundleDir, root, join(root, 'out-3'), { tag, commit }), /size differs|checksum differs/);
}));

test('verifyMediaDependencies requires published @motionharness/media-* packages when referenced by entry', () => temporary(() => mockRegistry(async (state, registryUrl) => {
  const mediaVersion = sourceLock.packageVersion;
  const entryManifest = {
    optionalDependencies: Object.fromEntries(Object.values(mediaPlatforms).map(name => [name, mediaVersion])),
  };
  await assert.rejects(verifyMediaDependencies(entryManifest, { registryUrl }), /Missing required media package on npm/);
  for (const name of Object.values(mediaPlatforms)) {
    servePublished(state, {
      name,
      version: mediaVersion,
      dist: { tarball: new URL(`${name}/-/pkg.tgz`, registryUrl).href, integrity: 'sha512-media' },
    }, Buffer.from('media'));
  }
  const verified = await verifyMediaDependencies(entryManifest, { registryUrl });
  assert.equal(verified.length, Object.keys(mediaPlatforms).length);
})));
