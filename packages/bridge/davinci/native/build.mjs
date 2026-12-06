import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, copyFileSync, chmodSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = dirname(fileURLToPath(import.meta.url));
const repo = resolve(source, '../../../..');
const args = process.argv.slice(2);
// Accept the former opt-in flag for existing build commands; OFX is always included.
const paths = args.filter(arg => arg !== '--experimental-ofx');
if (paths.length > 1 || paths.some(arg => arg.startsWith('--'))) throw new Error('Usage: build.mjs [output] [--experimental-ofx]');
const output = resolve(paths[0] ?? resolve(repo, '.tmp/bridge-davinci/native/build'));
if (!output.startsWith(resolve(repo, '.tmp') + sep)) {
  throw new Error('Build output must be inside this checkout’s .tmp directory.');
}
if (process.platform !== 'darwin') {
  throw new Error('The native bridge, window and OFX currently support macOS only.');
}
const sdk = process.env.MH_OFX_SDK ?? process.env.HOTION_OFX_SDK ?? '/Library/Application Support/Blackmagic Design/DaVinci Resolve/Developer/OpenFX';
const include = resolve(sdk, 'OpenFX-1.4/include');
if (!existsSync(resolve(include, 'ofxImageEffect.h'))) throw new Error('OFX headers are missing. Set MH_OFX_SDK (or legacy HOTION_OFX_SDK) to the installed Resolve developer SDK directory.');
mkdirSync(output, { recursive: true });
const catalog = JSON.parse(readFileSync(resolve(source, '../src/i18n/en.json'), 'utf8'));
writeFileSync(resolve(output, 'localization_catalog.hpp'), `#pragma once\ninline constexpr const char* bridgeEnglishCatalog = R"MH_I18N(${JSON.stringify(catalog)})MH_I18N";\n`);
const compile = (args) => {
  const result = spawnSync('clang++', ['-I', output, ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};
compile(['-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror', '-fobjc-arc',
  '-arch', 'arm64', '-arch', 'x86_64', '-framework', 'Foundation', '-framework', 'AppKit',
  resolve(source, 'status.mm'), '-o', resolve(output, 'MotionHarnessBridge')]);
// Keep the bare helper for protocol tests; ship a standard background app so
// macOS and accessibility clients can identify the native management window.
const statusApplication = resolve(output, 'MotionHarnessBridge.app');
const applicationExecutable = resolve(statusApplication, 'Contents/MacOS/MotionHarnessBridge');
mkdirSync(dirname(applicationExecutable), { recursive: true });
copyFileSync(resolve(output, 'MotionHarnessBridge'), applicationExecutable);
chmodSync(applicationExecutable, 0o755);
for (const [locale, name] of [['zh-Hans', 'MotionHarness 桥接组件'], ['en', 'MotionHarness Bridge Component']]) {
  const directory = resolve(statusApplication, 'Contents/Resources', `${locale}.lproj`);
  mkdirSync(directory, { recursive: true });
  writeFileSync(resolve(directory, 'InfoPlist.strings'), `"CFBundleDisplayName" = "${name}";\n"CFBundleName" = "${name}";\n`);
}
writeFileSync(resolve(statusApplication, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.hotionharness.bridge.status</string>
<key>CFBundleName</key><string>MotionHarness Bridge Component</string>
<key>CFBundleDisplayName</key><string>MotionHarness Bridge Component</string>
<key>CFBundleExecutable</key><string>MotionHarnessBridge</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>LSUIElement</key><true/>
</dict></plist>
`);
compile(['-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror', '-fobjc-arc',
  '-arch', 'arm64', '-arch', 'x86_64', '-framework', 'Foundation', '-framework', 'AppKit', '-framework', 'Security',
  resolve(source, 'install.mm'), '-o', resolve(output, 'MotionHarnessInstall')]);
compile(['-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror', '-fobjc-arc',
  '-framework', 'Foundation', '-framework', 'AppKit', resolve(source, 'tests/management_state.mm'),
  '-o', resolve(output, 'management-state-test')]);
const stateCheck = spawnSync(resolve(output, 'management-state-test'), [], { stdio: 'inherit', env: { ...process.env, MH_UI_LOCALE: 'zh-CN' } });
if (stateCheck.status !== 0) throw new Error('Native management state checks failed.');
const bundle = resolve(output, 'HotionHarness.ofx.bundle');
mkdirSync(resolve(bundle, 'Contents/MacOS'), { recursive: true });
compile(['-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror',
  resolve(source, 'tests/passthrough.cpp'), '-o', resolve(output, 'passthrough-test')]);
const check = spawnSync(resolve(output, 'passthrough-test'), [], { stdio: 'inherit' });
if (check.status !== 0) throw new Error('Native pixel passthrough checks failed.');
compile(['-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror', '-fobjc-arc',
  '-I', include, '-framework', 'Foundation', resolve(source, 'tests/entry_routing.mm'),
  '-o', resolve(output, 'entry-routing-test')]);
const routingCheck = spawnSync(resolve(output, 'entry-routing-test'), [resolve(output, 'routing-fixture')], { stdio: 'inherit', env: { ...process.env, MH_UI_LOCALE: 'zh-CN' } });
if (routingCheck.status !== 0) throw new Error('Native OFX routing checks failed.');
compile(['-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror', '-fobjc-arc',
  '-I', include, '-framework', 'Foundation', resolve(source, 'tests/localization.mm'),
  '-o', resolve(output, 'localization-test')]);
const localizationCheck = spawnSync(resolve(output, 'localization-test'), [], { stdio: 'inherit' });
if (localizationCheck.status !== 0) throw new Error('Native localization checks failed.');
compile(['-std=c++17', '-O2', '-Wall', '-Wextra', '-Werror', '-fobjc-arc',
  '-fvisibility=hidden', '-arch', 'arm64', '-arch', 'x86_64', '-bundle',
  '-I', include, '-framework', 'Foundation', resolve(source, 'entry.mm'),
  '-o', resolve(bundle, 'Contents/MacOS/HotionHarness.ofx')]);
writeFileSync(resolve(bundle, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.hotionharness.bridge.davinci</string>
<key>CFBundleName</key><string>MotionHarness Bridge Component</string>
<key>CFBundleExecutable</key><string>HotionHarness.ofx</string>
<key>CFBundlePackageType</key><string>BNDL</string>
<key>CFBundleVersion</key><string>1</string>
</dict></plist>
`);
console.log(JSON.stringify({ mode: 'menu-window-sidebar', bundle, statusApplication, statusExecutable: resolve(output, 'MotionHarnessBridge'),
  installExecutable: resolve(output, 'MotionHarnessInstall'),
  platform: 'darwin', architectures: ['arm64', 'x86_64'], automaticAttachment: false }));
