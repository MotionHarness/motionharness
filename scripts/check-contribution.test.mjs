import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { contributionEnvironment, createContributionPlan, discoverChanges, runContributionPlan } from './check-contribution.mjs';
import { nodeCommand } from './node-command.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = join(root, '.tmp/contribution-foundation/check-contribution-tests');
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const plan = (...changedFiles) => createContributionPlan({ changedFiles });
const members = readJson(join(root, 'package.json')).motionharnessWorkspace.members;
const cli = '@motionharness/cli', sdk = '@motionharness/sdk', bridge = '@motionharness/bridge-davinci';
function write(root, path, contents) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
}
function scratch(t) {
  mkdirSync(temporary, { recursive: true });
  const directory = mkdtempSync(join(temporary, 'case-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
const git = (directory, ...args) => execFileSync('git', args, { cwd: directory, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function commit(directory) {
  git(directory, 'add', '.');
  git(directory, '-c', 'user.name=Contribution test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture');
  return git(directory, 'rev-parse', 'HEAD');
}
function repository(t) {
  const directory = scratch(t);
  git(directory, 'init', '--quiet', '--initial-branch=main');
  write(directory, '.gitignore', '.tmp/\nnode_modules/\n');
  write(directory, 'products/sdk/src/old.txt', 'source');
  write(directory, 'packages/ui/src/button.js', 'button');
  commit(directory);
  return directory;
}

test('documentation and templates have useful checks without package builds, Rust or a browser', () => {
  const result = plan('README.md', 'CONTRIBUTING.md', 'SECURITY.md', '.github/ISSUE_TEMPLATE/bug_report.yml');
  assert.deepEqual(result.selectedPackages, []);
  assert.equal(result.checks, true);
  assert.equal(result.requiresRust, false);
  assert.equal(result.requiresBrowser, false);
  assert(result.commands.some(command => command.argv.includes('scripts/check-contribution.test.mjs')));
  assert(result.commands.every(command => command.argv[0] === 'node'));
});

test('package fixtures and runtime authoring Markdown select their owners', () => {
  for (const path of ['products/sdk/tests/fixture.txt', 'products/sdk/tests/example.md', 'products/sdk/tests/shader.glsl']) {
    assert(plan(path).selectedPackages.includes(sdk), path);
  }
  assert.deepEqual(plan('products/cli/skills/mh-author/pro/guide.md').selectedPackages, [cli]);
  assert.deepEqual(plan('products/sdk/README.md').selectedPackages, []);
});

test('UI changes select transitive consumers and public build prerequisites', () => {
  const result = plan('packages/ui/src/button.tsx');
  for (const name of ['@motionharness/ui', '@motionharness/studio', '@motionharness/builder', cli]) assert(result.selectedPackages.includes(name));
  assert(!result.selectedPackages.includes(sdk));
  assert(result.buildPackages.includes(sdk));
  assert(result.buildPackages.includes(bridge));
  assert(!JSON.stringify(result.commands).includes('@motionharness/external-app'));
  assert(!result.commands.some(command => command.id === 'package:sdk'));
});

test('graph reads manifest development and peer dependencies and ignores non-member packages', t => {
  const directory = scratch(t);
  write(directory, 'package.json', readFileSync(join(root, 'package.json')));
  for (const path of members) {
    const manifest = readJson(join(root, path, 'package.json'));
    if (manifest.name === bridge) manifest.peerDependencies = { '@motionharness/ui': 'workspace:*', '@motionharness/external-app': 'workspace:*' };
    write(directory, `${path}/package.json`, JSON.stringify(manifest));
  }
  const result = createContributionPlan({ root: directory, changedFiles: ['packages/ui/src/changed.js'] });
  assert(result.selectedPackages.includes(bridge));
  assert(result.selectedPackages.includes('@motionharness/builder'), 'builder consumes studio through devDependencies');
  assert(!result.buildPackages.includes('@motionharness/external-app'));
});

test('Rust and optional bridge inputs reach the native CLI explicitly', () => {
  const kernel = plan('packages/edit-kernel/src/lib.rs');
  assert(kernel.selectedPackages.includes('@motionharness/core'));
  assert(kernel.selectedPackages.includes(cli));
  assert(kernel.commands.some(command => command.id === 'test:kernel'));
  assert(kernel.reasons.some(reason => reason.includes('Rust edit-kernel')));
  const result = plan('packages/bridge/davinci/src/index.ts');
  assert.deepEqual(result.selectedPackages, [bridge, cli]);
  assert.equal(result.requiresRust, true);
  assert.equal(result.requiresBrowser, true);
  assert(result.commands.some(command => command.id === 'test:native-smoke'));
});

test('global and unknown changes select the whole public scope', () => {
  const names = members.map(path => readJson(join(root, path, 'package.json')).name).sort();
  for (const path of ['pnpm-lock.yaml', 'package.json', 'scripts/workspace.mjs', '.github/actions/new/action.yml', 'unclassified.config']) {
    assert.deepEqual(plan(path).selectedPackages, names, path);
  }
  const result = plan('scripts/check-contribution.test.mjs');
  assert.deepEqual(result.selectedPackages, []);
  assert(result.commands.find(command => command.id === 'test:root').argv.includes('scripts/check-contribution.test.mjs'));
  const registered = readJson(join(root, 'package.json')).motionharnessWorkspace.tests
    .map(item => item.path).sort();
  assert.deepEqual(result.commands.find(command => command.id === 'test:root').argv.slice(2), registered);
});

test('artifact writers precede package, SDK consumer and native smoke checks', () => {
  const commands = plan('pnpm-lock.yaml').commands;
  assert.deepEqual(commands[0], { id: 'check:versions', argv: ['node', 'scripts/published-package-versions.mjs'] });
  assert.deepEqual(commands[1], { id: 'lint:comments', argv: ['node', 'scripts/lint-no-comments.mjs'] });
  assert.equal(commands[2].id, 'build:public');
  assert.equal(commands[3].id, 'build:native');
  assert(!commands[2].argv.includes('--only'));
  const index = id => commands.findIndex(command => command.id === id);
  assert(index(`test:${bridge}`) > 3, 'bridge test rebuilds only after shared artifact writers');
  assert(index(`test:unit:${cli}`) > 3);
  assert(index('package:sdk') > index(`test:unit:${cli}`));
  assert(index('test:native-smoke') > index('package:sdk'));
  assert(index('test:telemetry-cli') > index('build:native'));
  assert(index('test:native-smoke') > index('test:telemetry-cli'));
  assert(!commands.some(command => command.argv.join(' ').includes(`${cli} run test:run`)));
  assert(!JSON.stringify(commands).includes('run-native-tests'));
});

test('code changes schedule lint:comments while documentation-only changes skip it', () => {
  assert(plan('packages/ui/src/button.tsx').commands.some(command => command.id === 'lint:comments'));
  assert(!plan('README.md').commands.some(command => command.id === 'lint:comments'));
});

test('CLI telemetry regression always runs, while privacy controls smoke follows relevant entry changes', () => {
  const unrelated = plan('packages/ui/src/button.tsx');
  assert(unrelated.commands.some(command => command.id === 'test:telemetry-cli'));
  const smoke = result => result.commands.find(command => command.id === 'test:native-smoke').argv;
  assert.deepEqual(smoke(unrelated), ['node', '--test', '--test-concurrency=1', 'products/cli/tests/native-new-defaults.test.mjs']);
  for (const path of ['products/cli/src/telemetry.rs', 'products/cli/src/telemetry/outbox.rs', 'products/cli/src/main.rs',
    'products/cli/src/cli.rs', 'products/cli/src/host/cli.rs', 'products/cli/src/host/session.rs', 'products/cli/src/host/session/lifecycle.rs',
    'packages/studio/src/studio/telemetry-controller.ts', 'packages/studio/src/studio/TelemetryControls.tsx',
    'packages/studio/src/studio/ui-telemetry.ts', 'packages/studio/src/local.ts', 'products/cli/node/composition-studio.tsx', 'pnpm-lock.yaml']) {
    assert(smoke(plan(path)).includes('products/cli/tests/native-telemetry-controls.test.mjs'), path);
  }
  assert(smoke(createContributionPlan({ fullFallback: true })).includes('products/cli/tests/native-telemetry-controls.test.mjs'));
});

test('real Turbo graph orders SDK and core builds before their consumers', { skip: !existsSync(join(root, 'node_modules/turbo')) }, () => {
  const command = plan('packages/ui/src/button.tsx').commands.find(command => command.id === 'build:public');
  const env = { ...process.env, npm_config_loglevel: 'error' };
  const invocation = nodeCommand(command.argv[0], [...command.argv.slice(1), '--dry=json'], { env });
  const result = JSON.parse(execFileSync(invocation.program, invocation.args, { cwd: root, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
  const tasks = new Map(result.tasks.map(task => [task.taskId, task]));
  assert(tasks.get('@motionharness/core#build').dependencies.includes(`${sdk}#build`));
  assert(tasks.get('@motionharness/studio#build').dependencies.includes('@motionharness/core#build'));
  assert(tasks.get('@motionharness/builder#build').dependencies.includes('@motionharness/studio#build'));
  assert(!result.tasks.some(task => task.taskId.includes('website')));
});

test('committed deletions and cross-package moves retain both paths', t => {
  const directory = repository(t), base = git(directory, 'rev-parse', 'HEAD');
  renameSync(join(directory, 'products/sdk/src/old.txt'), join(directory, 'packages/ui/src/moved.txt'));
  rmSync(join(directory, 'packages/ui/src/button.js'));
  const head = commit(directory), result = discoverChanges({ root: directory, base, head });
  assert.equal(result.fullFallback, false);
  assert.deepEqual(result.changedFiles, ['packages/ui/src/button.js', 'packages/ui/src/moved.txt', 'products/sdk/src/old.txt']);
});

test('local diff includes staged, unstaged, untracked and reverted staged files with NUL names', t => {
  const directory = repository(t);
  write(directory, 'products/sdk/src/old.txt', 'staged');
  git(directory, 'add', '.');
  write(directory, 'products/sdk/src/old.txt', 'source');
  rmSync(join(directory, 'packages/ui/src/button.js'));
  const unusual = 'packages/ui/src/新文件 空格\n.txt';
  write(directory, unusual, 'new source');
  write(directory, '.tmp/ignored.txt', 'artifact');
  const result = discoverChanges({ root: directory, env: { ...process.env, GIT_DIR: '/invalid', GIT_INDEX_FILE: '/invalid' } });
  assert.equal(result.comparison.base, 'main');
  assert.equal(result.fullFallback, false);
  assert.deepEqual(result.changedFiles, ['packages/ui/src/button.js', unusual, 'products/sdk/src/old.txt'].sort());
  assert.deepEqual(discoverChanges({ root: directory, base: 'main', head: 'HEAD' }).changedFiles, []);
});

test('default comparison prefers origin/main and includes committed branch changes', t => {
  const directory = repository(t);
  git(directory, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  write(directory, 'packages/ui/src/committed.js', 'change');
  commit(directory);
  const result = discoverChanges({ root: directory });
  assert.equal(result.comparison.base, 'origin/main');
  assert.deepEqual(result.changedFiles, ['packages/ui/src/committed.js']);
});

test('missing refs, initial pushes and disconnected history fall back to all public packages', t => {
  const directory = repository(t), base = git(directory, 'rev-parse', 'HEAD');
  for (const options of [{ base: 'missing' }, { base: '0'.repeat(40) }, { base, head: 'missing' }]) {
    const changes = discoverChanges({ root: directory, ...options });
    assert.equal(changes.fullFallback, true);
    assert(changes.reasons.length > 0);
    assert.equal(createContributionPlan(changes).selectedPackages.length, members.length);
  }
  git(directory, 'checkout', '--quiet', '--orphan', 'disconnected');
  git(directory, 'rm', '--quiet', '-rf', '.');
  write(directory, 'README.md', 'new history');
  const head = commit(directory);
  assert.equal(discoverChanges({ root: directory, base, head }).fullFallback, true);
});

test('environment preserves installed Rust toolchains and derives the native binary from the target override', t => {
  const directory = scratch(t), inherited = { PATH: process.env.PATH, HOME: process.env.HOME, MH_BROWSER_PATH: '/explicit/browser' };
  const defaults = contributionEnvironment(directory, inherited);
  assert.equal(defaults.RUSTUP_HOME, undefined);
  assert.equal(defaults.HOME, inherited.HOME);
  assert.equal(defaults.MH_BROWSER_PATH, inherited.MH_BROWSER_PATH);
  assert(defaults.CARGO_HOME.startsWith(join(directory, '.tmp')));
  const override = contributionEnvironment(directory, { ...inherited, RUSTUP_HOME: '/installed/rustup', CARGO_HOME: '/installed/cargo', CARGO_TARGET_DIR: '.tmp/custom-target', GIT_DIR: '/wrong', MH_TELEMETRY_ENDPOINT: 'https://wrong.invalid' }, 'win32');
  assert.equal(override.RUSTUP_HOME, '/installed/rustup');
  assert.equal(override.CARGO_HOME, '/installed/cargo');
  assert.equal(override.MH_NATIVE_TEST_BINARY, join(directory, '.tmp/custom-target/debug/MotionHarness.exe'));
  assert.equal(override.GIT_DIR, undefined);
  assert.equal(override.MH_TELEMETRY_ENDPOINT, '');
  assert.equal(override.MH_NO_BROWSER, '1');
});

test('runner executes argv serially, reports failures and stops before later commands', async t => {
  const directory = scratch(t);
  const command = (id, code) => ({ id, argv: [process.execPath, '-e', code] });
  const commands = [
    command('first', "require('node:fs').writeFileSync('first', process.env.MH_NO_BROWSER)"),
    command('second', "if(require('node:fs').readFileSync('first','utf8')!=='1')process.exit(8)"),
  ];
  await runContributionPlan({ commands, requiresBrowser: false, requiresRust: false }, { root: directory });
  assert.deepEqual(readJson(join(directory, '.tmp/contribution-checks/report.json')).completed, ['first', 'second']);
  assert(!existsSync(join(directory, '.tmp/contribution-checks/rustup-home')));
  commands.push(command('failure', 'process.exit(7)'), command('unreachable', "require('node:fs').writeFileSync('unreachable','bad')"));
  await assert.rejects(runContributionPlan({ commands, requiresBrowser: false, requiresRust: false }, { root: directory }), error => error.exitCode === 7);
  const report = readJson(join(directory, '.tmp/contribution-checks/report.json'));
  assert.equal(report.success, false);
  assert.equal(report.running, 'failure');
  assert(!existsSync(join(directory, 'unreachable')));
});

test('version misalignment fails before any build and is checked for documentation too', async t => {
  const directory = scratch(t);
  for (const path of ['scripts/published-package-versions.mjs', 'products/sdk/package.json', 'products/cli/package.json', 'products/cli/Cargo.toml', 'packages/bridge/davinci/package.json', 'packages/bridge/davinci/src/version.ts']) {
    write(directory, path, readFileSync(join(root, path)));
  }
  const manifest = readJson(join(directory, 'products/sdk/package.json'));
  manifest.version = '0.0.0-test';
  write(directory, 'products/sdk/package.json', JSON.stringify(manifest));
  const version = plan('products/sdk/package.json').commands[0];
  assert.deepEqual(plan('README.md').commands[0], version);
  const marker = { id: 'build', argv: [process.execPath, '-e', "require('node:fs').writeFileSync('built','bad')"] };
  await assert.rejects(runContributionPlan({ commands: [version, marker] }, { root: directory }), /failed/);
  assert(!existsSync(join(directory, 'built')));
  assert.equal(readJson(join(directory, '.tmp/contribution-checks/report.json')).running, 'check:versions');
});

test('CLI dry-run is deterministic and GitHub output contains only fixed booleans', t => {
  const directory = scratch(t), output = join(directory, 'github-output');
  const args = ['scripts/check-contribution.mjs', '--base', 'HEAD', '--head', 'HEAD', '--dry-run'];
  const invoke = args => execFileSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  assert.equal(invoke(args), invoke(args));
  invoke([...args, '--github-output', output]);
  assert.match(readFileSync(output, 'utf8'), /^checks=(true|false)\nrequiresRust=(true|false)\nrequiresBrowser=(true|false)\n$/);
  const malicious = `HEAD; touch ${join(directory, 'injected')}`;
  const result = JSON.parse(invoke(['scripts/check-contribution.mjs', '--base', malicious, '--head', 'HEAD', '--dry-run']));
  assert.equal(result.fullFallback, true);
  assert(!existsSync(join(directory, 'injected')));
});

function yamlDocument(path) {
  const local = join(root, '.tmp/contribution-checks/node-checks/entry.cjs');
  const require = createRequire(existsSync(join(root, 'node_modules/yaml')) ? import.meta.url : local);
  const document = require('yaml').parseDocument(readFileSync(join(root, path), 'utf8'), { uniqueKeys: true });
  assert.deepEqual(document.errors, [], `${path} must parse as YAML`);
  return document.toJS();
}

test('fork workflow checks the merge tree with pinned tools and read-only permissions', t => {
  const workflow = yamlDocument('.github/workflows/contributions.yml');
  assert.deepEqual(Object.keys(workflow.on), ['pull_request', 'push', 'workflow_dispatch']);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  const job = workflow.jobs.contribution, steps = job.steps;
  const checkout = steps.find(step => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout.with.ref, undefined, 'GitHub must check out the PR merge commit');
  assert.equal(checkout.with['persist-credentials'], false);
  assert.equal(checkout.with['fetch-depth'], 0);
  for (const key of ['TMPDIR', 'TMP', 'TEMP']) assert.equal(job.env[key], undefined, `${key} must be set after checkout`);
  const prepare = steps.findIndex(step => step.name === 'Prepare temporary directories');
  assert(prepare > steps.indexOf(checkout));
  assert(prepare < steps.findIndex(step => step.uses?.startsWith('actions/setup-node@')));
  const directory = scratch(t), output = join(directory, 'github-env');
  const code = steps[prepare].run.split("<<'NODE'\n")[1].replace(/\nNODE\s*$/, '');
  execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: directory, env: { ...process.env, GITHUB_ENV: output } });
  assert.deepEqual(readFileSync(output, 'utf8').trim().split('\n'), ['TMPDIR', 'TMP', 'TEMP'].map(name => `${name}=${join(directory, '.tmp/contribution-checks/tmp')}`));
  assert(statSync(join(directory, '.tmp/contribution-checks/tmp')).isDirectory());
  assert(statSync(join(directory, '.tmp/contribution-checks/npm')).isDirectory());
  assert.equal(job.env.CONTRIBUTION_HEAD, '${{ github.sha }}');
  assert(job.env.CONTRIBUTION_BASE.includes('github.event.pull_request.base.sha'));
  assert(job.env.CONTRIBUTION_BASE.includes('github.event.before'));
  const existing = Object.values(yamlDocument('.github/workflows/release.yml').jobs).flatMap(job => job.steps ?? []);
  for (const name of ['checkout', 'setup-node']) {
    assert.equal(steps.find(step => step.uses?.startsWith(`actions/${name}@`)).uses,
      existing.find(step => step.uses?.startsWith(`actions/${name}@`)).uses);
  }
  assert.equal(steps.find(step => step.uses?.startsWith('actions/setup-node@')).with['node-version'], '22.15.0');
  assert(workflow.jobs['platform-plan'] && workflow.jobs['macos-check'] && workflow.jobs['windows-check']);
  assert.equal(workflow.jobs['macos-check'].needs, 'platform-plan');
  assert.equal(workflow.jobs['windows-check'].needs, 'platform-plan');
  for (const [jobName, current] of Object.entries(workflow.jobs)) {
    const jobSteps = current.steps ?? [];
    assert(jobSteps.filter(step => step.uses).every(step => /@[a-f0-9]{40}$/.test(step.uses)), `${jobName}: unpinned action`);
    assert(jobSteps.filter(step => step.run).every(step => !step.run.includes('${{')), `${jobName}: expression in run`);
    for (const step of jobSteps.filter(step => step.uses?.startsWith('actions/checkout@'))) {
      assert.equal(step.with?.['persist-credentials'], false, `${jobName}: checkout must disable persist-credentials`);
    }
  }
  for (const file of ['.github/workflows/release.yml', '.github/workflows/media-cache.yml']) {
    for (const [jobName, current] of Object.entries(yamlDocument(file).jobs)) {
      for (const step of (current.steps ?? []).filter(step => step.uses?.startsWith('actions/checkout@'))) {
        assert.equal(step.with?.['persist-credentials'], false, `${file} ${jobName}: checkout must disable persist-credentials`);
      }
    }
  }
  const source = readFileSync(join(root, '.github/workflows/contributions.yml'), 'utf8');
  assert.doesNotMatch(source, /secrets\.|pull_request_target|publish|deploy/);
  assert(source.includes(readJson(join(root, 'package.json')).packageManager));
});

test('issue forms have valid YAML, unique field IDs and required report information', () => {
  const directory = '.github/ISSUE_TEMPLATE';
  const forms = readdirSync(join(root, directory)).filter(name => /\.ya?ml$/.test(name) && !/^config\./.test(name));
  assert(forms.includes('bug_report.yml'));
  assert(forms.includes('feature_request.yml'));
  for (const name of forms) {
    const form = yamlDocument(`${directory}/${name}`);
    for (const key of ['name', 'description']) assert.equal(typeof form[key], 'string', `${name}.${key}`);
    assert(form.name.trim() && form.description.trim());
    assert(Array.isArray(form.body) && form.body.length > 0);
    const ids = new Set();
    for (const field of form.body) {
      assert(['markdown', 'input', 'textarea', 'dropdown', 'checkboxes'].includes(field.type), `${name}: unsupported field type`);
      if (field.type === 'markdown') { assert.equal(typeof field.attributes?.value, 'string'); continue; }
      assert.match(field.id, /^[a-zA-Z0-9_-]+$/);
      assert(!ids.has(field.id), `${name}: duplicate field id ${field.id}`);
      ids.add(field.id);
      assert.equal(typeof field.attributes?.label, 'string');
      assert(field.attributes.label.trim());
      if (field.validations?.required !== undefined) assert.equal(typeof field.validations.required, 'boolean');
      if (['dropdown', 'checkboxes'].includes(field.type)) {
        assert(Array.isArray(field.attributes.options) && field.attributes.options.length > 0);
        for (const option of field.attributes.options) assert.equal(typeof (field.type === 'dropdown' ? option : option.label), 'string');
      }
    }
    const required = name === 'bug_report.yml'
      ? ['environment', 'project_type', 'reproduction', 'expected', 'actual', 'verification']
      : name === 'feature_request.yml' ? ['problem', 'environment', 'proposal', 'alternatives'] : [];
    for (const id of required) assert.equal(form.body.find(field => field.id === id)?.validations?.required, true, `${name}: ${id} must be required`);
  }
  const config = yamlDocument(`${directory}/config.yml`);
  assert.equal(typeof config.blank_issues_enabled, 'boolean');
  for (const contact of config.contact_links ?? []) {
    assert(contact.name && contact.about);
    assert.equal(new URL(contact.url).protocol, 'https:');
  }
  const template = readFileSync(join(root, '.github/pull_request_template.md'), 'utf8');
  assert((template.match(/^## /gm) ?? []).length >= 2);
  assert.match(template, /^- \[ \] .+/m);
  assert.match(template, /CONTRIBUTING\.md/);
});

function checkRelativeLinks(source, markdown) {
  const content = markdown.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '');
  const destinations = [...content.matchAll(/\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+[^)]*)?\)/g)].map(match => match[1].replace(/^<|>$/g, ''));
  destinations.push(...[...content.matchAll(/^\s*\[[^\]]+\]:\s*(<[^>]+>|\S+)/gm)].map(match => match[1].replace(/^<|>$/g, '')));
  for (const destination of destinations) {
    if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(destination)) continue;
    const target = resolve(root, dirname(source), decodeURIComponent(destination.split(/[?#]/)[0]));
    const path = relative(root, target).replaceAll('\\', '/');
    assert(path && !path.startsWith('../') && !isAbsolute(path), `${source}: link escapes repository ${destination}`);
    assert(existsSync(target) && (statSync(target).isFile() || statSync(target).isDirectory()), `${source}: missing link ${destination}`);
  }
}

test('repository markdown documents link only to existing relative targets', () => {
  const tracked = execFileSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(path => Boolean(path) && existsSync(join(root, path)));
  assert(tracked.includes('README.md') && tracked.includes('SECURITY.md') && tracked.length >= 10);
  for (const path of tracked) checkRelativeLinks(path, readFileSync(join(root, path), 'utf8'));
  assert.throws(() => checkRelativeLinks('README.md', '[missing](does-not-exist.md)'), /missing link/);
});
