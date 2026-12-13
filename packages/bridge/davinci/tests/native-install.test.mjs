import test from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { installNative, nativeStatus, repairNativeConnection, uninstallNative } from '../dist/native-install.js';
import { finishNativeInstall, publishNativeFiles } from '../dist/native-transaction.js';
import { fixture, withEnv } from './helpers.mjs';

const mac = { skip: process.platform !== 'darwin' };
const macNonRoot = { skip: process.platform !== 'darwin' || process.getuid?.() === 0 };
const nonWinNonRoot = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const menuTemplate = 'action=__HOTION_ACTION_JSON__\nconfig=__HOTION_CONFIG_PATH_JSON__\nhelper=__HOTION_STATUS_PATH_JSON__\n';

async function txSetup(t) {
  const f = await fixture(t), root = join(f.root, 'native-transaction'); await mkdir(root);
  const helper = join(root, 'helper'), obsolete = join(root, 'obsolete'), added = join(root, 'new-menu');
  await writeFile(helper, 'old helper'); await chmod(helper, 0o755); await writeFile(obsolete, 'old menu');
  await writeFile(join(root, 'installation.json'), JSON.stringify({ manifestSha256: 'same-version', nativeTransactionToken: randomUUID() }));
  return { root, helper, obsolete, added, changes: [{ path: helper, bytes: 'new helper', mode: 0o755 }, { path: added, bytes: 'new menu', mode: 0o600 }, { path: obsolete, bytes: null }] };
}
async function noScratch(root) { assert(!(await readdir(root)).some(p => p.startsWith('.hotion-install-') || p === 'native-install.pending.json')); }

