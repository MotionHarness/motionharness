import { repository } from '../../../scripts/repository.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { compatible, coUpdateBridge, restoreBridge } from './software-update.mjs';
import { PROGRESS_COPY, PROGRESS_PHASE_STEP, PROGRESS_STEPS, browserPortAllowed, compareVersions, isEligibleUpdate, normalizeChannel, progressPage, replaceInstallation, studioPreferences, studioTheme, treeHash } from './software-update.mjs';

const workspace = fileURLToPath(new URL('../../../', import.meta.url));
const workerSource = fileURLToPath(new URL('./software-update.mjs', import.meta.url));
const entryName = '@motionharness/cli', platformId = `${process.platform}-${process.arch}`, platformName = `@motionharness/cli-${platformId}`;
const supported = { skip: !['darwin-arm64', 'darwin-x64', 'linux-x64'].includes(platformId), timeout: 90000 };
const json = async path => JSON.parse(await readFile(path, 'utf8'));
function execute(program, args, env, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] }); let stdout = '', stderr = '';
    child.stdout.on('data', bytes => stdout += bytes); child.stderr.on('data', bytes => stderr += bytes);
    child.once('error', reject); child.once('close', code => code === 0 ? resolve(stdout.trim()) : reject(new Error(`Subprocess failed (${code}): ${stderr}`)));
  });
}
async function waitFor(read, predicate, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const value = await read().catch(() => undefined); if (value && predicate(value)) return value; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error('Timed out waiting for update state');
}
async function fixture(t) {
  const base = join(workspace, '.tmp/software-update-tests'); await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, 'npm-'));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const prefix = join(directory, 'prefix with spaces'), updates = join(directory, 'updates');
  await mkdir(updates); await writeFile(join(directory, 'npmrc'), '');
  const packages = new Map(), requests = [];
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); requests.push(path);
    for (const [name, versions] of packages) {
      for (const item of versions) if (path === '/' + item.filename) { res.end(item.bytes); return; }
      if (path === '/' + name) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ name, 'dist-tags': { latest: versions.at(-1).manifest.version }, versions: Object.fromEntries(versions.map(item => [item.manifest.version, { ...item.manifest,
          dist: { tarball: `http://127.0.0.1:${server.address().port}/${item.filename}`, integrity: item.integrity } }])) })); return;
      }
    }
    res.writeHead(404).end('{}');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const env = { ...process.env, CI: 'true', npm_config_prefix: prefix, npm_config_cache: join(directory, 'cache'),
    npm_config_registry: `http://127.0.0.1:${server.address().port}/`, npm_config_userconfig: join(directory, 'npmrc'), npm_config_globalconfig: join(directory, 'global-npmrc'),
    MH_TELEMETRY_ENDPOINT: '', TMPDIR: directory };
  for (const name of Object.keys(env)) if (/^NPM_CONFIG_/i.test(name) && name !== name.toLowerCase()) delete env[name];
  const run = (program, args, cwd = directory) => execute(program, args, env, cwd);
  for (const version of ['1.0.0', '1.1.0']) for (const name of [entryName, platformName]) {
    const folder = join(directory, name.replaceAll('/', '-') + version); await mkdir(join(folder, 'bin'), { recursive: true });
    const manifest = { name, version, type: 'module', ...(name === entryName ? { engines: { node: '>=22.15.0' }, bin: { mh: 'bin/mh' }, optionalDependencies: { [platformName]: version } } : { os: [process.platform], cpu: [process.arch] }) };
    await writeFile(join(folder, 'package.json'), JSON.stringify(manifest));
    if (name === entryName) {
      for (const [source, target] of [['npm-entry.mjs', 'mh'], ['npm-launcher.mjs', 'npm-resolve.mjs'], ['windows-update.mjs', 'windows-update.mjs']]) await cp(new URL(source, import.meta.url), join(folder, 'bin', target));
    } else {
      await writeFile(join(folder, 'bin/MotionHarness'), `#!/usr/bin/env node
const version=${JSON.stringify(version)};
const args=process.argv.slice(2);
if(args[0]==='--version')console.log('mh '+version);
else if(args[0]==='--internal-bridge-compatibility')console.log(JSON.stringify({format:'mh-bridge-compatibility-v1',host:{cliVersion:version,protocol:1,componentPackage:'@motionharness/bridge-davinci'},component:{installed:process.env.MH_UPDATE_TEST_BRIDGE==='1',installationPending:false,available:version==='1.0.0'||process.env.MH_UPDATE_TEST_INCOMPATIBLE!=='1',manifestSha256:'same-component'}}));
else if(args[0]==='--internal-software-update-guard'){console.log('ready');process.stdin.resume();process.stdin.on('end',()=>process.exit(0));}
else if(args[0]==='--internal-software-update-health'){if(process.env.MH_UPDATE_TEST_HEALTH_FAIL==='1'&&version==='1.1.0')process.exitCode=1;else console.log(JSON.stringify({ok:true,version}));}
else if(args[0]==='open'&&version!=='1.0.0'){
  if(args[1]==='--help')console.log('Usage: mh open [directory] [--local-only]');
  else if(process.env.MH_NO_BROWSER!=='1')process.exit(3);
  else if(args.includes('--local-only'))console.log(JSON.stringify({urls:[process.env.MH_UPDATE_TEST_REOPEN_URL],api:'/api'}));
  else process.exit(2);
}
else if(args[0]==='open'&&args[1]!=='--help'&&process.env.MH_NO_BROWSER!=='1')process.exit(3);
else if(args[0]==='open')console.log(JSON.stringify({url:process.env.MH_UPDATE_TEST_REOPEN_URL,api:'/api'}));
else process.exitCode=1;
`, { mode: 0o755 });
    }
    await chmod(join(folder, name === entryName ? 'bin/mh' : 'bin/MotionHarness'), 0o755);
    const [packed] = JSON.parse(await run('npm', ['pack', '--json', '--ignore-scripts', folder, '--pack-destination', directory]));
    const bytes = await readFile(join(directory, packed.filename));
    const item = { manifest, filename: packed.filename, bytes, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') };
    packages.set(name, [...packages.get(name) ?? [], item]);
  }
  await run('npm', ['install', '--global', `${entryName}@1.0.0`, '--ignore-scripts', '--include=optional', '--no-audit', '--no-fund']);
  const entry = join(prefix, 'lib/node_modules', entryName), packageJson = join(entry, 'package.json');
  const worker = join(directory, 'standalone-worker.mjs');
  await writeFile(worker, (await readFile(workerSource, 'utf8')).replace("'__MH_RELEASE_REPOSITORY__'", JSON.stringify(repository)));
  const request = { directory: updates, packageJson, currentVersion: '1.0.0', download: true };
  const prepare = async (extra = {}) => {
    const path = join(directory, 'prepare.json'); await writeFile(path, JSON.stringify({ ...request, ...extra }));
    return JSON.parse(await run(process.execPath, [worker, 'prepare', path]));
  };
  return { directory, prefix, updates, entry, packageJson, packages, requests, env, run, request, prepare, worker };
}

