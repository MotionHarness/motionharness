import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { access, mkdir, readFile, writeFile, rename, rm, rmdir, readdir, stat, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { assert } from './core/errors.js';
import { fileDigest, sha256 } from './core/hash.js';
import { finishNativeInstall, publishNativeFiles, readNativeFile, nativeFileState, type NativeChange } from './native-transaction.js';
import { prepareRegisteredForwarder, restoreRegisteredForwarder, type LegacyForwarder } from './legacy-entries.js';
import { readSidebarGuideDocument } from './sidebar-guide.js';
import { prepareOfxPermissions } from './native-permissions.js';
import { bridgeLocale, bridgeName, bridgeText, bridgeEnglishCatalog } from './i18n.js';

type OwnedFile = { path: string; sha256: string; mode?: number };
type EntryState = { automaticAttachment: false; ofx: string; statusHelper?: string; reason?: string };
export type NativeManifest = { version: 1; files: OwnedFile[]; entry: EntryState; nativeConfig?: string; statusExecutable?: string; legacyForwarder?: LegacyForwarder };
type DesiredFile = { path: string; bytes: string | Buffer; mode: number };
export type NativeInstallOptions = { cliPath: string; componentRoot: string; configRoot: string; workspace: string; activationToken?: string; requireComplete?: boolean };
const statusAppName = 'MotionHarnessBridge.app';
const statusAppBinary = join('Contents', 'MacOS', 'MotionHarnessBridge');
const recordPath = (root: string) => join(root, 'native-install.json');
async function previous(root: string): Promise<NativeManifest> {
  return readFile(recordPath(root), 'utf8').then(JSON.parse).catch(error => { if (error.code !== 'ENOENT') throw error; return { version: 1, files: [], entry: { automaticAttachment: false, ofx: 'unavailable' } }; });
}
export async function nativeStatus(configRoot: string) {
  const manifest = await previous(configRoot);
  const matches = async (file: OwnedFile | undefined) => Boolean(file && await fileDigest(file.path).then(async actual => actual === file.sha256
    && (process.platform === 'win32' || file.mode === undefined || ((await stat(file.path)).mode & 0o777) === file.mode), () => false));
  // Older installations record only the bare executable. New records explicitly
  // identify their active helper so retained user edits cannot select an old app.
  const helperPath = manifest.statusExecutable ?? join(configRoot, 'bin/HotionHarnessStatus');
  const applicationRoot = join(configRoot, 'bin', statusAppName);
  const application = helperPath === join(applicationRoot, statusAppBinary);
  const helper = manifest.files.find(file => file.path === helperPath);
  const applicationFiles = application ? manifest.files.filter(file => file.path.startsWith(applicationRoot + '/')) : [];
  const applicationComplete = !application || applicationFiles.some(file => file.path === join(applicationRoot, 'Contents/Info.plist'))
    && (await Promise.all(applicationFiles.map(matches))).every(Boolean);
  const helperInstalled = manifest.entry.statusHelper === 'installed' && await matches(helper) && applicationComplete;
  const names = [['编辑工程.py', 'Edit project.py'], ['更新到达芬奇.py', 'Update in DaVinci Resolve.py']];
  const menusInstalled = helperInstalled && (await Promise.all(names.map(async alternatives =>
    (await Promise.all(manifest.files.filter(file => alternatives.includes(basename(file.path))).map(matches))).some(Boolean)))).every(Boolean);
  const pluginFiles = manifest.files.filter(file => file.path.split(/[\\/]/).includes('HotionHarness.ofx.bundle'));
  const pluginInstalled = manifest.entry.ofx === 'manual-attachment' && pluginFiles.length > 0 && (await Promise.all(pluginFiles.map(matches))).every(Boolean);
  return { automaticAttachment: false, menusInstalled, statusHelper: helperInstalled ? 'installed' : manifest.entry.statusHelper === 'installed' ? 'needs-repair' : 'unavailable',
    ofx: pluginInstalled ? 'manual-attachment' : 'not-installed', restoration: menusInstalled ? 'menu-available; native-attachment-unavailable' : 'native-entry-unavailable',
    ...(!menusInstalled && manifest.entry.statusHelper === 'installed' ? { reason: '原生入口文件缺失、内容或权限已改变，请运行安装命令修复。' } : {}) };
}
async function publish(path: string, bytes: string | Buffer, mode = 0o600) {
  await mkdir(dirname(path), { recursive: true });
  const pending = `${path}.${randomUUID()}.pending`;
  try { await writeFile(pending, bytes, { flag: 'wx', mode }); await rename(pending, path); }
  finally { await rm(pending, { force: true }); }
}
async function toolPath(command: string) {
  const candidates = isAbsolute(command) ? [command] : (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(directory => resolve(directory, command));
  for (const candidate of candidates) {
    try { await access(candidate, constants.X_OK); if ((await stat(candidate)).isFile()) return candidate; } catch { /* Report missing tools through doctor. */ }
  }
  return undefined;
}

// npm's public launcher survives platform-package moves during an upgrade.
// Never discover executables from the media/project or Resolve's current PATH.
async function cliLauncher(cliPath: string) {
  const packageJson = process.env.MH_NPM_PACKAGE_JSON;
  if (!packageJson || !isAbsolute(packageJson)) return undefined;
  const pkg = JSON.parse(await readFile(packageJson, 'utf8'));
  if (pkg.name !== '@motionharness/cli' || typeof pkg.bin?.mh !== 'string') return undefined;
  const script = resolve(dirname(packageJson), pkg.bin.mh);
  if (!script.startsWith(dirname(packageJson) + '/') || !(await stat(script)).isFile()) return undefined;
  // The wrapper provided this package location to the current native CLI.
  assert(isAbsolute(cliPath), 'INSTALL_CONFLICT', 'CLI 路径必须是绝对路径。');
  return { executable: process.execPath, script };
}

/** Called under the CLI's exclusive installation lease; only refresh connection
 * files. Do not reinstall OFX, touch media associations or require a host restart. */
export async function repairNativeConnection(options: NativeInstallOptions) {
  await finishNativeInstall(options.configRoot);
  const record = await readNativeFile(recordPath(options.configRoot));
  assert(record, 'INSTALL_MISSING', '桥接安装记录缺失，请运行 mh bridge davinci install。');
  const manifest: NativeManifest = JSON.parse(record.bytes.toString('utf8'));
  assert(manifest.nativeConfig, 'INSTALL_MISSING', '桥接配置缺失，请运行 mh bridge davinci install。');
  const config = await readNativeFile(manifest.nativeConfig);
  assert(config, 'INSTALL_MISSING', '桥接配置缺失，请运行 mh bridge davinci install。');
  const saved = manifest.files.find(file => file.path === manifest.nativeConfig);
  assert(saved?.sha256 === 'sha256:' + config.sha256 && (saved.mode === undefined || saved.mode === config.mode),
    'INSTALL_CONFLICT', '桥接配置已被修改，未覆盖。请检查配置后重新安装组件。');
  const value = JSON.parse(config.bytes.toString('utf8'));
  const launcher = await cliLauncher(options.cliPath);
  const tools = { ...value.tools, node: process.execPath };
  const toolDirectories = [...new Set(Object.values(tools).filter((path): path is string => typeof path === 'string' && isAbsolute(path)).map(dirname))];
  const bytes = JSON.stringify({ ...value, cliPath: options.cliPath, ...(launcher ? { cliLauncher: launcher } : {}), tools, toolDirectories }, null, 2) + '\n';
  const toolchainPath = join(options.configRoot, 'toolchain.json');
  const toolchain = await readNativeFile(toolchainPath), savedTools = manifest.files.find(file => file.path === toolchainPath);
  assert(toolchain && savedTools?.sha256 === 'sha256:' + toolchain.sha256
    && (savedTools.mode === undefined || savedTools.mode === toolchain.mode), 'INSTALL_CONFLICT', '桥接工具配置已被修改，未覆盖。');
  const changes: NativeChange[] = [
    { path: manifest.nativeConfig, bytes, mode: config.mode, expectedBefore: nativeFileState(config) },
    { path: toolchainPath, bytes: JSON.stringify({ schemaVersion: 1, tools, toolDirectories }, null, 2) + '\n', mode: toolchain.mode, expectedBefore: nativeFileState(toolchain) },
  ];
  for (const change of changes) manifest.files = manifest.files.map(file => file.path === change.path
    ? { ...file, sha256: 'sha256:' + sha256(change.bytes!), mode: change.mode } : file);
  changes.push({ path: recordPath(options.configRoot), bytes: JSON.stringify(manifest), mode: record.mode, expectedBefore: nativeFileState(record) });
  await publishNativeFiles(options.configRoot, changes);
  return { repaired: true, restartResolveRequired: false };
}

async function bundleFiles(source: string, destination: string, executable?: string): Promise<DesiredFile[]> {
  const files: DesiredFile[] = [];
  for (const item of await readdir(source, { withFileTypes: true })) {
    const path = join(source, item.name), output = join(destination, item.name);
    assert(!item.isSymbolicLink(), 'INSTALL_CONFLICT', '原生安装资源不能包含符号链接。');
    if (item.isDirectory()) files.push(...await bundleFiles(path, output, executable));
    else {
      assert(item.isFile(), 'INSTALL_CONFLICT', '原生安装资源只能包含普通文件。');
      files.push({ path: output, bytes: await readFile(path), mode: output === executable || (await stat(path)).mode & 0o111 ? 0o755 : 0o644 });
    }
  }
  return files;
}

export async function installNative(options: NativeInstallOptions) {
  assert(!options.requireComplete || process.platform === 'darwin', 'PLATFORM_UNSUPPORTED', '包含菜单、小窗口与 OFX 的桥接安装目前只支持 macOS。');
  assert(!options.requireComplete || process.getuid?.() !== 0, 'INSTALL_AS_USER', '请以普通用户运行 mh bridge davinci install；需要系统权限时会单独请求授权。');
  await finishNativeInstall(options.configRoot);
  const previousRecord = await readFile(recordPath(options.configRoot)).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  const old: NativeManifest = previousRecord ? JSON.parse(previousRecord.toString('utf8'))
    : { version: 1, files: [], entry: { automaticAttachment: false, ofx: 'unavailable' } };
  const oldByPath = new Map(old.files.map(file => [file.path, file]));
  const expectedRecord = previousRecord ? { sha256: sha256(previousRecord), mode: (await stat(recordPath(options.configRoot))).mode & 0o777 } : null;
  const validated = new Map<string, { sha256: string; mode: number } | null>();
  const locale = bridgeLocale(), label = bridgeName(locale);
  const scriptsRoot = process.env.MH_DAVINCI_SCRIPTS_DIR ?? (process.platform === 'darwin'
    ? join(homedir(), 'Library/Application Support/Blackmagic Design/DaVinci Resolve/Fusion/Scripts/Utility', label)
    : process.platform === 'win32' ? join(process.env.APPDATA ?? homedir(), 'Blackmagic Design/DaVinci Resolve/Support/Fusion/Scripts/Utility', label)
    : join(homedir(), '.local/share/DaVinciResolve/Fusion/Scripts/Utility', label));
  const nativeConfig = process.env.MH_DAVINCI_NATIVE_CONFIG ?? (process.platform === 'darwin'
    ? join(homedir(), 'Library/Application Support/Hotion Harness/bridge/davinci/native-entry.json') : join(options.configRoot, 'native-entry.json'));
  const template = await readFile(join(options.componentRoot, 'resources/menu-entry.py'), 'utf8');
  const helper = join(options.componentRoot, 'resources/HotionHarnessStatus');
  const application = join(options.componentRoot, 'resources', statusAppName);
  const resourceInfo = async (path: string) => process.platform === 'darwin' ? lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; }) : null;
  const applicationInfo = await resourceInfo(application);
  assert(!applicationInfo || applicationInfo.isDirectory(), 'INSTALL_CONFLICT', '状态窗口应用必须是普通目录。');
  const helperInfo = applicationInfo ? null : await resourceInfo(helper);
  assert(!helperInfo || helperInfo.isFile(), 'INSTALL_CONFLICT', '状态窗口资源必须是普通可执行文件。');
  const statusExecutable = applicationInfo ? join(options.configRoot, 'bin', statusAppName, statusAppBinary)
    : helperInfo ? join(options.configRoot, 'bin/HotionHarnessStatus') : undefined;
  const tools = { node: process.execPath, pnpm: await toolPath(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'),
    ffmpeg: await toolPath(process.env.MH_FFMPEG ?? 'ffmpeg'), ffprobe: await toolPath(process.env.MH_FFPROBE ?? 'ffprobe') };
  const toolDirectories = [...new Set(Object.values(tools).filter((path): path is string => Boolean(path)).map(dirname))];
  const toolchain = { schemaVersion: 1, tools, toolDirectories };
  const desired: DesiredFile[] = [];
  const translationsPath = join(options.configRoot, 'i18n/en.json');
  desired.push({ path: translationsPath, bytes: JSON.stringify(bridgeEnglishCatalog), mode: 0o644 });
  const guideNames = ['index.html', 'en.html'];
  const guideDirectory = join(options.componentRoot, 'resources/sidebar-help');
  const guideAvailable = (await Promise.all(guideNames.map(name =>
    lstat(join(guideDirectory, name)).then(info => info.isFile(), error => { if (error.code === 'ENOENT') return false; throw error; })))).every(Boolean);
  const sidebarGuidePath = guideAvailable ? join(options.configRoot, 'help/sidebar', locale === 'en' ? 'en.html' : 'index.html') : undefined;
  if (guideAvailable) for (const name of guideNames) desired.push({
    path: join(options.configRoot, 'help/sidebar', name), bytes: await readSidebarGuideDocument(join(guideDirectory, name)), mode: 0o644,
  });
  if (applicationInfo) {
    desired.push(...await bundleFiles(application, join(options.configRoot, 'bin', statusAppName), statusExecutable));
    assert(desired.some(file => file.path === statusExecutable)
      && desired.some(file => file.path === join(options.configRoot, 'bin', statusAppName, 'Contents/Info.plist')),
    'INSTALL_CONFLICT', '状态窗口应用缺少可执行文件或 Info.plist。');
  } else if (statusExecutable) desired.push({ path: statusExecutable, bytes: await readFile(helper), mode: 0o755 });
  desired.push({ path: join(options.configRoot, 'toolchain.json'), bytes: JSON.stringify(toolchain, null, 2) + '\n', mode: 0o600 });
  const launcher = await cliLauncher(options.cliPath);
  desired.push({ path: nativeConfig, bytes: JSON.stringify({ schemaVersion: 1, ofxSourceProtocol: 1, ofxManagementProtocol: 1, ofxSelectionReviewProtocol: 1, cliPath: options.cliPath, ...(launcher ? { cliLauncher: launcher } : {}), workspace: options.workspace,
    bridgeDirectory: dirname(options.configRoot), tools, toolDirectories, locale, translationsPath, ...(sidebarGuidePath ? { sidebarGuidePath } : {}), ...(statusExecutable ? { statusExecutable } : {}) }, null, 2) + '\n', mode: 0o600 });
  for (const [label, action] of statusExecutable ? [['编辑工程', 'edit'], ['更新到达芬奇', 'update']] : []) {
    desired.push({ path: join(scriptsRoot, `${bridgeText(label!, locale)}.py`), bytes: template.replaceAll('__HOTION_ACTION_JSON__', JSON.stringify(action)).replaceAll('__HOTION_CONFIG_PATH_JSON__', JSON.stringify(nativeConfig)).replaceAll('__HOTION_STATUS_PATH_JSON__', JSON.stringify(statusExecutable)), mode: 0o600 });
  }
  const registeredForwarder = await prepareRegisteredForwarder(options, old, statusExecutable, nativeConfig);
  if (registeredForwarder) desired.push(registeredForwarder.file);
  // A package without the platform binary must never claim an installed OFX.
  const bundle = join(options.componentRoot, 'resources', 'HotionHarness.ofx.bundle');
  const bundleInfo = process.platform === 'darwin' ? await lstat(bundle).catch(error => { if (error.code === 'ENOENT') return null; throw error; }) : null;
  assert(!bundleInfo || bundleInfo.isDirectory(), 'INSTALL_CONFLICT', 'OFX 安装资源必须是普通目录。');
  const pluginRoot = process.env.MH_DAVINCI_OFX_DIR ?? (process.platform === 'darwin' ? '/Library/OFX/Plugins' : undefined);
  const pluginFiles = bundleInfo && pluginRoot ? await bundleFiles(bundle, join(pluginRoot, 'HotionHarness.ofx.bundle')) : [];
  if (options.requireComplete) {
    assert(applicationInfo && pluginFiles.some(file => file.path.endsWith('/Contents/MacOS/HotionHarness.ofx'))
      && pluginFiles.some(file => file.path.endsWith('/Contents/Info.plist')),
    'NATIVE_PACKAGE_INCOMPLETE', '组件包缺少小窗口或侧栏 OFX，未激活不完整安装。请使用包含原生入口的完整安装包。');
  }
  const entry: EntryState = { automaticAttachment: false, ofx: 'not-installed', statusHelper: statusExecutable ? 'installed' : 'unavailable',
    reason: !statusExecutable ? '此组件包未包含当前平台的菜单状态窗口文件。' : bundleInfo && !pluginRoot ? '尚未配置实验性 OFX 安装目录。' : undefined };
  const validate = async (files: DesiredFile[]) => {
    for (const file of files) {
      const existing = await fileDigest(file.path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (!existing) { validated.set(file.path, null); continue; }
      const recorded = oldByPath.get(file.path), expected = 'sha256:' + sha256(file.bytes);
      assert(existing === recorded?.sha256 || existing === expected, 'INSTALL_CONFLICT', '安装路径包含非本组件文件或用户修改，未覆盖。', { path: file.path });
      if (process.platform !== 'win32' && recorded?.mode !== undefined) assert(((await stat(file.path)).mode & 0o777) === recorded.mode,
        'INSTALL_CONFLICT', '用户修改了安装文件权限，未覆盖。', { path: file.path });
      validated.set(file.path, { sha256: existing.slice('sha256:'.length), mode: (await stat(file.path)).mode & 0o777 });
    }
  };
  await validate(desired);
  if (options.requireComplete && pluginRoot) {
    // Check ownership before requesting authorization whenever files are readable.
    try { await validate(pluginFiles); }
    catch (error) { if (!['EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
    await prepareOfxPermissions(options.componentRoot, pluginRoot, pluginFiles.map(file => dirname(file.path)));
  }
  let pluginAccessible = true;
  try { await validate(pluginFiles); }
  catch (error) {
    if (options.requireComplete) throw error;
    if (!['EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    pluginAccessible = false;
  }
  const removed: string[] = [], retained: string[] = [];
  const apply = async (includePlugin: boolean) => {
    const owned = new Map(old.files.map(file => [file.path, file]));
    const changes: NativeChange[] = [...desired, ...(includePlugin ? pluginFiles : [])].map(file => ({ ...file, expectedBefore: validated.get(file.path) }));
    const requiredPaths = new Set([...desired, ...pluginFiles].map(file => file.path));
    if (!includePlugin) for (const file of old.files) {
      if (file.path.split(/[\\/]/).includes('HotionHarness.ofx.bundle')) requiredPaths.add(file.path);
    }
    removed.length = 0; retained.length = 0;
    for (const file of old.files.filter(file => !requiredPaths.has(file.path))) {
      const actual = await fileDigest(file.path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (!actual) { owned.delete(file.path); continue; }
      if (actual !== file.sha256 || process.platform !== 'win32' && file.mode !== undefined && ((await stat(file.path)).mode & 0o777) !== file.mode) { retained.push(file.path); continue; }
      changes.push({ path: file.path, bytes: null, expectedBefore: { sha256: actual.slice('sha256:'.length), mode: (await stat(file.path)).mode & 0o777 } }); owned.delete(file.path); removed.push(file.path);
    }
    for (const file of changes) if (file.bytes !== null) owned.set(file.path, { path: file.path,
      sha256: 'sha256:' + sha256(file.bytes), mode: file.mode ?? 0o600 });
    entry.ofx = includePlugin && pluginFiles.length ? 'manual-attachment' : 'not-installed';
    if (includePlugin && pluginFiles.length) entry.reason = undefined;
    else if (bundleInfo && pluginRoot) entry.reason = `无法写入 OFX 目录 ${pluginRoot}；原文件保留，脚本菜单仍可使用。`;
    changes.push({ path: recordPath(options.configRoot), bytes: JSON.stringify({ version: 1, files: [...owned.values()], entry, nativeConfig, ...(statusExecutable ? { statusExecutable } : {}), ...(registeredForwarder ? { legacyForwarder: registeredForwarder.record } : {}) }), mode: 0o600, expectedBefore: expectedRecord });
    return publishNativeFiles(options.configRoot, changes, options.activationToken);
  };
  try { await apply(pluginAccessible); }
  catch (error) {
    if (options.requireComplete) throw error;
    const failure = error as NodeJS.ErrnoException;
    const within = (child: string, parent: string) => child === parent || child.startsWith(parent + '/');
    const failedPath = typeof failure.path === 'string' ? resolve(failure.path) : undefined;
    const pluginPath = pluginRoot ? resolve(pluginRoot) : undefined;
    // mkdir can fail at a missing system parent (for example /Library/OFX),
    // before reaching Plugins. Only waive an ancestor exclusive to the OFX;
    // a shared parent containing required menus/configuration must still fail.
    const optionalPath = failedPath && pluginPath && (within(failedPath, pluginPath)
      || within(pluginPath, failedPath) && !desired.some(file => within(resolve(file.path), failedPath)));
    if (!pluginAccessible || !['EACCES', 'EPERM', 'EROFS'].includes(failure.code ?? '') || !optionalPath) throw error;
    // Staging failed, or the complete transaction rolled back. Retry without
    // the optional OFX files; never keep a partially replaced bundle.
    await apply(false);
  }
  // Resolve lists directory names as menu groups. Remove only empty retired
  // brand groups; customized scripts and unrelated directories stay in place.
  const retiredGroups = ['Hotion Harness', 'Motion Harness', 'Motion Harness 桥接组件', 'Motion Harness Bridge Component', 'MotionHarness', 'MotionHarness 桥接组件', 'MotionHarness Bridge Component'];
  for (const directory of new Set(removed.map(dirname))) {
    if (directory === scriptsRoot || !retiredGroups.includes(basename(directory)) || basename(dirname(directory)) !== 'Utility') continue;
    await rmdir(directory).catch(error => { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EACCES', 'EPERM'].includes(error.code)) throw error; });
  }
  return { installed: true, complete: Boolean(statusExecutable && pluginFiles.length && entry.ofx === 'manual-attachment'),
    restartResolveRequired: entry.ofx === 'manual-attachment', scripts: scriptsRoot, nativeConfig, removed, retained,
    entry: { ...entry, menusInstalled: Boolean(statusExecutable) } };
}

export async function uninstallNative({ configRoot }: { configRoot: string }) {
  await finishNativeInstall(configRoot);
  const legacyForwarder = await restoreRegisteredForwarder(configRoot);
  const manifest = await previous(configRoot), retained: OwnedFile[] = [], removed: string[] = [];
  for (const file of manifest.files) {
    const actual = await fileDigest(file.path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!actual) continue;
    if (actual !== file.sha256 || process.platform !== 'win32' && file.mode !== undefined && ((await stat(file.path)).mode & 0o777) !== file.mode) { retained.push(file); continue; }
    await rm(file.path); removed.push(file.path);
  }
  await publish(recordPath(configRoot), JSON.stringify({ ...manifest, files: retained }));
  return { installed: false, removed, retained: retained.map(file => file.path), associationsPreserved: true, legacyForwarder };
}
