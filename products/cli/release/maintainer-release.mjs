import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { unzipSync } from 'fflate';
import { checkVersion, githubReleaseAssetNames, packageNames, releaseCandidate, releaseCandidateTrailer, tagVersion, verifyRegistryTarball } from './ci-release.mjs';
import { command, cleanEnvironment } from './process.mjs';
import { workspaceRoot } from '../../../scripts/published-package-versions.mjs';

const versionFiles = ['products/sdk/package.json', 'products/cli/package.json', 'packages/bridge/davinci/package.json',
  'products/cli/Cargo.toml', 'packages/bridge/davinci/src/version.ts'];

export async function prepareRelease(version, { root = workspaceRoot, run = command, env = cleanEnvironment() } = {}) {
  const tag = `v${version}`;
  tagVersion(tag); // Reject unsupported versions before writing any file.
  const sources = await Promise.all(versionFiles.map(path => readFile(join(root, path), 'utf8')));
  const updated = sources.slice(0, 3).map((source, index) => {
    const manifest = JSON.parse(source);
    assert.equal(manifest.name, ['@motionharness/sdk', '@motionharness/cli', '@motionharness/bridge-davinci'][index]);
    assert.equal(typeof manifest.version, 'string');
    return source.replace(/("version"\s*:\s*")[^"]+("\s*[,}])/, `$1${version}$2`);
  });
  const packageSection = /^\[package\][\s\S]*?(?=^\[|$(?![\s\S]))/m.exec(sources[3])?.[0];
  assert(packageSection && /^name\s*=\s*"mh-cli"\s*$/m.test(packageSection), 'Cannot locate mh-cli package');
  assert(/^version\s*=\s*"[^"]+"/m.test(packageSection), 'Cannot locate Rust package version');
  updated.push(sources[3].replace(packageSection, packageSection.replace(/(^version\s*=\s*")[^"]+(".*$)/m, `$1${version}$2`)));
  assert(/^export const BRIDGE_VERSION = ['"][^'"]+['"];?\s*$/.test(sources[4]), 'Cannot locate bridge runtime version');
  updated.push(`export const BRIDGE_VERSION = '${version}';\n`);
  const temporary = join(root, '.tmp/mh-release/prepare');
  await mkdir(temporary, { recursive: true });
  const childEnv = {
    ...env, TEMP: temporary, TMP: temporary, TMPDIR: temporary,
    CARGO_HOME: join(temporary, 'cargo-home'), npm_config_cache: join(temporary, 'npm-cache'),
    COREPACK_HOME: join(temporary, 'corepack'), XDG_CACHE_HOME: join(temporary, 'cache'),
    npm_config_manage_package_manager_versions: 'false',
  };
  await Promise.all(versionFiles.map((path, index) => writeFile(join(root, path), updated[index])));
  const options = { cwd: root, env: childEnv, timeoutMs: 10 * 60 * 1000 };
  // Let the package managers update locks; do not rewrite lock entries by hand.
  await run('pnpm', ['install', '--lockfile-only', '--ignore-scripts', '--no-frozen-lockfile', '--store-dir', join(temporary, 'pnpm-store')], options);
  await run('cargo', ['update', '--workspace', '--manifest-path', 'products/cli/Cargo.toml'], options);
  await checkVersion(tag, root);
  await run('git', ['diff', '--check'], options);
  return { tag, version, files: [...versionFiles, 'pnpm-lock.yaml', 'products/cli/Cargo.lock'] };
}

export function repositoryFromRemote(value) {
  const match = /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/github\.com\/)([^/\s]+\/[^/\s]+?)(?:\.git)?$/.exec(value.trim());
  assert(match, 'Cannot infer GitHub repository; supply --repo owner/repo');
  return match[1];
}

export async function promoteRelease(tag, runId, { root = workspaceRoot, run = command, read } = {}) {
  const version = await checkVersion(tag, root);
  const git = async args => (await run('git', args, { cwd: root, capture: true, timeoutMs: 30000 })).stdout.trim();
  assert.equal(await git(['status', '--porcelain', '--untracked-files=all']), '', 'Commit the release source and clean up local verification files first');
  const remote = await git(['remote', 'get-url', '--push', 'origin']);
  const repo = repositoryFromRemote(remote);
  const commit = await git(['rev-parse', 'HEAD']);
  const ref = `refs/tags/${tag}`;
  assert.equal(await git(['ls-remote', '--refs', remote, ref]), '', `Remote tag ${tag} already exists. Resume its publication or use wait.`);
  const candidate = await releaseCandidate({ tag, commit, repo, runId }, read);
  const trailer = releaseCandidateTrailer(candidate);
  const local = await git(['tag', '--list', tag, '--format=%(objecttype) %(*objectname)%0a%(trailers:key=Release-Candidate,valueonly)']);
  if (local) {
    assert.equal(local, `tag ${commit}\n${trailer}`, `Local tag ${tag} already names a different release`);
  } else {
    await git(['tag', '-a', tag, '-m', `Release MotionHarness ${version}`, '-m', `Release-Candidate: ${trailer}`, commit]);
  }
  await run('git', ['push', '--no-follow-tags', 'origin', `${ref}:${ref}`], { cwd: root, timeoutMs: 60000 });
  return { tag, commit, candidate };
}

function validatePublication(report, { tag, commit }) {
  assert.equal(report.tag, tag, 'Publication tag differs');
  assert.equal(report.version, tagVersion(tag), 'Publication version differs');
  assert.equal(report.commit, commit, 'Publication commit differs');
  assert.equal(typeof report.passed, 'boolean');
  assert.deepEqual(report.packages.map(item => item.name).sort(), [...packageNames].sort(), 'Publication must contain all release packages');
  for (const item of report.packages) {
    assert(['published', 'already-published', 'failed'].includes(item.status), 'Invalid publication status');
    assert(/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(item.integrity ?? ''), `Missing CI integrity: ${item.name}`);
  }
  assert.equal(report.passed, report.packages.every(item => item.status !== 'failed'));
  return report;
}

function validateGithubReleaseAssets(manifest, { tag, commit }) {
  assert.equal(manifest.format, 'mh-github-release-assets', 'Invalid GitHub Release asset manifest format');
  assert.equal(manifest.formatVersion, 1, 'Invalid GitHub Release asset manifest version');
  assert.equal(manifest.tag, tag, 'GitHub Release asset manifest tag differs');
  assert.equal(manifest.version, tagVersion(tag), 'GitHub Release asset manifest version differs');
  assert.equal(manifest.commit, commit, 'GitHub Release asset manifest commit differs');
  assert(Array.isArray(manifest.assets), 'GitHub Release asset manifest must list assets');
  assert.deepEqual(manifest.assets.map(item => item.filename).sort(), githubReleaseAssetNames(manifest.version), 'GitHub Release asset manifest must contain all release assets');
  for (const item of manifest.assets) {
    assert(/^[a-f0-9]{64}$/.test(item.sha256 ?? ''), `Missing CI asset SHA-256: ${item.filename}`);
    assert(Number.isSafeInteger(item.bytes) && item.bytes > 0, `Invalid CI asset size: ${item.filename}`);
  }
  return manifest;
}

/** Own the complete wait, with compact progress and a single final local report. */
export async function waitRelease({ tag, commit, repo, token, runId, output,
  timeoutMs = 180 * 60 * 1000, intervalMs = 30000, now = Date.now, sleep = delay,
  fetcher = fetch, apiBase = 'https://api.github.com/', registryBase = 'https://registry.npmjs.org/', log = console.log }) {
  const version = tagVersion(tag);
  assert(/^[\da-f]{40}$/i.test(commit), 'Expected a full source commit');
  assert(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo), 'Expected owner/repo');
  assert(!runId || /^\d+$/.test(String(runId)), 'Expected numeric run ID');
  assert(token, 'GitHub authentication is required: log in with gh or set GH_TOKEN with Actions read access');
  assert(Number.isFinite(timeoutMs) && timeoutMs > 0 && intervalMs > 0, 'Invalid wait duration');
  const deadline = now() + timeoutMs;
  const report = { tag, version, commit, repo, status: 'waiting', jobs: [], packages: [] };
  const request = async (url, github = false, requestTimeoutMs = 30000, allowMissing = !github) => {
    let response;
    try {
      response = await fetcher(url, {
        headers: github ? { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10' } : { 'Cache-Control': 'no-cache' },
        signal: AbortSignal.timeout(Math.max(1, Math.min(requestTimeoutMs, deadline - now()))),
      });
    } catch { throw new Error(`${github ? 'GitHub' : 'npm registry'} request failed`); }
    if (!response.ok && !(allowMissing && response.status === 404)) throw new Error(`${github ? 'GitHub' : 'npm registry'} query failed: HTTP ${response.status}`);
    return response;
  };
  const api = async path => (await request(new URL(`repos/${repo}/${path}`, apiBase), true)).json();
  // Registry metadata can become visible before npm serves the actual tarball.
  // Read the same URL an install uses, only once after its bytes match the CI artifact.
  const verifiedTarballs = new Map();
  const tarballReady = async (item, dist) => {
    if (verifiedTarballs.has(item.name) && verifiedTarballs.get(item.name) === dist?.tarball) return true;
    if (!await verifyRegistryTarball(item, dist, url => request(url, false, 180000))) return false;
    verifiedTarballs.set(item.name, dist.tarball);
    return true;
  };
  const finish = async () => {
    await mkdir(output, { recursive: true });
    await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
    log(JSON.stringify(report, null, 2));
    return report;
  };
  let state, run, publication, githubAssets;
  const progress = value => { if (value !== state) { state = value; log(value); } };
  try {
    while (now() < deadline) {
      if (runId) run = await api(`actions/runs/${runId}`);
      else {
        const data = await api(`actions/workflows/release.yml/runs?event=push&head_sha=${commit}&per_page=100`);
        run = data.workflow_runs.filter(item => item.head_sha === commit && item.head_branch === tag && item.event === 'push').sort((a, b) => b.id - a.id)[0];
        if (run) runId = run.id;
      }
      if (run) {
        assert.equal(run.head_sha, commit, 'Actions source commit differs');
        assert.equal(run.head_branch, tag, 'Actions tag differs');
        assert.equal(run.event, 'push', 'Actions event differs');
        assert.equal(run.path?.split('@')[0], '.github/workflows/release.yml', 'Actions workflow differs');
        report.run = { id: run.id, attempt: run.run_attempt, url: run.html_url, status: run.status, conclusion: run.conclusion };
        progress(`Actions: ${run.status}${run.conclusion ? ` / ${run.conclusion}` : ''} (${run.html_url})`);
        if (run.status === 'completed') break;
      } else progress(`Waiting for release.yml: ${tag} (${commit})`);
      await sleep(Math.min(intervalMs, Math.max(0, deadline - now())));
    }
    if (run?.status !== 'completed') { report.status = 'timeout'; return await finish(); }
    const jobs = await api(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
    report.jobs = jobs.jobs.map(item => ({ name: item.name, status: item.status, conclusion: item.conclusion }));
    const artifacts = await api(`actions/runs/${run.id}/artifacts?per_page=100`);
    const latestArtifact = name => artifacts.artifacts.filter(item => item.name === name && !item.expired)
      .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''))[0];
    const readJsonArtifact = async (artifact, filename) => {
      const response = await request(new URL(`repos/${repo}/actions/artifacts/${artifact.id}/zip`, apiBase), true);
      const bytes = new Uint8Array(await response.arrayBuffer());
      assert(bytes.length <= 5 * 1024 * 1024, `Artifact ${artifact.name} is too large`);
      const contents = unzipSync(bytes, { filter: file => file.name === filename && file.originalSize <= 1024 * 1024 });
      assert(contents[filename], `Missing ${filename}`);
      return JSON.parse(new TextDecoder().decode(contents[filename]));
    };
    // Artifact IDs do not follow creation order across workflow attempts.
    const publicationArtifact = latestArtifact('publication-results');
    if (publicationArtifact) {
      publication = validatePublication(await readJsonArtifact(publicationArtifact, 'publication-report.json'), { tag, commit });
      await mkdir(output, { recursive: true });
      await writeFile(join(output, 'publication-report.json'), JSON.stringify(publication, null, 2) + '\n');
      report.packages = publication.packages.map(item => ({ ...item, registry: 'unchecked' }));
    }
    const githubAssetsArtifact = latestArtifact('github-release-assets');
    if (githubAssetsArtifact) {
      githubAssets = validateGithubReleaseAssets(await readJsonArtifact(githubAssetsArtifact, 'github-release-assets.json'), { tag, commit });
      await mkdir(output, { recursive: true });
      await writeFile(join(output, 'github-release-assets.json'), JSON.stringify(githubAssets, null, 2) + '\n');
    }
    if (run.conclusion !== 'success') { report.status = 'ci-failed'; return await finish(); }
    assert(publication?.passed, 'Successful run has no complete publication report');
    assert(githubAssets, 'Successful run has no complete GitHub Release asset manifest');
    let npmReady = false;
    const reportGithubRelease = async () => {
      const url = new URL(`repos/${repo}/releases/tags/${tag}`, apiBase);
      const response = await request(url, true, 30000, true);
      if (response.status === 404) return { status: 'awaiting-release', tag };
      const release = await response.json();
      assert.equal(release.tag_name, tag, 'GitHub Release tag differs');
      if (release.draft === true) return { status: 'awaiting-publication', tag };
      assert.equal(release.draft, false, 'Invalid GitHub Release draft status');
      assert.equal(release.prerelease, false, 'Expected a stable GitHub Release');
      assert(typeof release.published_at === 'string' && Number.isFinite(Date.parse(release.published_at)), 'GitHub Release has no publication date');
      assert(typeof release.html_url === 'string' && release.html_url.length > 0, 'GitHub Release has no URL');
      assert(Array.isArray(release.assets), 'GitHub Release response must include an assets array');
      const byName = new Map();
      for (const asset of release.assets) {
        assert(!byName.has(asset.name), `Duplicate GitHub Release asset: ${asset.name}`);
        byName.set(asset.name, asset);
      }
      const pending = [];
      for (const expected of githubAssets.assets) {
        const actual = byName.get(expected.filename);
        if (!actual || actual.state !== 'uploaded') {
          pending.push(expected.filename);
          continue;
        }
        assert.equal(actual.size, expected.bytes, `GitHub Release asset size differs: ${expected.filename}`);
        assert.equal(actual.digest, `sha256:${expected.sha256}`, `GitHub Release asset digest differs: ${expected.filename}`);
      }
      if (pending.length) {
        return { status: 'awaiting-assets', tag, url: release.html_url, publishedAt: release.published_at, pending };
      }
      return {
        status: 'verified',
        tag,
        url: release.html_url,
        publishedAt: release.published_at,
        assets: githubAssets.assets.map(item => ({ filename: item.filename, bytes: item.bytes, sha256: item.sha256 })),
      };
    };
    while (now() < deadline) {
      const states = npmReady ? report.packages : await Promise.all(publication.packages.map(async item => {
        const query = async target => {
          const url = new URL(`${encodeURIComponent(item.name)}/${target}`, registryBase);
          url.searchParams.set('mh_release_check', String(now()));
          const response = await request(url);
          if (response.status === 404) return undefined;
          const value = await response.json();
          assert.equal(value.name, item.name, 'Registry package differs');
          assert.equal(typeof value.version, 'string');
          return value;
        };
        const [published, latest] = await Promise.all([query(version), query('latest')]);
        if (published) {
          assert.equal(published.version, version, `Registry version differs: ${item.name}`);
          assert.equal(published.dist?.integrity, item.integrity, `Registry integrity conflict: ${item.name}`);
        }
        const latestMatches = latest?.version === version;
        if (latestMatches) assert.equal(latest.dist?.integrity, item.integrity, `Latest integrity conflict: ${item.name}`);
        let registry = published ? 'awaiting-latest' : 'awaiting-publication';
        if (published && latestMatches) registry = await tarballReady(item, published.dist) ? 'verified' : 'awaiting-tarball';
        return { ...item, registry, latest: latest?.version };
      }));
      report.packages = states;
      npmReady = states.every(item => item.registry === 'verified');
      if (!npmReady) {
        progress(`npm: ${states.map(item => `${item.name}=${item.registry}`).join(', ')}`);
      } else {
        report.githubRelease = await reportGithubRelease();
        progress(`npm: all ${states.length} packages verified; GitHub Release: ${report.githubRelease.status}`);
        if (report.githubRelease.status === 'verified') { report.status = 'complete'; return await finish(); }
      }
      await sleep(Math.min(intervalMs, Math.max(0, deadline - now())));
    }
    report.status = npmReady ? 'github-release-timeout' : 'registry-timeout';
  } catch (error) {
    report.status = 'error';
    report.error = error.message.replaceAll(token, '[REDACTED]');
  }
  return finish();
}

async function main([operation, input, ...args]) {
  if (operation === 'prepare' && input && !args.length) {
    console.log(JSON.stringify(await prepareRelease(input), null, 2));
    return;
  }
  if (operation === 'promote' && input && args.length === 1) {
    console.log(JSON.stringify(await promoteRelease(input, args[0]), null, 2));
    return;
  }
  if (operation === 'wait' && input) {
    tagVersion(input);
    const options = {};
    for (let index = 0; index < args.length; index += 2) {
      assert(['--run-id', '--repo', '--timeout-minutes'].includes(args[index]) && args[index + 1], 'Invalid wait option');
      assert(!(args[index] in options), 'Duplicate wait option');
      options[args[index]] = args[index + 1];
    }
    const git = async args => (await command('git', args, { cwd: workspaceRoot, capture: true })).stdout.trim();
    const commit = await git(['rev-parse', '--verify', `${input}^{commit}`]);
    let repo = options['--repo'];
    if (!repo) {
      const remotes = (await git(['remote'])).split(/\r?\n/).filter(Boolean);
      const remote = remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0] : undefined;
      assert(remote, 'Multiple remotes: supply --repo owner/repo');
      repo = repositoryFromRemote(await git(['remote', 'get-url', remote]));
    }
    let token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN;
    if (!token) {
      try { token = (await promisify(execFile)('gh', ['auth', 'token', '--hostname', 'github.com'], { windowsHide: true, timeout: 30000 })).stdout.trim(); }
      catch { throw new Error('Log in with GitHub CLI (gh auth login), or provide GH_TOKEN with Actions read access'); }
    }
    const result = await waitRelease({ tag: input, commit, repo, token, runId: options['--run-id'],
      timeoutMs: options['--timeout-minutes'] ? Number(options['--timeout-minutes']) * 60000 : undefined,
      output: join(workspaceRoot, '.tmp/mh-release', input) });
    if (result.status !== 'complete') process.exitCode = 1;
    return;
  }
  throw new Error('Usage: maintainer-release.mjs prepare <version> | promote <tag> <candidate-run-id> | wait <tag> [--run-id ID] [--repo OWNER/REPO] [--timeout-minutes N]');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
