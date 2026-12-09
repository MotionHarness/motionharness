import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { execute, nativeFixture } from './native-harness.mjs';

const binary = process.env.MH_NATIVE_TEST_BINARY || fileURLToPath(new URL('../target/debug/MotionHarness', import.meta.url));

test('pnpm is only required when the CLI needs to install project dependencies', { timeout: 60000 }, async t => {
  const f = await nativeFixture(t, 'pnpm-requirement');
  const shim = join(f.root, 'bin'), log = join(f.root, 'pnpm-invocations');
  await mkdir(shim);
  const windows = process.platform === 'win32', probe = join(shim, windows ? 'pnpm.mjs' : 'pnpm');
  await writeFile(probe, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args.includes('--version')) console.log('9.15.0');
else process.exitCode = 1;
`, { mode: 0o700 });
  if (windows) await writeFile(join(shim, 'pnpm.cmd'), `@echo off\r\n"${process.execPath}" "${probe}" %*\r\n`);
  const pathKey = Object.keys(f.env).find(key => key.toLowerCase() === 'path') ?? 'PATH';
  const env = { ...f.env, MH_CACHE_DIR: join(f.root, 'cache'), MH_PNPM_AUTO_DOWNLOAD: '0', MH_BROWSER_AUTO_DOWNLOAD: '0', [pathKey]: [shim, f.env[pathKey]].filter(Boolean).join(delimiter) };
  const run = async (...args) => JSON.parse(await execute(binary, args, env, f.root));
  const standard = join(f.root, 'standard');
  assert.equal((await run('doctor')).ok, true);
  await run('new', standard);
  assert.equal((await run('open', standard)).event, 'project-opened');
  await run('new', join(f.root, 'pro-source'), '--type', 'pro', '--no-install');
  await assert.rejects(readFile(log), { code: 'ENOENT' });

  await assert.rejects(run('new', join(f.root, 'pro'), '--type', 'pro'), /pnpm 10 or later \(found "9\.15\.0"\)/);
  const withDependencies = join(f.root, 'standard-with-dependencies');
  await run('new', withDependencies);
  await writeFile(join(withDependencies, 'package.json'), JSON.stringify({ dependencies: { 'left-pad': '1.3.0' } }));
  await writeFile(join(withDependencies, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  await assert.rejects(run('open', withDependencies), /pnpm 10 or later \(found "9\.15\.0"\)/);
  assert.deepEqual((await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse), [
    ['--ignore-workspace', '--version'], ['--ignore-workspace', '--version'],
  ]);
});
