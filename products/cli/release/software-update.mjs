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
import { homedir } from 'node:os';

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
export const BRIDGE_PACKAGE = '@motionharness/bridge-davinci';
const BRIDGE_REPAIR = 'Run mh bridge davinci install to repair the DaVinci component';
/** The progress page and Studio show the worker's failures to Chinese users. The worker
 * runs standalone, so it carries the Chinese text of its own errors and of the host
 * errors it relays; a release test keeps these identical to the shared catalog. */
export const WORKER_MESSAGES_ZH = {
  "Runtime cache verification timed out at {0}. Retry the command.": "运行时缓存校验超时，路径为 {0}。请重试。",
  "Runtime cache contents differ from the installed runtime at {0}. Close MotionHarness, rename this cache directory to keep a copy, then retry to rebuild it from the installed program.": "路径 {0} 的缓存内容与已安装的运行时不符。请关闭 MotionHarness，将此缓存目录改名以保留副本，然后重试。已安装的程序会重新生成缓存。",
  "Could not verify the runtime cache at {0}": "无法校验运行时缓存，路径为 {0}",
  "Could not acquire the runtime cache lock at {0}": "无法获取运行时缓存锁，路径为 {0}",
  "Operation timed out": "操作超时",
  "Project is busy; wait or cancel the running operation before closing": "工程正忙；请等待或取消正在进行的操作后再关闭",
  "Studio page is open or waiting to reconnect": "Studio 页面仍打开着，或正在等待重新连接",
  "Project is active; retry after the current operation finishes": "工程正在使用；请在当前操作完成后重试",
  "Studio preparation interrupted": "Studio 准备被中断",
  "A Studio tab did not finish saving; activate the tab and retry": "有 Studio 标签页没有保存完；请切换到该标签页后重试",
  "Studio tabs changed during update preparation; retry": "准备更新期间 Studio 标签页有变化，请重试",
  "Finish the running operation before updating": "请先完成正在进行的操作再更新",
  "A project opened during update preparation; retry the update": "准备更新期间打开了新工程，请重新更新",
  "Unknown session": "未知的会话",
  "disk full": "磁盘已满",
  "Invalid platform import map": "平台导入映射无效",
  "Invalid platform module URL": "平台模块 URL 无效",
  "Project types cannot be switched; create a separate project": "不能切换工程类型；请另建一个工程",
  "Invalid composition entry": "作品入口无效",
  "Invalid build asset path": "构建素材路径无效",
  "Document changed; inspect before migrating": "文档已变化；迁移前请先检查",
  "Data kept changing during validation; retry activation against the latest values": "校验期间数据一直在变化；请基于最新值重新启用",
  "Source candidate changed; inspect before migrating": "候选源码已变化；迁移前请先检查",
  "Work changed; inspect before migrating": "作品已变化；迁移前请先检查",
  "Migration operations must be an array": "迁移操作必须是数组",
  "Update registry must be a valid HTTP or HTTPS URL": "更新源必须是有效的 HTTP 或 HTTPS 地址",
  "Update registry must be an HTTP or HTTPS URL without credentials, query or fragment": "更新源必须是不含凭据、查询参数或片段的 HTTP 或 HTTPS 地址",
  "Update dist-tag must contain at least one letter and only ASCII letters, digits, '.', '_' or '-'": "更新标签至少要包含一个字母，且只能使用 ASCII 字母、数字、“.”、“_” 或 “-”",
  "Specify a registry URL or --tag": "请指定更新源地址或 --tag",
  "MH_SOFTWARE_UPDATE_DIR must be absolute": "MH_SOFTWARE_UPDATE_DIR 必须是绝对路径",
  "Update preferences must be an object": "更新偏好必须是对象",
  "Specify an update preference": "请指定一项更新偏好",
  "Automatic installation requires checking and downloads; specify consistent update preferences": "自动安装需要同时开启检查和下载；请保持更新偏好一致",
  "Unknown or invalid update preference: {0}": "未知或无效的更新偏好：{0}",
  "Software update is preparing; change preferences after it finishes": "软件更新正在准备；请在完成后再修改偏好",
  "Software update is preparing; switch update channels after it finishes": "软件更新正在准备；请在完成后再切换更新源",
  "Unknown software update operation": "未知的软件更新操作",
  "An installable update is not prepared yet; check for updates again": "可安装的更新尚未准备好，请重新检查更新",
  "Finish all MotionHarness sessions before automatic updating": "自动更新前请先结束所有 MotionHarness 会话",
  "Could not start the independent updater; update from a terminal with mh update": "无法启动独立的更新程序；请在终端运行 mh update 更新",
  "Updater exited before the restart was ready": "更新程序在重启就绪前退出了",
  "Updater startup timed out; the current version was preserved": "更新程序启动超时，已保留当前版本",
  "Session closed while waiting for Studio at {0}": "在 {0} 等待 Studio 时会话已关闭",
  "Activate all open Studio tabs before updating, or close tabs that are no longer needed": "更新前请先切换到每个打开的 Studio 标签页，或关闭不再需要的标签页",
  "Invalid Studio client ID": "Studio 客户端 ID 无效",
  "Studio client ID required": "需要 Studio 客户端 ID",
  "Invalid Studio attachment epoch": "Studio 连接轮次无效",
  "Studio attachment ID required": "需要 Studio 连接 ID",
  "Invalid Studio attachment ID": "Studio 连接 ID 无效",
  "Studio session host is closed": "Studio 会话服务已关闭",
  "Studio client already registered": "Studio 客户端已登记",
  "Studio attachment changed; attach the current view before reporting": "Studio 连接已变化；请先连接当前视图再报告",
  "Studio attachment was released": "Studio 连接已释放",
  "Studio session is not connected": "Studio 会话未连接",
  "Invalid Studio snapshot": "Studio 快照无效",
  "Stale Studio snapshot": "Studio 快照已过期",
  "No Studio is connected; inspect mh studio sessions for inactive pages and activate the intended tab, or run mh open --browser to reopen it": "没有已连接的 Studio；请用 mh studio sessions 查看未激活的页面并切换到对应标签页，或运行 mh open --browser 重新打开",
  "Multiple Studios are connected; specify clientId": "连接了多个 Studio；请指定 clientId",
  "Studio session is not connected; activate its tab or run mh open --browser": "Studio 会话未连接；请切换到它的标签页，或运行 mh open --browser",
  "Studio command is pending; inspect before retrying": "Studio 命令尚未完成；重试前请先检查",
  "Studio is not ready": "Studio 尚未就绪",
  "Studio state changed; inspect before retrying": "Studio 状态已变化；重试前请先检查",
  "Studio command is pending; wait for acknowledgement before locking the workspace": "Studio 命令尚未完成；锁定工作区前请等待确认",
  "Work changed before acknowledgement": "确认前作品已变化",
  "Work changed": "作品已变化",
  "Multiple Studios are connected; no additional browser page was opened": "连接了多个 Studio，没有另开浏览器页面",
  "Invalid npm version: {0}": "npm 版本无效：{0}",
  "timeout-seconds must be between 1 and 3600": "timeout-seconds 必须在 1 到 3600 之间",
  "Unexpected argument: {0}": "多余的参数：{0}",
  "Usage: mh update [--check] [--output-format json|text] [--timeout-seconds 120]": "用法：mh update [--check] [--output-format json|text] [--timeout-seconds 120]",
  "Use the npm installation's mh command to update MotionHarness": "请使用 npm 安装的 mh 命令更新 MotionHarness",
  "Invalid npm entry path": "npm 入口路径无效",
  "Invalid npm entry package": "npm 入口包无效",
  "Invalid npm version": "npm 版本无效",
  "This platform is not supported by MotionHarness": "MotionHarness 不支持这个平台",
  "MotionHarness platform package version mismatch; reinstall {0}": "MotionHarness 平台包版本不一致；请重新安装 {0}",
  "Update timed out": "更新超时",
  "npm output exceeded limit": "npm 输出超出上限",
  "Update interrupted": "更新被中断",
  "Stale update lock: {0}. Remove it after confirming no update is running.": "更新锁已过期：{0}。确认没有更新在运行后请删除它。",
  "Candidate CLI did not verify the same installed DaVinci component": "候选 CLI 校验到的达芬奇组件与已安装的不一致",
  "Candidate platform package version differs": "候选平台包版本不一致",
  "Candidate binary escapes its staging directory": "候选程序超出了暂存目录",
  "Missing matching platform package {0}@{1}": "缺少匹配的平台包 {0}@{1}",
  "DaVinci installation changed before the update; retry": "更新前达芬奇安装已变化，请重试",
  "Could not verify the target CLI's DaVinci compatibility; the current CLI was preserved": "无法校验目标 CLI 与达芬奇组件的兼容性，已保留当前 CLI",
  "Use the npm installation's mh command to update MotionHarness on Windows": "在 Windows 上请使用 npm 安装的 mh 命令更新 MotionHarness",
  "Invalid Windows update handoff": "Windows 更新接续无效",
  "Installed entry package does not match the requested version": "已安装的入口包与请求的版本不一致",
  "Installed native binary version does not match the requested version": "已安装的原生程序版本与请求的版本不一致",
  "Installed CLI compatibility differs from the verified candidate": "已安装 CLI 的兼容性与校验过的候选版本不一致",
  "{0}\nInstallation may be incomplete. Repair the same npm prefix with: npm install -g --prefix '{1}' {2}@{3} --include=optional --ignore-scripts": "{0}\n安装可能不完整。请用以下命令修复同一个 npm 前缀：npm install -g --prefix '{1}' {2}@{3} --include=optional --ignore-scripts",
  "Unknown update channel action: {0}": "未知的更新源操作：{0}",
  "Missing {0}; reinstall {1} with --include=optional": "缺少 {0}；请用 --include=optional 重新安装 {1}",
  "Invalid release version": "发布版本无效",
  "Cannot locate npm for this Node installation": "找不到这个 Node 安装对应的 npm",
  "Update cancelled": "更新已取消",
  "Update output exceeded limit": "更新输出超出上限",
  "Update subprocess failed ({0}): {1}": "更新子进程失败（{0}）：{1}",
  "An absolute update directory is required": "需要绝对路径的更新目录",
  "Invalid npm installation": "npm 安装无效",
  "Entry and platform package versions differ": "入口包与平台包版本不一致",
  "An update package contains a symbolic link": "更新包中包含符号链接",
  "An update package contains an unsupported file": "更新包中包含不受支持的文件",
  "The installed CLI changed; check for updates again": "已安装的 CLI 已变化，请重新检查更新",
  "Update the installed DaVinci component manually on this platform": "在这个平台上请手动更新已安装的达芬奇组件",
  "{0} before updating": "更新前请先{0}",
  "The new CLI could not verify the installed DaVinci component; the current version was preserved": "新 CLI 无法校验已安装的达芬奇组件，已保留当前版本",
  "The new CLI is incompatible with the installed DaVinci component; the current version was preserved": "新 CLI 与已安装的达芬奇组件不兼容，已保留当前版本",
  "The DaVinci component could not be updated with the new CLI: {0}": "无法随新 CLI 一起更新达芬奇组件：{0}",
  "The DaVinci component {0} is not published on this update channel; the current version was preserved": "这个更新源上没有发布达芬奇组件 {0}，已保留当前版本",
  "This installation format requires a manual update": "这种安装方式需要手动更新",
  "The downloaded executable reports a different version": "下载的程序报告的版本不一致",
  "Another MotionHarness update is running": "已有另一个 MotionHarness 更新正在运行",
  "A previous updater exited without releasing {0}. Remove this lock after confirming no update is running.": "之前的更新程序退出时没有释放 {0}。确认没有更新在运行后请删除这个锁。",
  "The new host did not reopen the project": "新版本没有重新打开工程",
  "The reopened project did not pass its startup check": "重新打开的工程没有通过启动检查",
  "In-app updates require an npm global installation": "应用内更新需要通过 npm 全局安装",
  "The prepared release changed; check for updates again": "准备好的版本已变化，请重新检查更新",
  "Cannot reserve the DaVinci installation": "无法锁定达芬奇安装",
  "The DaVinci component is busy; retry after its operation finishes": "达芬奇组件正忙，请在它的操作完成后重试",
  "Cannot reserve a browser-compatible update port": "无法预留浏览器可用的更新端口",
  "Some Studio tabs did not finish preparing. Return to those tabs and retry the update.": "有些 Studio 标签页没有准备完。请回到这些标签页后重新更新。",
  "Installed executable version differs": "已安装的程序版本不一致",
  "The original installation could not be restored": "无法恢复原来的安装",
  "Unknown update operation": "未知的更新操作",
  "Run mh bridge davinci install to repair the DaVinci component": "请运行 mh bridge davinci install 修复达芬奇组件",
  "restoring the previous component also failed ({0}). {1}": "恢复之前的组件也失败了（{0}）。{1}",
  "the previous DaVinci component could not be restored ({0}). {1}": "无法恢复之前的达芬奇组件（{0}）。{1}"
};
const workerPatterns = Object.entries(WORKER_MESSAGES_ZH).filter(([english]) => /\{\d+\}/.test(english)).map(([english, chinese]) => {
  const indexes = [];
  const pattern = new RegExp('^' + english.split(/(\{\d+\})/).map(part => { const token = /^\{(\d+)\}$/.exec(part); if (!token) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); indexes.push(Number(token[1])); return '(.*?)'; }).join('') + '$', 's');
  return { pattern, indexes, chinese };
}).sort((a, b) => b.chinese.length - a.chinese.length);
/** Chinese for a worker or relayed host message; unknown text, paths and causes stay as they are. */
export function chineseMessage(text, depth = 0) {
  if (typeof text !== 'string' || !text || depth > 8) return text;
  if (Object.hasOwn(WORKER_MESSAGES_ZH, text)) return WORKER_MESSAGES_ZH[text];
  for (const { pattern, indexes, chinese } of workerPatterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const values = [];
    indexes.forEach((index, position) => { values[index] = chineseMessage(match[position + 1], depth + 1); });
    return chinese.replace(/\{(\d+)\}/g, (_, index) => values[Number(index)] ?? '');
  }
  if (text.includes('\n')) return text.split(/(\r?\n)/).map(line => chineseMessage(line, depth + 1)).join('');
  const split = /; |: /.exec(text);
  if (split) {
    const head = text.slice(0, split.index), translated = chineseMessage(head, depth + 1);
    if (translated !== head) return translated + (split[0] === '; ' ? '；' : '：') + chineseMessage(text.slice(split.index + 2), depth + 1);
  }
  return text;
}
/** Decides what the installed DaVinci component needs from this update. A component
 * the candidate accepts stays as it is. One it no longer accepts is replaced in the
 * same update by the candidate's own component version ({ coUpdate: true }). */
