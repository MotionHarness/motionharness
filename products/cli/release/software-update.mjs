// Embedded in the native host and copied to private user storage before use.
// This process owns the download and the restart; it never runs project code.
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const RELEASE_REPOSITORY = '__MH_RELEASE_REPOSITORY__';
const PACKAGE = '@motionharness/cli';
const platforms = {
  'darwin-arm64': '@motionharness/cli-darwin-arm64',
  'darwin-x64': '@motionharness/cli-darwin-x64',
  'win32-x64': '@motionharness/cli-win32-x64',
  'linux-x64': '@motionharness/cli-linux-x64',
};
const platform = platforms[`${process.platform}-${process.arch}`];
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; } };
const exists = async path => { try { await lstat(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } };
export const browserPortAllowed = port => port >= 1024 && ![1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566, 6697, 10080].includes(port) && !(port >= 6665 && port <= 6669);
export async function atomicJson(path, value) {
  const temporary = `${path}.${randomUUID()}`;
  try { await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); await rename(temporary, path); }
  finally { await rm(temporary, { force: true }); }
}
export function compareVersions(a, b) {
  const parse = value => {
    const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(value);
    if (!match || [match[4], match[5]].filter(Boolean).some(part => part.split('.').some(id => !id)) || match[4]?.split('.').some(id => /^0\d+$/.test(id))) throw new Error('Invalid release version');
    return [match.slice(1, 4).map(BigInt), match[4]?.split('.')];
  };
  const [ac, ap] = parse(a), [bc, bp] = parse(b);
  for (let i = 0; i < 3; i++) if (ac[i] !== bc[i]) return ac[i] > bc[i] ? 1 : -1;
  if (!ap || !bp) return ap ? -1 : bp ? 1 : 0;
  for (let i = 0; i < Math.max(ap.length, bp.length); i++) {
    if (ap[i] === bp[i]) continue;
    if (ap[i] === undefined || bp[i] === undefined) return ap[i] === undefined ? -1 : 1;
    const an = /^\d+$/.test(ap[i]), bn = /^\d+$/.test(bp[i]);
    return an && bn ? (BigInt(ap[i]) > BigInt(bp[i]) ? 1 : -1) : an !== bn ? (an ? -1 : 1) : (ap[i] > bp[i] ? 1 : -1);
  }
  return 0;
}

