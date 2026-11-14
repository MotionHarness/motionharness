import { parse as parseYaml } from 'yaml';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, resolve, relative, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { classifyPublicPath, publicPolicy, repositoryUrl, licenseForPackage, runsPrivateScript } from './public-repository-policy.mjs';

export const digest = data => createHash('sha256').update(data).digest('hex');
const archiveSignatures = [
  { format: 'gzip', offset: 0, hex: '1f8b' },
  { format: 'zip', offset: 0, hex: '504b0304' },
  { format: 'zip', offset: 0, hex: '504b0506' },
  { format: 'zip', offset: 0, hex: '504b0708' },
  { format: 'xz', offset: 0, hex: 'fd377a585a00' },
  { format: 'bzip2', offset: 0, hex: '425a68' },
  { format: '7z', offset: 0, hex: '377abcaf271c' },
  { format: 'rar', offset: 0, hex: '526172211a0700' },
  { format: 'rar', offset: 0, hex: '526172211a070100' },
  { format: 'tar', offset: 257, hex: '7573746172' },
].map(({ format, offset, hex }) => ({ format, offset, bytes: Buffer.from(hex, 'hex') }));
const within = (root, target) => {
  const path = relative(root, target);
  return path === '' || !isAbsolute(path) && path !== '..' && !path.startsWith('../') && !path.startsWith('..\\');
};
export function assertPublicFile(name, data) {
  if (classifyPublicPath(name) === 'private') throw new Error(`File is outside the public scope: ${name}`);
  if (publicPolicy.archiveExtensions.includes(name.split('.').at(-1).toLowerCase())
      || archiveSignatures.some(({ offset, bytes }) => data.subarray(offset, offset + bytes.length).equals(bytes)))
    throw new Error(`Archives are not public source inputs: ${name}`);
  const text = data.toString('utf8');
  if (text.startsWith('version https://git-lfs.github.com/spec/v1\n')) throw new Error(`Unresolved Git LFS pointer: ${name}. Fetch and checkout LFS objects before exporting.`);
  if (/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/.test(text))
    throw new Error(`Possible credential in public file: ${name}`);
}

export async function validatePublicDependencies(root, files) {
  const manifests = new Map();
  const json = async name => JSON.parse(await readFile(join(root, name), 'utf8'));
  const rootManifest = await json('package.json');
  for (const path of publicPolicy.packageRoots) {
    const manifest = await json(`${path}/package.json`);
    if (manifests.has(manifest.name)) throw new Error(`Duplicate workspace package: ${manifest.name}`);
    manifests.set(manifest.name, { path, manifest });
    if (manifest.license !== licenseForPackage(manifest.name) || manifest.repository?.url !== repositoryUrl)
      throw new Error(`Public package license/repository drift: ${path}`);
    const license = await readFile(join(root, path, 'LICENSE'), 'utf8');
    const expected = await readFile(join(root, 'licenses', `${licenseForPackage(manifest.name)}.txt`), 'utf8');
    if (license !== expected) throw new Error(`Package needs its complete license: ${path}`);
  }
  for (const { path, manifest } of [{ path: '.', manifest: rootManifest }, ...manifests.values()]) {
    for (const kind of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [name, specifier] of Object.entries(manifest[kind] ?? {})) {
        if (specifier.startsWith('workspace:')) {
          if (!manifests.has(name)) throw new Error(`Missing workspace dependency ${name} in ${path}`);
        } else if (/^(?:file:|link:)/.test(specifier)) {
          const target = resolve(root, path, specifier.replace(/^(?:file:|link:)/, ''));
          if (!within(root, target) || !files.has(relative(root, target).replaceAll('\\', '/')))
            throw new Error(`Local dependency escapes public files in ${path}: ${specifier}`);
        } else if (name.startsWith('@motionharness/') && !manifests.has(name)) {
          throw new Error(`Unavailable first-party dependency ${name} in ${path}`);
        }
      }
    }
    for (const command of Object.values(manifest.scripts ?? {})) {
      if (/(?:products\/(?:backend|website)|examples\/|templates\/|scripts\/(?:community\/|dev-auth|telemetry-))/.test(command))
        throw new Error(`Private command dependency in ${path}: ${command}`);
    }
  }
  for (const path of ['products/cli/Cargo.toml', 'packages/edit-kernel/Cargo.toml']) {
    const cargo = await readFile(join(root, path), 'utf8');
    if (!/^license\s*=\s*"GPL-3\.0-only"$/m.test(cargo)) throw new Error(`Cargo license drift: ${path}`);
    if (!cargo.includes(`repository = "https://github.com/${publicPolicy.repository}"`)) throw new Error(`Cargo repository drift: ${path}`);
    const license = await readFile(join(root, dirname(path), 'LICENSE'), 'utf8');
    if (license !== await readFile(join(root, 'licenses', `${publicPolicy.applicationLicense}.txt`), 'utf8')) throw new Error(`Cargo package needs its complete license: ${path}`);
    for (const match of cargo.matchAll(/\bpath\s*=\s*"([^"]+)"/g)) {
      const target = resolve(root, dirname(path), match[1]);
      if (!within(root, target)) throw new Error(`Cargo path escapes public repository: ${path}`);
      const name = relative(root, target).replaceAll('\\', '/');
      if (!files.has(name) && !files.has(`${name}/Cargo.toml`)) throw new Error(`Missing Cargo path dependency: ${name}`);
    }
  }
  const workspace = parseYaml(await readFile(join(root, 'pnpm-workspace.yaml'), 'utf8'));
  if (JSON.stringify(workspace.packages) !== JSON.stringify(publicPolicy.packageRoots)) throw new Error('Public workspace members differ from policy');
  const lock = parseYaml(await readFile(join(root, 'pnpm-lock.yaml'), 'utf8'));
  const importers = new Set(['.', ...publicPolicy.packageRoots]);
  if (Object.keys(lock.importers ?? {}).length !== importers.size || Object.keys(lock.importers ?? {}).some(name => !importers.has(name)))
    throw new Error('Public lockfile contains missing or private importers');
  for (const [owner, importer] of Object.entries(lock.importers)) {
    for (const deps of Object.values(importer)) for (const dependency of Object.values(deps ?? {})) {
      const version = dependency?.version;
      if (typeof version === 'string' && /^(?:link:|file:)/.test(version)) {
        const name = relative(root, resolve(root, owner, version.replace(/^(?:link:|file:)/, ''))).replaceAll('\\', '/');
        if (!importers.has(name)) throw new Error(`Lockfile local dependency escapes workspace: ${owner} -> ${version}`);
      }
    }
  }
  for (const key of Object.keys(lock.packages ?? {})) if (/(?:file:|git\+|ssh:)/.test(key)) throw new Error(`Non-registry dependency in public lockfile: ${key}`);
  for (const [name, command] of Object.entries(rootManifest.scripts)) if (publicPolicy.privateCommands.includes(name) || runsPrivateScript(command)) throw new Error(`Private root command: ${name}`);
  if (rootManifest.license !== publicPolicy.applicationLicense || rootManifest.repository?.url !== repositoryUrl) throw new Error('Public root metadata differs from policy');
  const config = rootManifest.motionharnessWorkspace;
  if (JSON.stringify(config.members) !== JSON.stringify(publicPolicy.packageRoots)) throw new Error('Task members differ from public workspace');
  for (const key of ['tests', 'browser', 'capture']) for (const item of config[key]) if (!files.has(item.path)) throw new Error(`Task references a missing public file: ${item.path}`);
  return manifests.size;
}

