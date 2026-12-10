import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve, sep, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dependencyGraph, copyDependencyGraph, pruneLucideReact } from './dependencies.mjs';
import { auditRelease as auditNativeRelease, auditBinary } from './audit.mjs';
const auditRelease = (root, options) => auditNativeRelease(root, {requireMedia:false,...options});
import { runtimeFiles, allowedRuntimeFiles } from './runtime-files.mjs';
import ts from 'typescript';
async function temporary(action) { const base = fileURLToPath(new URL('../../../.tmp/release-tests/', import.meta.url)); await mkdir(base, {recursive:true}); const root = await mkdtemp(join(base, 'mh-release-unit-')); try { await action(root); } finally { await rm(root, { recursive: true, force: true }); } }
async function file(root, name, contents) { const path = join(root, name); await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, contents); }
const json = (root, name, value) => file(root, name, JSON.stringify(value));

test('shipped Node modules include every relative import after transpilation', async () => {
  for (const [source, destination] of runtimeFiles) {
    const content = await readFile(new URL(`../node/${source}`, import.meta.url), 'utf8');
    const javascript = /\.tsx?$/.test(source) ? ts.transpileModule(content, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
    }).outputText : content;
    for (const { fileName } of ts.preProcessFile(javascript).importedFiles) {
      if (!fileName.startsWith('.')) continue;
      const dependency = posix.normalize(posix.join(posix.dirname(destination), fileName.replace(/\?inline$/, '')));
      assert(allowedRuntimeFiles.has(dependency), `${destination} imports missing release module ${dependency}`);
    }
  }
});

test('installed optional binaries for other platforms are excluded from the release', () => temporary(async root => {
  await json(root, 'package.json', { name: '@motionharness/cli', dependencies: { provider: '1.0.0' } });
  await json(root, 'node_modules/provider/package.json', { name: 'provider', version: '1.0.0', optionalDependencies: { native: '1.0.0', foreign: '1.0.0' } });
  await json(root, 'node_modules/native/package.json', { name: 'native', version: '1.0.0', os: [process.platform], cpu: [process.arch] });
  await json(root, 'node_modules/foreign/package.json', { name: 'foreign', version: '1.0.0', os: [`!${process.platform}`] });
  const graph = await dependencyGraph(root);
  assert(graph.byName.has('native'));
  assert(!graph.byName.has('foreign'));
  assert.deepEqual(graph.omitted, [{ owner: 'provider', name: 'foreign' }]);
}));

test('npm packages sharing Node builtin names are included in the release', () => temporary(async root => {
  await json(root, 'package.json', { name: '@motionharness/cli', dependencies: { buffer: '6.0.3' } });
  await json(root, 'node_modules/buffer/package.json', { name: 'buffer', version: '6.0.3', main: 'index.js' });
  await file(root, 'node_modules/buffer/index.js', 'exports.Buffer = class Buffer {};');
  const stage = join(root, 'stage');
  await copyDependencyGraph(await dependencyGraph(root), stage);
  assert.equal(await readFile(join(stage, 'node_modules/buffer/index.js'), 'utf8'), 'exports.Buffer = class Buffer {};');
}));

test('native production graph excludes browser export and retired Node build chain', async () => {
  const graph = await dependencyGraph(fileURLToPath(new URL('../', import.meta.url)));
  assert(!graph.byName.has('@motionharness/renderer'));
  assert(!graph.byName.has('@mediabunny/aac-encoder'));
  assert(!graph.byName.has('@motionharness/builder'));
  assert(!graph.byName.has('vite'));
  assert(!graph.byName.has('@motionharness/studio'));
  assert(!graph.byName.has('@motionharness/ui'));
  assert(!graph.byName.has('typescript'), 'SDK symbol inspection runs natively without JS TypeScript');
  assert(graph.byName.has(`@typescript/typescript-${process.platform}-${process.arch}`), 'Pro typechecking bundles native TypeScript 7 for the target platform');
  const renderer = JSON.parse(await readFile(new URL('../../../packages/renderer/package.json', import.meta.url), 'utf8'));
  assert(renderer.dependencies['@mediabunny/aac-encoder'], 'the separate browser encoder remains buildable');
});

