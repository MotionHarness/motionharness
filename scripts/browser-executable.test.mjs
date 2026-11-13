import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join, relative, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowserExecutable } from './browser-executable.mjs';

async function fixture(t) {
  const base = fileURLToPath(new URL('../.tmp/browser-executable-tests/', import.meta.url));
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'browser-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return {
    root,
    async file(name, mode = 0o755) {
      if(process.platform==='win32')name+='.exe';
      const path = join(root, name);
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, '#!/bin/sh\nexit 0\n');
      await chmod(path, mode);
      return path;
    },
  };
}

test('an explicit executable override takes precedence over PATH', async t => {
  const f = await fixture(t);
  const browser = await f.file('custom browser');
  await f.file('google-chrome');
  assert.equal(findBrowserExecutable({ env: { MH_BROWSER_PATH: browser, PATH: f.root } }), browser);
});

test('an explicit relative filepath is preserved', async t => {
  const f = await fixture(t);
  const browser = relative(process.cwd(), await f.file('relative browser'));
  assert.equal(findBrowserExecutable({ env: { MH_BROWSER_PATH: browser } }), browser);
});

test('an explicit command name is found on PATH before default browser names', async t => {
  const f = await fixture(t);
  const browser = await f.file('custom-browser');
  await f.file('google-chrome');
  assert.equal(findBrowserExecutable({ env: { MH_BROWSER_PATH: basename(browser), PATH: f.root } }), browser);
  assert.throws(() => findBrowserExecutable({ env: { MH_BROWSER_PATH: 'missing-custom-browser', PATH: f.root } }), /MH_BROWSER_PATH is not an executable/);
});

test('invalid and empty overrides fail instead of falling back to PATH', async t => {
  const f = await fixture(t);
  await f.file('google-chrome');
  for (const override of ['', join(f.root, 'missing'), f.root]) {
    assert.throws(() => findBrowserExecutable({ env: { MH_BROWSER_PATH: override, PATH: f.root } }), error => {
      assert.match(error.message, /MH_BROWSER_PATH is not an executable file/);
      assert(error.message.includes(JSON.stringify(override)));
      assert.match(error.message, /unset it to search PATH/);
      return true;
    });
  }
});

test('PATH discovers each supported Linux executable name', () => {
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'Google Chrome']) {
    const folder=`/browsers/${name}-bin`,browser=`${folder}/${name}`;
    assert.equal(findBrowserExecutable({ platform: 'linux', env: { PATH: folder },isExecutable:path=>path===browser }), browser);
  }
});

test('browser name preference matches the native runtime before PATH directory order', () => {
  const browser='/second/google-chrome';
  assert.equal(findBrowserExecutable({ platform: 'linux', env: { PATH:'/first:/second' },isExecutable:path=>['/first/chromium',browser].includes(path) }), browser);
});

test('PATH directory order is preserved for the same browser name', () => {
  const browser='/first/chromium';
  assert.equal(findBrowserExecutable({ platform: 'linux', env: { PATH:'/first:/second' },isExecutable:path=>[browser,'/second/chromium'].includes(path) }), browser);
});

test('PATH ignores non-executable files and directories', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  await f.file('google-chrome', 0o644);
  await mkdir(join(f.root, 'google-chrome-stable'));
  const browser = await f.file('chromium');
  assert.equal(findBrowserExecutable({ platform: 'linux', env: { PATH: f.root } }), browser);
  assert.throws(() => findBrowserExecutable({ env: { MH_BROWSER_PATH: join(f.root, 'google-chrome') } }), /not an executable file/);
});

test('PATH accepts symlinks to executable files and ignores dangling symlinks', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  const target = await f.file('actual-browser');
  await symlink(join(f.root, 'missing'), join(f.root, 'google-chrome'));
  const browser = join(f.root, 'chromium');
  await symlink(target, browser);
  assert.equal(findBrowserExecutable({ platform: 'linux', env: { PATH: f.root } }), browser);
});

test('missing browser errors explain installation and MH_BROWSER_PATH', () => {
  for (const env of [{}, { PATH: '' }]) {
    assert.throws(() => findBrowserExecutable({ platform: 'linux', env }), /No executable Chrome or Chromium browser found.*Install Chrome\/Chromium on PATH.*MH_BROWSER_PATH/);
  }
});

test('macOS retains the system Google Chrome application fallback', () => {
  const browser = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  assert.equal(findBrowserExecutable({ platform: 'darwin', env: {}, isExecutable: path => path === browser }), browser);
});

test('macOS also discovers a per-user Chromium application', () => {
  const home='/Users/MotionHarness Test',browser=`${home}/Applications/Chromium.app/Contents/MacOS/Chromium`;
  assert.equal(findBrowserExecutable({ platform: 'darwin', home, env: {}, isExecutable: path => path === browser }), browser);
});

test('PATH discovery precedes macOS application fallbacks', () => {
  const browser = '/browser-bin/chromium';
  const applications = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  assert.equal(findBrowserExecutable({ platform: 'darwin', env: { PATH: '/browser-bin' }, isExecutable: path => [browser, applications].includes(path) }), browser);
});

test('Windows discovers executable names on PATH and environment-based install locations', () => {
  const browser = 'C:\\browser-bin\\chromium.exe';
  assert.equal(findBrowserExecutable({ platform: 'win32', env: { Path: 'C:\\empty;C:\\browser-bin' }, isExecutable: path => path === browser }), browser);
  const installed = 'C:\\user\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
  assert.equal(findBrowserExecutable({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\user\\AppData\\Local' }, isExecutable: path => path === installed }), installed);
});
