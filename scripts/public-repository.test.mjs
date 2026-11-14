import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { auditPublicRepository } from './audit-public-repository.mjs';
import { committedLineEndings, preparePublicRepository, publicSourceFiles } from './prepare-public-repository.mjs';
import { publicPolicy, classifyPublicPath, projectGitAttributes, projectRootConfiguration, runsPrivateScript, licenseForPackage, repositoryUrl } from './public-repository-policy.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = join(root, '.tmp/public-repository-tests');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });
async function fixture(t) {
  await mkdir(temporary, { recursive: true });
  const source = await mkdtemp(join(temporary, 'source-'));
  t.after(() => rm(source, { recursive: true, force: true }));
  async function file(name, bytes) {
    const target = join(source, name); await mkdir(dirname(target), { recursive: true }); await writeFile(target, bytes);
  }
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  manifest.motionharnessWorkspace.tests = [{ path: 'scripts/workspace.test.mjs' }, { path: 'scripts/community/community.test.mjs' }];
  manifest.motionharnessWorkspace.browser = []; manifest.motionharnessWorkspace.capture = [];
  await file('package.json', JSON.stringify(manifest));
  for (const name of [...publicPolicy.rootFiles, '.gitattributes', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'turbo.json', 'licenses/MIT.txt', 'licenses/GPL-3.0-only.txt']) await file(name, await readFile(join(root, name)));
  for (const path of publicPolicy.packageRoots) {
    for (const name of ['package.json', 'LICENSE']) await file(`${path}/${name}`, await readFile(join(root, path, name)));
  }
  for (const name of ['products/cli/Cargo.toml', 'packages/edit-kernel/Cargo.toml', 'packages/edit-kernel/LICENSE']) await file(name, await readFile(join(root, name)));
  await file('products/cli/src/main.rs', 'fn main() {}');
  for (const name of ['public-repository-policy.mjs', 'public-repository-policy.json', 'prepare-public-repository.mjs', 'audit-public-repository.mjs', 'pnpm-process.mjs', 'node-command.mjs', 'workspace.mjs', 'workspace.test.mjs', 'processes.mjs', 'published-package-versions.mjs']) await file(`scripts/${name}`, await readFile(join(root, 'scripts', name)));
  for (const name of ['products/backend/private.txt', 'products/website/private.txt', 'docs/patents/private.txt', 'examples/private.txt', 'products/cli/templates/private.txt', 'products/sdk/examples/private.txt', 'products/cli/vendor/archive.tgz', 'scripts/community/community.test.mjs']) await file(name, 'private material');
  await file('.gitignore', '.tmp/\nnode_modules/\n');
  git(source, 'init', '--quiet'); git(source, 'add', '.');
  git(source, '-c', 'user.name=Public export test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'synthetic inputs');
  return { source, file, prepare: (name = 'candidate', options = {}) => preparePublicRepository({ source, output: `.tmp/${name}`, resolveLockfile: false, ...options }) };
}

test('exports current tracked bytes and explicit new source, excludes private content and all Git history', async t => {
  const f = await fixture(t);
  await f.file('products/cli/src/main.rs', 'fn main() { println!("working tree"); }');
  await f.file('products/sdk/src/new-api.ts', 'export const added = true;');
  await assert.rejects(f.prepare(), /explicit --include-untracked/);
  const before = await readFile(join(f.source, 'package.json'));
  const report = await f.prepare('candidate', { includeUntracked: true });
  assert.equal(await readFile(join(report.directory, 'products/cli/src/main.rs'), 'utf8'), 'fn main() { println!("working tree"); }');
  assert.equal(await readFile(join(report.directory, 'products/sdk/src/new-api.ts'), 'utf8'), 'export const added = true;');
  for (const path of Object.keys(report.files)) assert.notEqual(classifyPublicPath(path), 'private');
  assert(!Object.keys(report.files).some(path => /(?:^|\/)(?:\.git|templates|examples|vendor)(?:\/|$)/.test(path)));
  assert(!Object.keys(report.files).some(path => /products\/(?:backend|website)|docs\/patents/.test(path)));
  const actual = JSON.parse(await readFile(join(report.directory, 'package.json'), 'utf8'));
  assert.equal(actual.scripts['dev:website'], undefined); assert.equal(actual.scripts['dev:backend'], undefined);
  assert.equal(actual.scripts['prepare:public'], 'node scripts/prepare-public-repository.mjs');
  assert.deepEqual(actual.motionharnessWorkspace.members, publicPolicy.packageRoots);
  assert.deepEqual(actual.motionharnessWorkspace.tests, [{ path: 'scripts/workspace.test.mjs' }]);
  assert.deepEqual(await readFile(join(f.source, 'package.json')), before);
  assert(!Object.hasOwn(JSON.parse(await readFile(join(report.directory, 'turbo.json'), 'utf8')).tasks, '@motionharness/website#build'));
  const attributes = await readFile(join(report.directory, '.gitattributes'), 'utf8');
  assert.match(attributes, /^products\/cli\/release\/media\/patches\/\*\.patch /m);
  assert(!/products\/website|examples\/|docs\/brand/.test(attributes));
  assert.equal(report.packageCount, publicPolicy.packageRoots.length);
  await assert.rejects(f.prepare('candidate', { includeUntracked: true }), /EEXIST/);
  await auditPublicRepository(report.directory, { expectedFiles: report.files });
  await f.file('.tmp/candidate/products/cli/src/main.rs', 'tampered');
  await assert.rejects(auditPublicRepository(report.directory, { expectedFiles: report.files }), /candidate changed/);
});

test('unknown tracked roots fail closed, and tracked deletions follow the working tree', async t => {
  const f = await fixture(t);
  await f.file('unreviewed/private.txt', 'unknown'); git(f.source, 'add', 'unreviewed/private.txt');
  await assert.rejects(publicSourceFiles(f.source), /Unclassified repository input/);
  git(f.source, 'rm', '--cached', 'unreviewed/private.txt'); await rm(join(f.source, 'unreviewed'), { recursive: true });
  await rm(join(f.source, 'products/cli/src/main.rs'));
  const files = await publicSourceFiles(f.source);
  assert(!files.some(file => file.name === 'products/cli/src/main.rs'));
});

test('archives are rejected even when renamed as source', async t => {
  const f = await fixture(t);
  const tarXz = Buffer.from('/Td6WFoAAATm1rRGAgAhARYAAAB0L+Wj4Cf/AIFdADgciVcyqEY1lHVGZZwvu9YblzsmdtOW0N6VpY+qxR4dmLvWt1H99rsN1vgfdlaWoczcWi5OHRhtOUTtSFTLRgm331UJEMfagL9uqRQJTm+q6XHuODIETBKy7UodcqNR+jZ8Cg7VHudfuhS7qildn76rWPsKUIwoa45FG13rMgaAAAAAAADQk2bzEoeTFQABnQGAUAAAe2Ao3rHEZ/sCAAAAAARZWg==', 'base64');
  for (const [name, bytes] of [['data.tgz', Buffer.from('archive')], ['renamed.rs', gzipSync('private')], ['renamed.zip.rs', Buffer.from([0x50, 0x4b, 0x03, 0x04])], ['renamed-xz.rs', tarXz]]) {
    await f.file(`products/cli/src/${name}`, bytes);
    await assert.rejects(publicSourceFiles(f.source, { includeUntracked: true }), /Archives are not public source/);
    await rm(join(f.source, 'products/cli/src', name));
  }
});

test('symbolic links and linked parents cannot introduce source or escape output boundaries', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  await symlink('../Cargo.toml', join(f.source, 'products/cli/src/link.rs'));
  await assert.rejects(publicSourceFiles(f.source, { includeUntracked: true }), /not a link/);
  await rm(join(f.source, 'products/cli/src/link.rs'));
  await rm(join(f.source, 'products/cli/src'), { recursive: true });
  await mkdir(join(f.source, 'products/cli/elsewhere'));
  await f.file('products/cli/elsewhere/main.rs', 'fn main() {}');
  await symlink('elsewhere', join(f.source, 'products/cli/src'));
  await assert.rejects(publicSourceFiles(f.source, { includeUntracked: true }), /link/);
  await assert.rejects(f.prepare('../escape'), /within the workspace .tmp/);
});

