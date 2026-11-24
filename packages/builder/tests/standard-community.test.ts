import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect, it, vi} from 'vitest';
import {buildStandardProject} from '../src/standard.js';

it('passes the configured community endpoint to the Standard Studio host bundle', async () => {
  const temporary = fileURLToPath(new URL('../../../.tmp/builder-tests/', import.meta.url));
  await mkdir(temporary, {recursive: true});
  const root = await mkdtemp(join(temporary, 'standard-community-'));
  const endpoint = 'https://community.example.com/community/config.json';
  const config = {version: 3, projectType: 'standard', runtimeVersion: 1, entry: 'scene.js', width: 320, height: 180, duration: 4, fps: 30} as const;
  const host = join(root, 'host.js');
  const directory = join(root, '.mh/build');
  vi.stubEnv('MH_COMMUNITY_CONFIG_URL', endpoint);
  try {
    await writeFile(host, 'export function mountStandardHost() { globalThis.communityEndpoint = __MH_COMMUNITY_CONFIG_URL__; }');
    await buildStandardProject({projectRoot: root, directory, config, hostEntries: {studio: host}});
    const studioBundle = await readFile(join(directory, 'studio.js'), 'utf8');
    expect(studioBundle).toContain(JSON.stringify(endpoint));
    expect(studioBundle).not.toContain('__MH_COMMUNITY_CONFIG_URL__');
  } finally {
    vi.unstubAllEnvs();
    await rm(root, {recursive: true, force: true});
  }
});