test('version ordering rejects malformed releases and never mistakes build metadata for an upgrade', () => {
  assert.equal(compareVersions('1.0.0+build2', '1.0.0+build1'), 0);
  assert.equal(compareVersions('1.0.0', '1.0.0-beta.9'), 1);
  assert.equal(compareVersions('1.0.0-beta.10', '1.0.0-beta.9'), 1);
  assert.equal(compareVersions('999999999999999999999.0.0', '2.0.0'), 1);
  for (const value of ['01.0.0', '1.0', '1.0.0-01', '1.0.0-a..b', '1.0.0;echo']) assert.throws(() => compareVersions(value, '1.0.0'));
});

test('progress servers avoid Chromium-blocked ports', () => {
  for (const port of [80, 443, 1023, 4045, 6000, 6667, 10080]) assert.equal(browserPortAllowed(port), false);
  for (const port of [1024, 3000, 8000, 49152, 65535]) assert.equal(browserPortAllowed(port), true);
});

// Runs the page's inline script against a minimal DOM and a scripted status feed.
async function renderProgress(statuses, { brokenTitle = false, locale = null, navigator } = {}) {
  const token = 'a'.repeat(64), html = progressPage(token, 'tab-"a', 'dark', locale);
  const element = () => ({ dataset: {}, attributes: {}, textContent: '', hidden: false, setAttribute(name, value) { this.attributes[name] = value; } });
  const nodes = Object.fromEntries(['title', 'version', 'rail', 'alert', 'detail', 'message', 'foot', 'retry'].map(id => [id, element()]));
  const steps = PROGRESS_STEPS.map(element), segments = PROGRESS_STEPS.map(element), main = element(), requests = [], timers = [];
  nodes.retry.hidden = true; nodes.rail.querySelectorAll = () => segments;
  if (brokenTitle) Object.defineProperty(nodes.title, 'textContent', { set() { throw new Error('drawing failed'); }, get() { return ''; } });
  const context = {
    document: { getElementById: id => nodes[id], querySelector: () => main, querySelectorAll: () => steps },
    location: { replace(url) { context.redirected = url; }, reload() {} },
    setTimeout: callback => timers.push(callback), encodeURIComponent, ...(navigator ? { navigator } : {}),
    fetch: async url => { requests.push(url); const next = statuses.shift(); if (!next) throw new Error('gone'); return { json: async () => next }; },
  };
  runInNewContext(/<script>([\s\S]*)<\/script>/.exec(html)[1], context);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const snapshots = [];
  for (;;) {
    await settle();
    snapshots.push({ phase: main.dataset.phase, title: nodes.title.textContent, version: nodes.version.textContent, message: nodes.message.textContent,
      steps: steps.map(step => step.dataset.state), rail: segments.map(segment => segment.dataset.state), valuetext: nodes.rail.attributes['aria-valuetext'],
      failed: nodes.rail.attributes['aria-hidden'] === 'true', retry: !nodes.retry.hidden });
    const next = timers.shift(); if (!next) break; next();
  }
  return { html, token, requests, snapshots, redirected: context.redirected, nodes, timers, statuses, settle };
}

