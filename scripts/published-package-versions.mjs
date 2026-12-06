import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const workspaceRoot = fileURLToPath(new URL('../', import.meta.url));

const readJson = async path => JSON.parse(await readFile(path, 'utf8'));

function cargoPackageVersion(source) {
  const version = /^\[package\][\s\S]*?^version\s*=\s*"([^"]+)"\s*$/m.exec(source)?.[1];
  if (!version) throw new Error('Cannot read products/cli/Cargo.toml package version');
  return version;
}

/** The public SDK, npm CLI and optional bridge are one release train. Platform packages
 * are generated from the CLI manifest, so packNpmRelease verifies them separately. */
export async function assertPublishedPackageVersions(root = workspaceRoot) {
  root = resolve(root);
  const [sdk, cli, cargo, bridge, bridgeSource] = await Promise.all([
    readJson(`${root}/products/sdk/package.json`),
    readJson(`${root}/products/cli/package.json`),
    readFile(`${root}/products/cli/Cargo.toml`, 'utf8'),
    readJson(`${root}/packages/bridge/davinci/package.json`),
    readFile(`${root}/packages/bridge/davinci/src/version.ts`, 'utf8'),
  ]);
  const cargoVersion = cargoPackageVersion(cargo);
  const bridgeRuntimeVersion = /^export const BRIDGE_VERSION = ['"]([^'"]+)['"];?\s*$/.exec(bridgeSource)?.[1];
  if (!bridgeRuntimeVersion) throw new Error('Cannot read bridge runtime version');
  const values = [
    ['@motionharness/sdk', sdk.version],
    ['@motionharness/cli source', cli.version],
    ['mh-cli Rust binary', cargoVersion],
    ['@motionharness/bridge-davinci', bridge.version],
    ['bridge runtime', bridgeRuntimeVersion],
  ];
  if (!values.every(([, version]) => version === sdk.version)) {
    throw new Error(`Published package versions must match: ${values.map(([name, version]) => `${name}=${version}`).join(', ')}`);
  }
  return { version: sdk.version, sdk, cli, cargoVersion, bridge, bridgeRuntimeVersion };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { version } = await assertPublishedPackageVersions();
    console.log(`Published package versions are aligned at ${version}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
