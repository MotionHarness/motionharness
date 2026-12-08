import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveBinary, resolveMediaRoot, platforms, mediaPlatforms } from './npm-launcher.mjs';
import { packNpmRelease } from './npm-pack.mjs';
import { sourceLock } from './media/build.mjs';
import { sha256 } from './dependencies.mjs';
import { repositoryUrl } from './platform.mjs';

const platformName = platforms['darwin-arm64'];
async function fixture(t, name = platformName) {
  const base = fileURLToPath(new URL('../../../.tmp/npm-release-tests/', import.meta.url));
  await mkdir(base, { recursive: true });
  const root = await realpath(await mkdtemp(join(base, 'mh-npm-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const entry = join(root, 'package.json'), platform = join(root, 'node_modules', name);
  await mkdir(join(root, 'bin'), { recursive: true }); await mkdir(join(platform, 'bin'), { recursive: true });
  await writeFile(entry, JSON.stringify({ name: '@motionharness/cli', version: '1.0.0', type: 'module', optionalDependencies: { [name]: '1.0.0' } }));
  await writeFile(join(platform, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
  await cp(new URL('./npm-launcher.mjs', import.meta.url), join(root, 'bin/npm-resolve.mjs'));
  const launcher = join(root, 'bin/mh'); await cp(new URL('./npm-entry.mjs', import.meta.url), launcher); await chmod(launcher, 0o755);
  return { root, entry, platform, binary: join(platform, 'bin/MotionHarness'), launcher };
}

test('platform resolution is explicit, package-relative, and version locked', async t => {
  const f = await fixture(t);
  assert.equal(resolveBinary(f.entry, 'darwin', 'arm64'), f.binary);
  assert.throws(() => resolveBinary(f.entry, 'linux', 'arm64'), /does not support linux-arm64/);
  assert.throws(() => resolveBinary(f.entry, 'linux', 'x64'), /does not support linux-x64/);
  await writeFile(join(f.platform, 'package.json'), JSON.stringify({ name: platformName, version: '2.0.0' }));
  assert.throws(() => resolveBinary(f.entry, 'darwin', 'arm64'), /version mismatch/);
});
test('missing optional package gives a concrete reinstall instruction', async t => {
  const f = await fixture(t); await rm(f.platform, { recursive: true });
  assert.throws(() => resolveBinary(f.entry, 'darwin', 'arm64'), /--include=optional/);
});
test('Linux Arm64 resolves its own version-matched optional package', async t => {
  const f = await fixture(t, platforms['linux-arm64']);
  assert.equal(resolveBinary(f.entry, 'linux', 'arm64'), f.binary);
  assert.throws(() => resolveBinary(f.entry, 'linux', 'x64'), /does not support linux-x64/);
});

test('a platform omitted from this version is rejected even if an old package is installed', async t => {
  const f = await fixture(t);
  const windowsName = platforms['win32-x64'];
  const windowsPackage = join(f.root, 'node_modules', windowsName);
  await mkdir(windowsPackage, { recursive: true });
  await writeFile(join(windowsPackage, 'package.json'), JSON.stringify({ name: windowsName, version: '1.0.0' }));
  assert.throws(() => resolveBinary(f.entry, 'win32', 'x64'), /does not support win32-x64.*Supported platforms for this version: darwin-arm64/);
  await writeFile(f.entry, JSON.stringify({ version: '1.0.0', optionalDependencies: { [windowsName]: '1.0.0' } }));
  assert.throws(() => resolveBinary(f.entry, 'darwin', 'arm64'), /does not support darwin-arm64.*Supported platforms for this version: win32-x64/);
});

test('resolveMediaRoot locates version-matched optional media packages and returns undefined when absent', async t => {
  const f = await fixture(t);
  const mediaName = mediaPlatforms['darwin-arm64'];
  const mediaVersion = sourceLock.packageVersion;
  assert.equal(resolveMediaRoot(f.entry, 'darwin', 'arm64'), undefined);
  await writeFile(f.entry, JSON.stringify({
    name: '@motionharness/cli',
    version: '1.0.0',
    type: 'module',
    optionalDependencies: { [platformName]: '1.0.0', [mediaName]: mediaVersion },
  }));
  assert.equal(resolveMediaRoot(f.entry, 'darwin', 'arm64'), undefined);
  const mediaDir = join(f.root, 'node_modules', mediaName);
  await mkdir(join(mediaDir, 'media'), { recursive: true });
  await writeFile(join(mediaDir, 'package.json'), JSON.stringify({ name: mediaName, version: mediaVersion }));
  assert.equal(resolveMediaRoot(f.entry, 'darwin', 'arm64'), mediaDir);
  await writeFile(join(mediaDir, 'package.json'), JSON.stringify({ name: mediaName, version: '9.9.9' }));
  assert.equal(resolveMediaRoot(f.entry, 'darwin', 'arm64'), undefined);
  assert.equal(resolveMediaRoot(f.entry, 'linux', 'x64'), undefined);
});

const macPlatform = platforms[`darwin-${process.arch}`];
const nativeOnly = { skip: process.platform !== 'darwin' || !macPlatform, timeout: 10000 };
test('npm-style symlink preserves arguments, cwd, environment, stdin, stdout, stderr and exit code', nativeOnly, async t => {
  const f = await fixture(t, macPlatform);
  await writeFile(f.binary, '#!/usr/bin/env node\nlet input="";process.stdin.on("data",x=>input+=x);process.stdin.on("end",()=>{console.log(JSON.stringify({pid:process.pid,args:process.argv.slice(2),cwd:process.cwd(),value:process.env.MH_TEST_VALUE,input}));console.error("native stderr");process.exitCode=23;});\n', { mode: 0o755 });
  const link = join(f.root, 'mh'); await symlink(f.launcher, link);
  const child = spawn(link, ['a b', '$literal', '--json'], { cwd: tmpdir(), env: { ...process.env, MH_TEST_VALUE: 'passed' } });
  const done = once(child, 'close'); let stdout = '', stderr = '';
  child.stdout.on('data', x => stdout += x); child.stderr.on('data', x => stderr += x); child.stdin.end('actual input');
  assert.equal((await done)[0], 23);
  assert.deepEqual(JSON.parse(stdout), { pid: child.pid, args: ['a b', '$literal', '--json'], cwd: await realpath(tmpdir()), value: 'passed', input: 'actual input' });
  assert.equal(stderr, 'native stderr\n');
});
for (const signal of ['SIGINT', 'SIGTERM']) test(`launcher forwards ${signal} and waits for native cleanup`, nativeOnly, async t => {
  const f = await fixture(t, macPlatform);
  await writeFile(f.binary, `#!/usr/bin/env node\nprocess.on('${signal}',()=>setTimeout(()=>{console.log('CLEANED');process.exit(${signal === 'SIGINT' ? 130 : 143});},100));console.log('READY');setInterval(()=>{},1000);\n`, { mode: 0o755 });
  const child = spawn(f.launcher, []); const done = once(child, 'close');
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); });
  let output = ''; child.stderr.resume();
  await new Promise(resolve => child.stdout.on('data', x => { output += x; if (output.includes('READY')) resolve(); }));
  child.kill(signal); assert.equal((await done)[0], signal === 'SIGINT' ? 130 : 143); assert.match(output, /CLEANED/);
});
test('native termination signal and spawn errors are propagated', nativeOnly, async t => {
  const f = await fixture(t, macPlatform);
  await writeFile(f.binary, '#!/usr/bin/env node\nprocess.kill(process.pid,"SIGTERM");\n', { mode: 0o755 });
  let child = spawn(f.launcher, [], { stdio: 'ignore' }); assert.deepEqual(await once(child, 'close'), [null, 'SIGTERM']);
  await rm(f.binary); child = spawn(f.launcher, []); let stderr = ''; child.stdout.resume(); child.stderr.on('data', x => stderr += x);
  assert.equal((await once(child, 'close'))[0], 1); assert.match(stderr, /ENOENT|Cannot start platform binary/);
});

for (const selected of [undefined, ['darwin-x64']]) test(`Intel npm tarballs preserve binary integrity and publish ${selected ? 'Intel only' : 'all platforms'}`, { skip:process.platform==='win32', timeout: 30000 }, async t => {
  const f = await fixture(t);
  const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url))).version;
  const mediaVersion = sourceLock.packageVersion;
  const intelPackage = '@motionharness/cli-darwin-x64', filename = 'MotionHarness-darwin-x64';
  const binary = Buffer.alloc(64); binary.writeUInt32LE(0xfeedfacf); binary.writeUInt32LE(0x01000007, 4);
  await writeFile(join(f.root, filename), binary, { mode: 0o755 });
  await writeFile(join(f.root, 'build-report.json'), JSON.stringify({ cliVersion: version, mediaBundled: false, mediaPackageVersion: mediaVersion, platform: { os: 'darwin', cpu: 'x64' }, filename, sha256: sha256(binary) }));
  if (selected) await assert.rejects(packNpmRelease(f.root, { platforms: ['darwin-arm64'] }), /built platform darwin-x64 must be included/);
  const report = await packNpmRelease(f.root, { platforms: selected });
  assert.equal(report.packages.length, 2); assert.equal(report.binarySha256, sha256(binary));
  const [platform, entry] = report.packages;
  for (const item of [platform, entry]) assert.deepEqual(item.manifest.repository, { type: 'git', url: repositoryUrl, directory: 'products/cli' });
  assert.equal(platform.manifest.name, intelPackage);
  assert.deepEqual(platform.manifest.os, ['darwin']); assert.deepEqual(platform.manifest.cpu, ['x64']);
  assert.equal(entry.manifest.optionalDependencies[intelPackage], version); assert.equal(entry.manifest.bin.mh, 'bin/mh');
  assert.deepEqual(report.releasePlatforms, selected ?? ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64', 'linux-arm64']);
  assert.deepEqual(entry.manifest.optionalDependencies, selected
    ? { [intelPackage]: version, [mediaPlatforms['darwin-x64']]: mediaVersion }
    : {
      [platformName]: version,
      [intelPackage]: version,
      [platforms['win32-x64']]: version,
      '@motionharness/cli-linux-x64': version,
      '@motionharness/cli-linux-arm64': version,
      [mediaPlatforms['darwin-arm64']]: mediaVersion,
      [mediaPlatforms['darwin-x64']]: mediaVersion,
      [mediaPlatforms['win32-x64']]: mediaVersion,
    });
  assert.deepEqual(entry.manifest.os, selected ? ['darwin'] : ['darwin', 'win32', 'linux']);
  assert.deepEqual(entry.manifest.cpu, selected ? ['x64'] : ['arm64', 'x64']);
  assert.deepEqual(entry.manifest.scripts, { postinstall: 'node bin/install-studio.mjs' }); assert(!platform.manifest.scripts);
  const instructions = await readFile(join(f.root, 'PUBLISH.md'), 'utf8');
  if (selected) { assert.match(instructions, /one matching machine/); assert(!instructions.includes('darwin-arm64')); assert(!instructions.includes('win32-x64')); }
  const script = instructions.match(/```sh\n([\s\S]*?)```/)[1];
  const log = join(f.root, 'publish.log');
  await writeFile(join(f.root, 'npm'), '#!/bin/sh\nprintf "%s\\n" "$2" >> "$MH_PUBLISH_LOG"\nexit "${MH_PUBLISH_EXIT:-0}"\n', { mode: 0o755 });
  for (const exitCode of [0, 7]) {
    await writeFile(log, '');
    const child = spawn('/bin/sh', ['-c', script], { env: { PATH: f.root, MH_PUBLISH_LOG: log, MH_PUBLISH_EXIT: String(exitCode) }, stdio: 'ignore' });
    assert.equal((await once(child, 'close'))[0], exitCode);
    const publicationFiles = selected ? [platform.filename, entry.filename] : [platform.filename, `motionharness-cli-darwin-arm64-${version}.tgz`, `motionharness-cli-win32-x64-${version}.tgz`, `motionharness-cli-linux-x64-${version}.tgz`, `motionharness-cli-linux-arm64-${version}.tgz`, entry.filename];
    assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n'),
      (exitCode === 0 ? publicationFiles : [platform.filename]).map(filename => join(f.root, filename)));
  }
  const before = await readFile(join(f.root, platform.filename));
  await assert.rejects(packNpmRelease(f.root), { code: 'EEXIST' });
  assert.deepEqual(await readFile(join(f.root, platform.filename)), before);
});

test('bundled media builds omit separate @motionharness/media-* optionalDependencies', { skip: process.platform === 'win32', timeout: 30000 }, async t => {
  const f = await fixture(t);
  const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url))).version;
  const filename = 'MotionHarness-darwin-arm64';
  const binary = Buffer.alloc(64); binary.writeUInt32LE(0xfeedfacf); binary.writeUInt32LE(0x0100000c, 4);
  await writeFile(join(f.root, filename), binary, { mode: 0o755 });
  await writeFile(join(f.root, 'build-report.json'), JSON.stringify({ cliVersion: version, mediaBundled: true, platform: { os: 'darwin', cpu: 'arm64' }, filename, sha256: sha256(binary) }));
  const report = await packNpmRelease(f.root, { platforms: ['darwin-arm64'] });
  assert.deepEqual(report.packages[1].manifest.optionalDependencies, { [platformName]: version });
});