test('staged publication denied before commit keeps all old native files', nonWinNonRoot, async t => {
  const f = await txSetup(t), protectedDir = join(f.root, 'protected'); await mkdir(protectedDir);
  const config = join(protectedDir, 'config'); await writeFile(config, 'old config'); await chmod(protectedDir, 0o555);
  try { await assert.rejects(publishNativeFiles(f.root, [...f.changes, { path: config, bytes: 'new config' }]), { code: 'EACCES' }); }
  finally { await chmod(protectedDir, 0o755); }
  assert.equal(await readFile(f.helper, 'utf8'), 'old helper'); assert.equal(await readFile(f.obsolete, 'utf8'), 'old menu');
  assert.equal(await readFile(config, 'utf8'), 'old config'); await assert.rejects(access(f.added), { code: 'ENOENT' });
  await noScratch(f.root); await noScratch(protectedDir);
});
test('repair restores published files if component activation never happened, including same-version repair', async t => {
  const f = await txSetup(t); await publishNativeFiles(f.root, f.changes, randomUUID());
  assert.equal(await readFile(f.helper, 'utf8'), 'new helper'); await assert.rejects(access(f.obsolete), { code: 'ENOENT' });
  assert.deepEqual(await finishNativeInstall(f.root), { recovered: true, committed: false });
  assert.equal(await readFile(f.helper, 'utf8'), 'old helper'); assert.equal((await stat(f.helper)).mode & 0o777, 0o755);
  assert.equal(await readFile(f.obsolete, 'utf8'), 'old menu'); await assert.rejects(access(f.added), { code: 'ENOENT' }); await noScratch(f.root);
});
test('confirmed activation retains new native files and repeated cleanup is safe', async t => {
  const f = await txSetup(t), token = randomUUID(); await publishNativeFiles(f.root, f.changes, token);
  await writeFile(join(f.root, 'installation.json'), JSON.stringify({ manifestSha256: 'same-version', nativeTransactionToken: token }));
  assert.deepEqual(await finishNativeInstall(f.root), { recovered: true, committed: true }); assert.deepEqual(await finishNativeInstall(f.root), { recovered: false });
  assert.equal(await readFile(f.helper, 'utf8'), 'new helper'); assert.equal(await readFile(f.added, 'utf8'), 'new menu');
  await assert.rejects(access(f.obsolete), { code: 'ENOENT' }); await noScratch(f.root);
});
test('interrupted installation recovery preserves external edits and retains the original backup', async t => {
  const f = await txSetup(t); await publishNativeFiles(f.root, f.changes, randomUUID()); await writeFile(f.helper, 'user edit');
  await assert.rejects(finishNativeInstall(f.root), { code: 'INSTALL_RECOVERY_REQUIRED' }); assert.equal(await readFile(f.helper, 'utf8'), 'user edit');
  const change = JSON.parse(await readFile(join(f.root, 'native-install.pending.json'), 'utf8')).changes.find(c => c.path === f.helper);
  assert.equal(await readFile(change.backup, 'utf8'), 'old helper'); assert.equal(await readFile(f.obsolete, 'utf8'), 'old menu');
  await assert.rejects(access(f.added), { code: 'ENOENT' });
  await writeFile(f.helper, 'new helper'); await finishNativeInstall(f.root); assert.equal(await readFile(f.helper, 'utf8'), 'old helper'); await noScratch(f.root);
});
test('validated state cannot be replaced by a later user edit during preparation', async t => {
  const f = await txSetup(t); await writeFile(f.helper, 'user edit before staging');
  await assert.rejects(publishNativeFiles(f.root, [{ path: f.helper, bytes: 'new helper', mode: 0o755, expectedBefore: { sha256: 'not-the-current-user-edit', mode: 0o755 } }]), { code: 'INSTALL_CONFLICT' });
  assert.equal(await readFile(f.helper, 'utf8'), 'user edit before staging'); await noScratch(f.root);
});
test('an interrupted journal preparation never masquerades as a published transaction', async t => {
  const f = await txSetup(t), unfinished = join(f.root, `.native-install-${randomUUID()}.writing`); await writeFile(unfinished, '{"version":1,"changes":[');
  assert.deepEqual(await finishNativeInstall(f.root), { recovered: false }); assert.equal(await readFile(f.helper, 'utf8'), 'old helper');
  await publishNativeFiles(f.root, f.changes); assert.equal(await readFile(f.helper, 'utf8'), 'new helper');
  assert.equal(await readFile(unfinished, 'utf8'), '{"version":1,"changes":['); await assert.rejects(access(join(f.root, 'native-install.pending.json')), { code: 'ENOENT' });
});

async function installFixture(t, name = 'install', { ofxDir, entryName = 'entry.json' } = {}) {
  const f = await fixture(t), root = join(f.root, name), resources = join(root, 'component/resources');
  await mkdir(resources, { recursive: true });
  await writeFile(join(resources, 'menu-entry.py'), menuTemplate);
  const configPath = join(root, entryName);
  withEnv(t, { MH_DAVINCI_SCRIPTS_DIR: join(root, 'menus'), MH_DAVINCI_OFX_DIR: ofxDir ?? join(root, 'ofx'), MH_DAVINCI_NATIVE_CONFIG: configPath });
  const options = { cliPath: '/fixture/mh', componentRoot: join(root, 'component'), configRoot: join(root, 'config'), workspace: f.bridge.store.root };
  const app = join(resources, 'MotionHarnessBridge.app'), installedApp = join(options.configRoot, 'bin/MotionHarnessBridge.app');
  const executable = join(installedApp, 'Contents/MacOS/MotionHarnessBridge'), plist = join(installedApp, 'Contents/Info.plist');
  const bare = join(options.configRoot, 'bin/HotionHarnessStatus');
  async function addApplication() {
    await mkdir(join(app, 'Contents/MacOS'), { recursive: true });
    await writeFile(join(app, 'Contents/MacOS/MotionHarnessBridge'), '#!/bin/sh\n# app helper\nexit 0\n');
    await writeFile(join(app, 'Contents/Info.plist'), '<plist><dict><key>CFBundleIdentifier</key><string>com.hotionharness.bridge.status</string><key>LSUIElement</key><true/></dict></plist>');
  }
  return { root, resources, options, configPath, app, executable, plist, bare, addApplication };
}

