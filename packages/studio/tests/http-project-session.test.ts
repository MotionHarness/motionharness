// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { defineComponent, defineComposition, discoverComposition } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import type { ProjectState } from '../src/studio/project-session.js';
const load = vi.hoisted(() => vi.fn(async () => ({ composition: {} as any, activate() {}, dispose() {} })));
vi.mock('../src/studio/source-update.js', () => ({ loadCompositionGeneration: load }));
import { createHttpProjectSession } from '../src/studio/http-project-session.js';

const composition = defineComposition({ id: 'http-project', width: 100, height: 100, duration: 1, fps: 30,
  component: defineComponent({ id: 'root', parameters: {}, component: () => null }) });
const schema = discoverComposition(composition);
const state: ProjectState = { document: createCompositionDocument(schema), schema, buildId: 'a', generation: '1', styles: [], sourceAssets: [], assets: [], history: { revision: 0, entries: [], cursor: null } };
afterEach(() => { document.head.replaceChildren(); load.mockClear(); });

it('uses explicit remote URLs and an injected fetch without reading document metadata', async () => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify(state)));
  const project = createHttpProjectSession({ id: 'remote', apiUrl: 'https://host.invalid/p/one/api/', buildBaseUrl: 'https://content.invalid/one/', fetch: fetcher });
  await project.refresh();
  expect(fetcher.mock.calls[0]).toEqual(['https://host.invalid/p/one/api/state', { signal: expect.any(AbortSignal) }]);
  expect(project.content.exportArtifactUrl('job/one')).toBe('https://host.invalid/p/one/api/exports/job%2Fone/artifact');
  expect(project.content.assetUrl({ $asset: 'hash', kind: 'image', name: 'asset' })).toBe('https://host.invalid/p/one/api/assets/hash');
  const context = { document, signal: new AbortController().signal };
  await project.content.loadBuild(state, context);
  expect(load).toHaveBeenCalledWith(state, { ...context, base: 'https://content.invalid/one' });
  project.dispose();
});

it('does not remove another view’s claimed initial stylesheet on activation or disposal', async () => {
  const style = document.createElement('link'); document.head.append(style);
  const unrelated = document.createElement('link'); document.head.append(unrelated);
  const project = createHttpProjectSession({ id: 'shared', apiUrl: '/api', buildBaseUrl: '/project', initialBuild: { composition, schema, buildId: 'a', styles: [style] } });
  const context = { document, signal: new AbortController().signal };
  const first = await project.content.loadBuild(state, context);
  const second = await project.content.loadBuild(state, context);
  second.activate(); second.dispose();
  expect(style.isConnected).toBe(true);
  first.dispose();
  expect(style.isConnected).toBe(false);
  expect(unrelated.isConnected).toBe(true);
  project.dispose();
});

it('retires unclaimed page styles only after a newer initial build is ready to activate', async () => {
  const style = document.createElement('link'); document.head.append(style);
  const project = createHttpProjectSession({ id: 'newer', apiUrl: '/api', buildBaseUrl: '/project', initialBuild: { composition, schema, buildId: 'outdated', styles: [style] } });
  const prepared = await project.content.loadBuild(state, { document, signal: new AbortController().signal });
  expect(style.isConnected).toBe(true);
  prepared.activate();
  expect(style.isConnected).toBe(false);
  prepared.dispose(); project.dispose();
});
