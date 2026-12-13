import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha512Integrity } from './dependencies.mjs';

export const DEFAULT_ENTRY_FILES = [
  ['npm-entry.mjs', 'mh'],
  ['npm-launcher.mjs', 'npm-resolve.mjs'],
  ['windows-update.mjs', 'windows-update.mjs'],
];

export const releaseTmpBase = suite => fileURLToPath(new URL(`../../../.tmp/${suite}/`, import.meta.url));

export async function tempDir(t, suite, prefix = 'case-', { real = false } = {}) {
  const base = releaseTmpBase(suite);
  await mkdir(base, { recursive: true });
  const dir = await mkdtemp(join(base, prefix));
  const resolved = real ? await realpath(dir) : dir;
  t.after(() => rm(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return resolved;
}

export async function withTempDir(suite, action, prefix = 'case-') {
  const base = releaseTmpBase(suite);
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, prefix));
  try {
    return await action(root);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

export async function writeFileAt(root, relPath, contents) {
  const target = join(root, relPath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, contents);
}

export const writeJsonAt = (root, relPath, value, indent) =>
  writeFileAt(root, relPath, indent === undefined ? JSON.stringify(value) : JSON.stringify(value, null, indent));

export const readJson = async path => JSON.parse(await readFile(path, 'utf8'));

export function execute(program, args, env, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', bytes => { stdout += bytes; });
    child.stderr.on('data', bytes => { stderr += bytes; });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve(stdout.trim()) : reject(new Error(`Subprocess failed (${code}): ${stderr}`)));
  });
}

export async function isolatedNpmEnv(directory, { prefix, registryUrl, cacheDir = join(directory, 'cache'), baseEnv = process.env, extra = {} }) {
  const npmrc = join(directory, 'npmrc');
  await writeFile(npmrc, '');
  const env = {
    ...baseEnv,
    CI: 'true',
    npm_config_prefix: prefix,
    npm_config_cache: cacheDir,
    npm_config_registry: registryUrl,
    npm_config_userconfig: npmrc,
    npm_config_globalconfig: join(directory, 'global-npmrc'),
    MH_TELEMETRY_ENDPOINT: '',
    ...extra,
  };
  for (const name of Object.keys(env)) {
    if (/^NPM_CONFIG_/i.test(name) && name !== name.toLowerCase()) delete env[name];
  }
  return env;
}

export async function createMockNpmRegistry(t, { latestTag, onTarball, onMetadata, fallbackRegistry } = {}) {
  const packages = new Map();
  const requests = [];
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      requests.push(path);
      for (const [name, versions] of packages) {
        const item = versions.find(entry => path === '/' + entry.filename);
        if (item) {
          if (onTarball && await onTarball(item, req, res)) return;
          if (item.path) {
            res.setHeader('Content-Length', item.size);
            createReadStream(item.path).pipe(res);
          } else {
            res.end(item.bytes);
          }
          return;
        }
        if (path === '/' + name) {
          if (onMetadata && await onMetadata(name, req, res)) return;
          const latest = typeof latestTag === 'function' ? latestTag(name, versions) : (latestTag ?? versions.at(-1).manifest.version);
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({
            name,
            'dist-tags': { latest },
            versions: Object.fromEntries(versions.map(entry => [entry.manifest.version, {
              ...entry.manifest,
              dist: { tarball: `http://127.0.0.1:${server.address().port}/${entry.filename}`, integrity: entry.integrity },
            }])),
          }));
          return;
        }
      }
      if (fallbackRegistry) {
        const response = await fetch(fallbackRegistry + req.url.replace(/^\//, ''));
        res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') ?? 'application/octet-stream' });
        res.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      res.writeHead(404).end('{}');
    } catch (error) {
      res.writeHead(500).end(String(error));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { server, url: `http://127.0.0.1:${server.address().port}/`, packages, requests };
}

export async function packCliPackages({
  root,
  versions,
  packages,
  run,
  writeBinary,
  entryName = '@motionharness/cli',
  os = process.platform,
  cpu = process.arch,
  platformName = `@motionharness/cli-${os}-${cpu}`,
  entryFiles = DEFAULT_ENTRY_FILES,
  includeEngines = true,
  stream = false,
}) {
  for (const version of versions) {
    for (const name of [entryName, platformName]) {
      const folder = join(root, `${name.replaceAll('/', '-')}-${version}`);
      await mkdir(join(folder, 'bin'), { recursive: true });
      const manifest = {
        name,
        version,
        type: 'module',
        ...(name === entryName
          ? { ...(includeEngines ? { engines: { node: '>=22.15.0' } } : {}), bin: { mh: 'bin/mh' }, optionalDependencies: { [platformName]: version } }
          : { os: [os], cpu: [cpu] }),
      };
      await writeFile(join(folder, 'package.json'), JSON.stringify(manifest));
      if (name === entryName) {
        for (const [source, target] of entryFiles) {
          await cp(new URL(source, import.meta.url), join(folder, 'bin', target));
        }
        if (os !== 'win32') await chmod(join(folder, 'bin/mh'), 0o755);
      } else {
        await writeBinary(folder, version);
      }
      const [packed] = JSON.parse(await run('npm', ['pack', '--json', '--ignore-scripts', folder, '--pack-destination', root]));
      const archivePath = join(root, packed.filename);
      let entry;
      if (stream) {
        const hash = createHash('sha512');
        for await (const chunk of createReadStream(archivePath)) hash.update(chunk);
        entry = { manifest, path: archivePath, filename: packed.filename, size: packed.size, integrity: `sha512-${hash.digest('base64')}` };
      } else {
        const bytes = await readFile(archivePath);
        entry = { manifest, filename: packed.filename, bytes, integrity: sha512Integrity(bytes) };
      }
      packages.set(name, [...packages.get(name) ?? [], entry]);
    }
  }
}