test('candidate pollution, private importers and missing workspace dependencies fail auditing', async t => {
  const f = await fixture(t), { directory } = await f.prepare();
  await mkdir(join(directory, '.git'));
  await assert.rejects(auditPublicRepository(directory), /Unexpected public directory/);
  await rm(join(directory, '.git'), { recursive: true });
  await mkdir(join(directory, 'products/backend'), { recursive: true });
  await writeFile(join(directory, 'products/backend/private.txt'), 'private');
  await assert.rejects(auditPublicRepository(directory), /outside the public scope|Unexpected public directory/);
  await rm(join(directory, 'products/backend'), { recursive: true });
  const lock = parseYaml(await readFile(join(directory, 'pnpm-lock.yaml'), 'utf8'));
  lock.importers['products/backend'] = {};
  await writeFile(join(directory, 'pnpm-lock.yaml'), stringifyYaml(lock));
  await assert.rejects(auditPublicRepository(directory), /private importers/);
  delete lock.importers['products/backend']; await writeFile(join(directory, 'pnpm-lock.yaml'), stringifyYaml(lock));
  const path = join(directory, 'products/cli/package.json'), manifest = JSON.parse(await readFile(path, 'utf8'));
  manifest.dependencies['@motionharness/private-backend'] = 'workspace:*';
  await writeFile(path, JSON.stringify(manifest));
  await assert.rejects(auditPublicRepository(directory), /Missing workspace dependency/);
});

