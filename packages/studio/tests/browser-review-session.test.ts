import { afterEach, expect, it } from 'vitest';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { createBrowserProjectSession, type BrowserMarkerStore, type BrowserProjectSession, type BrowserProjectState } from '../src/studio/browser-project-session.js';
import { StudioRequestError } from '../src/studio/transport.js';
import type { ProjectContent } from '../src/studio/project-session.js';
import { createDirectWorkRuntime } from '../src/studio/work-runtime-direct.js';

const Root = defineComponent({ id: 'root', parameters: { gap: field.number({ label: 'Gap', default: 10 }) }, component: () => null });
const composition = defineComposition({ id: 'review-host', component: Root, width: 100, height: 100, fps: 30, duration: 3 });
const schema = discoverComposition(composition);
const template = { ...createCompositionDocument(schema), version: 2 } as ReturnType<typeof createCompositionDocument>, buildId = 'build-1';
const content: ProjectContent = {
  loadBuild: async () => ({ runtime: createDirectWorkRuntime({ composition }), activate() {}, dispose() {} }),
  assetUrl: asset => `https://content.invalid/${asset.$asset}`,
  downloadProject: async () => new Blob(['vmg']),
  exportArtifactUrl: id => `https://content.invalid/exports/${id}`,
};
const sessions: BrowserProjectSession[] = [];
afterEach(() => { sessions.splice(0).forEach(session => session.dispose()); });

function server() {
  const stored: Record<string, Record<string, unknown>> = {}, calls: { before: number; after: number }[] = [];
  let next = 40, reject = false;
  const store: BrowserMarkerStore = {
    async commit({ before, after }) {
      calls.push({ before: Object.keys(before).length, after: Object.keys(after).length });
      if (reject) throw new StudioRequestError('评论已关闭', 409);
      for (const id of Object.keys(stored)) if (!(id in after)) delete stored[id];
      for (const [id, marker] of Object.entries(after)) stored[id] = { ...(marker as Record<string, unknown>), number: stored[id]?.number ?? ++next };
      return structuredClone(stored);
    },
  };
  return { store, stored, calls, reject: () => { reject = true; } };
}
async function open(store?: BrowserMarkerStore) {
  const session = await createBrowserProjectSession({ id: 'review', content, readOnly: true, markers: store, initialState: {
    document: structuredClone(template), schema, buildId, generation: '1', styles: [], sourceAssets: [],
  } });
  sessions.push(session);
  return session;
}
const revision = (session: BrowserProjectSession) => session.getSnapshot().state!.document.revision;
const failure = async (work: Promise<unknown>) => { try { await work; } catch (error) { return error as StudioRequestError; } throw new Error('Expected the request to fail'); };
const comment = (id: string, notes: string) => ({ id, label: '客户', notes, timeSpace: 'project', start: 1, anchor: { x: 10, y: 20, width: 30, height: 40 } });

it('rejects authoring edits, undo and reset in a read-only session', async () => {
  const session = await open();
  const edit = await failure(session.request('edit', { instanceId: template.rootInstanceId, parameter: 'gap', value: 1, expectedRevision: 0, expectedBuildId: buildId }));
  expect([edit.status, edit.message]).toEqual([403, '只读工程不能修改']);
  expect((await failure(session.request('undo', { expectedRevision: 0, expectedBuildId: buildId }))).status).toBe(403);
  expect((await failure(session.request('markers', { operation: 'history-settings', enabled: true, expectedRevision: 0 }))).status).toBe(403);
  expect((await failure(session.resetToTemplateDefaults())).status).toBe(403);
  expect(revision(session)).toBe(0);
});

it('saves comments through the product store and shows its numbering', async () => {
  const remote = server(), session = await open(remote.store);
  let state = await session.request<BrowserProjectState>('markers', { operation: 'upsert', markers: [comment('c-1', '标题太快')], expectedRevision: 0 });
  expect(state.document.timeMarkers?.['c-1']).toMatchObject({ number: 41, notes: '标题太快', anchor: { width: 30 } });
  expect((state.document as { markerSequence?: number }).markerSequence).toBe(41);
  expect(state.undoHistory?.undo ?? 0).toBe(0);
  state = await session.request<BrowserProjectState>('markers', { operation: 'remove', ids: ['c-1'], expectedRevision: state.document.revision });
  expect(state.document.timeMarkers).toBeUndefined();
  expect(remote.calls).toEqual([{ before: 0, after: 1 }, { before: 1, after: 0 }]);
});

it('keeps the shown comments when the store rejects a change', async () => {
  const remote = server(), session = await open(remote.store);
  await session.request('markers', { operation: 'upsert', markers: [comment('c-1', '一')], expectedRevision: 0 });
  remote.reject();
  const rejected = await failure(session.request('markers', { operation: 'upsert', markers: [comment('c-2', '二')], expectedRevision: revision(session) }));
  expect([rejected.status, rejected.message]).toEqual([409, '评论已关闭']);
  expect(Object.keys(session.getSnapshot().state!.document.timeMarkers ?? {})).toEqual(['c-1']);
});

it('replaces markers with comments written elsewhere', async () => {
  const session = await open();
  const before = revision(session);
  const state = await session.replaceMarkers({ 'c-9': { ...comment('c-9', '别人写的'), number: 9 } });
  expect(state.document.revision).toBe(before + 1);
  expect(session.getSnapshot().state!.document.timeMarkers?.['c-9']).toMatchObject({ number: 9, notes: '别人写的' });
  await expect(session.replaceMarkers({ bad: { id: 'other' } })).rejects.toThrow();
});

it('upgrades a version 1 document when it receives comments', async () => {
  const session = await createBrowserProjectSession({ id: 'v1', content, readOnly: true, initialState: {
    document: createCompositionDocument(schema), schema, buildId, generation: '1', styles: [], sourceAssets: [],
  } });
  sessions.push(session);
  expect(session.getSnapshot().state!.document.version).toBe(1);
  await session.replaceMarkers({ 'c-1': { ...comment('c-1', '旧工程'), number: 1 } });
  expect(session.getSnapshot().state!.document.version).toBe(2);
});
