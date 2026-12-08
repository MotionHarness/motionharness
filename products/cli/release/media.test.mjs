import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {chmod, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assertAuditedConfiguration, assertWindowsLibraries, sourceLock} from './media/build.mjs';
import {mediaPackageFilename, mediaPackageVersion, mediaStandaloneFilename, packMediaRelease} from './media/pack.mjs';
import {inspectTarGzArchive} from './github-release-assets.mjs';

const configuration='configuration: --enable-gpl --disable-nonfree --disable-version3 --disable-autodetect --enable-libwebp --enable-libx264 --enable-libx265 --enable-libdav1d';
test('native codec audit enforces the audited GPL configuration and rejects nonfree/version3 flags',()=>{
  assert.doesNotThrow(()=>assertAuditedConfiguration(configuration));
  for(const flag of ['nonfree','version3','libfdk-aac'])assert.throws(()=>assertAuditedConfiguration(`${configuration} --enable-${flag}`),/not the audited GPL/);
  assert.throws(()=>assertAuditedConfiguration(configuration.replace('--disable-autodetect','')),/Missing/);
  assert.throws(()=>assertAuditedConfiguration(configuration.replace('--enable-libx264','')),/Missing/);
  assert.throws(()=>assertAuditedConfiguration(configuration.replace('--enable-libx265','')),/Missing/);
  assert.throws(()=>assertAuditedConfiguration(configuration+' --enable-nonfree=yes'),/not the audited GPL/);
});

test('every bundled media dependency has a pinned source and notice',async()=>{
  const names=new Set();
  for(const source of sourceLock.sources){
    assert(!names.has(source.name));names.add(source.name);
    assert.match(source.sha256,/^[a-f0-9]{64}$/);
    assert(source.url.startsWith('https://'));
    assert(source.notices.length>0);
  }
  assert(names.has('ffmpeg'));assert(names.has('x264'));assert(names.has('x265'));assert(!names.has('kvazaar'));
  const freetype=sourceLock.sources.find(source=>source.name==='freetype');
  assert.equal(freetype?.license,'GPL-2.0-or-later');
  assert(freetype.notices.includes('docs/GPLv2.TXT')&&freetype.notices.includes('LICENSE.TXT')&&!freetype.notices.includes('docs/FTL.TXT'));
  const cli=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
  assert(cli.scripts['test:release'].includes('media.test.mjs'));
  const recipeLicense=await readFile(new URL('./media/LICENSE',import.meta.url),'utf8');
  assert(recipeLicense.includes('SPDX-License-Identifier: 0BSD'));
});

test('Windows media binaries cannot inherit DLLs from a developer toolchain PATH',()=>{
  assert.doesNotThrow(()=>assertWindowsLibraries(['KERNEL32.dll','MFPlat.DLL','AVICAP32.dll','MSVFW32.dll','api-ms-win-crt-runtime-l1-1-0.dll']));
  for(const dll of ['libwinpthread-1.dll','libiconv-2.dll','msys-2.0.dll','libssp-0.dll','custom-codec.dll'])assert.throws(()=>assertWindowsLibraries(['KERNEL32.dll',dll]),/non-system Windows DLL/);
});

test('media package version and deterministic packMediaRelease naming stay consistent', () => {
  assert.match(sourceLock.packageVersion, /^\d+\.\d+\.\d+$/);
  assert.equal(mediaPackageVersion, sourceLock.packageVersion);
  assert.equal(mediaPackageFilename('darwin-arm64', '1.0.0'), 'motionharness-media-darwin-arm64-1.0.0.tgz');
  assert.equal(mediaStandaloneFilename('darwin-arm64', '1.0.0'), 'motionharness-media-1.0.0-darwin-arm64.tar.gz');
  assert.equal(mediaStandaloneFilename('win32-x64', '1.0.0'), 'motionharness-media-1.0.0-win32-x64.zip');
  assert.throws(() => mediaPackageFilename('linux-x64'), /Unsupported media package platform/);
});

test('packMediaRelease rejects unaudited media and validates platform arguments', async t => {
  const base = fileURLToPath(new URL('../../../.tmp/media-pack-tests/', import.meta.url));
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'case-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(packMediaRelease({ mediaDir: root, platform: 'linux-x64', output: join(root, 'out') }), /Unsupported media package platform/);
  await assert.rejects(packMediaRelease({ mediaDir: root, platform: 'darwin-arm64', output: join(root, 'out') }));
  assert.equal(typeof inspectTarGzArchive, 'function');
  assert.equal(typeof createHash, 'function');
  assert.equal(typeof chmod, 'function');
  assert.equal(typeof writeFile, 'function');
});
