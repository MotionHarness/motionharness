import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, stat, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { installNative, nativeStatus, repairNativeConnection, uninstallNative } from '../dist/native-install.js';
import { fixture } from './helpers.mjs';

test('native installation reports missing optional binaries and owns executable modes without overwriting customizations', { skip: process.platform !== 'darwin' }, async t => {
  const f = await fixture(t), root = join(f.root, 'install'), resources = join(root, 'component/resources');
  await mkdir(resources, { recursive: true });
  await writeFile(join(resources, 'menu-entry.py'), 'action=__HOTION_ACTION_JSON__\nconfig=__HOTION_CONFIG_PATH_JSON__\n');
  const saved = { ...process.env };
  Object.assign(process.env, { MH_DAVINCI_SCRIPTS_DIR: join(root, 'menus'), MH_DAVINCI_OFX_DIR: join(root, 'ofx'), MH_DAVINCI_NATIVE_CONFIG: join(root, 'native-entry.json') });
  t.after(() => { for (const key of ['MH_DAVINCI_SCRIPTS_DIR', 'MH_DAVINCI_OFX_DIR', 'MH_DAVINCI_NATIVE_CONFIG']) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } });
  const options = { cliPath: '/fixture/mh', componentRoot: join(root, 'component'), configRoot: join(root, 'config'), workspace: f.bridge.store.root };
  const missing = await installNative(options);
  assert.equal(missing.entry.ofx, 'not-installed'); assert.equal(missing.entry.statusHelper, 'unavailable');
  assert.deepEqual(await nativeStatus(options.configRoot), { automaticAttachment: false, menusInstalled: false, statusHelper: 'unavailable', ofx: 'not-installed', restoration: 'native-entry-unavailable' });
  const tools = JSON.parse(await readFile(join(options.configRoot, 'toolchain.json'), 'utf8'));
  assert.equal(tools.tools.node, process.execPath); assert(!Object.hasOwn(tools, 'environment')); assert(tools.toolDirectories.every(path => path.startsWith('/')));
  await writeFile(join(resources, 'HotionHarnessStatus'), '#!/bin/sh\nexit 0\n');
  const menuOnly = await installNative(options);
  assert.equal(menuOnly.entry.menusInstalled, true); assert.equal(menuOnly.entry.ofx, 'not-installed');
  assert.equal(menuOnly.entry.reason, undefined);
  assert.equal((await nativeStatus(options.configRoot)).menusInstalled, true);
  await assert.rejects(stat(join(root, 'ofx')), { code: 'ENOENT' });
  const bundle = join(resources, 'HotionHarness.ofx.bundle/Contents/MacOS'); await mkdir(bundle, { recursive: true });
  await writeFile(join(bundle, 'HotionHarness.ofx'), 'fixture binary'); await chmod(join(bundle, 'HotionHarness.ofx'), 0o755);
  const installed = await installNative(options);
  assert.equal(installed.entry.ofx, 'manual-attachment'); assert.equal(installed.entry.automaticAttachment, false);
  assert.equal((await nativeStatus(options.configRoot)).menusInstalled, true);
  await rm(join(root, 'menus/编辑工程.py'));
  assert.equal((await nativeStatus(options.configRoot)).menusInstalled, false);
  await installNative(options);
  assert.equal((await nativeStatus(options.configRoot)).menusInstalled, true);
  const config = JSON.parse(await readFile(join(root, 'native-entry.json'), 'utf8'));
  assert.equal(config.ofxSourceProtocol, 1);
  assert.equal(config.ofxSelectionReviewProtocol, 1);
  assert.equal(config.statusExecutable, join(options.configRoot, 'bin/HotionHarnessStatus'));
  await assert.rejects(stat(join(root, 'menus/管理所选片段.py')), { code: 'ENOENT' });
  assert.equal(config.ofxManagementProtocol, 1);
  assert.equal((await stat(config.statusExecutable)).mode & 0o777, 0o755);
  assert.equal((await stat(join(root, 'ofx/HotionHarness.ofx.bundle/Contents/MacOS/HotionHarness.ofx'))).mode & 0o777, 0o755);
  await chmod(config.statusExecutable, 0o700);
  assert.equal((await nativeStatus(options.configRoot)).statusHelper, 'needs-repair');
  await assert.rejects(installNative(options), { code: 'INSTALL_CONFLICT' });
  const removed = await uninstallNative(options);
  assert(removed.retained.includes(config.statusExecutable));
});

