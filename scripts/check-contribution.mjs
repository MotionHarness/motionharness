import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { publicPolicy, classifyPublicPath } from './public-repository-policy.mjs';
import { runProcesses } from './processes.mjs';
import { findBrowserExecutable } from './browser-executable.mjs';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const within = (path, root) => path === root || path.startsWith(`${root}/`);
const sorted = values => [...new Set(values)].sort();
const packageCommand = (name, task) => ['pnpm', '--filter', name, 'run', task];
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const documentation = path => publicPolicy.docs.includes(path)
  || publicPolicy.documentationRoots.some(root => within(path, root))
  || path.split('/').includes('docs') || within(path, 'licenses')
  || within(path, '.github/ISSUE_TEMPLATE') || path === '.github/pull_request_template.md'
  || /(?:^|\/)(?:README(?:\.[^/]+)?|LICENSE(?:\.[^/]+)?|NOTICE|CHANGELOG(?:\.[^/]+)?|CONTRIBUTING\.md|SECURITY\.md|AGENTS\.md)$/.test(path);
const privacyInput = path => /^products\/cli\/src\/(?:telem(?:etry)?(?:\.rs|\/)|(?:main|cli)\.rs$|host\/(?:cli\.rs$|session(?:\.rs$|\/)))/.test(path)
  || /^packages\/studio\/(?:src\/studio|tests)\/(?:telemetry-|TelemetryControls|ui-telemetry)/.test(path)
  || /^products\/cli\/tests\/(?:[^/]*telemetry[^/]*|fixtures\/telemetry[^/]*)$/.test(path)
  || ['packages/studio/src/local.ts', 'packages/studio/src/index.ts', 'packages/studio/src/standard/index.ts',
    'products/cli/node/composition-studio.tsx', 'products/cli/node/standard/studio.ts'].includes(path);

function git(root, args, inherited) {
  const env = { ...inherited };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  return execFileSync('git', args, {
    cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024, timeout: 10000,
  });
}

export function discoverChanges({ root = workspace, base, head, env = process.env } = {}) {
  const changed = new Set(), reasons = [];
  let fullFallback = false;
  const fallback = reason => { fullFallback = true; reasons.push(reason); };
  const revision = ref => {
    try { return git(root, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], env).trim(); }
    catch { return undefined; }
  };
  const add = args => git(root, args, env).split('\0').filter(Boolean).forEach(path => changed.add(path));
  const headRef = head ?? 'HEAD', headCommit = revision(headRef);
  const baseRef = base ?? ['origin/main', 'main'].find(ref => revision(ref));
  const baseCommit = baseRef === undefined ? undefined : revision(baseRef);
  if (!headCommit) fallback(`Cannot resolve head ${JSON.stringify(headRef)}; checking all public packages.`);
  if (!baseCommit) fallback(`Cannot resolve base ${JSON.stringify(baseRef ?? 'origin/main or main')}; checking all public packages.`);
  if (baseCommit && headCommit) {
    try {
      const ancestor = git(root, ['merge-base', baseCommit, headCommit], env).trim();
      add(['diff', '--no-renames', '--name-only', '-z', ancestor, headCommit, '--']);
    } catch { fallback('Comparison history is unavailable; checking all public packages.'); }
  }
  if (head === undefined) {
    try {
      add(['diff', '--no-renames', '--name-only', '-z', '--cached', 'HEAD', '--']);
      add(['diff', '--no-renames', '--name-only', '-z', '--']);
      add(['ls-files', '--others', '--exclude-standard', '-z']);
    } catch { fallback('Cannot read the complete working tree; checking all public packages.'); }
  }
  return {
    changedFiles: sorted(changed), fullFallback, reasons,
    comparison: { base: baseRef ?? null, head: headRef, workingTree: head === undefined },
  };
}

function publicGraph(root) {
  const packages = publicPolicy.packageRoots.map(path => ({ ...readJson(join(root, path, 'package.json')), path }));
  const graph = new Map(packages.map(pkg => [pkg.name, pkg]));
  if (graph.size !== packages.length) throw new Error('Public package names must be unique.');
  for (const pkg of graph.values()) {
    pkg.dependencies = sorted([
      ...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {}),
      ...Object.keys(pkg.peerDependencies ?? {}),
    ]).filter(name => graph.has(name));
  }
  // The CLI loads this optional bundle without declaring a workspace dependency.
  graph.get('@motionharness/cli').dependencies.push('@motionharness/bridge-davinci');
  return graph;
}

