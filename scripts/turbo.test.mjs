import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createPlan } from './workspace.mjs';
import { nodeCommand } from './node-command.mjs';
test('Rust builds keep portable toolchain, network and temporary-directory configuration', () => {
  const config = JSON.parse(readFileSync(new URL('../turbo.json', import.meta.url), 'utf8'));
  for (const name of ['CARGO_HOME', 'CARGO_TARGET_DIR', 'RUSTUP_HOME', 'CARGO_BUILD_JOBS', 'CARGO_HTTP_PROXY', 'CARGO_HTTP_CAINFO', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'TMPDIR', 'TEMP', 'TMP', 'MH_BROWSER_PATH']) {
    assert(config.globalPassThroughEnv.includes(name), `${name} must reach the Rust build without entering cache keys`);
  }
});
test('Turbo resolves actual new package builds before their checks', () => {
  const [program, ...args] = createPlan('check')[0].argv;
  // Nested pnpm prints workspace warnings, such as the bridge engine range, on the same stdout as Turbo's JSON.
  const env = { ...process.env, npm_config_loglevel: 'error' };
  const invocation = nodeCommand(program, [...args, '--dry=json'], { env });
  const result = spawnSync(invocation.program, invocation.args, { env, encoding: 'utf8', maxBuffer: 10 * 1024 * 1024, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const graph = JSON.parse(result.stdout), tasks = new Map(graph.tasks.map(task => [task.taskId, task]));
  assert.equal(tasks.size, graph.tasks.length);
  for (const name of ['core', 'builder', 'renderer', 'studio', 'project-format']) {
    assert(tasks.get(`@motionharness/${name}#test:run`).dependencies.includes(`@motionharness/${name}#build`));
  }
  assert(tasks.get('@motionharness/core#build').dependencies.includes('@motionharness/sdk#build'));
  assert(!graph.tasks.some(task => /build:examples|build:dev-client/.test(task.taskId)));
});