async function npmCli() {
  const candidates = [join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')];
  for (const folder of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(folder)) continue;
    candidates.push(process.platform === 'win32' ? join(folder, 'node_modules/npm/bin/npm-cli.js') : join(folder, 'npm'));
  }
  for (const path of candidates) {
    try { const canonical = await realpath(path); if ((await lstat(canonical)).isFile()) return canonical; } catch { /* Try the next Node/npm location. */ }
  }
  throw new Error('Cannot locate npm for this Node installation');
}
async function run(program, args, { cwd, env = process.env, timeout = 180000, signal } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', failure;
    const stop = () => { failure ??= new Error('Update cancelled'); child.kill(); };
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    const timer = setTimeout(() => { failure = new Error('Update timed out'); child.kill(); }, timeout);
    child.stdout.on('data', bytes => { stdout += bytes; if (stdout.length > 2 * 1024 * 1024) { failure = new Error('Update output exceeded limit'); child.kill(); } });
    child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-12000); });
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); };
    child.once('error', error => { cleanup(); reject(error); });
    child.once('close', code => { cleanup(); code === 0 && !failure ? resolve(stdout.trim()) : reject(failure ?? new Error(`Update subprocess failed (${code}): ${stderr.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1[redacted]@').replace(/(token[=:]\s*)\S+/gi, '$1[redacted]')}`)); });
  });
}
async function context(request, signal) {
  if (!isAbsolute(request.directory)) throw new Error('An absolute update directory is required');
  await mkdir(request.directory, { recursive: true, mode: 0o700 });
  const npm = await npmCli();
  const env = { ...process.env, npm_config_cache: join(request.directory, 'npm-cache') };
  // Global mode excludes a project's .npmrc, including when staging locally.
  const execute = args => run(process.execPath, [npm, ...args], { cwd: request.directory, env, signal });
  return { execute, env, signal };
}
export async function installation(packageJson, ctx) {
  if (!packageJson || !isAbsolute(packageJson) || !platform) return null;
  const manifestPath = await realpath(packageJson);
  if ((await json(manifestPath)).name !== PACKAGE) throw new Error('Invalid npm installation');
  const root = await realpath(await ctx.execute(['root', '--global']));
  const prefix = await realpath(await ctx.execute(['prefix', '--global']));
  if (manifestPath !== join(root, '@motionharness/cli/package.json') || await exists(join(root, '.modules.yaml')) || await exists(join(root, '.yarn-integrity')) || await realpath(join(prefix, process.platform === 'win32' ? 'node_modules' : 'lib/node_modules')) !== root) return null;
  return { packageJson: manifestPath, entry: dirname(manifestPath), root, prefix };
}
export async function resolveBinary(packageJson) {
  const entry = await json(packageJson);
  const nested = join(dirname(packageJson), 'node_modules', platform, 'package.json');
  const manifestPath = await exists(nested) ? nested : createRequire(packageJson).resolve(`${platform}/package.json`);
  const target = await json(manifestPath);
  if (entry.name !== PACKAGE || target.name !== platform || target.version !== entry.version || entry.optionalDependencies?.[platform] !== entry.version) throw new Error('Entry and platform package versions differ');
  return join(dirname(manifestPath), 'bin', process.platform === 'win32' ? 'MotionHarness.exe' : 'MotionHarness');
}
export async function treeHash(directory) {
  const hash = createHash('sha256');
  async function walk(folder) {
    for (const name of (await readdir(folder)).sort()) {
      const path = join(folder, name), stat = await lstat(path);
      if (stat.isSymbolicLink()) throw new Error('An update package contains a symbolic link');
      hash.update(JSON.stringify([relative(directory, path), stat.mode & 0o777, stat.isDirectory() ? 'directory' : 'file', stat.isFile() ? stat.size : 0]) + '\0');
      if (stat.isDirectory()) await walk(path);
      else if (stat.isFile()) for await (const bytes of createReadStream(path)) hash.update(bytes);
      else throw new Error('An update package contains an unsupported file');
    }
  }
  await walk(directory); return hash.digest('hex');
}
async function compatible(currentBinary, candidateBinary, currentVersion, latest, signal) {
  const before = JSON.parse(await run(currentBinary, ['--internal-bridge-compatibility'], { signal }));
  if (before.host?.cliVersion !== currentVersion) throw new Error('The installed CLI changed; check for updates again');
  if (!before.component?.installed && !before.component?.installationPending) return;
  if (process.platform === 'win32') throw new Error('Update the installed DaVinci component manually on this platform');
  if (before.component.installationPending || before.component.code === 'COMPONENT_INVALID') throw new Error('Repair the DaVinci component with mh bridge davinci install before updating');
  const candidate = JSON.parse(await run(candidateBinary, ['--internal-bridge-compatibility'], { signal }));
  if (candidate.format !== 'mh-bridge-compatibility-v1' || candidate.host?.cliVersion !== latest || candidate.component?.installed !== true || candidate.component.available !== true || candidate.component.manifestSha256 !== before.component.manifestSha256) throw new Error('The new CLI is incompatible with the installed DaVinci component; the current version was preserved');
}

