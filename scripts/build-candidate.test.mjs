import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCandidate, prepareCandidate, verifyCandidate } from './build-candidate.mjs';

const temporary = fileURLToPath(new URL('../.tmp/candidate-tests/', import.meta.url));
const recordedEnv = ['CARGO_TARGET_DIR', 'npm_config_store_dir', 'npm_config_cache', 'TURBO_CACHE_DIR', 'TMPDIR', 'NODE_PATH', 'npm_config_package_import_method'];
function write(path, content) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); }
function git(root, ...args) { return execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }).toString(); }
function fixture(t) {
  mkdirSync(temporary, { recursive: true });
  const root = mkdtempSync(join(temporary, 'workspace-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, 'init', '--quiet');
  write(join(root, '.gitignore'), '.tmp/\nnode_modules/\ndist/\ntarget/\n*.log\nignored.txt\n');
  write(join(root, 'src/value.txt'), 'committed');
  write(join(root, 'delete.txt'), 'remove me');
  write(join(root, 'ignored.txt'), 'tracked despite ignore');
  git(root, 'add', '--force', '.');
  git(root, '-c', 'user.name=Candidate Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture');
  return root;
}

test('freeze includes staged, unstaged, deleted and new files; later live edits do not affect it', t => {
  const root = fixture(t), file = join(root, 'src/value.txt');
  write(file, 'staged'); git(root, 'add', 'src/value.txt'); write(file, 'unstaged');
  chmodSync(file, 0o755);
  rmSync(join(root, 'delete.txt'));
  write(join(root, '新文件 空格.txt'), 'new source');
  write(join(root, 'dist/ignored.txt'), 'old output');
  if (process.platform !== 'win32') symlinkSync('src/value.txt', join(root, 'relative-link'));
  const result = prepareCandidate(root, '.tmp/package');
  write(file, 'concurrent later work');
  write(join(root, 'later.txt'), 'not part of frozen build');
  const manifest = verifyCandidate(result.output);
  for (const folder of ['source', 'build']) {
    const base = join(result.output, folder);
    assert.equal(readFileSync(join(base, 'src/value.txt'), 'utf8'), 'unstaged');
    assert.equal(readFileSync(join(base, 'ignored.txt'), 'utf8'), 'tracked despite ignore');
    assert.equal(readFileSync(join(base, '新文件 空格.txt'), 'utf8'), 'new source');
    assert(!existsSync(join(base, 'delete.txt')));
    assert(!existsSync(join(base, 'dist')));
    assert(!existsSync(join(base, 'later.txt')));
    if (process.platform !== 'win32') {
      assert.equal(lstatSync(join(base, 'src/value.txt')).mode & 0o777, 0o755);
      assert.equal(readlinkSync(join(base, 'relative-link')), 'src/value.txt');
    }
  }
  assert.equal(manifest.sourceFingerprint, result.sourceFingerprint);
  assert(manifest.gitStatus.includes('delete.txt'));
});

test('source changes, additions and manifest corruption invalidate a prepared build', t => {
  const root = fixture(t);
  for (const [name, change] of [
    ['source-edit', out => write(join(out, 'source/src/value.txt'), 'wrong')],
    ['source-extra', out => write(join(out, 'source/extra.log'), 'unexpected even if ignored')],
    ['build-edit', out => write(join(out, 'build/src/value.txt'), 'wrong')],
    ['build-extra', out => write(join(out, 'build/extra.txt'), 'new source')],
    ['build-delete', out => rmSync(join(out, 'build/src/value.txt'))],
    ['manifest', out => { const p = join(out, 'source-manifest.json'), m = JSON.parse(readFileSync(p)); m.sourceFingerprint = 'bad'; write(p, JSON.stringify(m)); }],
  ]) {
    const { output } = prepareCandidate(root, `.tmp/${name}`);
    change(output);
    assert.throws(() => verifyCandidate(output), /changed|Invalid/);
  }
});

test('refuses existing outputs, non-temporary destinations and escaping symlinks', t => {
  const root = fixture(t);
  prepareCandidate(root, '.tmp/package');
  assert.throws(() => prepareCandidate(root, '.tmp/package'), /EEXIST/);
  assert.throws(() => prepareCandidate(root, 'package'), /\.tmp/);
  if (process.platform !== 'win32') {
    symlinkSync(root, join(root, '.tmp/redirect'));
    assert.throws(() => prepareCandidate(root, '.tmp/redirect/package'), /escape/);
    symlinkSync('../outside', join(root, 'external-link'));
    assert.throws(() => prepareCandidate(root, '.tmp/escaped'), /symlink/);
    assert(!existsSync(join(root, '.tmp/escaped/source-manifest.json')));
  }
});

// A tiny repository exercises real child processes through the production entry:
// the fixture installer and builder need no network, SDK, Rust or media toolchain.
function buildFixture(t, behavior = 'success') {
  const root = fixture(t), bin = join(root, '.tmp/tools');
  write(join(bin, 'pnpm'), `#!/usr/bin/env node
    import fs from 'node:fs';
    if(process.argv.slice(2).join(' ')!=='install --frozen-lockfile --ignore-scripts')process.exit(9);
    fs.mkdirSync('node_modules',{recursive:true});
    const env=Object.fromEntries(${JSON.stringify(recordedEnv)}.map(key=>[key,process.env[key]]));
    fs.writeFileSync('node_modules/installer.json',JSON.stringify({cwd:process.cwd(),env}));
  `);
  chmodSync(join(bin, 'pnpm'), 0o755);
  write(join(root, 'products/cli/release/build.mjs'), `
    import fs from 'node:fs'; import {join} from 'node:path';
    import {createHash} from 'node:crypto'; import {execFileSync} from 'node:child_process';
    const args=process.argv.slice(2);
    if(args.length!==3||args[0]!=='--candidate'||args[1]!=='--out')process.exit(8);
    if(${JSON.stringify(behavior)}==='failure')process.exit(7);
    const input=fs.readFileSync('src/value.txt','utf8');
    if(${JSON.stringify(behavior)}==='source-change')fs.writeFileSync('src/value.txt','generated drift');
    fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/output','generated');
    const env=Object.fromEntries(${JSON.stringify(recordedEnv)}.map(key=>[key,process.env[key]]));
    const data=Buffer.from(JSON.stringify({input,cwd:process.cwd(),git:execFileSync('git',['rev-parse','--show-toplevel']).toString().trim(),env}));
    fs.mkdirSync(args[2]);fs.writeFileSync(join(args[2],'MotionHarness'),data);
    fs.writeFileSync(join(args[2],'build-report.json'),JSON.stringify({candidate:true,filename:'MotionHarness',sha256:createHash('sha256').update(data).digest('hex'),payloadSha256:'fixture'}));
  `);
  return { root, env: { ...process.env, PATH: bin + delimiter + process.env.PATH,
    CARGO_TARGET_DIR: join(root, 'shared-target'), NODE_PATH: join(root, 'node_modules') } };
}

test('build runs from frozen bytes with independent dependencies, Git and output caches', { skip: process.platform === 'win32' }, async t => {
  const { root, env } = buildFixture(t);
  const { output } = prepareCandidate(root, '.tmp/package');
  write(join(root, 'src/value.txt'), 'later live edit');
  const result = await buildCandidate(output, { env });
  const binary = JSON.parse(readFileSync(join(output, result.binary)));
  const install = JSON.parse(readFileSync(join(output, 'build/node_modules/installer.json')));
  assert.equal(binary.input, 'committed');
  assert.equal(binary.cwd, join(output, 'build'));
  assert.equal(binary.git, binary.cwd);
  assert.equal(install.cwd, binary.cwd);
  for (const key of ['CARGO_TARGET_DIR', 'npm_config_store_dir', 'npm_config_cache', 'TURBO_CACHE_DIR', 'TMPDIR']) {
    assert(binary.env[key].startsWith(output + '/'), key);
    assert.equal(install.env[key], binary.env[key]);
  }
  assert.equal(binary.env.NODE_PATH, undefined);
  assert.equal(binary.env.npm_config_package_import_method, 'copy');
  assert(!existsSync(join(root, 'node_modules')));
  assert(!existsSync(join(root, 'dist')));
  assert.equal(readFileSync(join(root, 'src/value.txt'), 'utf8'), 'later live edit');
  assert(existsSync(join(output, 'candidate.json')));
  await assert.rejects(buildCandidate(output, { env }), /already attempted/);
});

for (const behavior of ['failure', 'source-change']) {
  test(`a ${behavior} build cannot leave a success receipt`, { skip: process.platform === 'win32' }, async t => {
    const { root, env } = buildFixture(t, behavior);
    const { output } = prepareCandidate(root, '.tmp/package');
    await assert.rejects(buildCandidate(output, { env }), behavior === 'failure' ? /failed \(7\)/ : /Build source changed/);
    assert(!existsSync(join(output, 'candidate.json')));
    assert.equal(readFileSync(join(root, 'src/value.txt'), 'utf8'), 'committed');
  });
}