export async function compatible(currentBinary, candidateBinary, currentVersion, latest, signal, { runner = run, platform = process.platform } = {}) {
  const before = JSON.parse(await runner(currentBinary, ['--internal-bridge-compatibility'], { signal }));
  if (before.host?.cliVersion !== currentVersion) throw new Error('The installed CLI changed; check for updates again');
  if (!before.component?.installed && !before.component?.installationPending) return { coUpdate: false };
  if (platform === 'win32') throw new Error('Update the installed DaVinci component manually on this platform');
  if (before.component.installationPending || before.component.code === 'COMPONENT_INVALID') throw new Error(`${BRIDGE_REPAIR} before updating`);
  const candidate = JSON.parse(await runner(candidateBinary, ['--internal-bridge-compatibility'], { signal }));
  if (candidate.format !== 'mh-bridge-compatibility-v1' || candidate.host?.cliVersion !== latest || candidate.component?.installed !== true || candidate.component.manifestSha256 !== before.component.manifestSha256) {
    throw new Error('The new CLI could not verify the installed DaVinci component; the current version was preserved');
  }
  if (candidate.component.available === true) return { coUpdate: false };
  if (candidate.component.code === 'COMPONENT_INCOMPATIBLE' && candidate.host.componentPackage === BRIDGE_PACKAGE && candidate.host.componentVersion === latest) return { coUpdate: true };
  throw new Error('The new CLI is incompatible with the installed DaVinci component; the current version was preserved');
}
/** Replaces the component with the candidate's version, after the candidate CLI is in
 * place and before it is committed. On failure the previous CLI restores a component
 * it accepts, so rolling the CLI back leaves DaVinci working. */