test('repair with a portable package removes obsolete owned native menus and retains user edits', { skip: process.platform !== 'darwin' }, async t => {
  const f = await fixture(t), root = join(f.root, 'portable-repair'), resources = join(root, 'component/resources');
  await mkdir(resources,{recursive:true});
  await writeFile(join(resources,'menu-entry.py'),'action=__HOTION_ACTION_JSON__\nconfig=__HOTION_CONFIG_PATH_JSON__\n');
  await writeFile(join(resources,'HotionHarnessStatus'),'#!/bin/sh\nexit 0\n');
  const keys=['MH_DAVINCI_SCRIPTS_DIR','MH_DAVINCI_OFX_DIR','MH_DAVINCI_NATIVE_CONFIG'], old={...process.env};
  Object.assign(process.env,{MH_DAVINCI_SCRIPTS_DIR:join(root,'menus'),MH_DAVINCI_OFX_DIR:join(root,'ofx'),MH_DAVINCI_NATIVE_CONFIG:join(root,'native-entry.json')});
  t.after(()=>{for(const key of keys){if(old[key]===undefined)delete process.env[key];else process.env[key]=old[key];}});
  const options={cliPath:'/fixture/mh',componentRoot:join(root,'component'),configRoot:join(root,'config'),workspace:f.bridge.store.root};
  await installNative(options);
  const retired=join(root,'menus/管理所选片段.py'); await writeFile(retired,'old managed menu');
  const manifestPath=join(options.configRoot,'native-install.json'); const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
  manifest.files.push({path:retired,sha256:'sha256:'+createHash('sha256').update('old managed menu').digest('hex')});
  await writeFile(manifestPath,JSON.stringify(manifest));
  const edited=join(root,'menus/更新到达芬奇.py');await writeFile(edited,'# user customization\n');
  await rm(join(resources,'HotionHarnessStatus'));
  const result=await installNative(options);
  assert(result.removed.includes(retired)); await assert.rejects(stat(retired),{code:'ENOENT'});
  assert.equal(result.entry.menusInstalled,false);assert(result.retained.includes(edited));
  assert.equal((await nativeStatus(options.configRoot)).menusInstalled,false);
  for(const path of [join(root,'menus/编辑工程.py'),join(root,'config/bin/HotionHarnessStatus')]) {
    assert(result.removed.includes(path));await assert.rejects(stat(path),{code:'ENOENT'});
  }
  assert.equal(await readFile(edited,'utf8'),'# user customization\n');
  assert.equal(JSON.parse(await readFile(join(root,'native-entry.json'),'utf8')).statusExecutable,undefined);
});

test('optional OFX permission failure preserves every old bundle file while upgrading menus', {skip:process.platform!=='darwin'||process.getuid?.()===0},async t=>{
  const f=await fixture(t),root=join(f.root,'ofx-fallback'),component=join(root,'component'),resources=join(component,'resources'),bundle=join(resources,'HotionHarness.ofx.bundle/Contents/MacOS');await mkdir(bundle,{recursive:true});
  await writeFile(join(resources,'menu-entry.py'),'action=__HOTION_ACTION_JSON__\nconfig=__HOTION_CONFIG_PATH_JSON__\nhelper=__HOTION_STATUS_PATH_JSON__\n');
  await writeFile(join(resources,'HotionHarnessStatus'),'old helper');await writeFile(join(bundle,'HotionHarness.ofx'),'old plugin');await writeFile(join(bundle,'old-support'),'retained support');
  const keys=['MH_DAVINCI_SCRIPTS_DIR','MH_DAVINCI_OFX_DIR','MH_DAVINCI_NATIVE_CONFIG'],old={...process.env};
  Object.assign(process.env,{MH_DAVINCI_SCRIPTS_DIR:join(root,'menus'),MH_DAVINCI_OFX_DIR:join(root,'ofx'),MH_DAVINCI_NATIVE_CONFIG:join(root,'entry.json')});
  t.after(()=>{for(const key of keys){if(old[key]===undefined)delete process.env[key];else process.env[key]=old[key];}});
  const options={cliPath:'/fixture/mh',componentRoot:component,configRoot:join(root,'config'),workspace:f.bridge.store.root};await installNative(options);
  const installed=join(root,'ofx/HotionHarness.ofx.bundle/Contents/MacOS');await chmod(installed,0o555);
  await writeFile(join(resources,'HotionHarnessStatus'),'new helper');await writeFile(join(bundle,'HotionHarness.ofx'),'new plugin');await rm(join(bundle,'old-support'));
  let result;try {result=await installNative(options);}finally{await chmod(installed,0o755);}
  assert.equal(result.entry.menusInstalled,true);assert.match(result.entry.reason,/原文件保留/);assert.equal(await readFile(join(options.configRoot,'bin/HotionHarnessStatus'),'utf8'),'new helper');
  assert.equal(await readFile(join(installed,'HotionHarness.ofx'),'utf8'),'old plugin');assert.equal(await readFile(join(installed,'old-support'),'utf8'),'retained support');
  const manifest=JSON.parse(await readFile(join(options.configRoot,'native-install.json'),'utf8'));assert(manifest.files.some(file=>file.path===join(installed,'old-support')));assert.equal((await nativeStatus(options.configRoot)).menusInstalled,true);
});