test('the update progress page is self-contained and maps each update phase to its step', async () => {
  const { html, token, requests, snapshots, redirected } = await renderProgress([
    { phase: 'waiting', message: '正在保存并接续所有工程…', attemptedVersion: '0.8.4', fromVersion: '0.8.3' },
    { phase: 'installing', message: '工程已保存，正在安装更新…', attemptedVersion: '0.8.4', fromVersion: '0.8.3' },
    { phase: 'reopening', message: '正在启动新版并重新打开工程…', attemptedVersion: '0.8.4', fromVersion: '0.8.3' },
    { phase: 'complete', message: '已更新到 0.8.4，正在返回工程。', attemptedVersion: '0.8.4', installedVersion: '0.8.4', fromVersion: '0.8.3', redirect: 'http://127.0.0.1:4000/#mh-resume=x' },
  ]);
  assert.match(html, /^<!doctype html><html lang="zh-CN" data-theme="dark">/);
  assert.doesNotMatch(html, /\b(?:src|href|action|srcset)=|url\(|@import|https?:\/\//i, 'no external resources');
  assert.match(html, /role="status"/); assert.match(html, /role="progressbar"/);
  assert(requests.every(url => url === `/${token}/status?client=${encodeURIComponent('tab-"a')}`));
  assert.deepEqual(PROGRESS_PHASE_STEP, { waiting: 0, installing: 1, reopening: 2, complete: 3 });
  assert.deepEqual(snapshots.map(state => state.steps), [
    ['current', 'pending', 'pending'], ['done', 'current', 'pending'], ['done', 'done', 'current'], ['done', 'done', 'done'],
  ]);
  assert.deepEqual(snapshots.map(state => state.rail), [
    ['current', 'pending', 'pending'], ['done', 'current', 'pending'], ['done', 'done', 'current'], ['done', 'done', 'done'],
  ]);
  assert.equal(snapshots[1].valuetext, '第 2 步，共 3 步：安装更新');
  assert.equal(snapshots[0].version, '0.8.3 → 0.8.4');
  assert.equal(snapshots[3].title, '更新完成'); assert.equal(snapshots[3].message, '已更新到 0.8.4，正在返回工程。');
  assert.equal(redirected, 'http://127.0.0.1:4000/#mh-resume=x');
});

test('the update progress page carries the shared loading ball unchanged and frames it in the neutral corners', async () => {
  const { createNetworkBall } = await import('../../../packages/ui/src/lib/network-ball.js');
  const html = progressPage('a'.repeat(64), 'tab');
  assert(html.includes(createNetworkBall.toString()), 'the inline ball is byte-identical to @motionharness/ui/network-ball');
  assert.match(html, /<canvas id="ball"/); assert.match(html, /main::after\{[^}]*mask:/);
  assert.doesNotMatch(html, /@keyframes sweep/, 'only the ball moves');
});

test('the update progress page follows the user-level Studio theme, dark unless set to light', async () => {
  const settings = await mkdtemp(join(tmpdir(), 'mh-theme-'));
  try {
    assert.equal(await studioTheme({ MH_SETTINGS_DIR: settings }), 'dark', 'no setting yet');
    await writeFile(join(settings, 'studio-preferences.json'), JSON.stringify({ version: 1, theme: 'light' }));
    assert.equal(await studioTheme({ MH_SETTINGS_DIR: settings }), 'light');
    await writeFile(join(settings, 'studio-preferences.json'), '{broken');
    assert.equal(await studioTheme({ MH_SETTINGS_DIR: settings }), 'dark');
  } finally { await rm(settings, { recursive: true, force: true }); }
  const dark = progressPage('a'.repeat(64), 'tab'), light = progressPage('a'.repeat(64), 'tab', 'light');
  assert.match(dark, /<html lang="zh-CN" data-theme="dark">/); assert.match(light, /<html lang="zh-CN" data-theme="light">/);
  assert.match(light, /html\[data-theme=light\]\{color-scheme:light;/);
  assert.doesNotMatch(dark, /prefers-color-scheme/, 'the system appearance no longer decides');
  assert.match(progressPage('a'.repeat(64), 'tab', '"><script>'), /data-theme="dark"/);
});

test('the update progress page speaks the saved language, then the browser language', async () => {
  const settings = await mkdtemp(join(tmpdir(), 'mh-locale-'));
  try {
    assert.deepEqual(await studioPreferences({ MH_SETTINGS_DIR: settings }), { theme: 'dark', locale: null });
    await writeFile(join(settings, 'studio-preferences.json'), JSON.stringify({ version: 1, theme: 'light', locale: 'en' }));
    assert.deepEqual(await studioPreferences({ MH_SETTINGS_DIR: settings }), { theme: 'light', locale: 'en' });
    await writeFile(join(settings, 'studio-preferences.json'), JSON.stringify({ version: 1, locale: 'fr' }));
    assert.equal((await studioPreferences({ MH_SETTINGS_DIR: settings })).locale, null);
  } finally { await rm(settings, { recursive: true, force: true }); }
  for (const language of ['zh-CN', 'en']) {
    const copy = PROGRESS_COPY[language];
    assert.deepEqual(Object.keys(copy), Object.keys(PROGRESS_COPY['zh-CN']), 'both languages carry every string');
    const html = progressPage('a'.repeat(64), 'tab', 'dark', language);
    for (const text of [copy.page, copy.updating, copy.retry, copy.connecting, copy.footSaving, ...copy.steps]) assert.ok(html.includes(text), `${language}: ${text}`);
    assert.match(html, new RegExp(`<html lang="${language}"`));
  }
  const status = { phase: 'installing', message: 'Projects saved. Installing the update…', messageZh: '工程已保存，正在安装更新…', attemptedVersion: '0.8.4' };
  const english = await renderProgress([{ ...status }], { navigator: { languages: ['en-US', 'zh-CN'] } });
  assert.equal(english.snapshots[0].title, 'Updating');
  assert.equal(english.snapshots[0].message, 'Projects saved. Installing the update…');
  assert.equal(english.snapshots[0].valuetext, 'Step 2 of 3: Install update');
  const saved = await renderProgress([{ ...status }], { locale: 'zh-CN', navigator: { languages: ['en-US'] } });
  assert.equal(saved.snapshots[0].title, '正在更新', 'the saved language wins over the browser');
  assert.equal(saved.snapshots[0].message, '工程已保存，正在安装更新…');
  assert.equal(saved.snapshots[0].valuetext, '第 2 步，共 3 步：安装更新');
});

test('the update progress page stops on failures, retries dropped requests and lets the user reconnect', async () => {
  const rolledBack = await renderProgress([{ phase: 'rolled-back', message: '更新未完成，已恢复原版本。Startup failed', attemptedVersion: '0.8.4' }]);
  assert.equal(rolledBack.snapshots.length, 1, 'polling stops');
  assert.deepEqual(rolledBack.snapshots[0], { phase: 'rolled-back', title: '更新未完成', version: '→ 0.8.4', message: '更新未完成，已恢复原版本。Startup failed',
    steps: ['done', 'failed', 'pending'], rail: ['done', 'pending', 'pending'], valuetext: '第 2 步，共 3 步：安装更新', failed: true, retry: true });
  // A dropped request is retried; only five in a row call the connection lost, and then the user can reconnect.
  const lost = await renderProgress([{ phase: 'installing', message: '工程已保存，正在安装更新…' }]);
  assert.equal(lost.snapshots.length, 6);
  assert.equal(lost.requests.length, 6);
  assert.deepEqual(lost.snapshots.slice(1, 5).map(state => state.phase), ['installing', 'installing', 'installing', 'installing']);
  assert.deepEqual({ ...lost.snapshots[5], valuetext: undefined }, { phase: 'disconnected', title: '连接已断开', version: '', message: '更新进程已断开。请重新运行 mh open 打开工程。',
    steps: ['done', 'failed', 'pending'], rail: ['done', 'pending', 'pending'], valuetext: undefined, failed: true, retry: true });
  lost.statuses.push({ phase: 'reopening', message: '正在启动新版并重新打开工程…' });
  lost.nodes.retry.onclick(); await lost.settle();
  assert.equal(lost.nodes.retry.hidden, true, 'reconnecting resumes polling instead of reloading');
  assert.equal(lost.requests.length, 7);
});

test('the update progress page follows a redirect even when drawing the status fails', async () => {
  const { redirected } = await renderProgress([{ phase: 'complete', message: '已更新', redirect: 'http://127.0.0.1:4000/#back' }], { brokenTitle: true });
  assert.equal(redirected, 'http://127.0.0.1:4000/#back');
});

test('real npm prepares and verifies a complete release without replacing the working installation', supported, async t => {
  const f = await fixture(t), before = await treeHash(f.entry);
  await writeFile(join(f.updates, '.npmrc'), 'registry=http://127.0.0.1:1/\n');
  const result = await f.prepare();
  assert.equal(result.latestVersion, '1.1.0'); assert(result.prepared); assert(result.installSupported);
  assert.equal(result.releaseNotesUrl, `https://github.com/${repository}/compare/v1.0.0...v1.1.0`);
  assert.equal(await treeHash(f.entry), before);
  const prepared = await json(join(f.updates, 'prepared.json'));
  assert.equal(prepared.sha256, await treeHash(prepared.entry));
  const downloads = f.requests.filter(path => path.endsWith('.tgz')).length;
  assert((await f.prepare()).prepared); assert.equal(f.requests.filter(path => path.endsWith('.tgz')).length, downloads);
  assert.equal(await f.run(join(f.prefix, 'bin/mh'), ['--version']), 'mh 1.0.0');
});

test('missing platform packages and incompatible installed components preserve the complete old installation', supported, async t => {
  const f = await fixture(t), before = await treeHash(f.entry);
  f.env.MH_UPDATE_TEST_BRIDGE = '1'; f.env.MH_UPDATE_TEST_INCOMPATIBLE = '1';
  await assert.rejects(f.prepare(), /incompatible/);
  assert.equal(await treeHash(f.entry), before);
  delete f.env.MH_UPDATE_TEST_BRIDGE; delete f.env.MH_UPDATE_TEST_INCOMPATIBLE;
  f.packages.set(platformName, f.packages.get(platformName).slice(0, 1));
  await rm(join(f.updates, 'npm-cache'), { recursive: true, force: true });
  await assert.rejects(f.prepare()); assert.equal(await treeHash(f.entry), before);
});

test('startup verification failure restores the exact previous directory and the npm launcher', supported, async t => {
  const f = await fixture(t), before = await treeHash(f.entry); await f.prepare();
  const prepared = await json(join(f.updates, 'prepared.json'));
  await assert.rejects(replaceInstallation({ entry: f.entry }, prepared, f.updates, async () => { throw new Error('Startup failed'); }), /Startup failed/);
  assert.equal(await treeHash(f.entry), before);
  assert.equal((await json(join(f.updates, 'transaction.json'))).phase, 'rolled-back');
  assert.equal(await f.run(join(f.prefix, 'bin/mh'), ['--version']), 'mh 1.0.0');
  assert(!(await readdir(dirname(f.entry))).some(name => name.startsWith('.cli-incoming-')));
});

test('changed downloaded bytes are rejected before the current installation is moved', supported, async t => {
  const f = await fixture(t), before = await treeHash(f.entry); await f.prepare();
  const prepared = await json(join(f.updates, 'prepared.json'));
  await writeFile(join(prepared.entry, 'unexpected'), 'changed');
  await assert.rejects(replaceInstallation({ entry: f.entry }, prepared, f.updates, async () => {}), /changed/);
  assert.equal(await treeHash(f.entry), before);
});

async function runHandoff(t, { failHealth = false, automatic = false } = {}) {
  const f = await fixture(t); await f.prepare();
  const daemonDirectory = join(f.directory, 'daemon'); await mkdir(daemonDirectory);
  const daemonSource = join(f.directory, 'daemon.mjs');
  await writeFile(daemonSource, `import{createServer}from'node:http';import{writeFile}from'node:fs/promises';let commits=0;const server=createServer((req,res)=>{res.setHeader('Content-Type','application/json');if(req.url.endsWith('/commit')&&++commits===1){res.writeHead(409).end(JSON.stringify({error:'Project is active; retry after the current operation finishes'}));return;}res.end('{}');if(req.url.endsWith('/commit'))setTimeout(()=>process.exit(0),50);});server.listen(0,'127.0.0.1',async()=>{await writeFile(process.argv[2],JSON.stringify({pid:process.pid,url:'http://127.0.0.1:'+server.address().port,token:'fixture'}));});`);
  const daemon = spawn(process.execPath, [daemonSource, join(daemonDirectory, 'daemon.json')], { stdio: 'ignore' });
  t.after(() => daemon.kill());
  const descriptor = await waitFor(() => json(join(daemonDirectory, 'daemon.json')), value => Boolean(value.url));
  const reopened = createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ document: { title: 'Preserved project' } })); });
  reopened.listen(0, '127.0.0.1'); await once(reopened, 'listening');
  t.after(() => new Promise(resolve => { reopened.closeAllConnections(); reopened.close(resolve); }));
  const runDirectory = join(f.updates, 'run'); await mkdir(runDirectory);
  const views = [{ id: 'tab-a', state: { playback: { time: 1.25 }, selection: { instances: ['root'] } } }, { id: 'tab-b', state: { playback: { time: 2 } } }];
  const projects = automatic ? [] : [{ directory: f.directory, url: descriptor.url + '/old-project', views }];
  const request = join(runDirectory, 'request.json');
  await writeFile(request, JSON.stringify({ ...f.request, runDirectory, projects, daemon: descriptor, daemonDirectory }));
  const child = spawn(process.execPath, [f.worker, 'serve', request], { env: { ...f.env, MH_UPDATE_TEST_REOPEN_URL: `http://127.0.0.1:${reopened.address().port}/project`, MH_UPDATE_TEST_HEALTH_FAIL: failHealth ? '1' : '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = ''; child.stderr.on('data', bytes => stderr += bytes); child.stdout.resume();
  t.after(() => child.kill());
  const { handoffUrl } = await waitFor(() => json(join(runDirectory, 'handoff.json')), value => Boolean(value.handoffUrl)).catch(error => { throw new Error(error.message + '\n' + stderr); });
  if (!automatic) {
    assert.equal((await fetch(handoffUrl, { headers: { origin: 'https://untrusted.invalid' } })).status, 403);
    await fetch(handoffUrl + '/status?client=tab-a');
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal((await json(f.packageJson)).version, '1.0.0', 'one tab cannot restart another unprepared tab');
    await fetch(handoffUrl + '/status?client=tab-b');
  }
  const result = await waitFor(() => json(join(f.updates, 'result.json')), value => ['complete', 'rolled-back', 'error'].includes(value.phase));
  if (failHealth) { assert.equal(result.phase, 'rolled-back', result.message); assert.equal((await json(f.packageJson)).version, '1.0.0'); }
  else { assert.equal(result.phase, 'complete', result.message); assert.equal((await json(f.packageJson)).version, '1.1.0'); }
  if (!automatic) {
    const status = await (await fetch(handoffUrl + '/status?client=tab-a')).json();
    assert.equal(status.fromVersion, '1.0.0'); assert.equal(status.attemptedVersion, '1.1.0');
    const destination = new URL(status.redirect);
    assert.equal(JSON.parse(decodeURIComponent(destination.hash.slice('#mh-resume='.length))).playback.time, 1.25);
  }
  await waitFor(async () => ({ unlocked: !(await readdir(join(f.prefix, 'lib/node_modules/@motionharness'))).includes('.mh-update.lock') }), value => value.unlocked);
  assert.equal(await f.run(join(f.prefix, 'bin/mh'), ['--version']), failHealth ? 'mh 1.0.0' : 'mh 1.1.0');
}

test('independent updater waits for both Studio handoffs, installs, verifies and restores each playhead', supported, async t => runHandoff(t));
test('failed new executable startup restores the previous version and reopens saved projects', supported, async t => runHandoff(t, { failHealth: true }));
test('automatic installation completes without a browser when all project sessions are closed', supported, async t => runHandoff(t, { automatic: true }));

test('a copied standalone update worker loads without any source-tree modules', async t => {
  const base = join(workspace, '.tmp/software-update-isolation');
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, 'worker-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const worker = join(directory, 'a/b/c/worker.mjs');
  await mkdir(dirname(worker), { recursive: true });
  await writeFile(worker, (await readFile(workerSource, 'utf8')).replace("'__MH_RELEASE_REPOSITORY__'", JSON.stringify(repository)));
  const result = await execute(process.execPath, ['--input-type=module', '-e', `const worker = await import(${JSON.stringify(pathToFileURL(worker).href)}); if(worker.compareVersions('1.1.0','1.0.0') !== 1) throw new Error('standalone worker did not load');`], process.env, directory);
  assert.equal(result, '');
});

test('channel eligibility supports custom prereleases and clean rollback to default stable', () => {
  const defaultChannel = normalizeChannel();
  assert.deepEqual(defaultChannel, { custom: false, registry: null, tag: 'latest' });
  assert.equal(isEligibleUpdate('1.1.0', '1.0.0', defaultChannel), true);
  assert.equal(isEligibleUpdate('1.1.0-beta.1', '1.0.0', defaultChannel), false);
  assert.equal(isEligibleUpdate('1.0.0', '1.1.0-beta.1', defaultChannel), true);
  assert.equal(isEligibleUpdate('0.9.0', '1.0.0', defaultChannel), false);
  assert.equal(isEligibleUpdate('1.0.0', '1.0.0', defaultChannel), false);

  const customChannel = normalizeChannel({ registry: 'http://127.0.0.1:4873/', tag: 'preview' });
  assert.deepEqual(customChannel, { custom: true, registry: 'http://127.0.0.1:4873', tag: 'preview' });
  assert.equal(isEligibleUpdate('1.1.0-beta.1', '1.0.0', customChannel), true);
  assert.equal(isEligibleUpdate('1.1.0-beta.2', '1.1.0-beta.1', customChannel), true);
  assert.equal(isEligibleUpdate('1.1.0-beta.2', '1.1.0-beta.2', customChannel), false);
});

const bridgeReport = (cliVersion, component) => JSON.stringify({ format: 'mh-bridge-compatibility-v1', host: { cliVersion, protocol: 1, componentPackage: '@motionharness/bridge-davinci', componentVersion: cliVersion }, component });
const fakeRunner = (answers, calls = []) => async (binary, args) => {
  calls.push([binary, ...args].join(' '));
  const answer = answers[[binary, ...args].join(' ')];
  if (answer instanceof Error) throw answer;
  if (typeof answer === 'function') return answer();
  return answer ?? '';
};
const installed = { installed: true, available: true, manifestSha256: 'old' };

test('a DaVinci component inside the new CLI range is kept; one outside it is updated with the CLI', async () => {
  const kept = fakeRunner({ 'old --internal-bridge-compatibility': bridgeReport('1.0.0', installed), 'new --internal-bridge-compatibility': bridgeReport('1.1.0', installed) });
  assert.deepEqual(await compatible('old', 'new', '1.0.0', '1.1.0', undefined, { runner: kept, platform: 'darwin' }), { coUpdate: false });
  const outside = fakeRunner({ 'old --internal-bridge-compatibility': bridgeReport('1.0.0', installed),
    'new --internal-bridge-compatibility': bridgeReport('1.1.0', { installed: true, available: false, code: 'COMPONENT_INCOMPATIBLE', manifestSha256: 'old' }) });
  assert.deepEqual(await compatible('old', 'new', '1.0.0', '1.1.0', undefined, { runner: outside, platform: 'darwin' }), { coUpdate: true });
  const invalid = fakeRunner({ 'old --internal-bridge-compatibility': bridgeReport('1.0.0', installed),
    'new --internal-bridge-compatibility': bridgeReport('1.1.0', { installed: true, available: false, code: 'COMPONENT_INVALID', manifestSha256: 'old' }) });
  await assert.rejects(compatible('old', 'new', '1.0.0', '1.1.0', undefined, { runner: invalid, platform: 'darwin' }), /incompatible/);
  await assert.rejects(compatible('old', 'new', '1.0.0', '1.1.0', undefined, { runner: outside, platform: 'win32' }), /manually/);
});

test('a failed DaVinci co-update keeps or restores a component the previous CLI accepts', async () => {
  let installs = 0;
  const calls = [], ok = fakeRunner({ 'new bridge davinci install': () => { installs++; return '{}'; }, 'new --internal-bridge-compatibility': bridgeReport('1.1.0', installed) }, calls);
  await coUpdateBridge('new', 'old', undefined, { runner: ok });
  assert.equal(installs, 1);
  // The new install failed before activation: the previous CLI still accepts its component, so nothing is reinstalled.
  const failed = [], broken = fakeRunner({ 'new bridge davinci install': new Error('download failed'), 'old --internal-bridge-compatibility': bridgeReport('1.0.0', installed) }, failed);
  await assert.rejects(coUpdateBridge('new', 'old', undefined, { runner: broken }), /could not be updated with the new CLI: download failed/);
  assert(!failed.includes('old bridge davinci install'));
  // The previous CLI rejects what is installed now: it reinstalls its own version.
  const restored = [], reinstall = fakeRunner({ 'old --internal-bridge-compatibility': bridgeReport('1.0.0', { installed: true, available: false, code: 'COMPONENT_INCOMPATIBLE' }) }, restored);
  await restoreBridge('old', undefined, reinstall);
  assert(restored.includes('old bridge davinci install'));
  const stuck = fakeRunner({ 'new bridge davinci install': new Error('download failed'), 'old --internal-bridge-compatibility': bridgeReport('1.0.0', { installed: true, available: false }), 'old bridge davinci install': new Error('offline') });
  await assert.rejects(coUpdateBridge('new', 'old', undefined, { runner: stuck }), /Run mh bridge davinci install/);
});