export function createContributionPlan({
  root = workspace, changedFiles = [], fullFallback = false, reasons = [], comparison = null,
} = {}) {
  const graph = publicGraph(root), config = readJson(join(root, 'package.json')).motionharnessWorkspace;
  const selected = new Set(), explanation = new Set(reasons);
  let rootTests = false, lightweight = false, kernel = fullFallback;
  let telemetryControls = fullFallback || changedFiles.some(privacyInput);
  const selectAll = reason => {
    for (const name of graph.keys()) selected.add(name);
    explanation.add(reason);
    rootTests = true;
    telemetryControls = true;
  };
  if (fullFallback) selectAll('Incomplete change information selects the complete public scope.');
  for (const path of sorted(changedFiles)) {
    if (within(path, 'specs/tla') || /^scripts\/check-tla(?:\.test)?\.mjs$/.test(path)) {
      explanation.add('TLA inputs are optional models outside the contribution checks.');
      continue;
    }
    if (publicPolicy.projectedFiles.includes(path) || within(path, '.github/workflows') || within(path, '.github/actions')
        || path === 'scripts/check-contribution.mjs' || path === 'scripts/public-repository-policy.json') {
      selectAll(`Global public configuration: ${path}`);
      kernel = true;
      continue;
    }
    let visibility;
    try { visibility = classifyPublicPath(path); }
    catch { selectAll(`Unknown change effect: ${path}`); kernel = true; continue; }
    if (visibility === 'private') continue;
    if (within(path, 'products/cli/skills')) {
      selected.add('@motionharness/cli');
      explanation.add(`CLI runtime authoring input: ${path}`);
    } else if (documentation(path)) {
      lightweight = true;
    } else if (within(path, 'packages/edit-kernel')) {
      // WASM and native consumers share Rust source, outside the JS manifest graph.
      selected.add('@motionharness/core');
      selected.add('@motionharness/cli');
      kernel = true;
      explanation.add('Rust edit-kernel input affects core WASM and the native CLI.');
    } else if (path.startsWith('scripts/') && path.endsWith('.test.mjs')) {
      rootTests = true;
      explanation.add(`Public root Node test: ${path}`);
    } else {
      const owner = [...graph.values()].find(pkg => within(path, pkg.path));
      if (owner) {
        selected.add(owner.name);
        explanation.add(`Public package input: ${path}`);
      } else { selectAll(`Shared public input: ${path}`); kernel = true; }
    }
  }
  let expanded;
  do {
    expanded = false;
    for (const pkg of graph.values()) {
      if (!selected.has(pkg.name) && pkg.dependencies.some(name => selected.has(name))) {
        selected.add(pkg.name);
        explanation.add(`${pkg.name} consumes an affected public package.`);
        expanded = true;
      }
    }
  } while (expanded);
  const builds = new Set(selected);
  for (const name of builds) for (const dependency of graph.get(name).dependencies) builds.add(dependency);
  const selectedPackages = sorted(selected), buildPackages = sorted(builds).filter(name => graph.get(name).scripts?.build);
  const native = selected.has('@motionharness/cli');
  if (native) explanation.add('Native CLI checks build the optional bridge bundle before its consumers.');
  const commands = [], add = (id, argv) => commands.push({ id, argv });
  if (buildPackages.length) add('build:public', [
    'pnpm', 'exec', 'turbo', 'run', ...buildPackages.map(name => `${name}#build`),
    '--concurrency=4', '--env-mode=loose', '--cache-dir=.tmp/contribution-checks/turbo',
  ]);
  if (native) add('build:native', packageCommand('@motionharness/cli', 'build:native'));
  if (rootTests) {
    const paths = config.tests.map(item => item.path).filter(path => classifyPublicPath(path) === 'public');
    if (paths.length) add('test:root', ['node', '--test', ...sorted(paths)]);
  } else if (lightweight || selected.size) {
    add('check:planner', ['node', '--check', 'scripts/check-contribution.mjs']);
    add('test:planner', ['node', '--test', 'scripts/check-contribution.test.mjs']);
  }
  for (const name of selectedPackages) {
    const scripts = graph.get(name).scripts ?? {};
    if (scripts.typecheck) add(`typecheck:${name}`, packageCommand(name, 'typecheck'));
    const task = name === '@motionharness/cli' ? 'test:unit' : scripts['test:run'] ? 'test:run' : 'test';
    if (scripts[task]) add(`${task}:${name}`, packageCommand(name, task));
  }
  if (selected.has('@motionharness/sdk')) add('package:sdk', ['node', 'scripts/sdk-package-smoke.mjs']);
  if (kernel) add('test:kernel', ['cargo', 'test', '--locked', '--manifest-path', 'packages/edit-kernel/Cargo.toml']);
  if (native) {
    add('test:native-unit', ['cargo', 'test', '--locked', '--manifest-path', 'products/cli/Cargo.toml']);
    add('test:telemetry-cli', ['node', '--test', '--test-concurrency=1', 'products/cli/tests/telemetry.test.mjs']);
    const smoke = ['products/cli/tests/native-new-defaults.test.mjs'];
    if (telemetryControls) {
      smoke.push('products/cli/tests/native-telemetry-controls.test.mjs');
      explanation.add('Privacy and local Studio entry inputs include telemetry controls regression checks.');
    }
    add('test:native-smoke', ['node', '--test', '--test-concurrency=1', ...smoke]);
  }
  if (commands.length) commands.unshift({ id: 'check:versions', argv: ['node', 'scripts/published-package-versions.mjs'] });
  return {
    changedFiles: sorted(changedFiles), selectedPackages, buildPackages,
    reasons: sorted(explanation), comparison, fullFallback,
    requiresRust: kernel || native || builds.has('@motionharness/core'),
    requiresBrowser: native, checks: commands.length > 0, commands,
  };
}