test('browser export cannot enter a native release through a transitive dependency', () => temporary(async root => {
  await json(root, 'package.json', {dependencies:{provider:'1.0.0'}});
  await json(root, 'node_modules/provider/package.json', {name:'provider',version:'1.0.0',dependencies:{'@mediabunny/aac-encoder':'1.0.0'}});
  await json(root, 'node_modules/@mediabunny/aac-encoder/package.json', {name:'@mediabunny/aac-encoder',version:'1.0.0'});
  await assert.rejects(copyDependencyGraph(await dependencyGraph(root), join(root,'stage')), /Browser export must remain a development dependency/);
  await assert.rejects(stat(join(root,'stage')), {code:'ENOENT'});
}));

test('resolved dependency copies preserve exports/layout/code/license/modes without private source or install hooks', () => temporary(async root => {
  const source = join(root, 'source'), stage = join(root, 'stage');
  await json(source, 'package.json', { name: '@motionharness/cli', dependencies: { '@motionharness/example': 'workspace:*' } });
  const provider = join(source, 'node_modules/@motionharness/example');
  await json(provider, 'package.json', { name: '@motionharness/example', version: '1.2.3', type: 'module', exports: { '.': './dist/index.js' }, files: ['dist', 'README.md', 'LICENSE'], dependencies: { leaf: '^2.0.0' }, optionalDependencies: { 'mh-uninstalled-platform': '*' }, scripts: { postinstall: 'must not execute', build: 'unused development script' } });
  await file(provider, 'dist/index.js', 'export const preserved = 1;\n'); await file(provider, 'README.md', 'description'); await file(provider, 'LICENSE', 'license text'); await file(provider, 'src/private.ts', 'PRIVATE SOURCE');
  const leaf = join(source, 'node_modules/leaf'); await json(leaf, 'package.json', { name: 'leaf', version: '2.1.7', main: 'bin/leaf' }); await file(leaf, 'bin/leaf', '#!/bin/sh\nexit 0\n'); await chmod(join(leaf, 'bin/leaf'), 0o755);
  const graph = await dependencyGraph(source), inventory = await copyDependencyGraph(graph, stage), manifest = JSON.parse(await readFile(join(stage, 'node_modules/@motionharness/example/package.json')));
  assert.equal(manifest.dependencies.leaf, '2.1.7'); assert.equal(manifest.optionalDependencies, undefined); assert.equal(manifest.scripts.postinstall, undefined); assert.deepEqual(manifest.exports, { '.': './dist/index.js' }); assert.equal(manifest.type, 'module');
  assert.equal(await readFile(join(stage, 'node_modules/@motionharness/example/dist/index.js'), 'utf8'), 'export const preserved = 1;\n'); assert.equal(await readFile(join(stage, 'node_modules/@motionharness/example/LICENSE'), 'utf8'), 'license text');
  await assert.rejects(readFile(join(stage, 'node_modules/@motionharness/example/src/private.ts')), { code: 'ENOENT' });
  if (process.platform !== 'win32') assert((await stat(join(stage, 'node_modules/leaf/bin/leaf'))).mode & 0o111);
  assert.deepEqual(inventory.find(value => value.name === '@motionharness/example').removedLifecycle, ['postinstall']);
}));
test('distinct leaf versions retain the dependency selected by each consumer', () => temporary(async root => {
  await json(root, 'package.json', { name: '@motionharness/cli', dependencies: { one: '1.0.0', two: '1.0.0' } });
  for (const [name, version] of [['one', '1.0.0'], ['two', '2.0.0']]) { const packageRoot = join(root, 'node_modules', name); await json(packageRoot, 'package.json', { name, version: '1.0.0', dependencies: { shared: version } }); await json(packageRoot, 'node_modules/shared/package.json', { name: 'shared', version }); }
  for (const [name, version] of [['one', '1.0.0'], ['two', '2.0.0']]) {
    await file(root, `node_modules/${name}/index.js`, "module.exports = require('shared');");
    await file(root, `node_modules/${name}/node_modules/shared/index.js`, `module.exports = '${version}';`);
  }
  const stage = join(root, 'stage');
  await copyDependencyGraph(await dependencyGraph(root), stage);
  const require = createRequire(join(stage, 'package.json'));
  assert.equal(require('one'), '1.0.0');
  assert.equal(require('two'), '2.0.0');
  for (const name of ['one', 'two']) {
    await json(root, `node_modules/${name}/node_modules/shared/package.json`, { name: 'shared', version: '1.0.0', dependencies: { leaf: '1.0.0' } });
  }
  await json(root, 'node_modules/leaf/package.json', { name: 'leaf', version: '1.0.0' });
  await assert.rejects(dependencyGraph(root), /Distinct installed instances.*shared/);
}));
test('workspace published-file selections cannot escape the package', () => temporary(async root => {
  await json(root, 'package.json', { name: '@motionharness/cli', dependencies: { '@motionharness/example': 'workspace:*' } });
  await json(root, 'node_modules/@motionharness/example/package.json', { name: '@motionharness/example', version: '1.0.0', files: ['../outside'] });
  await assert.rejects(copyDependencyGraph(await dependencyGraph(root), join(root, 'stage')), /Unsupported package file selection/);
}));
test('a selection that re-enters its source package cannot escape the destination package', () => temporary(async root => {
  const source = join(root, 'input/source/a/b/c/d'), cli = join(root, 'input/cli'), stage = join(root, 'output/a/b');
  const entry = '../../../../../source/a/b/c/d/dist';
  const destination = resolve(stage, 'node_modules/@motionharness/example', entry);
  assert.equal(resolve(source, entry), join(source, 'dist'), 'the old source-only check accepts this path');
  assert(!destination.startsWith(resolve(stage) + sep));
  assert(destination.startsWith(root + sep), 'the entire regression stays inside its own temporary directory');
  await json(cli, 'package.json', { name: '@motionharness/cli', dependencies: { '@motionharness/example': 'workspace:*' } });
  await json(source, 'package.json', { name: '@motionharness/example', version: '1.0.0', files: [entry] });
  await file(source, 'dist/sentinel.js', 'copied package bytes');
  await file(destination, 'sentinel.js', 'outside destination must stay unchanged');
  await mkdir(join(cli, 'node_modules/@motionharness'), { recursive: true });
  await symlink(source, join(cli, 'node_modules/@motionharness/example'), process.platform === 'win32' ? 'junction' : 'dir');
  let failure;
  try { await copyDependencyGraph(await dependencyGraph(cli), stage); } catch (error) { failure = error; }
  assert.equal(await readFile(join(destination, 'sentinel.js'), 'utf8'), 'outside destination must stay unchanged');
  assert.match(failure?.message ?? '', /Unsupported package file selection/);
  await assert.rejects(stat(stage), { code: 'ENOENT' }, 'reject before creating a destination tree');
}));
test('published-file paths must be canonical relative paths before any copy begins', () => temporary(async root => {
  const source = join(root, 'source'), provider = join(source, 'node_modules/@motionharness/example');
  await json(source, 'package.json', { name: '@motionharness/cli', dependencies: { '@motionharness/example': 'workspace:*' } });
  await file(provider, 'dist/index.js', 'valid package bytes');
  for (const [index, entry] of ['dist/../dist', './dist', 'dist//index.js', 'dist\\index.js', join(provider, 'dist')].entries()) {
    await json(provider, 'package.json', { name: '@motionharness/example', version: '1.0.0', files: ['dist', entry] });
    const stage = join(root, `stage-${index}`);
    await assert.rejects(copyDependencyGraph(await dependencyGraph(source), stage), /Unsupported package file selection/);
    await assert.rejects(stat(stage), { code: 'ENOENT' });
  }
}));
test('artifact audit rejects retired Node build chain, JS TypeScript, loose scripts, dev capture probe and bundled Node', () => temporary(async root => {
  const ts7Pkg = '@typescript/typescript-darwin-arm64';
  await json(root, 'package.json', { os: ['darwin'], cpu: ['arm64'], dependencies: { [ts7Pkg]: '7.0.2' } });
  await json(root, `node_modules/${ts7Pkg}/package.json`, { name: ts7Pkg, version: '7.0.2' });
  await file(root, `node_modules/${ts7Pkg}/lib/tsc`, 'native-ts7');
  await assert.rejects(auditRelease(root), /Missing release entry/, 'valid release metadata passes before required asset checks');
  await file(root, 'node_modules/typescript/lib/typescript.js', 'legacy js ts'); await assert.rejects(auditRelease(root), /Retired Node build chain/); await rm(join(root, 'node_modules/typescript'), { recursive: true });
  await file(root, 'prebuilt/pro/capture.js', 'dev probe'); await assert.rejects(auditRelease(root), /Development capture probe/); await rm(join(root, 'prebuilt/pro/capture.js'));
  await file(root, 'node_modules/@motionharness/builder/dist/index.js', 'retired'); await assert.rejects(auditRelease(root), /Retired Node build chain/); await rm(join(root, 'node_modules/@motionharness'), { recursive: true });
  await file(root, 'node_modules/vite/dist/index.js', 'retired'); await assert.rejects(auditRelease(root), /Retired Node build chain/); await rm(join(root, 'node_modules/vite'), { recursive: true });
  await file(root, 'apps/old/src/index.js', 'old implementation'); await assert.rejects(auditRelease(root), /Unexpected release root/); await rm(join(root, 'apps'), { recursive: true });
  for (const name of ['build-tool.mjs', 'hub-build.mjs', 'composition-cli.mjs', 'composition-server.mjs', 'composition-doctor.mjs', 'composition-build-worker.mjs']) {
    await file(root, `node/${name}`, 'legacy host');
    await assert.rejects(auditRelease(root), /Legacy or unexpected Node runtime payload/);
    await rm(join(root, 'node', name));
  }
  await file(root, 'node_modules/playwright-core/package.json', '{}');
  await assert.rejects(auditRelease(root), /Playwright must remain a test dependency/);
  await rm(join(root, 'node_modules/playwright-core'), { recursive: true });
  for (const name of ['@motionharness/renderer', '@mediabunny/aac-encoder']) {
    const path = `node_modules/provider/node_modules/${name}`;
    await file(root, `${path}/dist/index.js`, 'unused browser export payload');
    await assert.rejects(auditRelease(root), /Browser export payload/);
    await rm(join(root,path), {recursive:true});
  }
  await file(root, 'node/bin/node', 'forbidden executable location'); await assert.rejects(auditRelease(root), /Bundled Node executable is forbidden/);
}));

