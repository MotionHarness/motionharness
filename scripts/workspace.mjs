import { runProcesses } from './processes.mjs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';
import { assertPublishedPackageVersions } from './published-package-versions.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const configuration = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).motionharnessWorkspace;
const packageCommand = (name, script) => ['pnpm', '--filter', name, 'run', script];
const node = path => ['node', path];

/** Turbo owns cacheable tasks in one graph. Native, release, browser and
 * package-consumer checks remain sequential, after all artifact writers finish. */
export function createPlan(command, args = [], config = configuration) {
  const members = config.members.map(path => JSON.parse(readFileSync(join(root, path, 'package.json'), 'utf8')));
  const shared = members.filter(pkg => pkg.name !== '@motionharness/cli' && pkg.name !== '@motionharness/website');
  const hasTask = (pkg, task) => Object.hasOwn(pkg.scripts ?? {}, task);
  const releases = ['release:cli', 'release:cli:npm'];
  const commands = ['build', 'typecheck', 'test', 'test:integration', 'check', ...releases];
  if (!commands.includes(command)) throw new Error(`Unknown workspace command: ${command}`);
  if (!['release:cli', 'release:cli:npm'].includes(command)) {
    const allowed = command === 'test' ? ['--suite=shared', '--suite=cli'] : ['check', 'test:integration'].includes(command) ? ['--browser', '--capture'] : [];
    if (args.some(value => !allowed.includes(value)) || command === 'test' && args.length > 1) {
      throw new Error(`Unsupported options for ${command}: ${args.join(' ')}`);
    }
  }
  if (releases.includes(command)) {
    const path = { 'release:cli': 'products/cli/release/build.mjs', 'release:cli:npm': 'products/cli/release/npm-pack.mjs' }[command];
    return [{ id: command, argv: [...node(path), ...args] }];
  }
  const targets = new Set(), serial = new Map();
  const target = (pkg, task) => targets.add(`${pkg.name}#${task}`);
  const add = (id, argv) => serial.set(id, { id, argv });
  const native = () => add('build:native', packageCommand('@motionharness/cli', 'build:native'));
  const integration = command === 'test:integration' || command === 'check';
  if (command === 'build' || command === 'check') { for (const pkg of members.filter(pkg => hasTask(pkg, 'build'))) target(pkg, 'build'); native(); }
  if (command === 'typecheck' || command === 'check') {
    for (const pkg of members.filter(pkg => hasTask(pkg, 'typecheck'))) target(pkg, 'typecheck');
  }
  if (command === 'test' || command === 'check') {
    const suite = args.find(value => value.startsWith('--suite='))?.slice('--suite='.length);
    if (suite !== 'cli') {
      add('test:workspace', ['node', '--test', ...config.tests.map(item => item.path)]);
      for (const pkg of members.filter(pkg => hasTask(pkg, 'test:run'))) {
        if (pkg.name !== '@motionharness/cli') target(pkg, 'test:run');
      }
      for (const pkg of members.filter(pkg => !hasTask(pkg, 'test:run') && hasTask(pkg, 'test'))) {
        add(`test:${pkg.name}`, packageCommand(pkg.name, 'test'));
      }
    }
    if (suite !== 'shared') { for (const pkg of shared.filter(pkg => hasTask(pkg, 'build'))) target(pkg, 'build'); native(); add('test:cli', packageCommand('@motionharness/cli', 'test:run')); }
  }
  if (integration) {
    for (const pkg of shared.filter(pkg => hasTask(pkg, 'build'))) target(pkg, 'build');
    native();
    add('package:sdk', node('scripts/sdk-package-smoke.mjs'));
    add('release:rules', packageCommand('@motionharness/cli', 'test:release'));
    if (args.includes('--browser') || args.includes('--capture')) {
      for (const item of config.browser) add(item.id, [...node(item.path), ...(item.args ?? [])]);
    }
    if (args.includes('--capture')) {
      for (const item of config.capture) add(item.id, node(item.path));
    }
  }
  return [
    ...(targets.size ? [{ id: 'turbo', argv: ['pnpm', 'exec', 'turbo', 'run', ...targets, '--concurrency=4'] }] : []),
    ...serial.values(),
  ];
}

async function run(plan) {
  let reports;
  for (const { id, argv: [program, ...args] } of plan) {
    console.log(`\n[workspace] ${id}`);
    if (/^(browser|capture):/.test(id)) {
      if (!reports) {
        await mkdir(join(root, '.tmp'), { recursive: true });
        reports = await mkdtemp(join(root, '.tmp', 'workspace-reports-'));
      }
      const output = join(reports, id.replaceAll(':', '-'));
      await mkdir(output);
      args.splice(1, 0, output);
      console.log(`Report: ${output}`);
    }
    await runProcesses([{ id, argv: [program, ...args] }], {
      cwd: root,
      env: { ...process.env, MH_TASK_PLATFORM: `${process.platform}-${process.arch}-${process.version}` },
    });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [command, ...args] = process.argv.slice(2), dryRun = args.includes('--dry-run');
    await assertPublishedPackageVersions(root);
    const plan = createPlan(command, args.filter(value => value !== '--dry-run'));
    if (dryRun) console.log(JSON.stringify(plan, null, 2));
    else await run(plan);
  } catch (error) { console.error(error.message); process.exitCode = error.exitCode ?? 1; }
}