export function contributionEnvironment(root = workspace, inherited = process.env, platform = process.platform) {
  const directory = join(root, '.tmp/contribution-checks'), temporary = join(directory, 'tmp');
  const env = { ...inherited };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  for (const name of ['CARGO_HOME', 'CARGO_TARGET_DIR']) {
    env[name] = resolve(root, env[name] || join(directory, name.toLowerCase().replaceAll('_', '-')));
  }
  Object.assign(env, {
    TMPDIR: temporary, TMP: temporary, TEMP: temporary,
    npm_config_cache: join(directory, 'npm'), npm_config_store_dir: join(directory, 'pnpm-store'),
    TURBO_CACHE_DIR: join(directory, 'turbo'), TURBO_TELEMETRY_DISABLED: '1',
    MH_NO_BROWSER: '1', MH_TELEMETRY_ENDPOINT: '',
    MH_NATIVE_TEST_BINARY: join(env.CARGO_TARGET_DIR, 'debug', platform === 'win32' ? 'MotionHarness.exe' : 'MotionHarness'),
    MH_TASK_PLATFORM: `${platform}-${process.arch}-${process.version}`,
  });
  return env;
}

export async function runContributionPlan(plan, { root = workspace, env = process.env } = {}) {
  const directory = join(root, '.tmp/contribution-checks'), executionEnv = contributionEnvironment(root, env);
  for (const key of ['TMPDIR', 'npm_config_cache', 'npm_config_store_dir', 'TURBO_CACHE_DIR']) mkdirSync(executionEnv[key], { recursive: true });
  if (plan.requiresRust) for (const key of ['CARGO_HOME', 'CARGO_TARGET_DIR']) mkdirSync(executionEnv[key], { recursive: true });
  writeFileSync(join(directory, 'plan.json'), JSON.stringify(plan, null, 2) + '\n');
  const report = { completed: [], success: false };
  try {
    if (plan.requiresBrowser) executionEnv.MH_BROWSER_PATH = findBrowserExecutable({ env: executionEnv });
    for (const command of plan.commands) {
      console.log(`[contribution] ${command.id}`);
      report.running = command.id;
      await runProcesses([command], { cwd: root, env: executionEnv });
      report.completed.push(command.id);
    }
    delete report.running;
    report.success = true;
  } catch (error) { report.error = error.message; throw error; }
  finally { writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2) + '\n'); }
}

function parseOptions(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--dry-run') options.dryRun = true;
    else if (['--base', '--head', '--github-output'].includes(flag)) {
      if (args[i + 1] === undefined || args[i + 1].startsWith('--')) throw new Error(`${flag} requires a value.`);
      const name = { '--base': 'base', '--head': 'head', '--github-output': 'githubOutput' }[flag];
      if (Object.hasOwn(options, name)) throw new Error(`Duplicate option: ${flag}`);
      options[name] = args[++i];
    } else throw new Error(`Unknown option: ${flag}. Use --base <ref>, --head <ref>, --dry-run or --github-output <file>.`);
  }
  return options;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const options = parseOptions(process.argv.slice(2));
    const plan = createContributionPlan(discoverChanges(options));
    console.log(JSON.stringify(plan, null, 2));
    if (options.githubOutput) appendFileSync(options.githubOutput,
      ['checks', 'requiresRust', 'requiresBrowser'].map(key => `${key}=${plan[key]}\n`).join(''));
    if (!options.dryRun) await runContributionPlan(plan);
  } catch (error) { console.error(error.message); process.exitCode = error.exitCode ?? 1; }
}