test('a missing protected OFX parent does not prevent required menu installation', {skip:process.platform!=='darwin'||process.getuid?.()===0},async t=>{
  const f=await fixture(t),root=join(f.root,'missing-system-parent'),component=join(root,'component'),resources=join(component,'resources');
  await mkdir(join(resources,'HotionHarness.ofx.bundle/Contents/MacOS'),{recursive:true});
  await writeFile(join(resources,'menu-entry.py'),'action=__HOTION_ACTION_JSON__\nconfig=__HOTION_CONFIG_PATH_JSON__\n');
  await writeFile(join(resources,'HotionHarnessStatus'),'fixture helper');
  await writeFile(join(resources,'HotionHarness.ofx.bundle/Contents/MacOS/HotionHarness.ofx'),'fixture plugin');
  const protectedParent=join(root,'system');await mkdir(protectedParent);await chmod(protectedParent,0o555);
  const keys=['MH_DAVINCI_SCRIPTS_DIR','MH_DAVINCI_OFX_DIR','MH_DAVINCI_NATIVE_CONFIG'],old={...process.env};
  Object.assign(process.env,{MH_DAVINCI_SCRIPTS_DIR:join(root,'menus'),MH_DAVINCI_OFX_DIR:join(protectedParent,'OFX/Plugins'),MH_DAVINCI_NATIVE_CONFIG:join(root,'entry.json')});
  t.after(()=>{for(const key of keys){if(old[key]===undefined)delete process.env[key];else process.env[key]=old[key];}});
  const options={cliPath:'/fixture/mh',componentRoot:component,configRoot:join(root,'config'),workspace:f.bridge.store.root};
  let result;try {result=await installNative(options);}finally{await chmod(protectedParent,0o755);}
  assert.equal(result.entry.menusInstalled,true);assert.equal(result.entry.ofx,'not-installed');assert.match(result.entry.reason,/无法写入 OFX/);
  assert.equal((await nativeStatus(options.configRoot)).menusInstalled,true);
  assert.equal(JSON.parse(await readFile(join(root,'entry.json'),'utf8')).ofxSourceProtocol,1);
  await assert.rejects(stat(join(protectedParent,'OFX')),{code:'ENOENT'});
});

async function applicationFixture(t) {
  const f = await fixture(t), root = join(f.root, 'app-install'), resources = join(root, 'component/resources');
  await mkdir(resources, { recursive: true });
  await writeFile(join(resources, 'menu-entry.py'), 'action=__HOTION_ACTION_JSON__\nconfig=__HOTION_CONFIG_PATH_JSON__\nhelper=__HOTION_STATUS_PATH_JSON__\n');
  const keys = ['MH_DAVINCI_SCRIPTS_DIR', 'MH_DAVINCI_OFX_DIR', 'MH_DAVINCI_NATIVE_CONFIG'], old = { ...process.env };
  Object.assign(process.env, { MH_DAVINCI_SCRIPTS_DIR: join(root, 'menus'), MH_DAVINCI_OFX_DIR: join(root, 'ofx'), MH_DAVINCI_NATIVE_CONFIG: join(root, 'entry.json') });
  t.after(() => { for (const key of keys) { if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key]; } });
  const options = { cliPath: '/fixture/mh', componentRoot: join(root, 'component'), configRoot: join(root, 'config'), workspace: f.bridge.store.root };
  const app = join(resources, 'MotionHarnessBridge.app'), installedApp = join(options.configRoot, 'bin/MotionHarnessBridge.app');
  const executable = join(installedApp, 'Contents/MacOS/MotionHarnessBridge'), plist = join(installedApp, 'Contents/Info.plist');
  const bare = join(options.configRoot, 'bin/HotionHarnessStatus');
  async function addApplication() {
    await mkdir(join(app, 'Contents/MacOS'), { recursive: true });
    await writeFile(join(app, 'Contents/MacOS/MotionHarnessBridge'), '#!/bin/sh\n# app helper\nexit 0\n');
    await writeFile(join(app, 'Contents/Info.plist'), '<plist><dict><key>CFBundleIdentifier</key><string>com.hotionharness.bridge.status</string><key>LSUIElement</key><true/></dict></plist>');
  }
  return { root, resources, options, app, executable, plist, bare, addApplication };
}

