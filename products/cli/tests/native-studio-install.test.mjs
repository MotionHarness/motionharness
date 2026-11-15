import assert from 'node:assert/strict';
import {chmod,copyFile,mkdir,readFile,writeFile,access} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {execute,nativeFixture} from './native-harness.mjs';

test('a real npm global install starts Studio once; upgrades preserve first-use progress', {
  skip: process.platform==='win32', timeout:90000,
},async t=>{
  const f=await nativeFixture(t,'studio-install',{firstUse:true});
  const bin=process.env.MH_NATIVE_TEST_BINARY||fileURLToPath(new URL('../target/debug/MotionHarness',import.meta.url));
  const root=join(f.root,'test-package'), hooks=join(f.root,'opener'),prefix=join(f.root,'prefix');
  await mkdir(join(root,'bin'),{recursive:true});
  await mkdir(hooks);
  const hook=join(root,'bin/install-studio.mjs');
  await copyFile(new URL('../release/npm-install-studio.mjs',import.meta.url),hook);
  await writeFile(join(root,'bin/mh'),`#!/usr/bin/env node
import {spawn} from 'node:child_process';
const child=spawn(process.env.MH_INSTALL_TEST_NATIVE,process.argv.slice(2),{stdio:'inherit'});
child.on('exit',code=>{process.exitCode=code??1});
`,{mode:0o755});
  const open=join(hooks,process.platform==='darwin'?'open':'xdg-open');
  await writeFile(open,'#!/bin/sh\nprintf "%s\\n" "$1" >> "$MH_INSTALL_TEST_OPENED"\n');
  await chmod(open,0o755);
  Object.assign(f.env,{
    PATH:hooks+':'+f.env.PATH,DISPLAY:':test-desktop',
    MH_INSTALL_TEST_NATIVE:bin,MH_INSTALL_TEST_OPENED:join(f.root,'opened-urls'),
  });
  delete f.env.CI;delete f.env.MH_SKIP_STUDIO_ON_INSTALL;
  const install=async version=>{
    await writeFile(join(root,'package.json'),JSON.stringify({
      name:'@motionharness/install-test',version,type:'module',bin:{mh:'bin/mh'},
      scripts:{postinstall:'node bin/install-studio.mjs'},files:['bin/mh','bin/install-studio.mjs'],
    }));
    const [packageInfo]=JSON.parse(await execute('npm',['pack','--json','--pack-destination',f.root],f.env,root));
    await execute('npm',['install','--global','--prefix',prefix,'--foreground-scripts',join(f.root,packageInfo.filename)],f.env,f.root);
  };
  await install('1.0.0');
  const opened=await f.until(()=>readFile(f.env.MH_INSTALL_TEST_OPENED,'utf8').catch(()=>null),'npm install opened Studio');
  const home=opened.trim();
  const state=async()=>await(await fetch(new URL('api/state',home))).json();
  assert.equal((await state()).tutorialPending,true);
  assert.deepEqual((await state()).recent,[]);
  await install('1.0.1');
  // Manual launch stays available while the guide is unfinished.
  const manual=await f.run('studio','home','--no-browser');
  assert.equal(manual.url,home);
  await access(join(f.env.MH_SETTINGS_DIR,'studio-install.json'));
  assert.deepEqual((await readFile(f.env.MH_INSTALL_TEST_OPENED,'utf8')).trim().split('\n'),[home]);
});
