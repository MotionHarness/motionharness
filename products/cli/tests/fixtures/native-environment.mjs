import { join } from 'node:path';
import { createRegistry } from './registry.mjs';
import { studioSettings } from './studio-settings.mjs';

export async function nativeEnvironment(root,options) {
  const settings = await studioSettings(join(root, 'settings'), options);
  const registry = await createRegistry(process.env.MH_NATIVE_TEST_CLI_PACKAGE ? {cliPackageJson:process.env.MH_NATIVE_TEST_CLI_PACKAGE} : undefined);
  const env = { ...process.env, MH_NO_BROWSER: '1', MH_SETTINGS_DIR: settings };
  for (const [key, value] of Object.entries({
    registry: registry.url,
    offline: 'false',
    store_dir: join(root, 'pnpm-store'),
    cache_dir: join(root, 'pnpm-cache'),
  })) {
    env[`npm_config_${key}`] = value;
    env[`NPM_CONFIG_${key.toUpperCase()}`] = value;
  }
  return { env, close: () => registry.close() };
}
