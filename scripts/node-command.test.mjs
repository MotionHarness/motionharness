import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { nodeCommand } from './node-command.mjs';

const temporaryRoot = new URL('../.tmp/node-command-tests/', import.meta.url);
await mkdir(temporaryRoot, { recursive: true });

for (const layout of ['global', 'local']) {
  for (const [name, entry] of [['pnpm', 'pnpm/bin/pnpm.cjs'], ['npm', 'npm/bin/npm-cli.js'], ['npx', 'npm/bin/npx-cli.js']]) {
    test(`Windows resolves ${layout} ${name} shims through Node and preserves arguments`, async () => {
      const root = await mkdtemp(new URL('shim-', temporaryRoot));
      try {
        const directory = layout === 'local' ? join(root, 'node_modules/.bin') : root;
        const script = join(root, 'node_modules', entry);
        await mkdir(directory, { recursive: true });
        await mkdir(dirname(script), { recursive: true });
        await writeFile(script, 'console.log(JSON.stringify(process.argv.slice(2)));');
        await writeFile(join(directory, `${name}.cmd`), `@ECHO off\nnode "%~dp0%\\${layout === 'local' ? '..' : 'node_modules'}\\${entry.replaceAll('/', '\\')}" %*\n`);
        const args = ['a path with spaces', '&literal', '$(literal)', '--version'];
        const invocation = nodeCommand(`${name}.cmd`, args, { platform: 'win32', env: { PATH: directory } });
        assert.equal(invocation.program, process.execPath);
        assert.deepEqual(invocation.args, [script, ...args]);
        assert.deepEqual(JSON.parse(execFileSync(invocation.program, invocation.args, { encoding: 'utf8', windowsHide: true })), args);
      } finally { await rm(root, { recursive: true, force: true }); }
    });
  }
}

test('a local Corepack shim selects Corepack even when pnpm is also installed', async () => {
  const root = await mkdtemp(new URL('corepack-', temporaryRoot));
  try {
    const directory = join(root, 'node_modules/.bin');
    const selected = join(root, 'node_modules/corepack/dist/pnpm.js');
    const other = join(root, 'node_modules/pnpm/bin/pnpm.cjs');
    for (const path of [selected, other]) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, '');
    }
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'pnpm.cmd'), 'node "%~dp0%\\..\\corepack\\dist\\pnpm.js" %*');
    assert.deepEqual(nodeCommand('pnpm', ['--version'], { platform: 'win32', env: { Path: directory } }).args, [selected, '--version']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('other platforms and executables keep their direct invocation', () => {
  assert.deepEqual(nodeCommand('pnpm', ['build'], { platform: 'darwin' }), { program: 'pnpm', args: ['build'] });
  assert.deepEqual(nodeCommand('cargo', ['build'], { platform: 'win32' }), { program: 'cargo', args: ['build'] });
});