test('resource audit enforces bundled TS7 and allows upstream runner paths while rejecting our workspace and home paths', () => temporary(async root => {
  const ts7Pkg = '@typescript/typescript-darwin-arm64';
  await json(root, 'package.json', { os: ['darwin'], cpu: ['arm64'], dependencies: { [ts7Pkg]: '7.0.2' } });
  await json(root, `node_modules/${ts7Pkg}/package.json`, { name: ts7Pkg, version: '7.0.2' });
  await file(root, `node_modules/${ts7Pkg}/lib/tsc`, 'native-ts7');
  const required = [
    ...Array.from(runtimeFiles.values(), name => `node/${name}`),
    'native/libmh_scene_builder.dylib',
    'prebuilt/manifest.json',
    'prebuilt/studio-home/studio-home.js',
    'prebuilt/studio-home/studio-home.css',
    'prebuilt/shared/audio-tools.js',
    'prebuilt/shared/image-tools.js',
    'prebuilt/shared/browser-assets.mjs',
    'prebuilt/standard/studio.js',
    'prebuilt/standard/frame.js',
    'prebuilt/standard/execution.js',
    'prebuilt/standard/export.js',
    'prebuilt/standard/preview.js',
    'prebuilt/standard/view.js',
    'prebuilt/pro/studio.js',
    'prebuilt/pro/frame.js',
    'prebuilt/pro/view.js',
    'prebuilt/pro/view-frame.js',
    'prebuilt/pro/execution.js',
    'prebuilt/pro/export.js',
    'prebuilt/hub/standard-scene.js',
    'prebuilt/hub/standard-studio.js',
    'prebuilt/hub/pro-scene.js',
    'prebuilt/hub/pro-panel.js',
    'prebuilt/hub/pro-studio-runtime.js',
    'prebuilt/hub/pro-studio-control.js',
    'prebuilt/hub/ui.css',
    'prebuilt/hub/studio.css',
    'skills/mh-author/SKILL.md',
    'skills/mh-style/SKILL.md',
    'skills/mh-author/pro/guide.md',
    'skills/mh-author/pro/conversion.md',
    'skills/mh-author/pro/assets/selected-title.tsx',
    'skills/mh-author/standard/materials.md',
    'skills/mh-author/standard/audio.md',
    'skills/mh-author/standard/rendering.md',
    'skills/mh-author/hub.md',
    ...['authoring', 'editing', 'materials', 'audio', 'rendering', 'time-remapping'].map(name => `skills/mh-author/pro/references/${name}.md`),
    'LICENSE',
  ];
  for (const name of required) {
    await file(root, name, 'valid resource');
  }
  const home = '/Users/runner/', workspace = `${home}work/mh/mh`;
  const vendor = `node_modules/${ts7Pkg}/lib/upstream.txt`;
  const upstreamBytes = Buffer.from(`upstream library ${home}work/ts/ts`);
  await file(root, vendor, upstreamBytes);
  const options = { forbiddenPaths: [workspace], firstPartyForbiddenPaths: [home] };
  const audit = await auditRelease(root, options);
  assert.equal(audit.bundledTypechecker, true);
  assert(audit.files.some(file => file.path === vendor));
  assert.deepEqual(await readFile(join(root, vendor)), upstreamBytes, 'vendor bytes remain unchanged');
  await assert.rejects(auditRelease(root, { forbiddenPaths: [home] }), /Build directory leaked/, 'global forbidden paths stay strict');
  await file(root, vendor, workspace);
  await assert.rejects(auditRelease(root, options), /Build directory leaked/, 'our workspace is rejected even in a vendor file');
  await file(root, vendor, upstreamBytes);
  for (const owned of ['prebuilt/manifest.json', 'prebuilt/studio-home/studio-home.js', 'LICENSE']) {
    await file(root, owned, home);
    await assert.rejects(auditRelease(root, options), /Build directory leaked/, owned);
    await file(root, owned, 'valid resource');
  }
  await rm(join(root, `node_modules/${ts7Pkg}/lib/tsc`));
  await assert.rejects(auditRelease(root, options), /Missing required TypeScript 7 typechecker binary/);
  await file(root, 'native/ts7/lib/tsc', 'native-ts7-override');
  assert.equal((await auditRelease(root, options)).bundledTypechecker, true);
  await rm(join(root, 'native/ts7'), { recursive: true });
  await file(root, `node_modules/${ts7Pkg}/lib/tsc`, 'native-ts7');
  const example = 'skills/mh-author/pro/assets/selected-title.tsx';
  await rm(join(root, example));
  await assert.rejects(auditRelease(root, options), /Missing release entry skills\/mh-author\/pro\/assets\/selected-title\.tsx/);
  await file(root, example, 'valid resource');
  await rm(join(root, 'skills/mh-author/pro/references/time-remapping.md'));
  await assert.rejects(auditRelease(root, options), /Missing release entry skills\/mh-author\/pro\/references\/time-remapping\.md/);
}));

