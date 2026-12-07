import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { writeTar } from './tar.mjs';
import { bridgeNativeFiles, bridgePackageName, checkVersion, inspectArchive, npmVersion, packageNames, planPublication, provenanceArgument, publishPackages, repositoryUrl, tagVersion, validateBridgePackage, verifyArtifacts } from './ci-release.mjs';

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
      // No process receives success until all expected processes have reached PUT.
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
  // This local registry tests the npm token exchange. Its mock identity is private.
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
  // Until every prerequisite downloads, the entry stage only waits and never publishes anything itself.
  const early = await publishPackages(entryPlan, join(root, 'early'), { ...options, stage: 'entry', availabilityTimeoutMs: 100 });
  assert.equal(early.passed, false); assert.deepEqual(published, []);
  // A short deadline also clamps each registry request, so either timeout may end the wait.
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
  // The plan predates the platform jobs, so registry lag leaves their items pending.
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
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch', 'push']);
  assert.deepEqual(workflow.on.push, { tags: ['v[0-9]+.[0-9]+.[0-9]+'] });
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  assert.equal(workflow.env.MH_RELEASE_REPOSITORY_VISIBILITY, '${{ github.event.repository.visibility }}');
  const platforms = ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64', 'linux-arm64'];
  const runners = { 'darwin-arm64': 'macos-15', 'darwin-x64': 'macos-15-intel', 'win32-x64': 'windows-2022', 'linux-x64': 'ubuntu-24.04', 'linux-arm64': 'ubuntu-24.04-arm' };
  const targets = { 'darwin-arm64': 'aarch64-apple-darwin', 'darwin-x64': 'x86_64-apple-darwin', 'win32-x64': 'x86_64-pc-windows-msvc', 'linux-x64': 'x86_64-unknown-linux-gnu', 'linux-arm64': 'aarch64-unknown-linux-gnu' };
  assert.deepEqual(Object.keys(workflow.jobs), ['preflight', 'typecheck', 'build', 'audit-candidate', 'verify-candidate', ...platforms.map(id => `publish-${id}`), 'publish', 'github-release']);
  for (const name of ['typecheck', 'build', 'audit-candidate']) {
    const job = workflow.jobs[name];
    assert.equal(job.if, "github.event_name == 'workflow_dispatch'");
    assert.equal(job.permissions?.['id-token'], undefined);
    assert.notEqual(job.permissions?.contents, 'write');
  }
  const candidateAudit = workflow.jobs['audit-candidate'];
  assert.equal(workflow.jobs.typecheck.needs, 'preflight');
  assert.equal(candidateAudit.needs, 'build');
  assert(candidateAudit.steps.some(step => step.run?.includes('ci-release.mjs verify ')));
  const candidate = workflow.jobs['verify-candidate'];
  assert.equal(candidate.if, "github.event_name == 'push'");
  assert.equal(candidate.needs, 'preflight');
  assert.deepEqual(candidate.permissions, { contents: 'read', actions: 'read' });
  assert(candidate.steps.some(step => step.run?.includes('ci-release.mjs verify-tag-candidate')));
  const buildSteps = workflow.jobs.build.steps;
  for (const platform of platforms) {
    const build = workflow.jobs.build, publish = workflow.jobs[`publish-${platform}`];
    assert.deepEqual(build.needs, ['preflight', 'typecheck']);
    assert.equal(build.strategy['fail-fast'], true);
    assert.equal(build['runs-on'], '${{ matrix.runner }}');
    assert.equal(build['timeout-minutes'], 90);
    assert.deepEqual(build.strategy.matrix.include.find(item => item.platform === platform),
      { platform, runner: runners[platform], target: targets[platform] });
    assert.equal(build.permissions?.['id-token'], undefined);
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
  assert.equal(githubRelease.needs, 'publish');
  assert.equal(githubRelease['runs-on'], 'ubuntu-24.04');
  assert.equal(githubRelease.permissions.contents, 'write');
  assert.equal(githubRelease.permissions['id-token'], undefined);
  assert(githubRelease.steps.some(step => step.run?.includes('gh release create')));
  const sdk = buildSteps.find(step => step.with?.repository === 'AcademySoftwareFoundation/openfx');
  assert.equal(sdk.if, "matrix.platform == 'darwin-arm64'");
  assert.match(sdk.with.ref, /^[a-f0-9]{40}$/); assert.equal(sdk.with['persist-credentials'], false);
  assert.equal(sdk.with.path, '.tmp/bridge-davinci/openfx/OpenFX-1.4');
  assert.equal(publish['runs-on'], 'ubuntu-24.04'); assert.equal(publish.strategy, undefined);
  const steps = Object.values(workflow.jobs).flatMap(job => job.steps), secrets = steps.filter(step => JSON.stringify(step).includes('secrets.'));
  assert.equal(secrets.length, 0);
  assert.equal(workflow.permissions['id-token'], undefined); assert.equal(publish.permissions['id-token'], 'write');
  assert(steps.some(step => step.run?.includes('npm@' + npmVersion)));
  const browserChecks = buildSteps.filter(step => step.run?.includes('node --test'));
  assert.equal(browserChecks.length, 1);
  assert.equal(browserChecks[0].if, "matrix.platform == 'linux-arm64'");
  assert.equal(browserChecks[0].run, 'node --test products/cli/tests/native-studio-export-delivery.test.mjs');
  assert(steps.every(step => !step.run || !/pnpm check|test:run/.test(step.run)));
  assert(workflow.jobs.typecheck.steps.some(step => step.run?.includes("'@motionharness/studio#typecheck'")));
  assert(buildSteps.every(step => !step.run?.includes('#typecheck')));
  const restore = buildSteps.findIndex(step => step.id === 'media_cache'), prepare = buildSteps.findIndex(step => step.uses === './.github/actions/prepare-native-build');
  assert(restore >= 0 && restore < prepare); assert.equal(buildSteps[prepare].with['media-tools'], "${{ steps.media_cache.outputs.cache-hit != 'true' }}");
});
