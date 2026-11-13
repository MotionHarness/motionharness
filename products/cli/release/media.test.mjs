import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {assertLgplConfiguration, assertWindowsLibraries, sourceLock} from './media/build.mjs';

const configuration='configuration: --disable-gpl --disable-nonfree --disable-autodetect --enable-libwebp --enable-libkvazaar --enable-libdav1d';
test('native codec audit rejects GPL/nonfree encoders regardless of unused runtime paths',()=>{
  assert.doesNotThrow(()=>assertLgplConfiguration(configuration));
  for(const flag of ['gpl','nonfree','version3','libx264','libx265','libfdk-aac'])assert.throws(()=>assertLgplConfiguration(`${configuration} --enable-${flag}`),/not the audited LGPL/);
  assert.throws(()=>assertLgplConfiguration(configuration.replace('--disable-autodetect','')),/Missing/);
  assert.throws(()=>assertLgplConfiguration(configuration+' --enable-gpl=yes'),/not the audited LGPL/);
});

test('every bundled media dependency has a pinned source and notice',async()=>{
  const names=new Set();
  for(const source of sourceLock.sources){
    assert(!names.has(source.name));names.add(source.name);
    assert.match(source.sha256,/^[a-f0-9]{64}$/);
    assert(source.url.startsWith('https://'));
    assert(source.notices.length>0);
  }
  assert(names.has('ffmpeg'));assert(names.has('kvazaar'));assert(!names.has('x264'));assert(!names.has('x265'));
  const cli=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
  assert(cli.scripts['test:release'].includes('media.test.mjs'));
  const recipeLicense=await readFile(new URL('./media/LICENSE',import.meta.url),'utf8');
  assert(recipeLicense.includes('SPDX-License-Identifier: 0BSD'));
});

test('Windows media binaries cannot inherit DLLs from a developer toolchain PATH',()=>{
  assert.doesNotThrow(()=>assertWindowsLibraries(['KERNEL32.dll','MFPlat.DLL','AVICAP32.dll','MSVFW32.dll','api-ms-win-crt-runtime-l1-1-0.dll']));
  for(const dll of ['libwinpthread-1.dll','libiconv-2.dll','msys-2.0.dll','libssp-0.dll','custom-codec.dll'])assert.throws(()=>assertWindowsLibraries(['KERNEL32.dll',dll]),/non-system Windows DLL/);
});