export async function auditPublicRepository(directory, { expectedFiles } = {}) {
  const root = resolve(directory), files = new Map();
  if (!expectedFiles) {
    const report = JSON.parse(await readFile(`${root}.report.json`, 'utf8'));
    if (!report.passed || !report.files) throw new Error('Missing public source inventory');
    expectedFiles = report.files;
  }
  const directories = new Set(Object.keys(expectedFiles).flatMap(name => name.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'))));
  async function visit(path) {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const target = join(path, entry.name), name = relative(root, target).replaceAll('\\', '/');
      if (entry.isSymbolicLink()) throw new Error(`Public repository contains a symbolic link: ${name}`);
      if (entry.isDirectory()) {
        if (publicPolicy.excludedSegments.includes(entry.name) || !directories.has(name)) throw new Error(`Unexpected public directory: ${name}`);
        await visit(target);
      } else {
        if (!entry.isFile()) throw new Error(`Public input must be a regular file: ${name}`);
        const bytes = await readFile(target);
        assertPublicFile(name, bytes);
        // Windows file systems cannot store POSIX modes; the inventory records the Git mode there.
        const executable = process.platform === 'win32' ? Boolean(expectedFiles[name]?.executable) : Boolean((await lstat(target)).mode & 0o111);
        files.set(name, { sha256: digest(bytes), bytes: bytes.length, executable });
      }
    }
  }
  if (!(await lstat(root)).isDirectory()) throw new Error('Public root must be a regular directory');
  await visit(root);
  for (const name of [...publicPolicy.rootFiles, ...publicPolicy.projectedFiles]) if (!files.has(name)) throw new Error(`Missing required public root file: ${name}`);
  const packageCount = await validatePublicDependencies(root, files);
  if (expectedFiles) {
    for (const name of new Set([...Object.keys(expectedFiles), ...files.keys()])) {
      if (JSON.stringify(files.get(name)) !== JSON.stringify(expectedFiles[name])) throw new Error(`Public candidate changed: ${name}`);
    }
  }

  return { passed: true, files: Object.fromEntries(files), packageCount, fileCount: files.size,
    bytes: [...files.values()].reduce((sum, file) => sum + file.bytes, 0), gitHistoryIncluded: false };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/audit-public-repository.mjs <candidate>');
  const report = await auditPublicRepository(process.argv[2]);
  console.log(JSON.stringify({ ...report, files: undefined }, null, 2));
}
