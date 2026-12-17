import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { copyFile, readFile, writeFile, readdir } from 'node:fs/promises';
import { dirname, resolve, relative, sep } from 'node:path';
import { cliRange } from './cli-range.mjs';
const root = new URL('..', import.meta.url);
const directory = fileURLToPath(root), files = [];
const built = await build({ entryPoints: [fileURLToPath(new URL('../src/runner.ts', import.meta.url))], outfile: fileURLToPath(new URL('../dist/runner.mjs', import.meta.url)),
  absWorkingDir: directory, metafile: true, bundle: true, platform: 'node', format: 'esm', target: 'node22', sourcemap: false,
  banner: { js: "import { createRequire as __bridgeRequire } from 'node:module'; const require = __bridgeRequire(import.meta.url);" } });
const packages = new Map();
for (const input of Object.keys(built.metafile.inputs).filter(path => path.includes('node_modules/'))) {
  let location = dirname(resolve(directory, input));
  while (dirname(location) !== location) {
    const metadata = await readFile(resolve(location, 'package.json'), 'utf8').then(JSON.parse).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (metadata?.name) { packages.set(`${metadata.name}@${metadata.version}`, { location, metadata }); break; }
    location = dirname(location);
  }
}
let notices = '# Bundled third-party notices\n\nThe following installed packages contribute code to the self-contained runner. Their original license notices follow in full.\n';
for (const [name, { location, metadata }] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
  const names = (await readdir(location)).filter(name => /^(license|licence|notice)(?:[._-].*)?$/i.test(name)).sort();
  if (!names.length) throw new Error(`Bundled dependency has no license notice: ${name}`);
  notices += `\n## ${name}\n\nLicense: ${metadata.license ?? 'See notice below'}.\n`;
  for (const name of names) notices += `\n### ${name}\n\n${await readFile(resolve(location, name), 'utf8')}\n`;
}
await writeFile(resolve(directory, 'THIRD_PARTY_NOTICES.md'), notices.trimEnd() + '\n');
for (const name of ['README.md', 'LICENSE', 'NOTICE', 'OPENFX_LICENSE', 'THIRD_PARTY_NOTICES.md']) files.push(resolve(directory, name));
async function gather(path) {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) throw new Error('Package resources cannot contain symlinks');
    const full = resolve(path, entry.name);
    if (entry.isDirectory()) await gather(full);
    else if (entry.isFile()) files.push(full);
  }
}
files.push(resolve(directory, 'dist/runner.mjs'));
for (const name of ['resolve_rpc.py', 'inspector_runtime.py', 'intrinsic_runtime.py', 'instance_runtime.py', 'legacy_conversion.py', 'runtime_io.py']) {
  const path = resolve(directory, 'dist', name);
  await copyFile(resolve(directory, 'scripts', name), path);
  files.push(path);
}
await gather(resolve(directory, 'resources')).catch(error => { if (error.code !== 'ENOENT') throw error; });
const manifest = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8'));
const cliVersion = JSON.parse(await readFile(resolve(directory, '../../../products/cli/package.json'), 'utf8')).version;
const record = { schemaVersion: 1, name: manifest.name, version: manifest.version, protocol: 1, cliVersion, cliRange: cliRange(cliVersion), nativeBuilder: true,
  files: await Promise.all(files.sort().map(async path => ({ path: relative(directory, path).split(sep).join('/'), sha256: createHash('sha256').update(await readFile(path)).digest('hex') }))) };
await writeFile(resolve(directory, 'bridge-manifest.json'), JSON.stringify(record, null, 2) + '\n');
