import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { auditPublicRepository, assertPublicFile, digest } from './audit-public-repository.mjs';
import { classifyPublicPath, projectGitAttributes, projectRootConfiguration, publicPolicy } from './public-repository-policy.mjs';
import { isolatedPnpmEnvironment, pnpmCommand, run } from './pnpm-process.mjs';

const workspace = fileURLToPath(new URL('..', import.meta.url));
const inside = (root, path) => {
  const name = relative(root, path);
  return name !== '' && name !== '..' && !name.startsWith(`..${sep}`) && !isAbsolute(name);
};
const git = (root, ...args) => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  return execFileSync('git', args, { cwd: root, env, maxBuffer: 32 * 1024 * 1024 }).toString();
};
const gitConfig = (root, name) => {
  try { return git(root, 'config', '--get', name).trim().toLowerCase(); } catch { return ''; }
};

const splitEntry = entry => [entry.slice(0, entry.indexOf('\t')), entry.slice(entry.indexOf('\t') + 1)];

// Export the bytes Git would commit, not checkout conversions such as Windows CRLF.
export function committedLineEndings(bytes, { index, worktree, attributes }, autocrlf) {
  if (!['crlf', 'mixed'].includes(worktree)) return bytes;
  const attribute = new Set(attributes.split(/\s+/).filter(Boolean));
  if (attribute.has('-text') || attribute.has('binary')) return bytes;
  const automatic = attribute.has('text=auto');
  const explicit = !automatic && (attribute.has('text') || [...attribute].some(value => value.startsWith('eol=')));
  const indexHasCrlf = ['crlf', 'mixed'].includes(index);
  if (!explicit && (indexHasCrlf || !automatic && !['true', 'input'].includes(autocrlf))) return bytes;
  return Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
}
async function regularFile(root, name) {
  const path = join(root, name);
  let stat;
  try { stat = await lstat(path); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  if (!stat.isFile()) throw new Error(`Public source must be a regular file, not a link/submodule: ${name}`);
  if (!inside(root, await realpath(path))) throw new Error(`Public source escapes through a parent link: ${name}`);
  let parent = dirname(path);
  while (parent !== root) {
    if ((await lstat(parent)).isSymbolicLink()) throw new Error(`Public source has a linked parent: ${name}`);
    parent = dirname(parent);
  }
  const bytes = await readFile(path);
  assertPublicFile(name, bytes);
  return { name, bytes, executable: Boolean(stat.mode & 0o111) };
}

export async function publicSourceFiles(root, { includeUntracked = false } = {}) {
  root = await realpath(root);
  if (await realpath(git(root, 'rev-parse', '--show-toplevel').trim()) !== root) throw new Error('Export source must be a Git workspace root');
  const tracked = git(root, 'ls-files', '--cached', '-z').split('\0').filter(Boolean);
  const untracked = git(root, 'ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean);
  const added = untracked.filter(name => classifyPublicPath(name) !== 'private');
  if (added.length && !includeUntracked) throw new Error(`Untracked public source requires explicit --include-untracked or git add: ${added.join(', ')}`);
  const lineEndings = new Map(git(root, 'ls-files', '--cached', '--others', '--exclude-standard', '--eol', '-z').split('\0').filter(Boolean).map(entry => {
    const [info, name] = splitEntry(entry);
    return [name, { index: /\bi\/(\S*)/.exec(info)?.[1] ?? '', worktree: /\bw\/(\S*)/.exec(info)?.[1] ?? '', attributes: info.split('attr/')[1]?.trim() ?? '' }];
  }));
  const autocrlf = gitConfig(root, 'core.autocrlf');
  const indexModes = gitConfig(root, 'core.filemode') === 'false'
    ? new Map(git(root, 'ls-files', '--stage', '-z').split('\0').filter(Boolean).map(entry => [splitEntry(entry)[1], entry.split(' ')[0]]))
    : new Map();
  const files = [];
  for (const name of [...new Set([...tracked, ...(includeUntracked ? added : [])])].sort()) {
    if (classifyPublicPath(name) === 'private') continue;
    const file = await regularFile(root, name);
    if (!file) continue;
    const eol = lineEndings.get(name);
    if (eol) file.bytes = committedLineEndings(file.bytes, eol, autocrlf);
    if (indexModes.has(name)) file.executable = indexModes.get(name) === '100755';
    files.push(file);
  }
  return files;
}

export async function preparePublicRepository({ source = workspace, output, includeUntracked = false, resolveLockfile = true }) {
  source = await realpath(source);
  if (!output) throw new Error('Use --out .tmp/<new-candidate>');
  output = resolve(source, output);
  const temporary = join(source, '.tmp');
  if (!inside(temporary, output)) throw new Error('Public output must be a new directory within the workspace .tmp/');
  for (const directory of [temporary, ...relative(temporary, dirname(output)).split(sep).filter(Boolean).map((_, index, parts) => join(temporary, ...parts.slice(0, index + 1)))]) {
    try {
      const stat = await lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Public output parent must be a regular directory within .tmp/');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await mkdir(directory);
    }
  }
  const files = await publicSourceFiles(source, { includeUntracked });
  const input = new Map(files.map(file => [file.name, file]));
  const read = name => {
    const file = input.get(name);
    if (!file) throw new Error(`Missing public input: ${name}`);
    return file.bytes.toString();
  };
  const projection = projectRootConfiguration({ manifest: JSON.parse(read('package.json')),
    workspace: parseYaml(read('pnpm-workspace.yaml')), turbo: JSON.parse(read('turbo.json')) });
  projection['pnpm-workspace.yaml'] = stringifyYaml(projection['pnpm-workspace.yaml']);
  projection['.gitattributes'] = projectGitAttributes(read('.gitattributes'));
  const lock = parseYaml(read('pnpm-lock.yaml'));
  const importers = new Set(['.', ...publicPolicy.packageRoots]);
  lock.importers = Object.fromEntries(Object.entries(lock.importers).filter(([name]) => importers.has(name)));
  projection['pnpm-lock.yaml'] = stringifyYaml(lock);
  await mkdir(output);
  const expectedFiles = {};
  for (const file of files) {
    const target = join(output, file.name);
    await mkdir(dirname(target), { recursive: true });
    const bytes = Buffer.from(projection[file.name] ?? file.bytes);
    await writeFile(target, bytes, { flag: 'wx' });
    await chmod(target, file.executable ? 0o755 : 0o644);
    expectedFiles[file.name] = { sha256: digest(bytes), bytes: bytes.length, executable: file.executable };
  }
  if (resolveLockfile) {
    const scratch = `${output}.tools`;
    await mkdir(scratch);
    const config = join(scratch, 'npmrc');
    await writeFile(config, '');
    const env = isolatedPnpmEnvironment(join(scratch, 'pnpm-store'), config);
    Object.assign(env, { TMPDIR: scratch, TMP: scratch, TEMP: scratch, npm_config_cache: join(scratch, 'npm') });
    await run(pnpmCommand, ['install', '--lockfile-only', '--ignore-scripts'], { cwd: output, env, timeoutMs: 180000 });
    await run(pnpmCommand, ['install', '--lockfile-only', '--frozen-lockfile', '--ignore-scripts'], { cwd: output, env, timeoutMs: 180000 });
    const bytes = await readFile(join(output, 'pnpm-lock.yaml'));
    expectedFiles['pnpm-lock.yaml'] = { sha256: digest(bytes), bytes: bytes.length, executable: false };
  }
  const report = await auditPublicRepository(output, { expectedFiles });
  const after = await publicSourceFiles(source, { includeUntracked });
  if (files.length !== after.length || files.some((file, index) => file.name !== after[index].name || !file.bytes.equals(after[index].bytes) || file.executable !== after[index].executable))
    throw new Error('Public source changed during export. Use a fresh candidate directory.');
  await writeFile(`${output}.report.json`, JSON.stringify({ ...report, sourceRevision: git(source, 'rev-parse', 'HEAD').trim(), includesWorkingTree: true, includesUntracked: includeUntracked, published: false }, null, 2) + '\n', { flag: 'wx' });
  return { directory: output, ...report };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), at = args.indexOf('--out');
  if (at < 0 || !args[at + 1] || args.some((arg, index) => index !== at && index !== at + 1 && arg !== '--include-untracked') || args.filter(arg => arg === '--out').length !== 1)
    throw new Error('Usage: pnpm prepare:public --out .tmp/<new-candidate> [--include-untracked]');
  const report = await preparePublicRepository({ output: args[at + 1], includeUntracked: args.includes('--include-untracked') });
  console.log(JSON.stringify({ ...report, files: undefined }, null, 2));
}