test('binary audit checks arm64 Mach-O, executable permissions and remapped build paths', {skip:process.platform==='win32'}, () => temporary(async root => {
  const platform = { os: 'darwin', cpu: 'arm64' };
  const binary = join(root, 'mh');
  const bytes = Buffer.alloc(64); bytes.writeUInt32LE(0xfeedfacf, 0); bytes.writeUInt32LE(0x0100000c, 4);
  await writeFile(binary, bytes); await chmod(binary, 0o755);
  assert.equal((await auditBinary(binary, { platform })).bytes, 64);
  await chmod(binary, 0o644); await assert.rejects(auditBinary(binary, { platform }), /executable mode/);
  await chmod(binary, 0o755); bytes.writeUInt32LE(0x01000007, 4); await writeFile(binary, bytes);
  await assert.rejects(auditBinary(binary, { platform }), /arm64 Mach-O/);
  bytes.writeUInt32LE(0x0100000c, 4); await writeFile(binary, Buffer.concat([bytes, Buffer.from('/private/build/source')]));
  await assert.rejects(auditBinary(binary, { platform, forbiddenPaths: ['/private/build/source'] }), /Build directory leaked/);
}));

test('resource payload cannot contain the retired native/launcher bin layout', () => temporary(async root => {
  await json(root, 'package.json', { bin: { mh: 'bin/launcher.mjs' }, os: ['darwin'], cpu: ['arm64'], dependencies: {} });
  await assert.rejects(auditRelease(root), /supported native platform/);
}));

 test('release notices are optional while LICENSE stays required in the copy list', () => temporary(async root => {
  const { releaseNoticeFiles } = await import('./notices.mjs');
  assert.deepEqual(await releaseNoticeFiles(root), ['LICENSE']);
  await file(root, 'NOTICE', 'project notice');
  await file(root, 'THIRD_PARTY_NOTICES.md', 'third-party notices');
  assert.deepEqual(await releaseNoticeFiles(root), ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.md']);
  await rm(join(root, 'NOTICE'));
  await mkdir(join(root, 'NOTICE'));
  await assert.rejects(releaseNoticeFiles(root), /not a file/);
}));

test('collectRustCrateNotices deduplicates crates and synthesizes metadata when root license files are absent', () => temporary(async root => {
  const { collectRustCrateNotices } = await import('./notices.mjs');
  const withLicense = join(root, 'crates/foo-1.0.0');
  const withoutLicense = join(root, 'crates/objc2-0.6.5');
  await file(withLicense, 'Cargo.toml', '[package]\nname="foo"\n');
  await file(withLicense, 'LICENSE-MIT', 'MIT text');
  await file(withoutLicense, 'Cargo.toml', '[package]\nname="objc2"\n');
  const out = join(root, 'out');
  const recorded = await collectRustCrateNotices([
    { name: 'local-crate', version: '0.1.0', source: null, manifest_path: join(root, 'Cargo.toml') },
    { name: 'foo', version: '1.0.0', source: 'registry+https://github.com/rust-lang/crates.io-index', license: 'MIT', repository: 'https://example.invalid/foo', manifest_path: join(withLicense, 'Cargo.toml') },
    { name: 'foo', version: '1.0.0', source: 'registry+https://github.com/rust-lang/crates.io-index', license: 'MIT', repository: 'https://example.invalid/foo', manifest_path: join(withLicense, 'Cargo.toml') },
    { name: 'objc2', version: '0.6.5', source: 'registry+https://github.com/rust-lang/crates.io-index', license: 'MIT', authors: ['Example Author'], repository: 'https://example.invalid/objc2', manifest_path: join(withoutLicense, 'Cargo.toml') },
  ], out);
  assert.equal(recorded.length, 2);
  assert.equal(await readFile(join(out, 'foo-1.0.0/LICENSE-MIT'), 'utf8'), 'MIT text');
  const synthesized = await readFile(join(out, 'objc2-0.6.5/LICENSE-METADATA.txt'), 'utf8');
  assert.match(synthesized, /Crate: objc2 0\.6\.5/);
  assert.match(synthesized, /License: MIT/);
  assert.match(synthesized, /Authors: Example Author/);
}));

test('dependency pruning strips unused optional peers, sourcemaps, dead locales and unused lucide icons', () => temporary(async root => {
  const source = join(root, 'source'), stage = join(root, 'stage');
  await json(source, 'package.json', { name: '@motionharness/cli', dependencies: { vite: '8.0.0', typescript: '5.9.3', 'lucide-react': '1.0.0', '@motionharness/studio': 'workspace:*' } });
  await json(source, 'node_modules/vite/package.json', {
    name: 'vite',
    version: '8.0.0',
    peerDependencies: { esbuild: '*', jiti: '*', '@types/node': '*' },
    peerDependenciesMeta: { esbuild: { optional: true }, jiti: { optional: true }, '@types/node': { optional: true } },
  });
  await file(source, 'node_modules/vite/dist/index.js', 'export const ok = true;\n');
  await file(source, 'node_modules/vite/dist/index.js.map', '{"version":3}');
  for (const peer of ['esbuild', 'jiti', '@types/node']) {
    await json(source, `node_modules/${peer}/package.json`, { name: peer, version: '1.0.0' });
    await file(source, `node_modules/${peer}/index.js`, 'export default 1;\n');
  }
  await json(source, 'node_modules/typescript/package.json', { name: 'typescript', version: '5.9.3' });
  await file(source, 'node_modules/typescript/lib/typescript.js', 'module.exports = {};\n');
  await file(source, 'node_modules/typescript/lib/_tsc.js', 'unused');
  await file(source, 'node_modules/typescript/lib/zh-cn/diagnosticMessages.generated.json', '{}');
  await file(source, 'node_modules/typescript/lib/de/diagnosticMessages.generated.json', '{}');
  await json(source, 'node_modules/lucide-react/package.json', { name: 'lucide-react', version: '1.0.0', module: 'dist/esm/lucide-react.mjs' });
  await file(source, 'node_modules/lucide-react/dist/esm/lucide-react.mjs', "export { default as Play } from './icons/play.js';\nexport { default as UnusedIcon } from './icons/unused-icon.js';\nexport { default as createLucideIcon } from './createLucideIcon.js';\n");
  await file(source, 'node_modules/lucide-react/dist/esm/icons/play.js', 'export default "Play";\n');
  await file(source, 'node_modules/lucide-react/dist/esm/icons/unused-icon.js', 'export default "Unused";\n');
  await file(source, 'node_modules/lucide-react/dist/esm/createLucideIcon.js', 'export default () => null;\n');
  await file(source, 'node_modules/lucide-react/dist/cjs/lucide-react.js', 'cjs');
  await json(source, 'node_modules/@motionharness/studio/package.json', { name: '@motionharness/studio', version: '1.0.0', files: ['dist'] });
  await file(source, 'node_modules/@motionharness/studio/dist/app.js', "import { useState } from 'react';\nimport { Play as PlayBtn } from 'lucide-react';\nexport const x = [useState, PlayBtn];\n");

  const graph = await dependencyGraph(source);
  assert(!graph.byName.has('esbuild'));
  assert(!graph.byName.has('jiti'));
  assert(!graph.byName.has('@types/node'));
  await copyDependencyGraph(graph, stage);
  await assert.rejects(stat(join(stage, 'node_modules/vite/dist/index.js.map')), { code: 'ENOENT' });
  await assert.rejects(stat(join(stage, 'node_modules/typescript/lib/_tsc.js')), { code: 'ENOENT' });
  await assert.rejects(stat(join(stage, 'node_modules/typescript/lib/de/diagnosticMessages.generated.json')), { code: 'ENOENT' });
  await stat(join(stage, 'node_modules/typescript/lib/zh-cn/diagnosticMessages.generated.json'));
  await assert.rejects(stat(join(stage, 'node_modules/lucide-react/dist/cjs/lucide-react.js')), { code: 'ENOENT' });

  const pruned = await pruneLucideReact(stage);
  assert.equal(pruned.pruned, true);
  assert.equal(pruned.keptIcons, 1);
  await stat(join(stage, 'node_modules/lucide-react/dist/esm/icons/play.js'));
  await assert.rejects(stat(join(stage, 'node_modules/lucide-react/dist/esm/icons/unused-icon.js')), { code: 'ENOENT' });
  const barrel = await readFile(join(stage, 'node_modules/lucide-react/dist/esm/lucide-react.mjs'), 'utf8');
  assert(barrel.includes('Play'));
  assert(!barrel.includes('UnusedIcon'));
}));
