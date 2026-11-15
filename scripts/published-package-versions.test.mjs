import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assertPublishedPackageVersions, workspaceRoot } from './published-package-versions.mjs';

async function fixture(t, { sdk = '4.2.0', cli = sdk, cargo = cli, bridge = sdk, runtime = bridge } = {}) {
  const parent = join(workspaceRoot, '.tmp/published-package-versions'); await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, 'case-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'products/sdk'), { recursive: true });
  await mkdir(join(root, 'products/cli'), { recursive: true });
  await writeFile(join(root, 'products/sdk/package.json'), JSON.stringify({ name: '@motionharness/sdk', version: sdk }));
  await writeFile(join(root, 'products/cli/package.json'), JSON.stringify({ name: '@motionharness/cli', version: cli }));
  await writeFile(join(root, 'products/cli/Cargo.toml'), `[package]\nname = "mh-cli"\nversion = "${cargo}"\n`);
  await mkdir(join(root, 'packages/bridge/davinci/src'), { recursive: true });
  await writeFile(join(root, 'packages/bridge/davinci/package.json'), JSON.stringify({ name: '@motionharness/bridge-davinci', version: bridge }));
  await writeFile(join(root, 'packages/bridge/davinci/src/version.ts'), `export const BRIDGE_VERSION = '${runtime}';\n`);
  return root;
}

test('public release train is currently aligned', async () => {
  const { version, sdk, cli, cargoVersion, bridge, bridgeRuntimeVersion } = await assertPublishedPackageVersions();
  assert.equal(version, sdk.version);
  assert.equal(version, cli.version);
  assert.equal(version, cargoVersion);
  assert.equal(version, bridge.version); assert.equal(version, bridgeRuntimeVersion);
});

test('public release train rejects an SDK, npm CLI or Rust version drift', async t => {
  const root = await fixture(t, { sdk: '4.2.0', cli: '4.2.1' });
  await assert.rejects(assertPublishedPackageVersions(root), /@motionharness\/sdk=4.2.0.*@motionharness\/cli source=4.2.1/);
  const rustRoot = await fixture(t, { sdk: '4.2.0', cargo: '4.2.1' });
  await assert.rejects(assertPublishedPackageVersions(rustRoot), /mh-cli Rust binary=4.2.1/);
  for (const mismatch of [{ bridge: '4.2.1' }, { runtime: '4.2.1' }])
    await assert.rejects(assertPublishedPackageVersions(await fixture(t, mismatch)), /bridge.*4.2.1/);
});

test('internal private package versions are independent of public releases', async t => {
  const root = await fixture(t);
  await writeFile(join(root, 'package.json'), JSON.stringify({ private: true, version: '9.0.0' }));
  await mkdir(join(root, 'packages/core'), { recursive: true });
  await writeFile(join(root, 'packages/core/package.json'), JSON.stringify({ private: true, version: '8.0.0' }));
  assert.equal((await assertPublishedPackageVersions(root)).version, '4.2.0');
});