test('actual package metadata and complete licenses match the public policy', async () => {
  for (const path of publicPolicy.packageRoots) {
    const manifest = JSON.parse(await readFile(join(root, path, 'package.json'), 'utf8'));
    assert.equal(manifest.license, licenseForPackage(manifest.name));
    assert.equal(manifest.repository.url, repositoryUrl);
    assert.deepEqual(await readFile(join(root, path, 'LICENSE')), await readFile(join(root, 'licenses', `${manifest.license}.txt`)));
  }
});

test('projection does not mutate the internal root and removes private commands explicitly', async () => {
  const inputs = { manifest: JSON.parse(await readFile(join(root, 'package.json'), 'utf8')), workspace: parseYaml(await readFile(join(root, 'pnpm-workspace.yaml'), 'utf8')), turbo: JSON.parse(await readFile(join(root, 'turbo.json'), 'utf8')) };
  const before = structuredClone(inputs), projected = projectRootConfiguration(inputs);
  assert.deepEqual(inputs, before);
  const actual = JSON.parse(projected['package.json']);
  for (const name of publicPolicy.privateCommands) assert(!Object.hasOwn(actual.scripts, name));
  for (const [name, command] of Object.entries(inputs.manifest.scripts)) if (runsPrivateScript(command)) assert(!Object.hasOwn(actual.scripts, name), name);
  assert(Object.values(actual.scripts).every(command => !runsPrivateScript(command)));
  assert.equal(runsPrivateScript('node scripts/workspace.mjs check'), false);
  assert.equal(runsPrivateScript('node scripts/telemetry-dashboard.mjs'), true);
});

test('line endings follow what Git would commit rather than checkout conversions', () => {
  const crlf = Buffer.from('a\r\nb\r\n'), lf = 'a\nb\n';
  const convert = (eol, autocrlf = 'true') => committedLineEndings(crlf, { index: 'lf', worktree: 'crlf', attributes: '', ...eol }, autocrlf).toString();
  assert.equal(convert({}), lf);
  assert.equal(convert({}, 'input'), lf);
  assert.equal(convert({ index: '' }), lf);
  assert.equal(convert({}, 'false'), crlf.toString());
  assert.equal(convert({}, ''), crlf.toString());
  assert.equal(convert({ attributes: 'text eol=lf' }, 'false'), lf);
  assert.equal(convert({ attributes: 'eol=crlf' }, 'false'), lf);
  assert.equal(convert({ attributes: 'text=auto' }, 'false'), lf);
  assert.equal(convert({ attributes: 'text=auto', index: 'crlf' }), crlf.toString());
  assert.equal(convert({ index: 'mixed' }), crlf.toString());
  assert.equal(convert({ attributes: '-text' }), crlf.toString());
  assert.equal(convert({ attributes: 'binary' }), crlf.toString());
  assert.equal(convert({ worktree: '-text' }), crlf.toString());
  assert.equal(convert({ worktree: 'mixed' }), lf);
});