test('native installation reports missing optional binaries and owns executable modes without overwriting customizations', mac, async t => {
  const f = await installFixture(t, 'install', { entryName: 'native-entry.json' });
  const missing = await installNative(f.options);
  assert.equal(missing.entry.ofx, 'not-installed'); assert.equal(missing.entry.statusHelper, 'unavailable');
  assert.deepEqual(await nativeStatus(f.options.configRoot), { automaticAttachment: false, menusInstalled: false, statusHelper: 'unavailable', ofx: 'not-installed', restoration: 'native-entry-unavailable' });
  const tools = JSON.parse(await readFile(join(f.options.configRoot, 'toolchain.json'), 'utf8'));
  assert.equal(tools.tools.node, process.execPath); assert(!Object.hasOwn(tools, 'environment')); assert(tools.toolDirectories.every(path => path.startsWith('/')));
  await writeFile(join(f.resources, 'HotionHarnessStatus'), '#!/bin/sh\nexit 0\n');
  const menuOnly = await installNative(f.options);
  assert.equal(menuOnly.entry.menusInstalled, true); assert.equal(menuOnly.entry.ofx, 'not-installed'); assert.equal(menuOnly.entry.reason, undefined);
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true); await assert.rejects(stat(join(f.root, 'ofx')), { code: 'ENOENT' });
  const bundle = join(f.resources, 'HotionHarness.ofx.bundle/Contents/MacOS'); await mkdir(bundle, { recursive: true });
  await writeFile(join(bundle, 'HotionHarness.ofx'), 'fixture binary'); await chmod(join(bundle, 'HotionHarness.ofx'), 0o755);
  const installed = await installNative(f.options);
  assert.equal(installed.entry.ofx, 'manual-attachment'); assert.equal(installed.entry.automaticAttachment, false);
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
  await rm(join(f.root, 'menus/编辑工程.py')); assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, false);
  await installNative(f.options); assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
  const config = JSON.parse(await readFile(f.configPath, 'utf8'));
  assert.equal(config.ofxSourceProtocol, 1); assert.equal(config.ofxSelectionReviewProtocol, 1); assert.equal(config.ofxManagementProtocol, 1);
  assert.equal(config.statusExecutable, f.bare);
  await assert.rejects(stat(join(f.root, 'menus/管理所选片段.py')), { code: 'ENOENT' });
  assert.equal((await stat(config.statusExecutable)).mode & 0o777, 0o755);
  assert.equal((await stat(join(f.root, 'ofx/HotionHarness.ofx.bundle/Contents/MacOS/HotionHarness.ofx'))).mode & 0o777, 0o755);
  await chmod(config.statusExecutable, 0o700);
  assert.equal((await nativeStatus(f.options.configRoot)).statusHelper, 'needs-repair');
  await assert.rejects(installNative(f.options), { code: 'INSTALL_CONFLICT' });
  assert((await uninstallNative(f.options)).retained.includes(config.statusExecutable));
});

