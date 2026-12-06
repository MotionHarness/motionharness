import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';

/** Execute standard npm/Corepack shims through Node, never through cmd.exe. */
export function nodeCommand(program, args, { platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32' || !/^(npm|npx|pnpm)(\.cmd)?$/i.test(program)) return { program, args };
  const name = program.replace(/\.cmd$/i, '').toLowerCase();
  const entries = name === 'npx' ? ['npm/bin/npx-cli.js'] : name === 'npm' ? ['npm/bin/npm-cli.js', 'corepack/dist/npm.js'] : ['pnpm/bin/pnpm.cjs', 'corepack/dist/pnpm.js'];
  for (const directory of [...(env.PATH ?? env.Path ?? '').split(delimiter), dirname(process.execPath)]) {
    const shim=join(directory,`${name}.cmd`);
    if(!existsSync(shim))continue;
    const ordered=readFileSync(shim,'utf8').includes('corepack')?[...entries].reverse():entries;
    // Global npm shims sit beside node_modules; local shims live in node_modules/.bin.
    for (const entry of ordered) {
      for (const prefix of ['node_modules', '..']) {
        const script = join(directory, prefix, entry);
        if (existsSync(script)) return { program: process.execPath, args: [script, ...args] };
      }
    }
  }
  throw new Error(`Cannot locate ${name}'s JavaScript entry; install npm or pnpm/Corepack with standard shims.`);
}
