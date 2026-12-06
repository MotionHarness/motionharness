import { createServer } from 'node:http';
import { readFile, mkdir, mkdtemp, rm, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { nodeCommand } from '../../../../scripts/node-command.mjs';
import { once } from 'node:events';

export async function command(program, args, options = {}) {
  const invocation=nodeCommand(program,args,{env:options.env??process.env});
  const child = spawn(invocation.program, invocation.args, { ...options, windowsHide:true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = ''; child.stdout.setEncoding('utf8').on('data', value => { stdout += value; }); child.stderr.setEncoding('utf8').on('data', value => { stderr += value; });
  const [status] = await once(child, 'close'); if (status !== 0) throw new Error(`${program} failed (${status}): ${stderr}\n${stdout}`); return stdout;
}
async function packageAt(name, from) {
  for (const folder of from.resolve.paths(name) ?? []) {
    const path = join(folder, name);
    try { const manifest = JSON.parse(await readFile(join(path, 'package.json'), 'utf8')); if (manifest.name === name) return { path: await realpath(path), manifest }; }
    catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; }
  }
  throw new Error(`Missing fixture dependency ${name}`);
}
/** Test-only npm registry serving actual pnpm-packed installed artifacts. No
 * mocked lockfile or workspace/file: dependency enters the generated project. */
export async function createRegistry({ cliPackageJson = new URL('../../package.json', import.meta.url) } = {}) {
  const temporary = await mkdtemp(join(tmpdir(), 'mh-init-registry-')), packs = join(temporary, 'packs'); await mkdir(packs);
  const rootRequire = createRequire(cliPackageJson), builder = await packageAt('@motionharness/builder', rootRequire), fromBuilder = createRequire(join(builder.path, 'package.json'));
  const packages = new Map(), pending = ['@motionharness/sdk', 'react', 'react-dom', 'typescript', '@types/react', '@types/react-dom'].map(name => ({ name, from: fromBuilder }));
  try { while (pending.length) {
    const { name, from } = pending.shift(); if (packages.has(name)) continue;
    const value = await packageAt(name, from);
    const useNpm = typeof value.manifest.packageManager === 'string' && value.manifest.packageManager.startsWith('npm@');
    const raw = useNpm
      ? await command('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', packs], { cwd: value.path, env: { ...process.env, npm_config_loglevel: 'error', npm_config_update_notifier: 'false' } })
      : await command('pnpm', ['--config.ignore-scripts=true', 'pack', '--json', '--pack-destination', packs], { cwd: value.path, env: { ...process.env, npm_config_manage_package_manager_versions: 'false' } });
    const parsed = JSON.parse(raw);
    const output = Array.isArray(parsed) ? parsed[0] : parsed;
    const bytes = await readFile(resolve(packs, output.filename));
    packages.set(name, { ...value, bytes, integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` });
    for (const dependency of Object.keys(value.manifest.dependencies ?? {})) pending.push({ name: dependency, from: createRequire(join(value.path, 'package.json')) });
  } } catch (error) { await rm(temporary, { recursive: true, force: true }); throw error; }
  const requests = [], server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname); requests.push(path);
    for (const [name, item] of packages) {
      const tar = `/${name}/-/${name.split('/').at(-1)}-${item.manifest.version}.tgz`;
      if (path === tar) { response.setHeader('Content-Type', 'application/octet-stream'); response.end(item.bytes); return; }
      if (path === `/${name}`) {
        const origin = `http://127.0.0.1:${server.address().port}`;
        response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ name, 'dist-tags': { latest: item.manifest.version }, versions: { [item.manifest.version]: { ...item.manifest, dist: { tarball: origin + tar, integrity: item.integrity } } } })); return;
      }
    }
    response.statusCode = 404; response.end(JSON.stringify({ error: 'not_found', path }));
  });
  try {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    return { url: `http://127.0.0.1:${server.address().port}/`, requests, packages, async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(temporary, { recursive: true, force: true }); } };
  } catch (error) { await rm(temporary, { recursive: true, force: true }); throw error; }
}
