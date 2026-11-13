import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runProcesses } from './processes.mjs';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const hash = data => createHash('sha256').update(data).digest('hex');
const inside = (root, path) => {
  const name = relative(root, path);
  return name !== '' && name !== '..' && !name.startsWith(`..${sep}`) && !isAbsolute(name);
};
function git(root, ...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  return execFileSync('git', args, { cwd: root, env, maxBuffer: 32 * 1024 * 1024 });
}
function names(root) {
  return git(root, 'ls-files', '--cached', '--others', '--exclude-standard', '-z').toString().split('\0').filter(Boolean);
}
function inventory(root, paths = names(root)) {
  return [...new Set(paths)].sort().flatMap(name => {
    const path = resolve(root, name);
    if (!inside(root, path) || name.split('/').includes('.git')) throw new Error(`Invalid source path: ${name}`);
    let stat;
    try { stat = lstatSync(path); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const symlink = stat.isSymbolicLink();
    if (!symlink && !stat.isFile()) throw new Error(`Unsupported source entry (including submodules): ${name}`);
    const data = symlink ? Buffer.from(readlinkSync(path)) : readFileSync(path);
    if (symlink && (isAbsolute(data.toString()) || !inside(root, resolve(dirname(path), data.toString())))) {
      throw new Error(`Source symlink must stay within the snapshot: ${name}`);
    }
    // Also check chains of relative links. Dangling internal links are preserved.
    if (symlink && existsSync(path) && !inside(root, realpathSync(path))) throw new Error(`Source symlink escapes snapshot: ${name}`);
    return [{ path: name, sha256: hash(data), bytes: data.length, mode: stat.mode & 0o777, symlink }];
  });
}
function fingerprint(files) { return hash(JSON.stringify(files)); }
function copy(root, target, files) {
  mkdirSync(target);
  for (const row of files) {
    const src = join(root, row.path), dst = join(target, row.path);
    mkdirSync(dirname(dst), { recursive: true });
    if (row.symlink) symlinkSync(readlinkSync(src), dst);
    else { copyFileSync(src, dst); chmodSync(dst, row.mode); }
  }
}
function treeNames(root, prefix = '') {
  return readdirSync(join(root, prefix), { withFileTypes: true }).flatMap(entry => {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? treeNames(root, name) : [name];
  });
}
function assertFiles(expected, actual, label) {
  if (fingerprint(expected) === fingerprint(actual)) return;
  const before = new Map(expected.map(row => [row.path, JSON.stringify(row)]));
  const after = new Map(actual.map(row => [row.path, JSON.stringify(row)]));
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(name => before.get(name) !== after.get(name));
  throw new Error(`${label} changed: ${changed.slice(0, 12).join(', ')}. Update generated source before freezing; use a fresh output directory.`);
}
function save(path, value) { writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' }); }

/** Freeze the working tree, not HEAD. Never build in the user's live checkout. */
export function prepareCandidate(root, destination) {
  root = realpathSync(root);
  if (realpathSync(git(root, 'rev-parse', '--show-toplevel').toString().trim()) !== root) throw new Error('Source must be a Git workspace root');
  const temporary = join(root, '.tmp');
  mkdirSync(temporary, { recursive: true });
  if (!inside(root, realpathSync(temporary))) throw new Error('Workspace .tmp must stay inside the workspace');
  const output = resolve(root, destination);
  if (!inside(temporary, output)) throw new Error('Candidate output must be a new directory under the workspace .tmp/');
  mkdirSync(dirname(output), { recursive: true });
  const realTemporary = realpathSync(temporary), realParent = realpathSync(dirname(output));
  if (realParent !== realTemporary && !inside(realTemporary, realParent)) throw new Error('Candidate output cannot escape .tmp through a symlink');
  mkdirSync(output); // Refuse to overwrite a previous snapshot, including failed attempts.
  const baseCommit = git(root, 'rev-parse', 'HEAD').toString().trim();
  const gitStatus = git(root, 'status', '--porcelain=v1', '--untracked-files=all').toString();
  const files = inventory(root);
  const source = join(output, 'source'), build = join(output, 'build');
  copy(root, source, files);
  assertFiles(files, inventory(source, treeNames(source)), 'Copied source');
  assertFiles(files, inventory(root), 'Workspace during freeze');
  if (baseCommit !== git(root, 'rev-parse', 'HEAD').toString().trim() || gitStatus !== git(root, 'status', '--porcelain=v1', '--untracked-files=all').toString()) {
    throw new Error('Git state changed during freeze; use a fresh output directory');
  }
  copy(source, build, files);
  git(build, 'init', '--quiet'); // Prevent tools from discovering the ancestor's Git root.
  const manifest = { format: 1, baseCommit, gitStatus, sourceWorkspace: root,
    frozenAt: new Date().toISOString(), includesUncommittedAndUntracked: true,
    sourceFingerprint: fingerprint(files), files };
  save(join(output, 'source-manifest.json'), manifest);
  verifyCandidate(output);
  return { output, sourceFingerprint: manifest.sourceFingerprint, files: files.length };
}

/** Check the frozen source and build copy; concurrent edits to the original are irrelevant. */
export function verifyCandidate(output) {
  output = realpathSync(output);
  const manifest = JSON.parse(readFileSync(join(output, 'source-manifest.json')));
  if (manifest.format !== 1 || manifest.includesUncommittedAndUntracked !== true || fingerprint(manifest.files) !== manifest.sourceFingerprint) {
    throw new Error('Invalid frozen source manifest');
  }
  const source = join(output, 'source'), build = join(output, 'build');
  assertFiles(manifest.files, inventory(source, treeNames(source)), 'Frozen source');
  if (realpathSync(git(build, 'rev-parse', '--show-toplevel').toString().trim()) !== realpathSync(build)) throw new Error('Build copy lost its independent Git root');
  assertFiles(manifest.files, inventory(build, [...manifest.files.map(row => row.path), ...names(build)]), 'Build source');
  return manifest;
}

export function candidateEnvironment(output, inherited = process.env) {
  const env = { ...inherited };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_') || ['INIT_CWD', 'NODE_PATH', 'NODE_OPTIONS', 'MH_CLI_BRIDGE', 'MH_RESOURCE_ARCHIVE', 'MH_RESOURCE_INDEX', 'MH_FFMPEG', 'MH_FFPROBE', 'MH_CACHE_DIR'].includes(key)) delete env[key];
  }
  const temp = join(output, 'build', '.tmp', 'system');
  Object.assign(env, {
    TMPDIR: temp, TMP: temp, TEMP: temp,
    CARGO_TARGET_DIR: join(output, 'cache', 'cargo-target'),
    npm_config_store_dir: join(output, 'cache', 'pnpm-store'),
    npm_config_cache: join(output, 'cache', 'npm'),
    npm_config_package_import_method: 'copy',
    npm_config_manage_package_manager_versions: 'false',
    TURBO_CACHE_DIR: join(output, 'cache', 'turbo'),
  });
  for (const key of ['TMPDIR', 'CARGO_TARGET_DIR', 'npm_config_store_dir', 'npm_config_cache', 'TURBO_CACHE_DIR']) mkdirSync(env[key], { recursive: true });
  return env;
}

export async function buildCandidate(output, { env = process.env } = {}) {
  output = realpathSync(output);
  const manifest = verifyCandidate(output), cwd = join(output, 'build'), native = join(output, 'native');
  // A failed build stays available for diagnosis; never reuse its output or record success.
  if (existsSync(join(output, 'build-started.json')) || existsSync(native)) throw new Error('Candidate build already attempted; prepare a fresh snapshot');
  save(join(output, 'build-started.json'), { startedAt: new Date().toISOString(), sourceFingerprint: manifest.sourceFingerprint });
  const buildEnv = candidateEnvironment(output, env);
  await runProcesses([{ id: 'candidate dependencies', argv: ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts'] }], { cwd, env: buildEnv });
  verifyCandidate(output);
  await runProcesses([{ id: 'candidate build', argv: [process.execPath, 'products/cli/release/build.mjs', '--candidate', '--out', native] }], { cwd, env: buildEnv });
  verifyCandidate(output);
  const report = JSON.parse(readFileSync(join(native, 'build-report.json')));
  const binary = resolve(native, report.filename);
  if (!inside(native, binary) || report.candidate !== true || hash(readFileSync(binary)) !== report.sha256) throw new Error('Candidate binary does not match its build report');
  const result = { finishedAt: new Date().toISOString(), sourceFingerprint: manifest.sourceFingerprint,
    sourceVerifiedAfterBuild: true, binary: relative(output, binary), binarySha256: report.sha256, payloadSha256: report.payloadSha256 };
  save(join(output, 'candidate.json'), result);
  return result;
}

async function main(args) {
  const usage = 'node scripts/build-candidate.mjs --out .tmp/<new-id> [--prepare-only] | --build .tmp/<prepared-id> | --verify .tmp/<id>';
  if (args.length === 1 && args[0] === '--help') { console.log(usage); return; }
  const [mode, directory, extra] = args;
  if (!directory || !['--out', '--build', '--verify'].includes(mode) || args.length > 3 || (extra && !(mode === '--out' && extra === '--prepare-only'))) throw new Error(usage);
  const output = resolve(workspace, directory);
  if (mode === '--verify') {
    const manifest = verifyCandidate(output);
    console.log(JSON.stringify({ sourceVerified: true, sourceFingerprint: manifest.sourceFingerprint }));
    return;
  }
  if (mode === '--out') {
    console.log(JSON.stringify(prepareCandidate(workspace, output)));
    if (extra === '--prepare-only') return;
  }
  console.log(JSON.stringify(await buildCandidate(output)));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = error.exitCode ?? 1; });
}