test('repair with a portable package removes obsolete owned native menus and retains user edits', mac, async t => {
  const f = await installFixture(t, 'portable-repair', { entryName: 'native-entry.json' });
  await writeFile(join(f.resources, 'HotionHarnessStatus'), '#!/bin/sh\nexit 0\n');
  await installNative(f.options);
  const retired = join(f.root, 'menus/管理所选片段.py'); await writeFile(retired, 'old managed menu');
  const manifestPath = join(f.options.configRoot, 'native-install.json'); const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.files.push({ path: retired, sha256: 'sha256:' + createHash('sha256').update('old managed menu').digest('hex') });
  await writeFile(manifestPath, JSON.stringify(manifest));
  const edited = join(f.root, 'menus/更新到达芬奇.py'); await writeFile(edited, '# user customization\n');
  await rm(join(f.resources, 'HotionHarnessStatus'));
  const result = await installNative(f.options);
  assert(result.removed.includes(retired)); await assert.rejects(stat(retired), { code: 'ENOENT' });
  assert.equal(result.entry.menusInstalled, false); assert(result.retained.includes(edited));
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, false);
  for (const path of [join(f.root, 'menus/编辑工程.py'), f.bare]) { assert(result.removed.includes(path)); await assert.rejects(stat(path), { code: 'ENOENT' }); }
  assert.equal(await readFile(edited, 'utf8'), '# user customization\n');
  assert.equal(JSON.parse(await readFile(f.configPath, 'utf8')).statusExecutable, undefined);
});

test('optional OFX permission failure preserves every old bundle file while upgrading menus', macNonRoot, async t => {
  const f = await installFixture(t, 'ofx-fallback'), bundle = join(f.resources, 'HotionHarness.ofx.bundle/Contents/MacOS');
  await mkdir(bundle, { recursive: true });
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'old helper'); await writeFile(join(bundle, 'HotionHarness.ofx'), 'old plugin'); await writeFile(join(bundle, 'old-support'), 'retained support');
  await installNative(f.options);
  const installed = join(f.root, 'ofx/HotionHarness.ofx.bundle/Contents/MacOS'); await chmod(installed, 0o555);
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'new helper'); await writeFile(join(bundle, 'HotionHarness.ofx'), 'new plugin'); await rm(join(bundle, 'old-support'));
  let result; try { result = await installNative(f.options); } finally { await chmod(installed, 0o755); }
  assert.equal(result.entry.menusInstalled, true); assert.match(result.entry.reason, /原文件保留/); assert.equal(await readFile(f.bare, 'utf8'), 'new helper');
  assert.equal(await readFile(join(installed, 'HotionHarness.ofx'), 'utf8'), 'old plugin'); assert.equal(await readFile(join(installed, 'old-support'), 'utf8'), 'retained support');
  const manifest = JSON.parse(await readFile(join(f.options.configRoot, 'native-install.json'), 'utf8'));
  assert(manifest.files.some(file => file.path === join(installed, 'old-support'))); assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
});

test('a missing protected OFX parent does not prevent required menu installation', macNonRoot, async t => {
  const f = await installFixture(t, 'missing-system-parent');
  await mkdir(join(f.resources, 'HotionHarness.ofx.bundle/Contents/MacOS'), { recursive: true });
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'fixture helper');
  await writeFile(join(f.resources, 'HotionHarness.ofx.bundle/Contents/MacOS/HotionHarness.ofx'), 'fixture plugin');
  const protectedParent = join(f.root, 'system'); await mkdir(protectedParent); await chmod(protectedParent, 0o555);
  process.env.MH_DAVINCI_OFX_DIR = join(protectedParent, 'OFX/Plugins');
  let result; try { result = await installNative(f.options); } finally { await chmod(protectedParent, 0o755); }
  assert.equal(result.entry.menusInstalled, true); assert.equal(result.entry.ofx, 'not-installed'); assert.match(result.entry.reason, /无法写入 OFX/);
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
  assert.equal(JSON.parse(await readFile(f.configPath, 'utf8')).ofxSourceProtocol, 1);
  await assert.rejects(stat(join(protectedParent, 'OFX')), { code: 'ENOENT' });
});