test('a Windows checkout exports committed line endings and index executable modes', async t => {
  const f = await fixture(t);
  await f.file('products/sdk/src/lines.ts', 'export const a = 1;\nexport const b = 2;\n');
  await f.file('products/cli/run.sh', '#!/bin/sh\necho run\n');
  git(f.source, 'add', '.');
  git(f.source, 'update-index', '--chmod=+x', 'products/cli/run.sh');
  git(f.source, '-c', 'user.name=Public export test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'windows inputs');
  git(f.source, 'config', 'core.autocrlf', 'true');
  git(f.source, 'config', 'core.filemode', 'false');
  await f.file('products/sdk/src/lines.ts', 'export const a = 1;\r\nexport const b = 2;\r\n');
  await f.file('products/cli/run.sh', '#!/bin/sh\r\necho run\r\n');
  const report = await f.prepare('windows');
  assert.equal(await readFile(join(report.directory, 'products/sdk/src/lines.ts'), 'utf8'), 'export const a = 1;\nexport const b = 2;\n');
  assert.equal(await readFile(join(report.directory, 'products/cli/run.sh'), 'utf8'), '#!/bin/sh\necho run\n');
  assert.equal(report.files['products/cli/run.sh'].executable, true);
  assert.equal(report.files['products/sdk/src/lines.ts'].executable, false);
});

test('git attribute projection keeps global and public rules and drops private rules with their comments', () => {
  const source = [
    '* text=auto',
    '# Patch context',
    'products/cli/release/media/patches/*.patch text eol=lf',
    '# Website media',
    'products/website/public/tex/* filter=lfs diff=lfs merge=lfs -text',
    'examples/templates/demo/scene.bin filter=lfs -text',
    '/packages/bridge/davinci/resources/sidebar-help/*.png filter=lfs -text',
    '**/*.wasm binary',
    '',
  ].join('\r\n');
  assert.equal(projectGitAttributes(source), [
    '* text=auto',
    '# Patch context',
    'products/cli/release/media/patches/*.patch text eol=lf',
    '/packages/bridge/davinci/resources/sidebar-help/*.png filter=lfs -text',
    '**/*.wasm binary',
    '',
  ].join('\n'));
  assert.throws(() => projectGitAttributes('unknown-root/file.bin -text\n'), /Unclassified repository input/);
});

test('packed SDK and bridge metadata include the complete applicable license', async t => {
  const { inspectArchive } = await import('../products/cli/release/ci-release.mjs');
  const { pnpmCommand, run, parsePnpmJson } = await import('./pnpm-process.mjs');
  await mkdir(temporary, { recursive: true });
  const destination = await mkdtemp(join(temporary, 'packs-'));
  t.after(() => rm(destination, { recursive: true, force: true }));
  for (const path of ['products/sdk', 'packages/bridge/davinci']) {
    const result = await run(pnpmCommand, ['--config.ignore-scripts=true', 'pack', '--json', '--pack-destination', destination], {
      cwd: join(root, path), capture: true,
      env: { ...process.env, TMPDIR: destination, TMP: destination, TEMP: destination, npm_config_cache: join(destination, 'npm') },
    });
    const packed = parsePnpmJson(result.stdout, 'License package check');
    const archive = await inspectArchive(resolve(destination, packed.filename));
    assert.equal(archive.manifest.license, licenseForPackage(archive.manifest.name));
    assert.equal(archive.manifest.repository.url, repositoryUrl);
    assert.deepEqual(archive.files.get('LICENSE').bytes, await readFile(join(root, 'licenses', `${archive.manifest.license}.txt`)));
  }
});

test('the exporter runs from a freshly imported public snapshot with no private policy files', async t => {
  const f = await fixture(t), first = await f.prepare();
  git(first.directory, 'init', '--quiet'); git(first.directory, 'add', '.');
  git(first.directory, '-c', 'user.name=Public export test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'public synthetic snapshot');
  const { pathToFileURL } = await import('node:url');
  const exporter = await import(pathToFileURL(join(first.directory, 'scripts/prepare-public-repository.mjs')).href);
  const second = await exporter.preparePublicRepository({ source: first.directory, output: '.tmp/reexport', resolveLockfile: false });
  assert.equal(second.fileCount, first.fileCount);
  assert.equal(second.gitHistoryIncluded, false);
  assert.equal(await readFile(join(second.directory, 'scripts/public-repository-policy.json'), 'utf8'), await readFile(join(first.directory, 'scripts/public-repository-policy.json'), 'utf8'));
});