test('complete installation requires OFX and preserves the previous installation on permission failure', { skip: process.platform !== 'darwin' || process.getuid?.() === 0 }, async t => {
  const f = await applicationFixture(t); await f.addApplication();
  const options = { ...f.options, requireComplete: true };
  await assert.rejects(installNative(options), { code: 'NATIVE_PACKAGE_INCOMPLETE' });
  await assert.rejects(stat(join(options.configRoot, 'native-install.json')), { code: 'ENOENT' });
  const bundle = join(f.resources, 'HotionHarness.ofx.bundle/Contents');
  await mkdir(join(bundle, 'MacOS'), { recursive: true });
  await writeFile(join(bundle, 'Info.plist'), 'fixture plist');
  await writeFile(join(bundle, 'MacOS/HotionHarness.ofx'), 'plugin v1');
  const result = await installNative(options);
  assert.equal(result.complete, true); assert.equal(result.restartResolveRequired, true);
  assert.equal((await nativeStatus(options.configRoot)).ofx, 'manual-attachment');
  const record = await readFile(join(options.configRoot, 'native-install.json'), 'utf8');
  const installed = join(f.root, 'ofx/HotionHarness.ofx.bundle/Contents/MacOS');
  await chmod(installed, 0o555);
  await writeFile(join(bundle, 'MacOS/HotionHarness.ofx'), 'plugin v2');
  await writeFile(join(f.app, 'Contents/MacOS/MotionHarnessBridge'), 'new helper');
  try {
    await assert.rejects(installNative(options), { code: 'OFX_PERMISSION_REQUIRED' });
    assert.equal(await readFile(join(options.configRoot, 'native-install.json'), 'utf8'), record);
    assert.equal(await readFile(join(installed, 'HotionHarness.ofx'), 'utf8'), 'plugin v1');
    assert.match(await readFile(f.executable, 'utf8'), /app helper/);
  } finally { await chmod(installed, 0o755); }
});

test('standard app installs all owned resources, repairs missing files and uninstalls without touching user data', { skip: process.platform !== 'darwin' }, async t => {
  const f = await applicationFixture(t); await f.addApplication();
  await mkdir(join(f.resources, 'sidebar-help'));
  await writeFile(join(f.resources, 'sidebar-help/index.html'), '<h1>Sidebar guide</h1>');
  await writeFile(join(f.resources, 'sidebar-help/en.html'), '<h1>Sidebar guide</h1>');
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'legacy unused helper');
  const installed = await installNative(f.options);
  assert.equal(installed.entry.menusInstalled, true);
  const config = JSON.parse(await readFile(join(f.root, 'entry.json'), 'utf8'));
  assert.equal(config.statusExecutable, f.executable); assert.equal(config.ofxSelectionReviewProtocol, 1);
  assert.equal(await readFile(config.sidebarGuidePath, 'utf8'), '<h1>Sidebar guide</h1>');
  assert.equal((await stat(f.executable)).mode & 0o777, 0o755); assert.equal((await stat(f.plist)).mode & 0o777, 0o644);
  await assert.rejects(stat(f.bare), { code: 'ENOENT' });
  assert.equal((await nativeStatus(f.options.configRoot)).statusHelper, 'installed');
  const manifest = JSON.parse(await readFile(join(f.options.configRoot, 'native-install.json'), 'utf8'));
  assert.equal(manifest.statusExecutable, f.executable);
  assert(manifest.files.some(file => file.path === f.executable)); assert(manifest.files.some(file => file.path === f.plist));
  for (const missing of [f.plist, f.executable]) {
    await rm(missing);
    assert.equal((await nativeStatus(f.options.configRoot)).statusHelper, 'needs-repair');
    await installNative(f.options);
    assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
  }
  const userData = join(f.options.configRoot, 'user-source.mov'); await writeFile(userData, 'user data');
  const result = await uninstallNative(f.options);
  assert(result.removed.includes(f.plist)); assert(result.removed.includes(f.executable));
  assert.equal(await readFile(userData, 'utf8'), 'user data');
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, false);
});

