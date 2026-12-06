import { cp, lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';

// Browser export remains a separately buildable workspace package. Native
// releases must not ship its encoders, even if a future dependency reintroduces it.
export const browserExportPackages = new Set(['@motionharness/renderer', '@mediabunny/aac-encoder']);
export function assertNativeDependencies(names) {
  for (const name of names) if (browserExportPackages.has(name)) throw new Error(`Browser export must remain a development dependency: ${name}`);
}

export async function installedPackage(name, from) {
  if (typeof name !== "string" || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)) throw new Error("Invalid installed package name");
  // A package can share a name with a Node builtin, such as the buffer polyfill.
  for (const search of from.resolve.paths(`${name}/package.json`) ?? []) {
    const directory = join(search, name);
    try { const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')); if (manifest.name === name) return { root: await realpath(directory), manifest }; }
    catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; }
  }
}
/** Inspect the already installed graph without resolving new registry versions
 * or requiring every protocol subpath to have a runtime export. */
export async function dependencyGraph(cliRoot) {
  const sourceManifest = JSON.parse(await readFile(join(cliRoot, 'package.json'), 'utf8'));
  const nodes = new Map(), byName = new Map(), omitted = [];
  const visit = async found => {
    if (nodes.has(found.root)) return nodes.get(found.root);
    const previous = byName.get(found.manifest.name);
    const node = { ...found, edges: new Map() }; nodes.set(found.root, node); if (!previous) byName.set(found.manifest.name, node);
    const from = createRequire(join(found.root, 'package.json'));
    const { dependencies = {}, optionalDependencies = {}, peerDependencies = {}, peerDependenciesMeta = {} } = found.manifest;
    for (const name of [...new Set([...Object.keys(dependencies), ...Object.keys(optionalDependencies), ...Object.keys(peerDependencies)])].sort()) {
      const child = await installedPackage(name, from);
      const required = name in dependencies && !(name in optionalDependencies) || name in peerDependencies && !peerDependenciesMeta[name]?.optional;
      if (!child) { if (required) throw new Error(`Required installed dependency missing: ${found.manifest.name} -> ${name}`); omitted.push({ owner: found.manifest.name, name }); continue; }
      const allows = (values, current) => !values || !values.includes(`!${current}`) &&
        (!values.some(value => !value.startsWith('!')) || values.includes(current) || values.includes('any'));
      if (!allows(child.manifest.os, process.platform) || !allows(child.manifest.cpu, process.arch)) {
        if (required) throw new Error(`Required dependency incompatible with release platform: ${name}`);
        omitted.push({ owner: found.manifest.name, name }); continue;
      }
      node.edges.set(name, await visit(child));
    }
    return node;
  };
  const from = createRequire(join(cliRoot, 'package.json'));
  for (const name of Object.keys(sourceManifest.dependencies).sort()) { const found = await installedPackage(name, from); if (!found) throw new Error(`CLI dependency missing: ${name}`); await visit(found); }
  // Conflicting leaf packages can safely live under each requesting package.
  // Dependency-bearing duplicates still need a more general placement strategy.
  for (const node of nodes.values()) if (node !== byName.get(node.manifest.name) &&
    (node.edges.size || byName.get(node.manifest.name).edges.size || node.manifest.name in sourceManifest.dependencies)) {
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
  return { manifest, removedLifecycle };
}
async function copyRegular(source, target) {
  const stat = await lstat(source);
  if (stat.isSymbolicLink() || !stat.isDirectory() && !stat.isFile()) throw new Error(`Unexpected package file type: ${source}`);
  await cp(source, target, { recursive: stat.isDirectory(), preserveTimestamps: true, filter: async path => {
    if (path !== source && ['node_modules', '.git'].includes(path.split(sep).at(-1))) return false;
    const stat = await lstat(path); if (stat.isSymbolicLink() || !stat.isDirectory() && !stat.isFile()) throw new Error(`Unexpected package file type: ${path}`); return true;
  } });
}
export async function copyDependencyGraph(graph, stage) {
  assertNativeDependencies(graph.nodes.map(node => node.manifest.name));
  const inventory = [];
  const placements = graph.nodes.flatMap(node => node === graph.byName.get(node.manifest.name)
    ? [{ node, path: node.manifest.name }]
    : graph.nodes.filter(parent => [...parent.edges.values()].includes(node)).map(parent => ({ node, path: join(parent.manifest.name, 'node_modules', node.manifest.name) })));
  for (const { node, path } of placements.sort((a, b) => a.path.localeCompare(b.path))) {
    const modules = resolve(stage, 'node_modules'), target = resolve(modules, path), sourceRoot = resolve(node.root);
    if (!target.startsWith(modules + sep)) throw new Error(`Invalid dependency destination: ${node.manifest.name}`);
    const firstParty = (node.manifest.name.startsWith('@motionharness/') || node.manifest.name === '@motionharness/sdk');
    const entries = firstParty ? node.manifest.files : (await readdir(node.root)).filter(name => !['node_modules', '.git', 'package.json'].includes(name));
    if (!Array.isArray(entries) || !entries.length) throw new Error(`Missing published-file contract for ${node.manifest.name}`);
    // A traversal may resolve back into the source while escaping a differently
    // nested destination. Check both boundaries and all entries before writing.
    const copies = entries.map(entry => {
      if (typeof entry !== 'string' || !entry || /[*?!\\\0]/.test(entry) || isAbsolute(entry) || /^[a-z]:/i.test(entry)
        || entry.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`Unsupported package file selection: ${entry}`);
      const source = resolve(sourceRoot, entry), destination = resolve(target, entry);
      if (!source.startsWith(sourceRoot + sep) || !destination.startsWith(target + sep)) throw new Error(`Unsupported package file selection: ${entry}`);
      return { source, destination };
    });
    await mkdir(target, { recursive: true });
    for (const { source, destination } of copies) await copyRegular(source, destination);
    const { manifest, removedLifecycle } = normalizedManifest(node);
    await writeFile(join(target, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
    inventory.push({ name: manifest.name, version: manifest.version, path: relative(stage, target), license: manifest.license ?? null, dependencies: Object.fromEntries([...node.edges].map(([name, child]) => [name, child.manifest.version])), removedLifecycle });
  }
  return inventory;
}
export async function filesUnder(root) {
  const files = [];
  async function walk(folder) { for (const entry of (await readdir(folder, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) { const path = join(folder, entry.name); if (entry.isDirectory()) await walk(path); else { if (!entry.isFile()) throw new Error(`Non-regular release payload: ${relative(root, path)}`); files.push({ path: relative(root, path).split(sep).join('/'), absolute: path }); } } }
  await walk(root); return files;
}
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