export function isPrerelease(version) {
  return version.split('+')[0].includes('-');
}
export function normalizeChannel(value) {
  const registry = typeof value?.registry === 'string' && value.registry.length > 0 ? value.registry.replace(/\/+$/, '') : null;
  const tag = typeof value?.tag === 'string' && value.tag.length > 0 ? value.tag : 'latest';
  return { custom: Boolean(registry || tag !== 'latest'), registry, tag };
}
function registryArgs(channel) {
  return channel.registry ? ['--registry', channel.registry] : [];
}
export function isEligibleUpdate(target, current, channel) {
  const order = compareVersions(target, current);
  if (target === current) return false;
  if (channel.custom) return true;
  if (isPrerelease(target)) return false;
  return order > 0 || isPrerelease(current);
}

export async function prepare(request, signal) {
  const ctx = await context(request, signal);
  const currentVersion = request.currentVersion;
  const channel = normalizeChannel(request.channel);
  const metadata = JSON.parse(await ctx.execute(['view', `${PACKAGE}@${channel.tag}`, 'version', '--json', '--prefer-online', '--global', ...registryArgs(channel)]));
  const updateAvailable = isEligibleUpdate(metadata, currentVersion, channel);
  const location = await installation(request.packageJson, ctx);
  const releaseNotesUrl = !channel.custom && !isPrerelease(metadata) && !isPrerelease(currentVersion)
    ? `https://github.com/${RELEASE_REPOSITORY}/compare/${encodeURIComponent('v' + currentVersion)}...${encodeURIComponent('v' + metadata)}`
    : undefined;
  const result = { currentVersion, latestVersion: metadata, updateAvailable, installSupported: Boolean(location), prepared: false, channel,
    ...(releaseNotesUrl ? { releaseNotesUrl } : {}),
    installHint: location ? undefined : 'Use the package manager that installed MotionHarness. npm global installations support in-app updates.' };
  if (request.detectedPath === join(request.directory, 'detected.json')) await atomicJson(request.detectedPath, result);
  if (!location || !updateAvailable || !request.download) return result;
  const destination = join(request.directory, 'prepared.json');
  let cached;
  try { cached = await json(destination); } catch { /* No prepared release. */ }
  if (cached?.version === metadata && (cached.registry ?? null) === channel.registry && (cached.tag ?? 'latest') === channel.tag && cached.packageJson === location.packageJson && await exists(cached.entry) && await treeHash(cached.entry) === cached.sha256) {
    await compatible(await resolveBinary(location.packageJson), await resolveBinary(join(cached.entry, 'package.json')), currentVersion, metadata, signal);
    return { ...result, prepared: true };
  }
  const stage = join(request.directory, `stage-${randomUUID()}`);
  await mkdir(stage, { mode: 0o700 });
  try {
    // npm verifies registry integrity. Engine and optional-platform failures are
    // caught here while the working installation is still untouched.
    await ctx.execute(['install', '--global', '--prefix', stage, `${PACKAGE}@${metadata}`, '--include=optional', '--ignore-scripts', '--engine-strict', '--no-audit', '--no-fund', ...registryArgs(channel)]);
    const entry = join(stage, process.platform === 'win32' ? 'node_modules' : 'lib/node_modules', '@motionharness/cli');
    const manifestPath = join(entry, 'package.json');
    const manifest = await json(manifestPath);
    if (manifest.version !== metadata || Object.keys(manifest.dependencies ?? {}).length) throw new Error('This installation format requires a manual update');
    // Keep all runtime dependencies inside the entry directory, including npm
    // versions that place the optional platform package beside it.
    const platformManifest = createRequire(manifestPath).resolve(`${platform}/package.json`);
    if (!relative(entry, platformManifest).startsWith(`node_modules`)) {
      await cp(dirname(platformManifest), join(entry, 'node_modules', platform), { recursive: true, errorOnExist: true, force: false });
    }
    const binary = await resolveBinary(manifestPath);
    if (await run(binary, ['--version'], { signal }) !== `mh ${metadata}`) throw new Error('The downloaded executable reports a different version');
    await compatible(await resolveBinary(location.packageJson), binary, currentVersion, metadata, signal);
    await atomicJson(destination, { version: metadata, registry: channel.registry, tag: channel.tag, packageJson: location.packageJson, entry, sha256: await treeHash(entry) });
    if (cached?.entry) {
      const oldStage = relative(request.directory, cached.entry).split(/[\\/]/)[0];
      if (/^stage-[\da-f-]+$/.test(oldStage) && oldStage !== relative(request.directory, stage)) await rm(join(request.directory, oldStage), { recursive: true, force: true });
    }
    return { ...result, prepared: true };
  } catch (error) { await rm(stage, { recursive: true, force: true }); throw error; }
}