export async function coUpdateBridge(binary, previousBinary, signal, { runner = run } = {}) {
  try {
    await runner(binary, ['bridge', 'davinci', 'install'], { signal, timeout: 600000 });
    const after = JSON.parse(await runner(binary, ['--internal-bridge-compatibility'], { signal }));
    if (after.component?.available !== true) throw new Error(after.component?.reason ?? 'The updated DaVinci component is not available');
  } catch (error) {
    await restoreBridge(previousBinary, signal, runner).catch(restore => { error.message += `; restoring the previous component also failed (${restore.message}). ${BRIDGE_REPAIR}`; });
    throw new Error(`The DaVinci component could not be updated with the new CLI: ${error.message}`);
  }
}
export async function restoreBridge(previousBinary, signal, runner = run) {
  const report = JSON.parse(await runner(previousBinary, ['--internal-bridge-compatibility'], { signal }));
  if (report.component?.installed && report.component.available !== true) await runner(previousBinary, ['bridge', 'davinci', 'install'], { signal, timeout: 600000 });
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
  // A component the new CLI no longer accepts is replaced during the update, so its
  // matching version must already be published on the same channel.
  const bridgeReady = async ({ coUpdate }) => {
    if (!coUpdate) return;
    const published = await ctx.execute(['view', `${BRIDGE_PACKAGE}@${metadata}`, 'version', '--json', '--prefer-online', '--global', ...registryArgs(channel)]).catch(() => '');
    if (published.trim() && JSON.parse(published) === metadata) return;
    throw new Error(`The DaVinci component ${metadata} is not published on this update channel; the current version was preserved`);
  };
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
    await bridgeReady(await compatible(await resolveBinary(location.packageJson), await resolveBinary(join(cached.entry, 'package.json')), currentVersion, metadata, signal));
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
    await bridgeReady(await compatible(await resolveBinary(location.packageJson), binary, currentVersion, metadata, signal));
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
    // Tabs come back through the progress page's redirect; a project without
    // an open tab is resumed in the background, never in a new window.
    const output = JSON.parse(await run(binary, ['open', project.directory, '--output-format', 'json', ...network], { signal, env: { ...process.env, MH_NO_BROWSER: '1' } }));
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

// The tab waits here while its Studio host is replaced, so the page carries its
// own styles and script and never requests anything but its status endpoint.
export const PROGRESS_STEPS = ['保存工程', '安装更新', '重新打开工程'];
/** All fixed copy of the progress page. It ships inline, without the Studio catalog. */
export const PROGRESS_COPY = {
  'zh-CN': {
    page: 'MotionHarness 软件更新', updating: '正在更新', complete: '更新完成', disconnected: '连接已断开', failed: '更新未完成',
    steps: PROGRESS_STEPS, stepsLabel: '更新步骤', railLabel: '更新进度', railStep: '第 {0} 步，共 3 步：{1}', railDone: '已完成全部 3 步',
    footSaving: '正在安全保存工程，完成后会自动返回，无需操作。', footSaved: '工程已安全保存，完成后会自动返回，无需操作。',
    connecting: '正在连接更新进程…', reconnecting: '正在重新连接更新进程…', lost: '更新进程已断开。请重新运行 mh open 打开工程。', retry: '重试连接',
  },
  en: {
    page: 'MotionHarness software update', updating: 'Updating', complete: 'Update complete', disconnected: 'Connection lost', failed: 'Update did not finish',
    steps: ['Save projects', 'Install update', 'Reopen projects'], stepsLabel: 'Update steps', railLabel: 'Update progress', railStep: 'Step {0} of 3: {1}', railDone: 'All 3 steps complete',
    footSaving: 'Saving your projects safely. You will return automatically; nothing to do.', footSaved: 'Your projects are saved. You will return automatically; nothing to do.',
    connecting: 'Connecting to the update process…', reconnecting: 'Reconnecting to the update process…', lost: 'The update process disconnected. Run mh open to reopen your project.', retry: 'Retry connection',
  },
};
/** A result line in both languages: English is the record, Chinese its translation. */
const say = (message, messageZh) => ({ message, messageZh });
export const PROGRESS_PHASE_STEP = { waiting: 0, installing: 1, reopening: 2, complete: 3 };
const PROGRESS_STYLE = `
:root{color-scheme:dark;--bg:#121315;--panel:#1d1e21;--ink:#e8e8e6;--muted:#a5a6aa;--dim:#7f8085;--line:rgb(255 255 255/.075);--corner:#ffffff59;--track:rgb(255 255 255/.08);--orange:#ff6a1a;--orange-hot:#ff8a3d;--glow:rgb(255 106 26/.5);--danger:#ff6a5c;--ok:#4fd18b;--box:rgb(255 255 255/.03);--ease:cubic-bezier(.2,.8,.2,1);--sans:"PingFang SC",-apple-system,BlinkMacSystemFont,"Helvetica Neue","Segoe UI",sans-serif;--mono:"SF Mono",ui-monospace,Menlo,monospace}
html[data-theme=light]{color-scheme:light;--bg:#e6e7e9;--panel:#fff;--ink:#24262a;--muted:#555a61;--dim:#8a8d92;--line:rgb(30 34 40/.13);--corner:#14141973;--track:rgb(30 34 40/.08);--orange:#e8621d;--orange-hot:#f47720;--glow:rgb(232 98 29/.3);--danger:#aa392d;--ok:#23955a;--box:rgb(30 34 40/.03)}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;padding:32px 20px;background:var(--bg);color:var(--ink);font:14px/1.6 var(--sans);-webkit-font-smoothing:antialiased}
main{position:relative;width:100%;max-width:440px;display:grid;gap:22px;padding:28px 32px 26px;border:1px solid var(--line);background:var(--panel)}
main::after{content:"";position:absolute;inset:-1px;pointer-events:none;border:1px solid var(--corner);-webkit-mask:linear-gradient(#000,#000) top left/12px 12px no-repeat,linear-gradient(#000,#000) bottom right/12px 12px no-repeat;mask:linear-gradient(#000,#000) top left/12px 12px no-repeat,linear-gradient(#000,#000) bottom right/12px 12px no-repeat}
.orb{position:relative;justify-self:center;width:136px;height:136px;margin:-10px 0 -16px;transition:height .34s var(--ease) .32s,margin .34s var(--ease) .32s}
/* once folded, the warning needs only its own line */
main[data-failed] .orb{height:40px;margin:0 0 -8px}
.orb canvas{position:absolute;inset:0;width:100%;height:100%}
.orb canvas[data-motion=idle]{visibility:hidden}
.caret,.flight{position:absolute;border-radius:1px;background:var(--orange);box-shadow:0 0 10px var(--glow),0 0 2px var(--orange)}
.caret{left:50%;top:50%;width:2px;height:30px;margin:-15px 0 0 -1px;visibility:hidden}
main[data-phase=complete] .caret:not([data-morphing]){visibility:visible}
.bang{position:absolute;left:50%;top:50%;width:4px;height:15px;margin:-7.5px 0 0 -2px;visibility:hidden}
.bang::before,.bang::after{content:"";position:absolute;background:var(--orange);box-shadow:0 0 4px var(--glow),0 0 8px var(--glow)}
.bang::before{left:1px;top:0;width:2px;height:10px;border-radius:1px}
.bang::after{left:.5px;top:12px;width:3px;height:3px;border-radius:50%}
main[data-failed] .bang:not([data-morphing]){visibility:visible}
header{display:grid;gap:4px;justify-items:center;text-align:center}
h1{margin:0;font-size:20px;font-weight:600;line-height:1.3;letter-spacing:.01em}
.version{margin:0;color:var(--muted);font:12px/1.5 var(--mono);letter-spacing:.02em}
.version:empty{display:none}
.progress{display:grid;gap:12px}
.steps{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(3,1fr);gap:4px}
.steps li{display:flex;align-items:center;gap:7px;min-width:0;color:var(--dim);font-size:12.5px;white-space:nowrap;transition:color .34s var(--ease)}
.steps i{flex:none;display:grid;place-items:center;width:15px;height:15px;border-radius:50%;border:1px solid currentColor;font:normal 600 9.5px/1 var(--sans);opacity:.7;transition:background-color .34s var(--ease),border-color .34s var(--ease),opacity .34s var(--ease)}
.steps i::before{content:""}
.steps [data-state=done]{color:var(--muted)}
.steps [data-state=done] i{border-color:transparent;color:var(--ok);background:color-mix(in srgb,var(--ok) 16%,transparent);opacity:1}
.steps [data-state=done] i::before{content:"✓"}
.steps [data-state=current]{color:var(--ink)}
.steps [data-state=current] i{opacity:1;color:var(--orange);background:var(--orange);box-shadow:inset 0 0 0 3.5px var(--panel)}
.steps [data-state=failed]{color:var(--danger)}
.steps [data-state=failed] i{opacity:1;border-color:var(--danger)}
.steps [data-state=failed] i::before{content:"!"}
.stage{position:relative;display:grid;min-height:3px}
.stage>*{grid-area:1/1;transition:opacity .34s var(--ease),transform .34s var(--ease),visibility .34s}
.stage>[aria-hidden=true]{position:absolute;inset:0 0 auto;opacity:0;transform:translateY(4px);visibility:hidden}
.rail{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;align-self:start}
.rail span{position:relative;height:3px;border-radius:2px;background:var(--track)}
.rail span::after{content:"";position:absolute;inset:0;border-radius:inherit;background:var(--orange);opacity:.5;transform:scaleX(0);transform-origin:left;transition:transform .34s var(--ease),opacity .34s var(--ease),background-color .34s var(--ease),box-shadow .34s var(--ease)}
.rail [data-state=done]::after{transform:none}
.rail [data-state=current]::after{transform:none;opacity:1;box-shadow:0 0 8px var(--glow)}
main[data-phase=complete] .rail span::after{opacity:1;background:color-mix(in srgb,var(--ok) 72%,transparent);box-shadow:none}
.detail{margin:0;padding:10px 12px;max-height:40vh;overflow:auto;border:1px solid color-mix(in srgb,var(--danger) 28%,var(--line));background:var(--box);color:var(--muted);font:11.5px/1.65 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere}
.message{margin:0;min-height:21px;color:var(--muted);font-size:13px;text-align:center;white-space:pre-wrap;overflow-wrap:anywhere}
main[data-failed] .message{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.foot{margin:0 -32px;padding:14px 32px 0;border-top:1px solid var(--line);color:var(--dim);font-size:12px;text-align:center}
main[data-failed] .foot{display:none}
button{justify-self:center;height:32px;padding:0 16px;border:0;border-radius:6px;background:linear-gradient(#f47720,#e8600f);color:#fff;font:500 13px/1 var(--sans);cursor:pointer;box-shadow:inset 0 1px 0 rgb(255 255 255/.18),0 6px 18px -8px #ff6a1a99;transition:filter .2s var(--ease),transform .2s var(--ease)}
button:hover{filter:brightness(1.1)}
button:active{transform:translateY(1px)}
button:focus-visible{outline:2px solid var(--orange-hot);outline-offset:3px}
button[hidden]{display:none}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important}}
`;
// Polling stays as small and predictable as before: redirect when the host
// hands the tab back, stop on a final failure or a lost update process.
const PROGRESS_SCRIPT = `
const COPY=${JSON.stringify(PROGRESS_COPY)},steps=${JSON.stringify(PROGRESS_PHASE_STEP)};
// The person's saved language, then the browser's; Chinese when neither decides.
const lang=preset==='en'||preset==='zh-CN'?preset:(()=>{try{for(const l of navigator.languages?.length?navigator.languages:[navigator.language]){const p=String(l).split('-')[0].toLowerCase();if(p==='en')return 'en';if(p==='zh')return 'zh-CN'}}catch{}return 'zh-CN'})();
const copy=COPY[lang],names=copy.steps,say=s=>lang==='en'?s.message:s.messageZh??s.message;
const $=id=>document.getElementById(id),main=document.querySelector('main'),rail=$('rail'),alertBox=$('alert');
let stopped=false,step=0,ball,moving=false;
try{document.documentElement.lang=lang;document.title=copy.page;$('steps').setAttribute('aria-label',copy.stepsLabel);rail.setAttribute('aria-label',copy.railLabel);
document.querySelectorAll('#steps li').forEach((item,index)=>{item.lastChild.textContent=names[index]});$('retry').textContent=copy.retry;$('title').textContent=copy.updating;$('message').textContent=copy.connecting;$('foot').textContent=copy.footSaving;}catch{}
try{
  const light=document.documentElement.dataset.theme==='light';
  ball=createNetworkBall($('ball'),{flight:$('flight'),radius:.3,daylight:()=>light,target:kind=>kind==='opening'?$('caret'):$('bang')});
  ball.update('loading',false,false);moving=!matchMedia('(prefers-reduced-motion: reduce)').matches;
}catch{ball=undefined}
function show(s){
  const failed=s.phase==='error'||s.phase==='rolled-back'||s.phase==='disconnected';
  if(s.phase in steps)step=steps[s.phase];else if(s.failedPhase in steps)step=steps[s.failedPhase];else if(s.phase==='rolled-back')step=Math.max(step,1);
  main.dataset.phase=s.phase;
  if(failed)main.dataset.failed='';else delete main.dataset.failed;
  ball?.update(failed?'error':s.phase==='complete'?'normal':'loading',true,true);
  $('title').textContent=s.phase==='complete'?copy.complete:s.phase==='disconnected'?copy.disconnected:failed?copy.failed:copy.updating;
  const to=s.installedVersion||s.attemptedVersion;
  $('version').textContent=to?(s.fromVersion&&s.fromVersion!==to?s.fromVersion+' → '+to:'→ '+to):'';
  document.querySelectorAll('#steps li').forEach((item,index)=>item.dataset.state=index<step?'done':index>step?'pending':failed?'failed':'current');
  rail.querySelectorAll('span').forEach((item,index)=>item.dataset.state=index<step?'done':index===step&&!failed?'current':'pending');
  rail.setAttribute('aria-valuenow',String(step));
  rail.setAttribute('aria-valuetext',step>=names.length?copy.railDone:copy.railStep.replace('{0}',String(step+1)).replace('{1}',names[step]));
  rail.setAttribute('aria-hidden',String(failed));alertBox.setAttribute('aria-hidden',String(!failed));
  $('foot').textContent=step?copy.footSaved:copy.footSaving;
  const text=say(s);$('message').textContent=text;$('detail').textContent=failed?text:'';
}
// The ball folds into the caret before the tab returns to its project.
function leave(url,complete){if(complete&&ball&&moving)setTimeout(()=>location.replace(url),1100);else location.replace(url)}
// Drawing never stands between a status and its redirect.
function render(s){try{show(s)}catch{}}
// A brief gap (the worker restarting a host, a busy machine) is retried before the connection is called lost.
let misses=0,lost=false;
async function poll(){let s;try{const r=await fetch(base+'/status?client='+encodeURIComponent(client),{cache:'no-store'});s=await r.json();misses=0}catch{if(++misses<5){setTimeout(poll,Math.min(4000,500*2**misses));return}lost=true;stopped=true;render({phase:'disconnected',message:copy.lost});$('retry').hidden=false;return}
if(s.redirect){render(s);leave(s.redirect,s.phase==='complete');return}
render(s);if(s.phase==='error'||s.phase==='rolled-back'){$('retry').hidden=false;stopped=true;return}setTimeout(poll,500)}
$('retry').onclick=()=>{if(!lost){location.reload();return}lost=false;stopped=false;misses=0;$('retry').hidden=true;render({phase:'waiting',message:copy.reconnecting});poll()};poll();
`;
/** Theme and language are user-level choices (settings directory): dark unless
 * set to light; an unset language lets the page follow the browser. */
export async function studioPreferences(env = process.env) {
  try {
    const directory = env.MH_SETTINGS_DIR || (process.platform === 'win32' ? join(env.LOCALAPPDATA ?? '', 'mh', 'settings') : join(homedir(), '.config/mh'));
    const stored = JSON.parse(await readFile(join(directory, 'studio-preferences.json'), 'utf8'));
    return { theme: stored?.theme === 'light' ? 'light' : 'dark', locale: stored?.locale === 'en' || stored?.locale === 'zh-CN' ? stored.locale : null };
  } catch { return { theme: 'dark', locale: null }; }
}
export async function studioTheme(env = process.env) { return (await studioPreferences(env)).theme; }
export function progressPage(token, client, theme = 'dark', locale = null) {
  const preset = locale === 'en' || locale === 'zh-CN' ? locale : null, copy = PROGRESS_COPY[preset ?? 'zh-CN'];
  const script = `const client=${JSON.stringify(client)},base=${JSON.stringify('/' + token)},preset=${JSON.stringify(preset)};` + createNetworkBall.toString() + PROGRESS_SCRIPT;
  const steps = copy.steps.map((name, index) => `<li data-state="${index ? 'pending' : 'current'}"><i aria-hidden="true"></i>${name}</li>`).join('');
  return `<!doctype html><html lang="${preset ?? 'zh-CN'}" data-theme="${theme === 'light' ? 'light' : 'dark'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${copy.page}</title><style>${PROGRESS_STYLE}</style>`
    + `<main data-phase="connecting"><div class="orb" aria-hidden="true"><canvas id="ball" data-motion="idle"></canvas><i class="caret" id="caret"></i><i class="flight" id="flight" hidden></i><span class="bang" id="bang"></span></div>`
    + `<header><h1 id="title">${copy.updating}</h1><p class="version" id="version"></p></header>`
    + `<div class="progress"><ol class="steps" id="steps" aria-label="${copy.stepsLabel}">${steps}</ol>`
    + `<div class="stage"><div class="rail" id="rail" role="progressbar" aria-label="${copy.railLabel}" aria-valuemin="0" aria-valuemax="3" aria-valuenow="0" aria-valuetext="${copy.railStep.replace('{0}', '1').replace('{1}', copy.steps[0])}" aria-hidden="false"><span data-state="current"></span><span data-state="pending"></span><span data-state="pending"></span></div>`
    + `<div class="alert" id="alert" aria-hidden="true"><pre class="detail" id="detail" aria-hidden="true"></pre></div></div></div>`
    + `<p class="message" id="message" role="status" aria-live="polite">${copy.connecting}</p><button id="retry" type="button" hidden>${copy.retry}</button>`
    + `<p class="foot" id="foot">${copy.footSaving}</p></main><script>${script}</script></html>`;
}
// The loading ball of packages/ui/src/lib/network-ball.js, kept byte-identical by
// the release tests: this worker ships alone, so it carries its own copy.
function createNetworkBall(canvas,options={}){
 const NODES=96,WHITE=[236,238,242],GRAPHITE=[69,76,86],ORANGE=[255,106,26];
 const PULSES=6,PULSE_SPEED=2.4,TAIL=1.4;
 /** @param {number} value */
 const clamp=value=>Math.min(1,Math.max(0,value));
 /** @param {number} value @param {number} from @param {number} to */
 const segment=(value,from,to)=>clamp((value-from)/(to-from));
 /** @param {number} from @param {number} to @param {number} amount */
 const blend=(from,to,amount)=>from+(to-from)*amount;
 /** @param {number} value */
 const ease=value=>value*value*(3-2*value);
 /** @typedef {{x:number,y:number,z:number}} Vector */
 /** @typedef {{x:number,y:number,width:number,height:number}} Point */
 const quiet={update(){},destroy(){}};
 /** Shared initial closed-network node geometry. */
 const ball=()=>{
  let seed=0x2b1e;
  const random=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/0xffffffff;};
  const nodes=Array.from({length:NODES},(_,i)=>{
   const y=1-(2*(i+.5))/NODES,rr=Math.sqrt(1-y*y),phi=i*2.399963,jitter=1+(random()-.5)*.08;
   return {x:Math.cos(phi)*rr*jitter,y:y*jitter,z:Math.sin(phi)*rr*jitter,lag:random()};
  });
  /** @type {[number,number][]} */
  const edges=[];
  /** @param {Vector} a @param {Vector} b */
  const d2=(a,b)=>(a.x-b.x)**2+(a.y-b.y)**2+(a.z-b.z)**2;
  nodes.forEach((a,i)=>nodes.forEach((b,j)=>{
   if(j<=i||d2(a,b)>1.1)return;
   const mid={x:(a.x+b.x)/2,y:(a.y+b.y)/2,z:(a.z+b.z)/2},r2=d2(a,b)/4;
   if(nodes.every((c,k)=>k===i||k===j||d2(c,mid)>=r2))edges.push([i,j]);
  }));
  /** @type {number[][]} */
  const near=nodes.map(()=>[]);edges.forEach(([a,b])=>{near[a].push(b);near[b].push(a);});
  return {nodes,edges,near};
 };
 const view=canvas.ownerDocument.defaultView,host=canvas.parentElement;
 if(!view?.CanvasRenderingContext2D||!host)return quiet;
 const renderingContext=canvas.getContext('2d');
 if(!renderingContext)return quiet;
 const context=renderingContext,element=canvas,flight=options.flight??undefined;
 const motionAttribute=options.motionAttribute??'data-motion',morphAttribute=options.morphAttribute??'data-morphing';
 const share=/** @type {{graph?:ReturnType<typeof ball>}} */(/** @type {unknown} */(createNetworkBall));
 const {nodes,edges,near}=share.graph??=ball();
 const reduced=view.matchMedia?.('(prefers-reduced-motion: reduce)');
 const projected=nodes.map(()=>({x:0,y:0,d:0}));
 const pulses=Array.from({length:PULSES},(_,i)=>({path:/** @type {number[]|null} */(null),born:.3+i*.35}));
 const origin=view.performance.now();
 /** @type {NetworkBallPhase} */
 let phase='empty';
 let last=origin,raf=0,width=0,height=0,dpr=1,yaw=0;
 let painted=false,introDone=false;
 /** @type {HTMLElement|undefined} */ let glyph;
 /** @type {Point|undefined} */ let errorPoint;
 /** @type {{kind:'opening'|'error'|'retry',start:number,end?:Point}|undefined} */ let transition;

 /** @param {Element|null|undefined} node @returns {Point|undefined} */
 const point=node=>{
  const box=node?.getBoundingClientRect(),bounds=element.getBoundingClientRect();
  if(!box?.width||!box.height||!bounds.width||!bounds.height)return;
  const sx=width/bounds.width,sy=height/bounds.height;
  return {x:(box.left+box.width/2-bounds.left)*sx,y:(box.top+box.height/2-bounds.top)*sy,width:box.width*sx,height:box.height*sy};
 };
 const caret=()=>options.target?.('opening')??undefined;
 const warning=()=>options.target?.('error')??undefined;
 /** @param {HTMLElement|undefined} node */
 const hideGlyph=node=>{
  if(glyph===node)return;
  glyph?.removeAttribute(morphAttribute);
  glyph=node;
  glyph?.setAttribute(morphAttribute,'');
 };
 const finish=()=>{transition=undefined;if(flight)flight.hidden=true;hideGlyph(undefined);};
 /** @param {string} mode */
 const show=mode=>{if(element.getAttribute(motionAttribute)!==mode)element.setAttribute(motionAttribute,mode);};
 const schedule=()=>{if(!raf)raf=view.requestAnimationFrame(draw);};
 const skipOpening=()=>{
  if(phase==='error')errorPoint=point(warning())??errorPoint;
  introDone=true;
  if(transition?.kind==='opening'){finish();schedule();}
 };
 /** @param {number} from */
 const walk=from=>{
  const path=[from];
  for(let index=0;index<5;index++){
   const at=nodes[path[path.length-1]],previous=path.length>1?nodes[path[path.length-2]]:null;
   const choices=near[path[path.length-1]].filter(j=>!path.includes(j)).map(j=>{
    const to=nodes[j];
    const direction=previous?(at.x-previous.x)*(to.x-at.x)+(at.y-previous.y)*(to.y-at.y)+(at.z-previous.z)*(to.z-at.z):0;
    return /** @type {const} */([j,direction+Math.random()*.02]);
   }).sort((a,b)=>b[1]-a[1]);
   if(!choices.length)break;
   path.push(choices[0][0]);
  }
  return path;
 };
 /** @param {number} cx @param {number} cy @param {number} time @param {boolean} daylight @param {number} opacity */
 const paintPulses=(cx,cy,time,daylight,opacity)=>{
  context.globalCompositeOperation=daylight?'source-over':'lighter';
  for(const pulse of pulses){
   if(time<pulse.born)continue;
   if(!pulse.path){
    const front=projected.map((p,i)=>/** @type {const} */([i,Math.hypot(p.x-cx,p.y-cy)])).filter(([i])=>projected[i].d>.72).sort((a,b)=>a[1]-b[1]).slice(0,20);
    pulse.path=walk(front[Math.floor(Math.random()*front.length)]?.[0]??0);
   }
   const path=pulse.path,end=path.length-1,head=(time-pulse.born)*PULSE_SPEED;
   if(head-TAIL>end){pulse.path=null;pulse.born=time+Math.random()*.8;continue;}
   if(end<1)continue;
   /** @param {number} value */
   const at=value=>{
    const index=Math.min(end-1,Math.floor(value)),fraction=value-index;
    const a=projected[path[index]],b=projected[path[index+1]];
    return {x:blend(a.x,b.x,fraction),y:blend(a.y,b.y,fraction),d:blend(a.d,b.d,fraction)};
   };
   for(let part=0;part<6;part++){
    const from=head-TAIL*(1-part/6),to=head-TAIL*(1-(part+1)/6);
    if(to<=0||from>=end)continue;
    const a=at(Math.max(0,from)),b=at(Math.min(end,to));
    const alpha=.9*opacity*((part+1)/6)**1.6*((a.d+b.d)/2)**3;
    context.strokeStyle=`rgba(${daylight?'184,100,47':'255,158,96'},${alpha})`;context.lineWidth=1.3;
    context.beginPath();context.moveTo(a.x,a.y);context.lineTo(b.x,b.y);context.stroke();
   }
  }
  context.globalCompositeOperation='source-over';
 };
 /** @param {number} now */
 function draw(now){
  raf=0;
  if(reduced?.matches)finish();
  const active=transition;
  const progress=active?clamp((now-active.start)/(active.kind==='opening'?1080:320)):0;
  if(active&&progress===1)finish();
  show(transition?.kind??(phase==='loading'?'waiting':'idle'));
  if(!transition&&phase!=='loading'){
   if(element.width!==1)element.width=1;
   if(element.height!==1)element.height=1;
   painted=false;return;
  }
  if(!width||!height)return;
  const pixelWidth=Math.round(width*dpr),pixelHeight=Math.round(height*dpr);
  if(element.width!==pixelWidth)element.width=pixelWidth;
  if(element.height!==pixelHeight)element.height=pixelHeight;
  context.setTransform(dpr,0,0,dpr,0,0);context.clearRect(0,0,width,height);

  const center=point(options.area?.())??{x:width/2,y:height/2,width,height};
  const time=reduced?.matches?0:(now-origin)/1000;
  const dt=reduced?.matches?0:Math.min(.05,(now-last)/1000);last=now;
  const radius=Math.min(center.width,center.height)*(options.radius??.17)*(1+.012*Math.sin(time*1.3)),focus=radius*3.2;
  const kind=transition?.kind;
  const fold=kind==='retry'?1-progress:kind?progress:0;
  const closing=ease(segment(fold,0,.47));
  const warningGlyph=kind==='error'?warning():undefined;
  const goal=kind==='opening'?point(caret()):kind==='error'?point(warningGlyph):transition?.end;
  if(kind==='opening'&&!goal){finish();show('idle');return;}
  if(kind==='error'){
   hideGlyph(warningGlyph);
   if(goal)errorPoint=goal;
  }
  const target=goal??center;
  const travel=ease(segment(fold,kind==='opening'?.44:0,.84));
  const x=blend(center.x,target.x,travel),y=blend(center.y,target.y,travel);
  const ballX=kind==='error'||kind==='retry'?x:center.x,ballY=kind==='error'||kind==='retry'?y:center.y;
  const half=blend(radius*.42,kind==='opening'?target.height/2:4,ease(segment(fold,.36,.72)));
  const dot=kind!=='opening',stemY=y-(dot?2.5*closing:0);
  yaw+=dt*.22*(1+6*closing);
  const cos=Math.cos(yaw),sin=Math.sin(yaw),pitch=-.32+.06*Math.sin(time*.4),cp=Math.cos(pitch),sp=Math.sin(pitch);
  for(const [index,node] of nodes.entries()){
   const x1=node.x*cos+node.z*sin,z1=-node.x*sin+node.z*cos,y2=node.y*cp-z1*sp,z2=node.y*sp+z1*cp;
   const scale=focus/(focus-z2*radius);
   const collapse=segment(fold-node.lag*.08,0,.42)**3;
   projected[index]={x:blend(ballX+x1*radius*scale,x,collapse),y:blend(ballY-y2*radius*scale,stemY-node.y*half,collapse),d:clamp((z2+1)/2)};
  }
  const daylight=options.daylight?.()??false,warm=segment(fold,.04,.32);
  const color=(daylight?GRAPHITE:WHITE).map((channel,index)=>Math.round(blend(channel,ORANGE[index],warm))).join(',');
  const wire=(1-segment(fold,.40,.51))*(kind==='error'?.48:1);
  context.lineCap='round';
  if(wire>0){
   for(const [a,b] of edges){
    const p=projected[a],q=projected[b],d=(p.d+q.d)/2;
    context.strokeStyle=`rgba(${color},${wire*(.06+.36*d**2.2+.4*closing)})`;context.lineWidth=.6+.5*d+closing;
    context.beginPath();context.moveTo(p.x,p.y);context.lineTo(q.x,q.y);context.stroke();
   }
   for(const p of projected){
    context.fillStyle=`rgba(${color},${wire*.9*p.d**1.8})`;
    context.beginPath();context.arc(p.x,p.y,Math.max(.05,(.6+1.2*p.d)*(1-closing)),0,Math.PI*2);context.fill();
   }
  }
  const pulseOpacity=1-segment(fold,0,.2);
  if(pulseOpacity>0)paintPulses(ballX,ballY,time,daylight,pulseOpacity*(kind==='error'?.48:1));
  const line=segment(fold,.34,.49);
  if(line>0&&kind==='opening'&&flight){
   // Both carets use the same CSS box and glow at the handoff.
   Object.assign(flight.style,{left:`${x-target.width/2}px`,top:`${stemY-half}px`,width:`${target.width}px`,height:`${2*half}px`,opacity:String(line)});
   flight.hidden=false;
  }else if(line>0){
   for(const [stroke,opacity] of [[8,.14],[4,.22],[2,.92]]){
    context.lineWidth=stroke;context.strokeStyle=`rgba(${ORANGE},${opacity*line})`;
    context.beginPath();context.moveTo(x,stemY-half);context.lineTo(x,stemY+half);context.stroke();
   }
   if(dot){
    const opacity=segment(fold,.40,.65)*line;
    context.fillStyle=`rgba(${ORANGE},${opacity})`;context.beginPath();context.arc(x,y+6,1.5,0,Math.PI*2);context.fill();
   }
  }
  painted=phase==='loading';
  if(transition||!reduced?.matches&&phase==='loading')schedule();
 }
 const size=()=>{
  const style=view.getComputedStyle(element);
  // Keep placement in fractional CSS pixels. Only the canvas bitmap is rounded.
  dpr=Math.min(2,view.devicePixelRatio||1);
  width=Number.parseFloat(style.width)||host.clientWidth;
  height=Number.parseFloat(style.height)||host.clientHeight;
  schedule();
 };
 const resize=new ResizeObserver(size);resize.observe(host);size();
 options.skip?.addEventListener('pointerdown',skipOpening,true);
 options.skip?.addEventListener('keydown',skipOpening,true);
 reduced?.addEventListener('change',schedule);
 return {
  update(next,opening,firstFrame){
   const previous=phase;
   if(next===previous&&(next!=='normal'||introDone||!firstFrame))return;
   const previousError=errorPoint;
   const wasPainting=painted;
   phase=next;finish();
   const start=view.performance.now();
   switch(next){
    case 'loading':
     if(previous==='error'&&previousError&&!reduced?.matches)transition={kind:'retry',start,end:previousError};
     break;
    case 'error':{
     introDone=true;
     const target=warning();errorPoint=point(target);
     if(previous==='loading'&&wasPainting&&errorPoint&&!reduced?.matches){
      hideGlyph(target??undefined);transition={kind:'error',start};
     }
     break;
    }
    case 'normal':
     if(firstFrame&&!introDone){
      introDone=true;
      const target=caret();
      if(opening&&!reduced?.matches&&point(target)){
       hideGlyph(target??undefined);transition={kind:'opening',start};
      }
     }
     break;
   }
   schedule();
  },
  destroy(){
   finish();view.cancelAnimationFrame(raf);resize.disconnect();
   options.skip?.removeEventListener('pointerdown',skipOpening,true);options.skip?.removeEventListener('keydown',skipOpening,true);
   reduced?.removeEventListener('change',schedule);
  },
 };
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
  let progress = { phase: 'waiting', ...say('Saving and handing over all projects…', '正在保存并接续所有工程…') }, targets = {}, targetVersion;
  const result = async value => {
    // A failure is shown on the step that was running, even to a page that never saw it.
    const failedPhase = ['rolled-back', 'error'].includes(value.phase) ? progress.failedPhase ?? progress.phase : undefined;
    progress = { ...value, attemptedVersion: targetVersion, ...(failedPhase ? { failedPhase } : {}), ...(['complete', 'rolled-back', 'error'].includes(value.phase) ? { finishedAt: Date.now() } : {}) };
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
    const releaseGuard = async () => {
      if (!guard || guard.exitCode !== null || guard.signalCode !== null) return;
      const exited = new Promise(resolve => guard.once('exit', resolve));
      guard.stdin.end(); await exited;
    };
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
      if (url.pathname === `/${token}`) { res.setHeader('Content-Type', 'text/html; charset=utf-8'); const { theme, locale } = await studioPreferences(); res.end(progressPage(token, client, theme, locale)); }
      else if (url.pathname === `/${token}/status`) {
        if (expected.has(client)) arrived.add(client);
        if (targets[client]) delivered.add(client);
        res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ ...progress, attemptedVersion: progress.attemptedVersion ?? targetVersion, fromVersion: request.currentVersion, redirect: targets[client] }));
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
    await result({ phase: 'installing', ...say('Projects saved. Installing the update…', '工程已保存，正在安装更新…') });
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
      const previousBinary = await resolveBinary(join(previous, 'package.json'));
      const { coUpdate } = await compatible(previousBinary, binary, request.currentVersion, prepared.version, controller.signal);
      let bridgeUpdated = false;
      try {
        if (coUpdate) {
          // The new CLI takes the DaVinci installation lease for its own transaction.
          await releaseGuard();
          await result({ phase: 'installing', ...say('Updating the DaVinci component as well…', '正在同步更新达芬奇组件…') });
          await coUpdateBridge(binary, previousBinary, controller.signal); bridgeUpdated = true;
        }
        await run(binary, ['--internal-software-update-health'], { signal: controller.signal });
        await result({ phase: 'reopening', ...say('Starting the new version and reopening projects…', '正在启动新版并重新打开工程…') });
        try { reopened = await reopen(location.packageJson, projects, controller.signal); }
        catch (error) { await stopCandidate(); throw error; }
      } catch (error) {
        // The CLI is about to roll back; give it back a DaVinci component it accepts.
        if (bridgeUpdated) await restoreBridge(previousBinary, controller.signal).catch(restore => { error.message += `; the previous DaVinci component could not be restored (${restore.message}). ${BRIDGE_REPAIR}`; });
        throw error;
      }
    });
    guard?.stdin.end();
    targets = reopened;
    const oldBackup = await json(join(request.directory, 'previous.json')).catch(() => null);
    await atomicJson(join(request.directory, 'previous.json'), { backup }).catch(() => {});
    if (oldBackup?.backup && dirname(oldBackup.backup) === dirname(location.entry) && /^\.cli-previous-[\da-f-]+$/.test(oldBackup.backup.split(/[\\/]/).at(-1))) await rm(oldBackup.backup, { recursive: true, force: true }).catch(() => {});
    await result({ phase: 'complete', ...say(`Updated to ${prepared.version}. Returning to your project.`, `已更新到 ${prepared.version}，正在返回工程。`), installedVersion: prepared.version });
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
        targets = await reopen(location.packageJson, projects); await result({ phase: 'rolled-back', ...say(`The update did not finish; the previous version was restored. ${error.message}`, `更新未完成，已恢复原版本。${chineseMessage(error.message)}`) });
      }
      catch (recovery) { await result({ phase: 'error', ...say(`The update did not finish. ${error.message}\nRestoring projects failed: ${recovery.message}\nRepair MotionHarness with your original install method; your project files are kept.`, `更新未完成。${chineseMessage(error.message)}\n恢复工程失败：${chineseMessage(recovery.message)}\n请使用原安装方式修复 MotionHarness，工程文件仍保留。`) }); }
    } else {
      await daemonRequest(request.daemon, '/daemon/software-update/abort').catch(() => {});
      for (const project of projects) for (const view of project.views) targets[view.id] = project.url + '#mh-resume=' + encodeURIComponent(JSON.stringify(view.state));
      await result({ phase: 'error', ...say(`The update was postponed: ${error.message}`, `更新已暂缓：${chineseMessage(error.message)}`) });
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