test('complete installation requires OFX and preserves the previous installation on permission failure', macNonRoot, async t => {
  const f = await installFixture(t, 'app-install'); await f.addApplication();
  const options = { ...f.options, requireComplete: true };
  await assert.rejects(installNative(options), { code: 'NATIVE_PACKAGE_INCOMPLETE' });
  await assert.rejects(stat(join(options.configRoot, 'native-install.json')), { code: 'ENOENT' });
  const bundle = join(f.resources, 'HotionHarness.ofx.bundle/Contents'); await mkdir(join(bundle, 'MacOS'), { recursive: true });
  await writeFile(join(bundle, 'Info.plist'), 'fixture plist'); await writeFile(join(bundle, 'MacOS/HotionHarness.ofx'), 'plugin v1');
  const result = await installNative(options);
  assert.equal(result.complete, true); assert.equal(result.restartResolveRequired, true);
  assert.equal((await nativeStatus(options.configRoot)).ofx, 'manual-attachment');
  const record = await readFile(join(options.configRoot, 'native-install.json'), 'utf8');
  const installed = join(f.root, 'ofx/HotionHarness.ofx.bundle/Contents/MacOS'); await chmod(installed, 0o555);
  await writeFile(join(bundle, 'MacOS/HotionHarness.ofx'), 'plugin v2'); await writeFile(join(f.app, 'Contents/MacOS/MotionHarnessBridge'), 'new helper');
  try {
    await assert.rejects(installNative(options), { code: 'OFX_PERMISSION_REQUIRED' });
    assert.equal(await readFile(join(options.configRoot, 'native-install.json'), 'utf8'), record);
    assert.equal(await readFile(join(installed, 'HotionHarness.ofx'), 'utf8'), 'plugin v1');
    assert.match(await readFile(f.executable, 'utf8'), /app helper/);
  } finally { await chmod(installed, 0o755); }
});

test('standard app installs all owned resources, repairs missing files and uninstalls without touching user data', mac, async t => {
  const f = await installFixture(t, 'app-install'); await f.addApplication();
  await mkdir(join(f.resources, 'sidebar-help'));
  await writeFile(join(f.resources, 'sidebar-help/index.html'), '<h1>Sidebar guide</h1>');
  await writeFile(join(f.resources, 'sidebar-help/en.html'), '<h1>Sidebar guide</h1>');
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'legacy unused helper');
  assert.equal((await installNative(f.options)).entry.menusInstalled, true);
  const config = JSON.parse(await readFile(f.configPath, 'utf8'));
  assert.equal(config.statusExecutable, f.executable); assert.equal(config.ofxSelectionReviewProtocol, 1);
  assert.equal(await readFile(config.sidebarGuidePath, 'utf8'), '<h1>Sidebar guide</h1>');
  assert.equal((await stat(f.executable)).mode & 0o777, 0o755); assert.equal((await stat(f.plist)).mode & 0o777, 0o644);
  await assert.rejects(stat(f.bare), { code: 'ENOENT' }); assert.equal((await nativeStatus(f.options.configRoot)).statusHelper, 'installed');
  const manifest = JSON.parse(await readFile(join(f.options.configRoot, 'native-install.json'), 'utf8'));
  assert.equal(manifest.statusExecutable, f.executable);
  assert(manifest.files.some(file => file.path === f.executable)); assert(manifest.files.some(file => file.path === f.plist));
  for (const missing of [f.plist, f.executable]) {
    await rm(missing); assert.equal((await nativeStatus(f.options.configRoot)).statusHelper, 'needs-repair');
    await installNative(f.options); assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
  }
  const userData = join(f.options.configRoot, 'user-source.mov'); await writeFile(userData, 'user data');
  const result = await uninstallNative(f.options);
  assert(result.removed.includes(f.plist)); assert(result.removed.includes(f.executable));
  assert.equal(await readFile(userData, 'utf8'), 'user data'); assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, false);
});