async function acquireLock(path) {
  const file = await open(path, 'wx', 0o600).catch(async error => {
    if (error.code !== 'EEXIST') throw error;
    const owner = await json(path);
    if (!Number.isSafeInteger(owner.pid) || owner.pid < 1 || alive(owner.pid)) throw new Error('Another MotionHarness update is running');
    throw new Error(`A previous updater exited without releasing ${path}. Remove this lock after confirming no update is running.`);
  });
  await file.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now() })); await file.close();
  return async () => { if ((await json(path)).pid === process.pid) await rm(path); };
}
async function daemonRequest(daemon, path) {
  const url = new URL(daemon.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/' || url.username || url.password || !url.port) throw new Error('Invalid daemon address');
  const response = await fetch(`${daemon.url}${path}`, { method: 'POST', headers: { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(45000), redirect: 'error' });
  const body = await response.json();
  if (!response.ok) throw Object.assign(new Error(body.error ?? 'Cannot prepare MotionHarness for updating'), { status: response.status });
  return body;
}
async function waitForExit(pid, signal) {
  const deadline = Date.now() + 45000;
  while (alive(pid)) { if (signal.aborted) throw new Error('Update cancelled'); if (Date.now() > deadline) throw new Error('Close other MotionHarness commands before updating'); await pause(100); }
}
async function reopen(packageJson, projects, signal) {
  const binary = await resolveBinary(packageJson);
  const targets = {};
  if (!projects.length) return targets;
  // A restored older executable may not know the flag. Neither the handoff
  // nor rollback should opt a newer daemon into remote access implicitly.
  const help = await run(binary, ['open', '--help'], { signal });
  const network = help.includes('--local-only') ? ['--local-only'] : [];
  for (const project of projects) {
    const output = JSON.parse(await run(binary, ['open', project.directory, '--output-format', 'json', ...network], { signal }));
    const url = output.urls?.[0] ?? output.url ?? output.session?.url;
    const target = new URL(url);
    if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !target.port) throw new Error('The new host did not reopen the project');
    // Loading actual project state also verifies runtime extraction and builds.
    const response = await fetch(`${target.href.replace(/\/$/, '')}${output.api ?? '/api'}/state`, { signal: AbortSignal.timeout(30000) });
    if (!response.ok || !(await response.json()).document) throw new Error('The reopened project did not pass its startup check');
    for (const view of project.views) targets[view.id] = target.href + '#mh-resume=' + encodeURIComponent(JSON.stringify(view.state));
  }
  return targets;
}

// Directory replacement is reversible, with the journal and previous tree kept
// outside the replaced package. npm shims retain their stable bin/mh target.
export async function replaceInstallation(location, prepared, directory, verify) {
  const parent = dirname(location.entry), id = randomUUID();
  const incoming = join(parent, `.cli-incoming-${id}`), backup = join(parent, `.cli-previous-${id}`);
  const journal = join(directory, 'transaction.json');
  let moved = false, installed = false;
  try {
    await cp(prepared.entry, incoming, { recursive: true, errorOnExist: true, force: false });
    if (await treeHash(incoming) !== prepared.sha256) throw new Error('The prepared update changed while being copied');
    await atomicJson(journal, { entry: location.entry, incoming, backup, phase: 'prepared', version: prepared.version });
    await rename(location.entry, backup); moved = true;
    await atomicJson(journal, { entry: location.entry, incoming, backup, phase: 'replacing', version: prepared.version });
    await rename(incoming, location.entry); installed = true;
    await verify(backup);
    await atomicJson(journal, { entry: location.entry, backup, phase: 'complete', version: prepared.version });
    return backup;
  } catch (error) {
    if (installed) await rm(location.entry, { recursive: true, force: true });
    if (moved) await rename(backup, location.entry);
    await atomicJson(journal, { entry: location.entry, phase: 'rolled-back', version: prepared.version });
    throw error;
  } finally { await rm(incoming, { recursive: true, force: true }); }
}

function progressPage(token, client) {
  const script = `const client=${JSON.stringify(client)},base=${JSON.stringify('/' + token)};let stopped=false;async function poll(){try{const r=await fetch(base+'/status?client='+encodeURIComponent(client),{cache:'no-store'});const s=await r.json();document.querySelector('p').textContent=s.message;document.querySelector('progress').hidden=['error','rolled-back','complete'].includes(s.phase);if(s.redirect){location.replace(s.redirect);return}if(s.phase==='error'||s.phase==='rolled-back'){document.querySelector('button').hidden=false;stopped=true}}catch{document.querySelector('p').textContent='更新进程已断开。请重新运行 mh open 打开工程。';stopped=true}if(!stopped)setTimeout(poll,500)}document.querySelector('button').onclick=()=>location.reload();poll();`;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MotionHarness 软件更新</title><style>body{margin:0;background:#171715;color:#f6f3eb;font:15px/1.7 system-ui;display:grid;place-items:center;min-height:100vh}main{max-width:520px;padding:40px}h1{font-size:24px}p{white-space:pre-wrap;overflow-wrap:anywhere;color:#cfcbc2}progress{width:100%;accent-color:#f5b84b}button{background:#f5b84b;color:#221b10;border:0;border-radius:8px;padding:10px 18px;cursor:pointer}</style><main><h1>正在更新 MotionHarness</h1><p role="status">正在连接更新进程…</p><progress aria-label="更新进度"></progress><button hidden>重试连接</button></main><script>${script}</script></html>`;
}
export async function serveUpdate(request) {
  const controller = new AbortController();
  const cancel = () => controller.abort(); process.on('SIGINT', cancel); process.on('SIGTERM', cancel);
  const ctx = await context(request, controller.signal);
  const location = await installation(request.packageJson, ctx);
  if (!location) throw new Error('In-app updates require an npm global installation');
  const unlock = await acquireLock(join(location.root, '@motionharness/.mh-update.lock'));
  let stopped = false, guard, server;
  const projects = request.projects ?? [], expected = new Set(projects.flatMap(project => project.views.map(view => view.id))), arrived = new Set(), delivered = new Set();
  const token = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  let progress = { phase: 'waiting', message: '正在保存并接续所有工程…' }, targets = {}, targetVersion;
  const result = async value => {
    progress = { ...value, attemptedVersion: targetVersion, ...(['complete', 'rolled-back', 'error'].includes(value.phase) ? { finishedAt: Date.now() } : {}) };
    await atomicJson(join(request.directory, 'result.json'), progress);
  };
  try {
    const channel = normalizeChannel(request.channel);
    const prepared = await json(join(request.directory, 'prepared.json'));
    targetVersion = prepared.version;
    if (prepared.packageJson !== location.packageJson
      || (prepared.registry ?? null) !== channel.registry
      || (prepared.tag ?? 'latest') !== channel.tag
      || !isEligibleUpdate(prepared.version, (await json(location.packageJson)).version, channel)
      || await treeHash(prepared.entry) !== prepared.sha256) throw new Error('The prepared release changed; check for updates again');
    const oldBinary = await resolveBinary(location.packageJson);
    await compatible(oldBinary, await resolveBinary(join(prepared.entry, 'package.json')), request.currentVersion, prepared.version, controller.signal);
    // The native guard holds the same DaVinci installation lease as mh update.
    if (process.platform !== 'win32') {
      guard = spawn(oldBinary, ['--internal-software-update-guard'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      await new Promise((resolve, reject) => {
        let output = ''; const timer = setTimeout(() => reject(new Error('Cannot reserve the DaVinci installation')), 10000);
        guard.once('error', error => { clearTimeout(timer); reject(error); });
        guard.once('exit', () => { clearTimeout(timer); reject(new Error('The DaVinci component is busy; retry after its operation finishes')); });
        guard.stdout.on('data', bytes => { output += bytes; if (output.includes('ready\n')) { clearTimeout(timer); resolve(); } });
      });
    }
    server = createServer(async (req, res) => {
      const authority = `127.0.0.1:${server.address().port}`;
      if (req.headers.host !== authority || req.headers.origin && req.headers.origin !== `http://${authority}` || req.method !== 'GET') { res.writeHead(403).end(); return; }
      const url = new URL(req.url, `http://${authority}`), client = url.searchParams.get('client') ?? '';
      res.setHeader('Cache-Control', 'no-store'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Content-Type-Options', 'nosniff');
      if (client && !expected.has(client)) { res.writeHead(404).end(); return; }
      if (url.pathname === `/${token}`) { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(progressPage(token, client)); }
      else if (url.pathname === `/${token}/status`) {
        if (expected.has(client)) arrived.add(client);
        if (targets[client]) delivered.add(client);
        res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ...progress, redirect: targets[client] }));
      } else res.writeHead(404).end();
    });
    for (let attempt = 0; ; attempt++) {
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      if (browserPortAllowed(server.address().port)) break;
      await new Promise(resolve => server.close(resolve));
      if (attempt >= 127) throw new Error('Cannot reserve a browser-compatible update port');
    }
    // Explicit work/drain timers bound our lifetime. An unexpected filesystem
    // error must not leave an otherwise unreachable progress server running.
    server.unref();
    const handoffUrl = `http://127.0.0.1:${server.address().port}/${token}`;
    await atomicJson(join(request.runDirectory, 'handoff.json'), { handoffUrl });
    const arrivalDeadline = Date.now() + 45000;
    while (arrived.size < expected.size) {
      if (controller.signal.aborted) throw new Error('Update cancelled');
      if (Date.now() > arrivalDeadline) throw new Error('Some Studio tabs did not finish preparing. Return to those tabs and retry the update.');
      await pause(100);
    }
    await result({ phase: 'installing', message: '工程已保存，正在安装更新…' });
    const drainDeadline = Date.now() + 10000;
    for (;;) {
      if (controller.signal.aborted) throw new Error('Update cancelled');
      try { await daemonRequest(request.daemon, '/daemon/software-update/commit'); stopped = true; break; }
      catch (error) {
        // pagehide releases and outstanding reads may still hold short leases
        // after their views reached the progress page. Never discard that work.
        if (error.status !== 409 || !/busy|Project is active/.test(error.message) || Date.now() > drainDeadline) throw error;
        await pause(150);
      }
    }
    await waitForExit(request.daemon.pid, controller.signal);
    // Windows must release every reference to the old executable before moving
    // its directory. Other foreground commands are allowed to finish normally.
    if (process.platform === 'win32') {
      const deadline = Date.now() + 45000;
      for (;;) {
        try { const file = await open(oldBinary, 'r+'); await file.close(); break; }
        catch (error) { if (!['EBUSY', 'EPERM', 'EACCES'].includes(error.code) || Date.now() > deadline) throw error; await pause(100); }
      }
    }
    let reopened;
    const stopCandidate = async () => {
      const descriptor = await json(join(request.daemonDirectory, 'daemon.json')).catch(() => null);
      if (descriptor && descriptor.pid !== request.daemon.pid && alive(descriptor.pid)) { await daemonRequest(descriptor, '/daemon/stop'); await waitForExit(descriptor.pid, new AbortController().signal); }
    };
    const backup = await replaceInstallation(location, prepared, request.directory, async previous => {
      const binary = await resolveBinary(location.packageJson);
      if (await run(binary, ['--version'], { signal: controller.signal }) !== `mh ${prepared.version}`) throw new Error('Installed executable version differs');
      await compatible(await resolveBinary(join(previous, 'package.json')), binary, request.currentVersion, prepared.version, controller.signal);
      await run(binary, ['--internal-software-update-health'], { signal: controller.signal });
      await result({ phase: 'reopening', message: '正在启动新版并重新打开工程…' });
      try { reopened = await reopen(location.packageJson, projects, controller.signal); }
      catch (error) { await stopCandidate(); throw error; }
    });
    guard?.stdin.end();
    targets = reopened;
    const oldBackup = await json(join(request.directory, 'previous.json')).catch(() => null);
    await atomicJson(join(request.directory, 'previous.json'), { backup }).catch(() => {});
    if (oldBackup?.backup && dirname(oldBackup.backup) === dirname(location.entry) && /^\.cli-previous-[\da-f-]+$/.test(oldBackup.backup.split(/[\\/]/).at(-1))) await rm(oldBackup.backup, { recursive: true, force: true }).catch(() => {});
    await result({ phase: 'complete', message: `已更新到 ${prepared.version}，正在返回工程。`, installedVersion: prepared.version });
  } catch (error) {
    guard?.stdin.end();
    if (stopped) {
      // A failed new daemon must release project locks before the old tree can
      // reopen. Its registration lives outside the package being restored.
      try {
        const descriptor = await json(join(request.daemonDirectory, 'daemon.json'));
        if (descriptor.pid !== request.daemon.pid && alive(descriptor.pid)) { await daemonRequest(descriptor, '/daemon/stop'); await waitForExit(descriptor.pid, new AbortController().signal); }
      } catch { /* Reopening below reports any remaining lock conflict. */ }
      try {
        if ((await json(location.packageJson)).version !== request.currentVersion) throw new Error('The original installation could not be restored');
        targets = await reopen(location.packageJson, projects); await result({ phase: 'rolled-back', message: `更新未完成，已恢复原版本。${error.message}` });
      }
      catch (recovery) { await result({ phase: 'error', message: `更新未完成。${error.message}\n恢复工程失败：${recovery.message}\n请使用原安装方式修复 MotionHarness，工程文件仍保留。` }); }
    } else {
      await daemonRequest(request.daemon, '/daemon/software-update/abort').catch(() => {});
      for (const project of projects) for (const view of project.views) targets[view.id] = project.url + '#mh-resume=' + encodeURIComponent(JSON.stringify(view.state));
      await result({ phase: 'error', message: `更新已暂缓：${error.message}` });
    }
    if (!server) throw error;
  } finally {
    guard?.stdin.end(); await unlock();
    process.removeListener('SIGINT', cancel); process.removeListener('SIGTERM', cancel);
  }
  // Give suspended/background tabs time to return, then release this small
  // progress server. Automatic updates without tabs finish immediately.
  if (server) {
    const deadline = Date.now() + 5 * 60 * 1000;
    while (delivered.size < expected.size && Date.now() < deadline) await pause(500);
    if (expected.size) await pause(1000);
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const request = await json(process.argv[3]);
    if (process.argv[2] === 'prepare') console.log(JSON.stringify(await prepare(request)));
    else if (process.argv[2] === 'serve') await serveUpdate(request);
    else throw new Error('Unknown update operation');
  } catch (error) {
    if (process.argv[2] === 'serve') {
      try { const request = await json(process.argv[3]); await atomicJson(join(request.runDirectory, 'failure.json'), { error: error.message }); } catch { /* The parent will time out if its request is gone. */ }
    }
    console.error(error.message); process.exitCode = 1;
  }
}
