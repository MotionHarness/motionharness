import { spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, writeFile, mkdtemp, readdir, stat, chmod } from 'node:fs/promises';
import { basename, join, resolve, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
// Retain the former opt-in argument for compatible release commands; native resources are required.
if (process.argv.slice(2).some(arg => arg !== '--experimental-ofx')) throw new Error('Unknown package option');
if (process.platform !== 'darwin') throw new Error('The complete DaVinci bridge package currently supports macOS only.');
const root = fileURLToPath(new URL('..', import.meta.url));
const temporary = resolve(root, '../../../.tmp/bridge-davinci/packages');
await mkdir(temporary, { recursive: true });
const working = await mkdtemp(join(temporary, 'package-'));
const run = (program, args, cwd=root) => { const result=spawnSync(program,args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']});if(result.error)throw result.error;if(result.status!==0)throw new Error(result.stderr||result.stdout||`${program} failed`);return result.stdout; };
const native = process.env.MH_BRIDGE_NATIVE_BUILD ? resolve(process.env.MH_BRIDGE_NATIVE_BUILD) : await mkdtemp(join(temporary, 'native-'));
if (!process.env.MH_BRIDGE_NATIVE_BUILD) run(process.execPath, [join(root, 'native/build.mjs'), native]);
const nativeExecutables = [
  'MotionHarnessBridge.app/Contents/MacOS/MotionHarnessBridge',
  'HotionHarness.ofx.bundle/Contents/MacOS/HotionHarness.ofx',
  'MotionHarnessInstall',
];
for (const name of [...nativeExecutables, 'MotionHarnessBridge.app/Contents/Info.plist', 'HotionHarness.ofx.bundle/Contents/Info.plist']) {
  const present = await stat(join(native, name)).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (!present?.isFile() || present.size === 0) throw new Error(`Complete native build required; missing or empty ${name}. Run native/build.mjs and retry.`);
}
run('pnpm',['run','build']);
for (const name of ['dist','resources','README.md','bridge-manifest.json','LICENSE','NOTICE','OPENFX_LICENSE','THIRD_PARTY_NOTICES.md']) await cp(join(root,name),join(working,name),{recursive:true});
// Native binaries are release inputs, never files committed into the source tree.
{
  for (const name of ['MotionHarnessBridge.app', 'HotionHarness.ofx.bundle', 'MotionHarnessInstall']) await cp(join(native, name), join(working, 'resources', name), { recursive: true });
  for (const name of nativeExecutables) await chmod(join(working, 'resources', name), 0o755);
  const manifest = JSON.parse(await readFile(join(working, 'bridge-manifest.json'), 'utf8'));
  const files = new Map(manifest.files.map(file => [file.path, file]));
  async function gather(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw new Error('Native release resources cannot contain symlinks');
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await gather(path);
      else if (entry.isFile()) {
        const name = relative(working, path).split(sep).join('/');
        files.set(name, { path: name, sha256: createHash('sha256').update(await readFile(path)).digest('hex'), executable: Boolean((await stat(path)).mode & 0o111) });
      }
    }
  }
  await gather(join(working, 'resources'));
  manifest.files = [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
  await writeFile(join(working, 'bridge-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
}
const metadata = JSON.parse(await readFile(join(root,'package.json'),'utf8'));
delete metadata.dependencies; delete metadata.devDependencies; delete metadata.scripts;
Object.assign(metadata, { os: ['darwin'], cpu: ['arm64', 'x64'] });
await writeFile(join(working,'package.json'),JSON.stringify(metadata,null,2)+'\n');
const archiveDirectory = join(temporary, 'archives', basename(working));
await mkdir(archiveDirectory, { recursive: true });
const packed = JSON.parse(run('npm',['pack','--json','--ignore-scripts','--pack-destination',archiveDirectory],working));
const files = packed[0].files.map(file=>file.path);
for (const name of nativeExecutables) {
  if (!files.includes(`resources/${name}`)) throw new Error(`Complete package is missing resources/${name}`);
}
if (files.some(path => /(?:^|\/)(?:node_modules|\.tmp|tests|src)(?:\/|$)|\.log$|\.map$/.test(path))) throw new Error('Optional package contains a development artifact');
process.stdout.write(JSON.stringify({packageDirectory:working,tarball:join(archiveDirectory,packed[0].filename),files:files.length,bytes:packed[0].size})+'\n');
