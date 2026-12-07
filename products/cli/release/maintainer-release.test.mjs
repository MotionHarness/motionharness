import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { zipSync, strToU8 } from 'fflate';
import { prepareRelease, promoteRelease, repositoryFromRemote, waitRelease } from './maintainer-release.mjs';
import { command, cleanEnvironment } from './process.mjs';
import { checkVersion, githubReleaseAssetNames, packageNames, parseReleaseCandidateTrailer, releaseCandidate } from './ci-release.mjs';
import { releasePlatforms } from './platform.mjs';
import { workspaceRoot } from '../../../scripts/published-package-versions.mjs';

const commit = 'a'.repeat(40), tag = 'v1.2.3', version = '1.2.3';
const file = async (root, path, contents) => { await mkdir(join(root, path, '..'), { recursive: true }); await writeFile(join(root, path), contents); };
async function temporary(t) {
  const base = join(workspaceRoot, '.tmp/mh-release-tests');
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'case-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
async function sources(root) {
  await file(root, 'package.json', JSON.stringify({ private: true, packageManager: 'pnpm@10.33.0' }));
  await file(root, 'pnpm-workspace.yaml', 'packages:\n  - products/*\n');
  for (const name of ['sdk', 'cli']) await file(root, `products/${name}/package.json`, JSON.stringify({ name: `@motionharness/${name}`, version: '1.2.2', dependencies: {} }, null, 2) + '\n');
  await file(root, 'packages/bridge/davinci/package.json', JSON.stringify({ name: '@motionharness/bridge-davinci', version: '1.2.2' }, null, 2) + '\n');
  await file(root, 'packages/bridge/davinci/src/version.ts', "export const BRIDGE_VERSION = '1.2.2';\n");
  await file(root, 'products/cli/Cargo.toml', '[package]\r\nname = "mh-cli"\r\nversion = "1.2.2"\r\nedition = "2021"\r\n\r\n[dependencies]\r\nfixture-dependency = { path = "../../packages/fixture-dependency" }\r\n');
  await file(root, 'products/cli/src/lib.rs', '');
  await file(root, 'packages/fixture-dependency/Cargo.toml', '[package]\nname = "fixture-dependency"\nversion = "8.4.2"\nedition = "2021"\n');
  await file(root, 'packages/fixture-dependency/src/lib.rs', '');
  await file(root, 'products/cli/Cargo.lock', 'version = 4\n\n[[package]]\nname = "fixture-dependency"\nversion = "8.4.2"\n\n[[package]]\nname = "mh-cli"\nversion = "1.2.2"\ndependencies = [\n "fixture-dependency",\n]\n');
}

test('prepare uses real pnpm and Cargo to update locks without upgrading a path dependency', { timeout: 60000 }, async t => {
  const root = await temporary(t);
  await sources(root);
  const env = { ...cleanEnvironment(), CARGO_NET_OFFLINE: 'true', npm_config_offline: 'true' };
  const result = await prepareRelease(version, { root, env, run: (program, args, options) => command(program, args, { ...options, capture: true }) });
  assert.equal(result.tag, tag);
  await checkVersion(tag, root);
  assert.match(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8'), /products\/sdk:/);
  const lock = await readFile(join(root, 'products/cli/Cargo.lock'), 'utf8');
  assert.match(lock, /name = "fixture-dependency"\nversion = "8\.4\.2"/);
  assert.match(lock, /name = "mh-cli"\nversion = "1\.2\.3"/);
  assert.match(await readFile(join(root, 'products/cli/Cargo.toml'), 'utf8'), /version = "1\.2\.3"\r\n/);
  assert.equal(JSON.parse(await readFile(join(root, 'packages/bridge/davinci/package.json'), 'utf8')).version, version);
  assert.match(await readFile(join(root, 'packages/bridge/davinci/src/version.ts'), 'utf8'), /BRIDGE_VERSION = '1\.2\.3'/);
});

test('prepare rejects invalid versions before writing and does not invoke Git after a lock failure', async t => {
  const root = await temporary(t);
  await sources(root);
  const before = await readFile(join(root, 'products/sdk/package.json'), 'utf8');
  await assert.rejects(prepareRelease('1.2.3-beta.1', { root }), /stable/);
  assert.equal(await readFile(join(root, 'products/sdk/package.json'), 'utf8'), before);
  const programs = [];
  await assert.rejects(prepareRelease(version, { root, run: async program => { programs.push(program); if (program === 'cargo') throw new Error('lock update failed'); } }), /lock update failed/);
  assert.deepEqual(programs, ['pnpm', 'cargo']);
});

test('repository inference accepts standard GitHub remotes and rejects other hosts', () => {
  for (const value of ['git@github.com:MotionHarness/motionharness.git', 'https://github.com/MotionHarness/motionharness.git', 'ssh://git@github.com/MotionHarness/motionharness']) assert.equal(repositoryFromRemote(value), 'MotionHarness/motionharness');
  assert.throws(() => repositoryFromRemote('https://example.org/private/repo.git'), /--repo/);
});

const candidateRepo = 'MotionHarness/motionharness';
const candidatePath = `repos/${candidateRepo}/actions/runs/42`;
const candidateAudit = { name: 'audit-candidate', conclusion: 'success', started_at: '2026-11-11T10:50:00Z' };
const candidateRun = { id: 42, run_attempt: 2, path: '.github/workflows/release.yml', event: 'workflow_dispatch',
  head_repository: { full_name: candidateRepo }, head_branch: `release/${version}`, head_sha: commit, status: 'completed', conclusion: 'success' };
const candidateArtifacts = Object.keys(releasePlatforms).map((name, index) => ({ name, id: 101 + index, expired: false,
  created_at: '2026-11-11T10:45:00Z', workflow_run: { head_sha: commit } }));
const candidateInput = { tag, commit, repo: candidateRepo, runId: '42' };
const pinnedCandidate = { runId: '42', attempt: '2', artifactIds: ['101', '102', '103', '104', '105'] };

function candidateReader({ run = candidateRun, jobs = [candidateAudit], artifacts = candidateArtifacts } = {}) {
  return async path => {
    if (path === `${candidatePath}/artifacts?per_page=100`) return { artifacts };
    if (path === `${candidatePath}/attempts/2/jobs?per_page=100`) return { jobs };
    if (path === `${candidatePath}/attempts/2` || path === candidatePath) return run;
    throw new Error(`Unexpected GitHub request: ${path}`);
  };
}

test('publication follows the pinned successful attempt and exact platform artifacts', async () => {
  const later = { ...candidateArtifacts[0], id: 999, created_at: '2026-11-11T11:00:00Z' };
  const stamp = parseReleaseCandidateTrailer('42/2 101,102,103,104,105');
  assert.deepEqual(await releaseCandidate({ ...candidateInput, ...stamp }, candidateReader({ artifacts: [...candidateArtifacts, later] })), pinnedCandidate);
  await assert.rejects(releaseCandidate({ ...candidateInput, ...stamp, artifactIds: ['999', '102', '103', '104', '105'] }, candidateReader({ artifacts: [...candidateArtifacts, later] })), /Pinned candidate artifact differs/);
  await assert.rejects(releaseCandidate({ ...candidateInput, ...stamp }, candidateReader({ artifacts: candidateArtifacts.slice(1) })), /usable candidate artifact/);
  for (const invalid of ['', '42/2 101', '42/2 101,101,103,104,105', '42/2 101,102,103,104,105\n42/2 101,102,103,104,105']) {
    assert.throws(() => parseReleaseCandidateTrailer(invalid));
  }
});

test('a failed build leaves no release tag and the same version can be promoted after the fix', async t => {
  const root = await temporary(t);
  const remote = join(root, 'remote.git'), source = join(root, 'source');
  await sources(source);
  const capture = (args, cwd = source) => command('git', args, { cwd, capture: true });
  await capture(['init', '--bare', remote], root);
  await capture(['init', '-b', `release/${version}`]);
  await capture(['config', 'user.name', 'Release Test']);
  await capture(['config', 'user.email', 'test@example.com']);
  await file(source, '.gitignore', '.tmp/\n');
  await prepareRelease(version, { root: source, env: { ...cleanEnvironment(), CARGO_NET_OFFLINE: 'true', npm_config_offline: 'true' },
    run: (program, args, options) => command(program, args, { ...options, capture: true }) });
  await capture(['add', '.']);
  await capture(['commit', '-m', 'Prepare release']);
  await capture(['remote', 'add', 'origin', `https://github.com/${candidateRepo}.git`]);
  // Real Git operations remain local while promotion resolves the usual GitHub origin.
  const runGit = async (program, args, options) => {
    assert.equal(program, 'git');
    if (args[0] === 'ls-remote') args = [args[0], args[1], remote, ...args.slice(3)];
    if (args[0] === 'push') args = [args[0], args[1], remote, ...args.slice(3)];
    return command(program, args, { ...options, capture: true });
  };
  const revision = async () => (await capture(['rev-parse', 'HEAD'])).stdout.trim();
  const assertNoTag = async () => {
    assert.equal((await capture(['tag', '--list', tag])).stdout, '');
    assert.equal((await capture(['ls-remote', '--tags', remote])).stdout, '');
  };
  const previous = await revision();
  await assert.rejects(promoteRelease(tag, '42', { root: source, run: runGit,
    read: candidateReader({ run: { ...candidateRun, head_sha: previous, conclusion: 'failure' } }) }), /has not succeeded/);
  await assertNoTag();
  await capture(['commit', '--allow-empty', '-m', 'Fix failed candidate']);
  const fixed = await revision();
  const audited = { ...candidateRun, head_sha: fixed };
  const artifacts = candidateArtifacts.map(item => ({ ...item, workflow_run: { head_sha: fixed } }));
  for (const [overrides, reason] of [
    [{ run: { ...audited, head_sha: previous } }, /source commit differs/],
    [{ run: { ...audited, event: 'push' } }, /candidate run/],
    [{ run: { ...audited, head_branch: 'main' } }, /release branch differs/],
    [{ run: { ...audited, path: '.github/workflows/contributions.yml' } }, /workflow differs/],
    [{ jobs: [] }, /pass the package audit/],
    [{ artifacts: [{ ...artifacts[0], expired: true }, ...artifacts.slice(1)] }, /usable candidate artifact/],
  ]) {
    await assert.rejects(promoteRelease(tag, '42', { root: source, run: runGit,
      read: candidateReader({ run: audited, artifacts, ...overrides }) }), reason);
    await assertNoTag();
  }
  const read = candidateReader({ run: audited, artifacts });
  await assert.rejects(promoteRelease(tag, '42', { root: source, read, run: (program, args, options) => {
    if (args[0] === 'push') throw new Error('Push temporarily unavailable');
    return runGit(program, args, options);
  } }), /Push temporarily unavailable/);
  assert.equal((await capture(['ls-remote', '--tags', remote])).stdout, '');
  const result = await promoteRelease(tag, '42', { root: source, run: runGit, read });
  assert.deepEqual(result, { tag, commit: fixed, candidate: pinnedCandidate });
  const annotated = (await capture(['for-each-ref', '--format=%(trailers:key=Release-Candidate,valueonly)', `refs/tags/${tag}`])).stdout.trim();
  assert.equal(annotated, '42/2 101,102,103,104,105');
  const remoteTag = await capture(['ls-remote', '--tags', remote, `refs/tags/${tag}^{}`]);
  assert.equal(remoteTag.stdout.trim(), `${fixed}\trefs/tags/${tag}^{}`);
  await assert.rejects(promoteRelease(tag, '42', { root: source, run: runGit, read }), /Remote tag .* already exists/);
});

const tarballBytes = name => Buffer.from('release artifact: ' + name);
const metadata = (item, base = 'https://registry.npmjs.org/') => ({ name: item.name, version,
  dist: { integrity: item.integrity, tarball: base + item.name + '/-/package.tgz' } });
function publication() {
  return { tag, version, commit, passed: true, packages: packageNames.map((name, index) => ({ name, status: index ? 'published' : 'already-published', integrity: 'sha512-' + createHash('sha512').update(tarballBytes(name)).digest('base64') })) };
}
function releaseAssetsManifest() {
  return {
    format: 'mh-github-release-assets',
    formatVersion: 1,
    tag,
    version,
    commit,
    assets: githubReleaseAssetNames(version).map((filename, index) => ({
      filename,
      kind: filename === 'SHA256SUMS.txt' ? 'checksums' : filename.includes('bridge') ? 'optional-component' : 'standalone-cli',
      format: filename.endsWith('.zip') ? 'zip' : filename.endsWith('.tar.gz') ? 'tar.gz' : filename.endsWith('.tgz') ? 'tgz' : 'sha256sums',
      sha256: createHash('sha256').update(`release asset: ${filename}`).digest('hex'),
      bytes: 1000 + index,
    })),
  };
}
const run = (status = 'completed', conclusion = 'success') => ({ id: 42, run_attempt: 1, head_sha: commit, head_branch: tag, event: 'push', path: '.github/workflows/release.yml', status, conclusion, html_url: 'https://github.com/owner/repo/actions/runs/42' });
const githubReleaseAssetsPayload = (manifest = releaseAssetsManifest()) => manifest.assets.map(item => ({
  name: item.filename,
  state: 'uploaded',
  size: item.bytes,
  digest: `sha256:${item.sha256}`,
}));
const githubRelease = { tag_name: tag, draft: false, prerelease: false,
  published_at: '2026-11-11T10:50:00Z', html_url: `https://github.com/owner/repo/releases/tag/${tag}`,
  assets: githubReleaseAssetsPayload() };

async function fixture(t, { statuses = ['completed'], conclusion = 'success', report = publication(), assetsManifest = releaseAssetsManifest(), registry, tarball, release, artifact = true, assetsArtifact = true } = {}) {
  const output = await temporary(t), requests = [], logs = [];
  let clock = 0, polls = 0;
  const respond = async (url, options) => {
    const target = new URL(url);
    const path = decodeURIComponent(target.pathname);
    requests.push({ path, headers: options.headers });
    const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
    if (target.hostname === 'registry.npmjs.org') {
      assert.equal(options.headers.Authorization, undefined, 'GitHub credential leaked to npm');
      const item = report.packages.find(item => path.includes(item.name));
      if (path.endsWith('.tgz')) return tarball ? tarball(item, clock) : new Response(tarballBytes(item.name));
      if (registry) return registry(path, clock);
      return json(metadata(item));
    }
    assert.equal(options.headers.Authorization, 'Bearer private-read-token');
    if (path.endsWith('/runs')) return json({ workflow_runs: [run(statuses[Math.min(polls++, statuses.length - 1)], conclusion), { ...run(), id: 99, head_branch: 'v8.8.8' }] });
    if (path.endsWith('/runs/42')) return json(run(statuses[Math.min(polls++, statuses.length - 1)], conclusion));
    if (path.endsWith('/jobs')) return json({ jobs: ['preflight', 'build (darwin-arm64)', 'build (darwin-x64)', 'build (win32-x64)', 'build (linux-x64)', 'build (linux-arm64)', 'publish', 'github-release'].map(name => ({ name, status: 'completed', conclusion: name === 'publish' ? conclusion : 'success' })) });
    if (path.endsWith('/artifacts')) return json({ artifacts: [
      ...(artifact ? [
        // A previous attempt can have a larger artifact ID.
        { id: 124, name: 'publication-results', created_at: '2026-11-11T10:35:21Z', expired: false },
        { id: 123, name: 'publication-results', created_at: '2026-11-11T10:42:16Z', expired: false },
      ] : []),
      ...(assetsArtifact ? [
        { id: 224, name: 'github-release-assets', created_at: '2026-11-11T10:36:00Z', expired: false },
        { id: 223, name: 'github-release-assets', created_at: '2026-11-11T10:43:00Z', expired: false },
      ] : []),
    ] });
    if (path.endsWith('/123/zip')) return new Response(zipSync({ 'publication-report.json': strToU8(JSON.stringify(report)) }));
    if (path.endsWith('/223/zip')) return new Response(zipSync({ 'github-release-assets.json': strToU8(JSON.stringify(assetsManifest)) }));
    if (path.endsWith(`/releases/tags/${tag}`)) return release ? release(clock) : json(githubRelease);
    throw new Error(`Unexpected request: ${path}`);
  };
  const options = { tag, commit, repo: 'owner/repo', token: 'private-read-token', output, timeoutMs: 100, intervalMs: 10,
    now: () => clock, sleep: async amount => { clock += amount; }, log: value => logs.push(value), fetcher: respond };
  return { options, report, assetsManifest, requests, logs, get polls() { return polls; } };
}

test('one wait matches tag and commit, waits for Actions and scanning, and saves every package outcome', async t => {
  const expected = publication();
  const f = await fixture(t, { statuses: ['queued', 'in_progress', 'completed'], registry: (path, clock) => {
    const item = expected.packages.find(item => path.includes(item.name));
    if (item.name === '@motionharness/cli-darwin-x64' && clock < 30) return new Response('', { status: 404 });
    return new Response(JSON.stringify(metadata(item)));
  } });
  const result = await waitRelease(f.options);
  assert.equal(result.status, 'complete'); assert.equal(result.run.id, 42); assert.equal(f.polls, 3);
  assert.equal(result.jobs.length, 8); assert.equal(result.packages.length, packageNames.length);
  assert(result.packages.every(item => item.registry === 'verified'));
  assert.deepEqual(result.githubRelease, {
    status: 'verified',
    tag,
    url: githubRelease.html_url,
    publishedAt: githubRelease.published_at,
    assets: f.assetsManifest.assets.map(({ filename, bytes, sha256 }) => ({ filename, bytes, sha256 })),
  });
  assert.deepEqual(JSON.parse(await readFile(join(f.options.output, 'github-release-assets.json'), 'utf8')), f.assetsManifest);
  assert.deepEqual(JSON.parse(await readFile(join(f.options.output, 'result.json'), 'utf8')), result);
  assert(f.logs.some(value => value.includes('awaiting-publication')));
  assert(f.logs.every(value => !value.includes('private-read-token')));
});

test('a missing or draft GitHub Release waits without rechecking verified npm packages', async t => {
  const f = await fixture(t, { release: clock => {
    if (clock < 10) return new Response(null, { status: 404 });
    if (clock < 20) return Response.json({ ...githubRelease, draft: true, published_at: null });
    return Response.json(githubRelease);
  } });
  const result = await waitRelease(f.options);
  assert.equal(result.status, 'complete');
  assert.equal(result.githubRelease.url, githubRelease.html_url);
  assert.equal(f.requests.filter(item => item.path.endsWith(`/releases/tags/${tag}`)).length, 3);
  assert.equal(f.requests.filter(item => item.path.startsWith('/@motionharness/')).length, 3 * packageNames.length);
  assert(f.logs.some(value => value.includes('awaiting-release')));
  assert(f.logs.some(value => value.includes('awaiting-publication')));
});

test('a missing GitHub Release has its own timeout after npm verification', async t => {
  const f = await fixture(t, { release: () => new Response(null, { status: 404 }) });
  const result = await waitRelease(f.options);
  assert.equal(result.status, 'github-release-timeout');
  assert.deepEqual(result.githubRelease, { status: 'awaiting-release', tag });
  assert(result.packages.every(item => item.registry === 'verified'));
});

test('a wrong tag or a prerelease cannot complete a stable release', async t => {
  for (const changes of [{ tag_name: 'v8.8.8' }, { prerelease: true }]) {
    const f = await fixture(t, { release: () => Response.json({ ...githubRelease, ...changes }) });
    const result = await waitRelease(f.options);
    assert.equal(result.status, 'error');
    assert.match(result.error, /GitHub Release tag differs|Expected a stable GitHub Release/);
  }
});

test('missing or still-uploading GitHub Release assets wait without rechecking verified npm packages', async t => {
  const f = await fixture(t, { release: clock => {
    if (clock < 10) return Response.json({ ...githubRelease, assets: [] });
    if (clock < 20) return Response.json({ ...githubRelease, assets: githubRelease.assets.map((asset, index) => index === 0 ? { ...asset, state: 'starter' } : asset) });
    return Response.json(githubRelease);
  } });
  const result = await waitRelease(f.options);
  assert.equal(result.status, 'complete');
  assert.equal(result.githubRelease.assets.length, githubReleaseAssetNames(version).length);
  assert.equal(f.requests.filter(item => item.path.endsWith(`/releases/tags/${tag}`)).length, 3);
  assert.equal(f.requests.filter(item => item.path.startsWith('/@motionharness/')).length, 3 * packageNames.length);
  assert(f.logs.some(value => value.includes('awaiting-assets')));
});

test('missing GitHub Release assets time out as github-release-timeout', async t => {
  const f = await fixture(t, { release: () => Response.json({ ...githubRelease, assets: [] }) });
  const result = await waitRelease(f.options);
  assert.equal(result.status, 'github-release-timeout');
  assert.equal(result.githubRelease.status, 'awaiting-assets');
  assert.deepEqual(result.githubRelease.pending, githubReleaseAssetNames(version));
});

test('conflicting GitHub Release asset size or digest fails immediately', async t => {
  const cases = [
    githubRelease.assets.map((asset, index) => index === 0 ? { ...asset, size: asset.size + 1 } : asset),
    githubRelease.assets.map((asset, index) => index === 0 ? { ...asset, digest: `sha256:${'0'.repeat(64)}` } : asset),
    githubRelease.assets.map((asset, index) => index === 0 ? { ...asset, digest: null } : asset),
  ];
  for (const assets of cases) {
    const f = await fixture(t, { release: () => Response.json({ ...githubRelease, assets }) });
    const result = await waitRelease(f.options);
    assert.equal(result.status, 'error');
    assert.match(result.error, /GitHub Release asset (?:size|digest) differs/);
  }
});

test('a successful run without a complete GitHub Release asset manifest fails before npm polling', async t => {
  const missing = await fixture(t, { assetsArtifact: false });
  assert.equal((await waitRelease(missing.options)).status, 'error');
  assert(!missing.requests.some(item => item.path.startsWith('/@motionharness/')));
  const incompleteManifest = releaseAssetsManifest();
  incompleteManifest.assets.pop();
  const incomplete = await fixture(t, { assetsManifest: incompleteManifest });
  assert.equal((await waitRelease(incomplete.options)).status, 'error');
  assert(!incomplete.requests.some(item => item.path.startsWith('/@motionharness/')));
});

test('failed CI retains every publication outcome and performs no npm polling', async t => {
  const report = publication(); report.passed = false; report.packages[2].status = 'failed';
  const f = await fixture(t, { conclusion: 'failure', report });
  const result = await waitRelease({ ...f.options, runId: 42 });
  assert.equal(result.status, 'ci-failed'); assert.equal(result.packages.filter(item => item.status === 'published').length, packageNames.length - 2);
  assert.equal(result.packages[2].status, 'failed');
  assert(!f.requests.some(item => item.path.startsWith('/@motionharness/')));
  assert(!f.requests.some(item => item.path.includes('/releases/tags/')));
});

test('build failure without a publication artifact is reported as CI failure', async t => {
  const f = await fixture(t, { conclusion: 'failure', artifact: false });
  assert.equal((await waitRelease(f.options)).status, 'ci-failed');
});

test('a selected run from another source, tag or workflow is rejected before reading artifacts', async t => {
  for (const changes of [{ head_sha: 'b'.repeat(40) }, { head_branch: 'v8.8.8' }, { path: '.github/workflows/other.yml' }]) {
    const f = await fixture(t);
    const fetcher = (url, options) => new URL(url).pathname.endsWith('/runs/42') ? new Response(JSON.stringify({ ...run(), ...changes })) : f.options.fetcher(url, options);
    assert.equal((await waitRelease({ ...f.options, runId: 42, fetcher })).status, 'error');
    assert(!f.requests.some(item => item.path.endsWith('/artifacts')));
  }
});

test('a published version with a delayed latest tag remains pending until both agree', async t => {
  const expected = publication();
  const f = await fixture(t, { registry: (path, clock) => {
    const item = expected.packages.find(item => path.includes(item.name));
    return Response.json({ ...metadata(item), version: path.endsWith('/latest') && !clock ? '1.2.2' : version });
  } });
  assert.equal((await waitRelease(f.options)).status, 'complete');
  assert(f.logs.some(value => value.includes('awaiting-latest')));
});

test('a listed package remains pending until its install URL serves the matching bytes', async t => {
  const delayed = '@motionharness/cli';
  const f = await fixture(t, { tarball: (item, clock) => item.name === delayed && clock < 20
    ? new Response(null, { status: 404 }) : new Response(tarballBytes(item.name)) });
  const result = await waitRelease(f.options);
  assert.equal(result.status, 'complete');
  assert(f.logs.some(log => log.includes(delayed + '=awaiting-tarball')));
  for (const name of packageNames) assert.equal(f.requests.filter(r => r.path === '/' + name + '/-/package.tgz').length, name === delayed ? 3 : 1);
});

test('matching registry metadata cannot hide corrupted tarball bytes', async t => {
  const f = await fixture(t, { tarball: () => new Response('corrupted') });
  const result = await waitRelease(f.options);
  assert.equal(result.status, 'error'); assert.match(result.error, /Downloaded tarball integrity conflict/);
});

for (const stage of ['ci', 'registry', 'tarball']) test(`a ${stage} timeout preserves pending state without repeatedly printing unchanged progress`, async t => {
  const f = await fixture(t, stage === 'ci' ? { statuses: ['in_progress'] } : { [stage]: () => new Response(null, { status: 404 }) });
  const result = await waitRelease(f.options);
  assert.equal(result.status, stage === 'ci' ? 'timeout' : 'registry-timeout');
  assert(f.logs.length <= 3);
  if (stage !== 'ci') assert(result.packages.every(item => item.registry === (stage === 'registry' ? 'awaiting-publication' : 'awaiting-tarball')));
});

test('registry integrity conflicts and non-404 query errors stop the wait', async t => {
  for (const response of [() => new Response('', { status: 503 }), path => new Response(JSON.stringify({ name: packageNames.find(name => path.includes(name)), version, dist: { integrity: 'sha512-wrong' } }))]) {
    const f = await fixture(t, { registry: response });
    const result = await waitRelease(f.options);
    assert.equal(result.status, 'error'); assert.match(result.error, /HTTP 503|integrity conflict/);
  }
});

test('a different commit or incomplete publication report cannot be accepted as success', async t => {
  for (const change of [report => { report.commit = 'b'.repeat(40); }, report => { report.packages.pop(); }, report => { delete report.packages[0].integrity; }]) {
    const report = publication(); change(report);
    const f = await fixture(t, { report });
    assert.equal((await waitRelease(f.options)).status, 'error');
    assert(!f.requests.some(item => item.path.startsWith('/@motionharness/')));
  }
});

test('HTTP artifact download strips the GitHub credential on an external redirect', async t => {
  const output = await temporary(t), report = publication(), assetsManifest = releaseAssetsManifest();
  let redirectedAuth;
  const external = createServer((req, res) => {
    redirectedAuth = req.headers.authorization;
    if (req.url.includes('assets.zip')) return res.end(zipSync({ 'github-release-assets.json': strToU8(JSON.stringify(assetsManifest)) }));
    res.end(zipSync({ 'publication-report.json': strToU8(JSON.stringify(report)) }));
  });
  await new Promise(resolve => external.listen(0, '127.0.0.1', resolve));
  const api = createServer((req, res) => {
    if (req.url.includes('/123/zip')) { res.writeHead(302, { Location: `http://127.0.0.1:${external.address().port}/report.zip` }); res.end(); return; }
    if (req.url.includes('/223/zip')) { res.writeHead(302, { Location: `http://127.0.0.1:${external.address().port}/assets.zip` }); res.end(); return; }
    if (req.url.startsWith('/registry/')) {
      assert.equal(req.headers.authorization, undefined);
      const path = decodeURIComponent(req.url); const item = report.packages.find(item => path.includes(item.name));
      if (path.endsWith('.tgz')) return res.end(tarballBytes(item.name));
      res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(metadata(item, base + 'registry/')));
    }
    const value = req.url.includes('/jobs?') ? { jobs: [] }
      : req.url.includes('/artifacts?') ? { artifacts: [
        { id: 123, name: 'publication-results', expired: false },
        { id: 223, name: 'github-release-assets', expired: false },
      ] }
      : req.url.endsWith(`/releases/tags/${tag}`) ? githubRelease : run();
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value));
  });
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
  t.after(() => { api.closeAllConnections(); external.closeAllConnections(); return Promise.all([new Promise(resolve => api.close(resolve)), new Promise(resolve => external.close(resolve))]); });
  const base = `http://127.0.0.1:${api.address().port}/`;
  const result = await waitRelease({ tag, commit, repo: 'owner/repo', token: 'private-read-token', runId: 42, output, apiBase: base, registryBase: `${base}registry/`, log: () => {} });
  assert.equal(result.status, 'complete', result.error); assert.equal(redirectedAuth, undefined);
});