test('app upgrade removes owned bare helper and old packages can fall back to a bare helper', mac, async t => {
  const f = await installFixture(t, 'app-install');
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'old bare helper'); await installNative(f.options);
  await f.addApplication();
  const upgraded = await installNative(f.options);
  assert(upgraded.removed.includes(f.bare)); await assert.rejects(stat(f.bare), { code: 'ENOENT' });
  await rm(f.app, { recursive: true });
  const reverted = await installNative(f.options);
  assert(reverted.removed.includes(f.executable)); assert(reverted.removed.includes(f.plist));
  assert.equal(JSON.parse(await readFile(f.configPath, 'utf8')).statusExecutable, f.bare);
  assert.equal((await nativeStatus(f.options.configRoot)).statusHelper, 'installed');
  const record = join(f.options.configRoot, 'native-install.json'), legacy = JSON.parse(await readFile(record, 'utf8'));
  delete legacy.statusExecutable; await writeFile(record, JSON.stringify(legacy));
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
});

test('app upgrade retains user changes to obsolete bare helper and app modifications are never overwritten', mac, async t => {
  const f = await installFixture(t, 'app-install');
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'old helper'); await installNative(f.options);
  await writeFile(f.bare, 'user edited bare helper'); await f.addApplication();
  const upgraded = await installNative(f.options);
  assert(upgraded.retained.includes(f.bare)); assert.equal(await readFile(f.bare, 'utf8'), 'user edited bare helper');
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
  await writeFile(f.plist, 'user edited app metadata');
  assert.equal((await nativeStatus(f.options.configRoot)).statusHelper, 'needs-repair');
  await assert.rejects(installNative(f.options), { code: 'INSTALL_CONFLICT' });
  const removed = await uninstallNative(f.options);
  assert(removed.retained.includes(f.bare)); assert(removed.retained.includes(f.plist));
  assert.equal(await readFile(f.plist, 'utf8'), 'user edited app metadata');
});

test('incomplete or linked app resources fail before changing the existing installation', mac, async t => {
  const f = await installFixture(t, 'app-install');
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'old helper'); await installNative(f.options);
  await f.addApplication(); await rm(join(f.app, 'Contents/Info.plist'));
  await assert.rejects(installNative(f.options), { code: 'INSTALL_CONFLICT' });
  assert.equal(await readFile(f.bare, 'utf8'), 'old helper');
  await symlink(join(f.resources, 'HotionHarnessStatus'), join(f.app, 'Contents/Info.plist'));
  await assert.rejects(installNative(f.options), { code: 'INSTALL_CONFLICT' });
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
});

test('interrupted app activation rolls back every app file and restores the bare helper', mac, async t => {
  const f = await installFixture(t, 'app-install');
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'old helper'); await installNative(f.options);
  const oldConfig = await readFile(f.configPath, 'utf8');
  await f.addApplication(); await installNative({ ...f.options, activationToken: randomUUID() });
  assert.equal((await nativeStatus(f.options.configRoot)).statusHelper, 'installed');
  await assert.rejects(stat(f.bare), { code: 'ENOENT' });
  assert.deepEqual(await finishNativeInstall(f.options.configRoot), { recovered: true, committed: false });
  assert.equal(await readFile(f.bare, 'utf8'), 'old helper'); assert.equal(await readFile(f.configPath, 'utf8'), oldConfig);
  for (const removed of [f.executable, f.plist]) await assert.rejects(stat(removed), { code: 'ENOENT' });
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
});

