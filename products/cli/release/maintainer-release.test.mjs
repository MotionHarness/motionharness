import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { zipSync, strToU8 } from 'fflate';
import { prepareRelease, repositoryFromRemote, waitRelease } from './maintainer-release.mjs';
import { command, cleanEnvironment } from './process.mjs';
import { checkVersion, packageNames } from './ci-release.mjs';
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

const tarballBytes = name => Buffer.from('release artifact: ' + name);
const metadata = (item, base = 'https://registry.npmjs.org/') => ({ name: item.name, version,
  dist: { integrity: item.integrity, tarball: base + item.name + '/-/package.tgz' } });
function publication() {
  return { tag, version, commit, passed: true, packages: packageNames.map((name, index) => ({ name, status: index ? 'published' : 'already-published', integrity: 'sha512-' + createHash('sha512').update(tarballBytes(name)).digest('base64') })) };
}
const run = (status = 'completed', conclusion = 'success') => ({ id: 42, run_attempt: 1, head_sha: commit, head_branch: tag, event: 'push', path: '.github/workflows/release.yml', status, conclusion, html_url: 'https://github.com/owner/repo/actions/runs/42' });
const githubRelease = { tag_name: tag, draft: false, prerelease: false,
  published_at: '2026-11-11T10:50:00Z', html_url: `https://github.com/owner/repo/releases/tag/${tag}` };

async function fixture(t, { statuses = ['completed'], conclusion = 'success', report = publication(), registry, tarball, release, artifact = true } = {}) {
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
    if (path.endsWith('/jobs')) return json({ jobs: ['preflight', 'build (darwin-arm64)', 'build (darwin-x64)', 'build (win32-x64)', 'build (linux-x64)', 'build (linux-arm64)', 'publish'].map(name => ({ name, status: 'completed', conclusion: name === 'publish' ? conclusion : 'success' })) });
    if (path.endsWith('/artifacts')) return json({ artifacts: artifact ? [
      // A previous attempt can have a larger artifact ID.
      { id: 124, name: 'publication-results', created_at: '2026-11-11T10:35:21Z', expired: false },
      { id: 123, name: 'publication-results', created_at: '2026-11-11T10:42:16Z', expired: false },
    ] : [] });
    if (path.endsWith('/123/zip')) return new Response(zipSync({ 'publication-report.json': strToU8(JSON.stringify(report)) }));
    if (path.endsWith(`/releases/tags/${tag}`)) return release ? release(clock) : json(githubRelease);
    throw new Error(`Unexpected request: ${path}`);
  };
  const options = { tag, commit, repo: 'owner/repo', token: 'private-read-token', output, timeoutMs: 100, intervalMs: 10,
    now: () => clock, sleep: async amount => { clock += amount; }, log: value => logs.push(value), fetcher: respond };
  return { options, report, requests, logs, get polls() { return polls; } };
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
  assert.equal(result.jobs.length, 7); assert.equal(result.packages.length, packageNames.length);
  assert(result.packages.every(item => item.registry === 'verified'));
  assert.deepEqual(result.githubRelease, { status: 'verified', tag, url: githubRelease.html_url, publishedAt: githubRelease.published_at });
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
  const output = await temporary(t), report = publication();
  let redirectedAuth;
  const external = createServer((req, res) => { redirectedAuth = req.headers.authorization; res.end(zipSync({ 'publication-report.json': strToU8(JSON.stringify(report)) })); });
  await new Promise(resolve => external.listen(0, '127.0.0.1', resolve));
  const api = createServer((req, res) => {
    if (req.url.includes('/123/zip')) { res.writeHead(302, { Location: `http://127.0.0.1:${external.address().port}/report.zip` }); res.end(); return; }
    if (req.url.startsWith('/registry/')) {
      assert.equal(req.headers.authorization, undefined);
      const path = decodeURIComponent(req.url); const item = report.packages.find(item => path.includes(item.name));
      if (path.endsWith('.tgz')) return res.end(tarballBytes(item.name));
      res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify(metadata(item, base + 'registry/')));
    }
    const value = req.url.includes('/jobs?') ? { jobs: [] }
      : req.url.includes('/artifacts?') ? { artifacts: [{ id: 123, name: 'publication-results', expired: false }] }
      : req.url.endsWith(`/releases/tags/${tag}`) ? githubRelease : run();
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value));
  });
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
  t.after(() => { api.closeAllConnections(); external.closeAllConnections(); return Promise.all([new Promise(resolve => api.close(resolve)), new Promise(resolve => external.close(resolve))]); });
  const base = `http://127.0.0.1:${api.address().port}/`;
  const result = await waitRelease({ tag, commit, repo: 'owner/repo', token: 'private-read-token', runId: 42, output, apiBase: base, registryBase: `${base}registry/`, log: () => {} });
  assert.equal(result.status, 'complete', result.error); assert.equal(redirectedAuth, undefined);
});
