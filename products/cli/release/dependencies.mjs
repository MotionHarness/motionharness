import { cp, lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';

export const browserExportPackages = new Set(['@motionharness/renderer', '@mediabunny/aac-encoder']);
const omittedOptionalPeers = new Set(['esbuild', 'jiti', '@types/node']);
const excludedTypescriptLocales = new Set(['cs', 'de', 'es', 'fr', 'it', 'ja', 'ko', 'pl', 'pt-br', 'ru', 'tr', 'zh-tw']);
const excludedTypescriptLibFiles = new Set([
  'tsc.js',
  '_tsc.js',
  'tsserver.js',
  '_tsserver.js',
  'tsserverlibrary.js',
  'tsserverlibrary.d.ts',
  'typingsInstaller.js',
  'watchGuard.js',
  'cancellationToken.js',
]);
const licenseFilename = /^(?:license|copying|notice|third_party_notices)(?:[.-].*)?$/i;

export function assertNativeDependencies(names) {
  for (const name of names) if (browserExportPackages.has(name)) throw new Error(`Browser export must remain a development dependency: ${name}`);
}

export async function installedPackage(name, from) {
  if (typeof name !== "string" || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new Error("Invalid installed package name");
  for (const search of from.resolve.paths(`${name}/package.json`) ?? []) {
    const directory = join(search, name);
    try { const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')); if (manifest.name === name) return { root: await realpath(directory), manifest }; }
    catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; }
  }
}

export async function dependencyGraph(cliRoot, { os = process.platform, cpu = process.arch } = {}) {
  const sourceManifest = JSON.parse(await readFile(join(cliRoot, 'package.json'), 'utf8'));
  const nodes = new Map(), byName = new Map(), omitted = [];
  const allows = (values, current) => !values || !values.includes(`!${current}`) &&
    (!values.some(value => !value.startsWith('!')) || values.includes(current) || values.includes('any'));
  const visit = async found => {
    if (nodes.has(found.root)) return nodes.get(found.root);
    const previous = byName.get(found.manifest.name);
    const node = { ...found, edges: new Map() }; nodes.set(found.root, node); if (!previous) byName.set(found.manifest.name, node);
    const from = createRequire(join(found.root, 'package.json'));
    const { dependencies = {}, optionalDependencies = {}, peerDependencies = {}, peerDependenciesMeta = {} } = found.manifest;
    for (const name of [...new Set([...Object.keys(dependencies), ...Object.keys(optionalDependencies), ...Object.keys(peerDependencies)])].sort()) {
      const optionalPeerOnly = !(name in dependencies) && !(name in optionalDependencies) && (name in peerDependencies) && Boolean(peerDependenciesMeta[name]?.optional);
      if (optionalPeerOnly && omittedOptionalPeers.has(name)) {
        omitted.push({ owner: found.manifest.name, name });
        continue;
      }
      const child = await installedPackage(name, from);
      const required = name in dependencies && !(name in optionalDependencies) || name in peerDependencies && !peerDependenciesMeta[name]?.optional;
      if (!child) { if (required) throw new Error(`Required installed dependency missing: ${found.manifest.name} -> ${name}`); omitted.push({ owner: found.manifest.name, name }); continue; }
      if (!allows(child.manifest.os, os) || !allows(child.manifest.cpu, cpu)) {
        if (required) throw new Error(`Required dependency incompatible with release platform: ${name}`);
        omitted.push({ owner: found.manifest.name, name }); continue;
      }
      node.edges.set(name, await visit(child));
    }
    return node;
  };
  const from = createRequire(join(cliRoot, 'package.json'));
  for (const name of Object.keys(sourceManifest.dependencies ?? {}).sort()) { const found = await installedPackage(name, from); if (!found) throw new Error(`CLI dependency missing: ${name}`); await visit(found); }
  for (const name of Object.keys(sourceManifest.optionalDependencies ?? {}).sort()) {
    const found = await installedPackage(name, from);
    if (!found || !allows(found.manifest.os, os) || !allows(found.manifest.cpu, cpu)) {
      omitted.push({ owner: sourceManifest.name, name });
      continue;
    }
    await visit(found);
  }
  for (const node of nodes.values()) if (node !== byName.get(node.manifest.name) &&
    (node.edges.size || byName.get(node.manifest.name).edges.size || node.manifest.name in (sourceManifest.dependencies ?? {}) || node.manifest.name in (sourceManifest.optionalDependencies ?? {}))) {
    throw new Error(`Distinct installed instances of ${node.manifest.name} require nested release placement`);
  }
  return { sourceManifest, nodes: [...nodes.values()], byName, omitted };
}

function normalizedManifest(node) {
  const manifest = structuredClone(node.manifest), removedLifecycle = [];
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) if (manifest[field]) {
    manifest[field] = Object.fromEntries(Object.keys(manifest[field]).sort().flatMap(name => { const target = node.edges.get(name); return target ? [[name, target.manifest.version]] : []; }));
    if (!Object.keys(manifest[field]).length) delete manifest[field];
  }
  if (manifest.peerDependenciesMeta) { manifest.peerDependenciesMeta = Object.fromEntries(Object.entries(manifest.peerDependenciesMeta).filter(([name]) => manifest.peerDependencies?.[name])); if (!Object.keys(manifest.peerDependenciesMeta).length) delete manifest.peerDependenciesMeta; }
  delete manifest.devDependencies;
  if (manifest.scripts) { for (const hook of ['preinstall', 'install', 'postinstall', 'prepare', 'prepublish', 'prepublishOnly']) if (manifest.scripts[hook]) { removedLifecycle.push(hook); delete manifest.scripts[hook]; } }
  if (manifest.name === 'lucide-react' && manifest.module) manifest.main = manifest.module;
  return { manifest, removedLifecycle };
}

export function shouldIncludePackageEntry(packageName, relPath, isDirectory, firstParty) {
  if (firstParty) return true;
  const normalized = relPath.split(sep).join('/');
  const base = normalized.split('/').at(-1) ?? '';
  if (!isDirectory && licenseFilename.test(base)) return true;
  if (!isDirectory && normalized.endsWith('.map')) return false;
  if (!isDirectory && /^(?:changelog|history)\.md$/i.test(base)) return false;

  if (packageName === 'lucide-react') {
    if (normalized === 'dist/cjs' || normalized.startsWith('dist/cjs/')) return false;
    if (normalized === 'dist/umd' || normalized.startsWith('dist/umd/')) return false;
    if (!isDirectory && /\.(?:d\.ts|d\.mts|d\.cts)$/.test(normalized)) return false;
    if (!isDirectory && /(?:^|\/)(?:dynamicIconImports|DynamicIcon|dynamic)\./.test(normalized)) return false;
    return true;
  }
  if (packageName === 'typescript') {
    if (normalized === 'bin' || normalized.startsWith('bin/')) return false;
    if (normalized.startsWith('lib/')) {
      const rest = normalized.slice(4);
      const firstSegment = rest.split('/')[0];
      if (excludedTypescriptLocales.has(firstSegment)) return false;
      if (!isDirectory && excludedTypescriptLibFiles.has(rest)) return false;
    }
    return true;
  }
  if (packageName === 'mediabunny') {
    if (normalized === 'dist/bundles' || normalized.startsWith('dist/bundles/')) return false;
    if (normalized === 'src' || normalized.startsWith('src/')) return false;
    return true;
  }
  if (packageName === '@dimforge/rapier3d-compat') {
    if (isDirectory) return true;
    return /\.(?:d\.ts|d\.mts|d\.cts)$/.test(normalized) || base === 'package.json';
  }
  if (packageName === 'three') {
    if (normalized === 'src' || normalized.startsWith('src/')) return false;
    if (!isDirectory && normalized.startsWith('build/') && normalized.endsWith('.cjs')) return false;
    return true;
  }
  if (packageName === 'react-dom') {
    if (!isDirectory && (
      /^cjs\/react-dom-(?:server|profiling|test-utils)/.test(normalized) ||
      /^(?:server\.|profiling\.js$|test-utils\.js$)/.test(normalized)
    )) return false;
    return true;
  }
  return true;
}

async function copyRegular(source, target, { packageName, sourceRoot, firstParty }) {
  const stat = await lstat(source);
  if (stat.isSymbolicLink() || !stat.isDirectory() && !stat.isFile()) throw new Error(`Unexpected package file type: ${source}`);
  const rootRel = relative(sourceRoot, source);
  if (rootRel && !shouldIncludePackageEntry(packageName, rootRel, stat.isDirectory(), firstParty)) return;
  await cp(source, target, { recursive: stat.isDirectory(), preserveTimestamps: true, filter: async path => {
    if (path !== source && ['node_modules', '.git'].includes(path.split(sep).at(-1))) return false;
    const entryStat = await lstat(path);
    if (entryStat.isSymbolicLink() || !entryStat.isDirectory() && !entryStat.isFile()) throw new Error(`Unexpected package file type: ${path}`);
    const rel = relative(sourceRoot, path);
    if (rel && !shouldIncludePackageEntry(packageName, rel, entryStat.isDirectory(), firstParty)) return false;
    return true;
  } });
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
  return results;
}

export async function copyDependencyGraph(graph, stage) {
  assertNativeDependencies(graph.nodes.map(node => node.manifest.name));
  const placements = graph.nodes.flatMap(node => node === graph.byName.get(node.manifest.name)
    ? [{ node, path: node.manifest.name }]
    : graph.nodes.filter(parent => [...parent.edges.values()].includes(node)).map(parent => ({ node, path: join(parent.manifest.name, 'node_modules', node.manifest.name) })))
    .sort((a, b) => a.path.localeCompare(b.path));

  const modules = resolve(stage, 'node_modules');
  const prepared = [];
  for (const { node, path } of placements) {
    const target = resolve(modules, path), sourceRoot = resolve(node.root);
    if (!target.startsWith(modules + sep)) throw new Error(`Invalid dependency destination: ${node.manifest.name}`);
    const firstParty = (node.manifest.name.startsWith('@motionharness/') || node.manifest.name === '@motionharness/sdk');
    const entries = firstParty ? node.manifest.files : (await readdir(node.root)).filter(name => !['node_modules', '.git', 'package.json'].includes(name));
    if (!Array.isArray(entries) || !entries.length) throw new Error(`Missing published-file contract for ${node.manifest.name}`);
    const copies = entries.map(entry => {
      if (typeof entry !== 'string' || !entry || /[*?!\\\0]/.test(entry) || isAbsolute(entry) || /^[a-z]:/i.test(entry)
        || entry.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`Unsupported package file selection: ${entry}`);
      const source = resolve(sourceRoot, entry), destination = resolve(target, entry);
      if (!source.startsWith(sourceRoot + sep) || !destination.startsWith(target + sep)) throw new Error(`Unsupported package file selection: ${entry}`);
      return { source, destination };
    });
    prepared.push({ node, target, sourceRoot, firstParty, copies });
  }

  return runPool(prepared, 16, async ({ node, target, sourceRoot, firstParty, copies }) => {
    await mkdir(target, { recursive: true });
    for (const { source, destination } of copies) await copyRegular(source, destination, { packageName: node.manifest.name, sourceRoot, firstParty });
    const { manifest, removedLifecycle } = normalizedManifest(node);
    await writeFile(join(target, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
    return { name: manifest.name, version: manifest.version, path: relative(stage, target), license: manifest.license ?? null, dependencies: Object.fromEntries([...node.edges].map(([name, child]) => [name, child.manifest.version])), removedLifecycle };
  });
}

export async function pruneLucideReact(stage) {
  const lucideRoot = join(stage, 'node_modules/lucide-react');
  const barrelPath = join(lucideRoot, 'dist/esm/lucide-react.mjs');
  const iconsDir = join(lucideRoot, 'dist/esm/icons');
  let barrel;
  try { barrel = await readFile(barrelPath, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return { pruned: false, keptIcons: 0 }; throw error; }

  const scanRoots = [join(stage, 'node'), join(stage, 'node_modules/@motionharness')];
  const importedNames = new Set();
  for (const scanRoot of scanRoots) {
    let entries;
    try { entries = await filesUnder(scanRoot); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    for (const file of entries) {
      if (!/\.(?:[cm]?js|tsx?)$/.test(file.path)) continue;
      const source = await readFile(file.absolute, 'utf8');
      if (!source.includes('lucide-react')) continue;
      if (/import\s*\*\s*as\s+\w+\s+from\s*['"]lucide-react['"]/.test(source) || /import\s*\(\s*['"]lucide-react['"]\s*\)/.test(source)) {
        return { pruned: false, keptIcons: 0 };
      }
      const importRegex = /(?:import|export)\s*\{([^{}]*)\}\s*from\s*['"]lucide-react['"]/g;
      for (const match of source.matchAll(importRegex)) {
        for (const part of match[1].split(',')) {
          const cleaned = part.replace(/\btype\s+/, '').trim();
          if (!cleaned) continue;
          const original = cleaned.split(/\s+as\s+/)[0].trim();
          if (original) importedNames.add(original);
        }
      }
    }
  }
  if (!importedNames.size || importedNames.has('icons')) return { pruned: false, keptIcons: 0 };

  const keptFiles = new Set();
  const keptLines = [];
  const exportIconLine = /^export\s+\{([^}]+)\}\s+from\s+['"]\.\/icons\/([^'"]+)['"];?\s*$/;
  for (const line of barrel.split('\n')) {
    if (line.startsWith('import * as index from') || line.startsWith('export { index as icons }') || line.startsWith('//# sourceMappingURL=')) continue;
    const match = exportIconLine.exec(line);
    if (!match) {
      keptLines.push(line);
      continue;
    }
    const exportedAliases = match[1].split(',').map(part => part.trim().split(/\s+as\s+/).at(-1)?.trim()).filter(Boolean);
    if (exportedAliases.some(alias => importedNames.has(alias))) {
      keptFiles.add(match[2]);
      keptLines.push(line);
    }
  }
  if (!keptFiles.size) return { pruned: false, keptIcons: 0 };

  await writeFile(barrelPath, keptLines.join('\n') + '\n');
  const iconFiles = await readdir(iconsDir);
  await runPool(iconFiles.filter(name => !keptFiles.has(name)), 32, name => rm(join(iconsDir, name), { force: true }));
  return { pruned: true, keptIcons: keptFiles.size };
}

export async function filesUnder(root) {
  const files = [];
  async function walk(folder) { for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) { const path = join(folder, entry.name); if (entry.isDirectory()) await walk(path); else { if (!entry.isFile()) throw new Error(`Non-regular release payload: ${relative(root, path)}`); files.push({ path: relative(root, path).split(sep).join('/'), absolute: path }); } } }
  await walk(root); return files;
}
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