test('app upgrade removes owned bare helper and old packages can fall back to a bare helper', { skip: process.platform !== 'darwin' }, async t => {
  const f = await applicationFixture(t);
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'old bare helper'); await installNative(f.options);
  await f.addApplication();
  const upgraded = await installNative(f.options);
  assert(upgraded.removed.includes(f.bare)); await assert.rejects(stat(f.bare), { code: 'ENOENT' });
  await rm(f.app, { recursive: true });
  const reverted = await installNative(f.options);
  assert(reverted.removed.includes(f.executable)); assert(reverted.removed.includes(f.plist));
  assert.equal(JSON.parse(await readFile(join(f.root, 'entry.json'), 'utf8')).statusExecutable, f.bare);
  assert.equal((await nativeStatus(f.options.configRoot)).statusHelper, 'installed');
  // Pre-app manifests do not contain an active executable field.
  const record = join(f.options.configRoot, 'native-install.json'), legacy = JSON.parse(await readFile(record, 'utf8'));
  delete legacy.statusExecutable; await writeFile(record, JSON.stringify(legacy));
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
});

test('app upgrade retains user changes to obsolete bare helper and app modifications are never overwritten', { skip: process.platform !== 'darwin' }, async t => {
  const f = await applicationFixture(t);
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

test('incomplete or linked app resources fail before changing the existing installation', { skip: process.platform !== 'darwin' }, async t => {
  const f = await applicationFixture(t);
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'old helper'); await installNative(f.options);
  await f.addApplication(); await rm(join(f.app, 'Contents/Info.plist'));
  await assert.rejects(installNative(f.options), { code: 'INSTALL_CONFLICT' });
  assert.equal(await readFile(f.bare, 'utf8'), 'old helper');
  const { symlink } = await import('node:fs/promises');
  await symlink(join(f.resources, 'HotionHarnessStatus'), join(f.app, 'Contents/Info.plist'));
  await assert.rejects(installNative(f.options), { code: 'INSTALL_CONFLICT' });
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
});

test('interrupted app activation rolls back every app file and restores the bare helper', { skip: process.platform !== 'darwin' }, async t => {
  const f = await applicationFixture(t);
  await writeFile(join(f.resources, 'HotionHarnessStatus'), 'old helper'); await installNative(f.options);
  const oldConfig = await readFile(join(f.root, 'entry.json'), 'utf8');
  await f.addApplication();
  await installNative({ ...f.options, activationToken: randomUUID() });
  assert.equal((await nativeStatus(f.options.configRoot)).statusHelper, 'installed');
  await assert.rejects(stat(f.bare), { code: 'ENOENT' });
  const { finishNativeInstall } = await import('../dist/native-transaction.js');
  assert.deepEqual(await finishNativeInstall(f.options.configRoot), { recovered: true, committed: false });
  assert.equal(await readFile(f.bare, 'utf8'), 'old helper');
  assert.equal(await readFile(join(f.root, 'entry.json'), 'utf8'), oldConfig);
  for (const removed of [f.executable, f.plist]) await assert.rejects(stat(removed), { code: 'ENOENT' });
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
});

test('renaming and changing menu language removes only owned old entries and preserves the bridge workspace', { skip: process.platform !== 'darwin' }, async t => {
  const f = await applicationFixture(t); await f.addApplication();
  const oldLocale = process.env.MH_UI_LOCALE;
  t.after(() => { if (oldLocale === undefined) delete process.env.MH_UI_LOCALE; else process.env.MH_UI_LOCALE = oldLocale; });
  const legacy = join(f.root, 'Utility/Hotion Harness');
  process.env.MH_UI_LOCALE = 'zh-CN'; process.env.MH_DAVINCI_SCRIPTS_DIR = legacy;
  await installNative(f.options);
  const custom = join(legacy, '用户脚本.py'); await writeFile(custom, '# user customization\n');
  const record = JSON.parse(await readFile(join(f.options.configRoot, 'native-install.json'), 'utf8'));
  const configBefore = JSON.parse(await readFile(record.nativeConfig, 'utf8'));
  const english = join(f.root, 'Utility/MotionHarness Bridge Component');
  process.env.MH_UI_LOCALE = 'en'; process.env.MH_DAVINCI_SCRIPTS_DIR = english;
  const changed = await installNative(f.options);
  assert(changed.removed.includes(join(legacy, '编辑工程.py')));
  await assert.rejects(stat(join(legacy, '编辑工程.py')), { code: 'ENOENT' });
  assert.equal(await readFile(custom, 'utf8'), '# user customization\n');
  const config = JSON.parse(await readFile(record.nativeConfig, 'utf8'));
  assert.equal(config.workspace, configBefore.workspace);
  assert.equal(config.statusExecutable, configBefore.statusExecutable);
  assert.equal(config.locale, 'en');
  assert((await readFile(join(english, 'Edit project.py'), 'utf8')).includes('action='));
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
  await rm(custom);
  process.env.MH_UI_LOCALE = 'zh-CN'; process.env.MH_DAVINCI_SCRIPTS_DIR = join(f.root, 'Utility/MotionHarness 桥接组件');
  await installNative(f.options);
  await assert.rejects(stat(english), { code: 'ENOENT' });
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
});

for (const group of ['Motion Harness', 'Motion Harness 桥接组件', 'Motion Harness Bridge Component']) test(`renaming removes an empty owned ${group} menu group`, { skip: process.platform !== 'darwin' }, async t => {
  const f = await applicationFixture(t); await f.addApplication();
  const previous = join(f.root, 'Utility', group);
  process.env.MH_DAVINCI_SCRIPTS_DIR = previous; await installNative(f.options);
  const current = join(f.root, 'Utility/MotionHarness Bridge Component');
  process.env.MH_DAVINCI_SCRIPTS_DIR = current;
  const changed = await installNative(f.options);
  assert(changed.removed.some(path => path.startsWith(previous + '/')));
  await assert.rejects(stat(previous), { code: 'ENOENT' });
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
});

test('CLI launcher survives native package moves and connection repair preserves OFX and associations', { skip: process.platform !== 'darwin' }, async t => {
  const f = await applicationFixture(t); await f.addApplication();
  const npm = join(f.root, 'npm/@motionharness/cli');
  await mkdir(join(npm, 'bin'), { recursive: true });
  await writeFile(join(npm, 'package.json'), JSON.stringify({ name: '@motionharness/cli', bin: { mh: 'bin/mh' } }));
  await writeFile(join(npm, 'bin/mh'), '#!/usr/bin/env node\n');
  const beforePackage = process.env.MH_NPM_PACKAGE_JSON;
  process.env.MH_NPM_PACKAGE_JSON = join(npm, 'package.json');
  t.after(() => { if (beforePackage === undefined) delete process.env.MH_NPM_PACKAGE_JSON; else process.env.MH_NPM_PACKAGE_JSON = beforePackage; });
  await installNative(f.options);
  const configPath = join(f.root, 'entry.json'), recordPath = join(f.options.configRoot, 'native-install.json');
  const installed = JSON.parse(await readFile(configPath, 'utf8'));
  assert.deepEqual(installed.cliLauncher, { executable: process.execPath, script: join(npm, 'bin/mh') });
  const before = JSON.parse(await readFile(recordPath, 'utf8'));
  const unchanged = before.files.filter(file => ![configPath, join(f.options.configRoot, 'toolchain.json')].includes(file.path));
  const repaired = await repairNativeConnection({ ...f.options, cliPath: '/upgraded/platform/bin/mh' });
  assert.deepEqual(repaired, { repaired: true, restartResolveRequired: false });
  const refreshed = JSON.parse(await readFile(configPath, 'utf8'));
  assert.equal(refreshed.cliPath, '/upgraded/platform/bin/mh');
  assert.deepEqual(refreshed.cliLauncher, installed.cliLauncher);
  assert.equal(refreshed.workspace, installed.workspace);
  const after = JSON.parse(await readFile(recordPath, 'utf8'));
  assert.deepEqual(after.files.filter(file => unchanged.some(old => old.path === file.path)), unchanged);
  assert.equal((await nativeStatus(f.options.configRoot)).menusInstalled, true);
  // The repaired ownership record remains suitable for later upgrades/uninstall.
  await installNative({ ...f.options, cliPath: '/upgraded/platform/bin/mh' });
  await writeFile(configPath, (await readFile(configPath, 'utf8')) + ' ');
  await assert.rejects(repairNativeConnection(f.options), { code: 'INSTALL_CONFLICT' });
});