test('renaming and changing menu language removes only owned old entries and preserves the bridge workspace', mac, async t => {
  const f = await installFixture(t, 'app-install'); await f.addApplication();
  const legacy = join(f.root, 'Utility/Hotion Harness'), english = join(f.root, 'Utility/MotionHarness Bridge Component');
  withEnv(t, { MH_UI_LOCALE: 'zh-CN', MH_DAVINCI_SCRIPTS_DIR: legacy });
  await installNative(f.options);
  const custom = join(legacy, '用户脚本.py'); await writeFile(custom, '# user customization\n');
  const record = JSON.parse(await readFile(join(f.options.configRoot, 'native-install.json'), 'utf8'));
  const configBefore = JSON.parse(await readFile(record.nativeConfig, 'utf8'));
  process.env.MH_UI_LOCALE = 'en'; process.env.MH_DAVINCI_SCRIPTS_DIR = english;
  const changed = await installNative(f.options);
  assert(changed.removed.includes(join(legacy, '编辑工程.py'))); await assert.rejects(stat(join(legacy, '编辑工程.py')), { code: 'ENOENT' });
  assert.equal(await readFile(custom, 'utf8'), '# user customization\n');
  const config = JSON.parse(await readFile(record.nativeConfig, 'utf8'));
  assert.equal(config.workspace, configBefore.workspace); assert.equal(config.statusExecutable, configBefore.statusExecutable); assert.equal(config.locale, 'en');
  assert((await readFile(join(english, 'Edit project.py'), 'utf8')).includes('action='));
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
  await rm(custom);
  process.env.MH_UI_LOCALE = 'zh-CN'; process.env.MH_DAVINCI_SCRIPTS_DIR = join(f.root, 'Utility/MotionHarness 桥接组件');
  await installNative(f.options); await assert.rejects(stat(english), { code: 'ENOENT' });
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
});

for (const group of ['Motion Harness', 'Motion Harness 桥接组件', 'Motion Harness Bridge Component']) {
  test(`renaming removes an empty owned ${group} menu group`, mac, async t => {
    const f = await installFixture(t, 'app-install'); await f.addApplication();
    const previous = join(f.root, 'Utility', group);
    process.env.MH_DAVINCI_SCRIPTS_DIR = previous; await installNative(f.options);
    process.env.MH_DAVINCI_SCRIPTS_DIR = join(f.root, 'Utility/MotionHarness Bridge Component');
    const changed = await installNative(f.options);
    assert(changed.removed.some(path => path.startsWith(previous + '/')));
    await assert.rejects(stat(previous), { code: 'ENOENT' });
    assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
  });
}

test('CLI launcher survives native package moves and connection repair preserves OFX and associations', mac, async t => {
  const f = await installFixture(t, 'app-install'); await f.addApplication();
  const npm = join(f.root, 'npm/@motionharness/cli'); await mkdir(join(npm, 'bin'), { recursive: true });
  await writeFile(join(npm, 'package.json'), JSON.stringify({ name: '@motionharness/cli', bin: { mh: 'bin/mh' } }));
  await writeFile(join(npm, 'bin/mh'), '#!/usr/bin/env node\n');
  withEnv(t, { MH_NPM_PACKAGE_JSON: join(npm, 'package.json') });
  await installNative(f.options);
  const recordPath = join(f.options.configRoot, 'native-install.json');
  const installed = JSON.parse(await readFile(f.configPath, 'utf8'));
  assert.deepEqual(installed.cliLauncher, { executable: process.execPath, script: join(npm, 'bin/mh') });
  const unchanged = JSON.parse(await readFile(recordPath, 'utf8')).files.filter(file => ![f.configPath, join(f.options.configRoot, 'toolchain.json')].includes(file.path));
  assert.deepEqual(await repairNativeConnection({ ...f.options, cliPath: '/upgraded/platform/bin/mh' }), { repaired: true, restartResolveRequired: false });
  const refreshed = JSON.parse(await readFile(f.configPath, 'utf8'));
  assert.equal(refreshed.cliPath, '/upgraded/platform/bin/mh'); assert.deepEqual(refreshed.cliLauncher, installed.cliLauncher); assert.equal(refreshed.workspace, installed.workspace);
  const after = JSON.parse(await readFile(recordPath, 'utf8'));
  assert.deepEqual(after.files.filter(file => unchanged.some(old => old.path === file.path)), unchanged);
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
  await installNative({ ...f.options, cliPath: '/upgraded/platform/bin/mh' });
  await writeFile(f.configPath, (await readFile(f.configPath, 'utf8')) + ' ');
  await assert.rejects(repairNativeConnection(f.options), { code: 'INSTALL_CONFLICT' });
});
