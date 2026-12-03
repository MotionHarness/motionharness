import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { defineComponent, defineComposition, discoverComposition, field } from '@motionharness/sdk';
import { createCompositionDocument, type CompositionDocument } from '@motionharness/core/composition';
import { createBrowserProjectSession, type BrowserAuthoredRunner, type BrowserDraft, type BrowserDraftStore, type BrowserProjectSession, type BrowserProjectState } from '../src/studio/browser-project-session.js';
import { StudioRequestError } from '../src/studio/transport.js';
import type { ProjectContent, ProjectSession } from '../src/studio/project-session.js';
import { createDirectWorkRuntime } from '../src/studio/work-runtime-direct.js';

const Root = defineComponent({ id: 'root', parameters: {
  gap: field.number({ label: 'Gap', default: 10, animatable: true }),
  other: field.number({ label: 'Other', default: 20 }),
}, controls: { gap: { label: 'Gap control', parameters: ['gap'], component: ({ values }) => createElement('button', null, values.gap) } }, component: () => null });
const composition = defineComposition({ id: 'browser-host', component: Root, width: 100, height: 100, fps: 30, duration: 3 });
const schema = discoverComposition(composition);
const template = createCompositionDocument(schema), id = template.rootInstanceId, buildId = 'build-1';
const content: ProjectContent = {
  loadBuild: async () => ({ runtime: createDirectWorkRuntime({ composition }), activate() {}, dispose() {} }),
  assetUrl: asset => `https://content.invalid/${asset.$asset}`,
  downloadProject: async () => new Blob(['vmg']),
  exportArtifactUrl: id => `https://content.invalid/exports/${id}`,
};
function memoryDrafts(initial?: unknown) {
  const store = { value: initial, saves: [] as BrowserDraft[], clears: 0 };
  const drafts: BrowserDraftStore = {
    load: async () => structuredClone(store.value),
    save: async draft => { store.saves.push(draft); store.value = structuredClone(draft); },
    clear: async () => { store.clears++; store.value = undefined; },
  };
  return { store, drafts };
}
const sessions: BrowserProjectSession[] = [];
async function open(options: { drafts?: BrowserDraftStore; runAuthored?: BrowserAuthoredRunner } = {}) {
  const session = await createBrowserProjectSession({ id: 'template', content, ...options, initialState: {
    document: structuredClone(template), schema, buildId, generation: '1', styles: [], sourceAssets: [],
  } });
  sessions.push(session);
  return session;
}
const current = (session: BrowserProjectSession) => session.getSnapshot().state!;
const edit = (session: BrowserProjectSession, parameter: string, value: number, version: { expectedRevision?: number; expectedBuildId?: string } = {}) =>
  session.request<BrowserProjectState>('edit', { instanceId: id, parameter, value, expectedRevision: current(session).document.revision, expectedBuildId: buildId, ...version });
const failure = async (work: Promise<unknown>) => { try { await work; } catch (error) { return error as StudioRequestError; } throw new Error('Expected the request to fail'); };
afterEach(() => { sessions.splice(0).forEach(session => session.dispose()); vi.useRealTimers(); });

it('applies edits through the kernel and rejects stale versions like the daemon', async () => {
  const session = await open();
  // Usable wherever Studio accepts a project session.
  const generic: ProjectSession = session;
  expect(generic.id).toBe('template');
  const state = await edit(session, 'gap', 42);
  expect(state.document.revision).toBe(1);
  expect(state.document.instances[id].values.gap).toBe(42);
  expect(state.undoHistory).toEqual({ undo: 1, redo: 0 });
  expect(state.editHistory?.[0]).toMatchObject({ label: '修改参数', source: 'ui', current: true });
  expect(current(session).document.revision).toBe(1);

  const stale = await failure(edit(session, 'gap', 1, { expectedRevision: 0 }));
  expect(stale).toBeInstanceOf(StudioRequestError);
  expect([stale.status, stale.conflict]).toEqual([409, true]);
  expect(stale.message).toMatch(/Document changed/);
  const source = await failure(edit(session, 'gap', 1, { expectedBuildId: 'other' }));
  expect([source.status, source.message]).toEqual([409, 'Source changed; inspect before editing']);
  const invalid = await failure(session.request('edit', { instanceId: id, parameter: 'missing', value: 1, expectedRevision: 1, expectedBuildId: buildId }));
  expect(invalid.status).toBe(409);
  expect(current(session).document.instances[id].values.gap).toBe(42);
  expect((await session.request<BrowserProjectState>('state')).undoHistory).toEqual({ undo: 1, redo: 0 });
});

it('undoes, redoes and seeks with the kernel history', async () => {
  const session = await open();
  await edit(session, 'gap', 1);
  await edit(session, 'gap', 2);
  await edit(session, 'other', 3);
  const version = () => ({ expectedRevision: current(session).document.revision, expectedBuildId: buildId });
  let state = await session.request<BrowserProjectState>('undo', version());
  expect([state.document.revision, state.document.instances[id].values.other, state.undoHistory]).toEqual([4, 20, { undo: 2, redo: 1 }]);
  state = await session.request<BrowserProjectState>('redo', version());
  expect([state.document.revision, state.document.instances[id].values.other]).toEqual([5, 3]);
  expect((await failure(session.request('undo', { expectedRevision: 0, expectedBuildId: buildId }))).status).toBe(409);
  expect((await failure(session.request('undo', { ...version(), expectedBuildId: 'old' }))).message).toMatch(/Source changed/);
  const first = state.editHistory![0].id;
  state = await session.request<BrowserProjectState>('history/seek', { id: first, ...version() });
  expect([state.document.revision, state.document.instances[id].values.gap, state.document.instances[id].values.other]).toEqual([6, 1, 20]);
  expect(state.undoHistory).toEqual({ undo: 1, redo: 2 });
  expect(state.editHistory!.map(entry => entry.undone)).toEqual([false, true, true]);
  expect((await failure(session.request('history/seek', { id: 'missing', ...version() }))).message).toMatch(/History entry changed/);
  // A new edit drops the redo branch.
  state = await edit(session, 'other', 9);
  expect(state.undoHistory).toEqual({ undo: 2, redo: 0 });
});

it('debounces draft writes and restores the draft on the next open', async () => {
  vi.useFakeTimers();
  const { store, drafts } = memoryDrafts();
  const session = await open({ drafts });
  await edit(session, 'gap', 1);
  await vi.advanceTimersByTimeAsync(500);
  await edit(session, 'gap', 2);
  await vi.advanceTimersByTimeAsync(999);
  expect(store.saves).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(store.saves).toHaveLength(1);
  expect(store.saves[0].document.instances[id].values.gap).toBe(2);
  // Version checks reject before anything is scheduled.
  await failure(edit(session, 'gap', 5, { expectedRevision: 0 }));
  await vi.advanceTimersByTimeAsync(2000);
  expect(store.saves).toHaveLength(1);

  vi.useRealTimers();
  const restored = await open({ drafts });
  const state = current(restored);
  expect(state.document.instances[id].values.gap).toBe(2);
  expect(state.document.revision).toBe(template.revision + 1);
  expect([state.draftRestored, state.draftDiscarded, state.undoHistory]).toEqual([true, false, { undo: 0, redo: 0 }]);
  // Editing continues from the restored revision.
  expect((await edit(restored, 'other', 7)).document.revision).toBe(template.revision + 2);
  await restored.flushDraft();
  expect(store.saves.at(-1)!.document.instances[id].values.other).toBe(7);
});

it('keeps arranged audio rows with the draft and drops them on reset', async () => {
  vi.useFakeTimers();
  const { store, drafts } = memoryDrafts();
  const session = await open({ drafts });
  const layout = { version: 2, clips: [{ key: 'sound-a', row: 2 }] };
  await session.request('studio/audio-layout', layout);
  await vi.advanceTimersByTimeAsync(1000);
  expect(store.saves.at(-1)).toMatchObject({ format: 'mh-browser-draft-1', audioLayout: layout });
  vi.useRealTimers();
  const restored = await open({ drafts });
  expect(current(restored).audioLayout).toEqual(layout);
  // A layout that can no longer be read leaves the document draft intact.
  const edited = structuredClone(template); edited.instances[id].values.gap = 3;
  const broken = memoryDrafts({ format: 'mh-browser-draft-1', document: edited, audioLayout: { version: 1 } });
  const kept = current(await open({ drafts: broken.drafts }));
  expect([kept.document.instances[id].values.gap, kept.audioLayout ?? null, kept.draftRestored]).toEqual([3, null, true]);
  const reset = await restored.resetToTemplateDefaults();
  expect([reset.audioLayout ?? null, store.value]).toEqual([null, undefined]);
});

it('discards a draft that no longer matches the template contract', async () => {
  const incompatible = structuredClone(template) as any;
  incompatible.instances[id].values.gap = 'not a number';
  for (const value of [incompatible, { compositionId: 'other' }, 'garbage']) {
    const { store, drafts } = memoryDrafts(value);
    const session = await open({ drafts });
    const state = current(session);
    expect([state.draftDiscarded, state.draftRestored, store.clears, store.value]).toEqual([true, false, 1, undefined]);
    expect(state.document).toEqual(template);
  }
  const { store, drafts } = memoryDrafts(structuredClone(template));
  const unchanged = current(await open({ drafts }));
  expect([unchanged.draftDiscarded, unchanged.draftRestored, unchanged.document.revision, store.clears]).toEqual([false, false, template.revision, 0]);
});

it('resets to the template defaults, clearing the draft and history', async () => {
  vi.useFakeTimers();
  const { store, drafts } = memoryDrafts();
  const session = await open({ drafts });
  await edit(session, 'gap', 1);
  await vi.advanceTimersByTimeAsync(1000);
  await edit(session, 'gap', 2);
  const state = await session.resetToTemplateDefaults();
  expect(state.document).toEqual({ ...template, revision: 3 });
  expect(current(session).document.revision).toBe(3);
  expect([state.undoHistory, state.draftDiscarded, state.draftRestored]).toEqual([{ undo: 0, redo: 0 }, false, false]);
  expect([store.clears, store.value]).toEqual([1, undefined]);
  // The pending debounced write of the discarded edit never lands.
  await vi.advanceTimersByTimeAsync(5000);
  expect([store.saves.length, store.value]).toEqual([1, undefined]);
  expect((await failure(session.request('undo', { expectedRevision: 3, expectedBuildId: buildId }))).message).toMatch(/Nothing to undo/);
});

it('rejects host features this environment does not provide', async () => {
  const session = await open();
  const version = { expectedRevision: 0, expectedBuildId: buildId };
  for (const [route, body] of [
    ['exports/start', {}], ['exports/capabilities', undefined], ['assets/import', version], ['assets/replace', version],
    ['assets/library-replace', version], ['assets/device/use', version], ['document/reload', version], ['migrate', version],
    ['agent-sync', {}], ['project/launch', {}], ['project/pick-path', {kind:'directory'}], ['preview/capture', {}], ['checkpoints/create', { label: 'x' }],
    ['checkpoints/restore', { id: 'x' }], ['assets/catalog', undefined],
    ['component/action', { instanceId: id, action: 'grow', time: 0, ...version }],
  ] as const) {
    const error = await failure(session.request(route, body));
    expect([route, error.status]).toEqual([route, 501]);
    expect(error.message).toContain('此环境不支持');
  }
  expect(await session.request('studio/attach', { clientId: 'a' })).toEqual({ attached: true });
  const layout = { version: 2, clips: [{ key: `${id}/x`, row: 1 }] };
  expect(await session.request('studio/audio-layout', layout)).toEqual(layout);
  expect((await session.request<{ audioLayout?: unknown }>('state')).audioLayout).toEqual(layout);
  expect((await failure(session.request('studio/audio-layout', { version: 1 }))).status).toBe(409);
  expect(await session.request('studio/report', { clientId: 'a' })).toEqual({ command: null });
  expect(await session.request('clients/release', { clientId: 'a' })).toEqual({ released: true });
  expect(await session.request('preview/ack', { buildId, generation: '1', revision: 0, time: 0 })).toEqual({ accepted: true });
  expect(current(session).document.revision).toBe(0);
});

it('keeps preview notice dismissal in the browser project preferences', async () => {
  const session = await open(), other = await open();
  await session.request('studio/preferences', { previewPerformanceNoticeDismissed: true });
  await session.request('studio/preferences', { theme: 'light' });
  expect((await session.refresh()).uiPreferences).toMatchObject({ theme: 'light', previewPerformanceNoticeDismissed: true });
  expect((await other.refresh()).uiPreferences?.previewPerformanceNoticeDismissed).not.toBe(true);
  expect(current(session).document).toEqual(template);
  await expect(session.request('studio/preferences', { previewPerformanceNoticeDismissed: 'false' })).rejects.toThrow(/must be a boolean/);
});

it('applies control operations only within the declared bindings', async () => {
  const session = await open();
  const request = { instanceId: id, control: 'gap', time: 0, expectedBuildId: buildId };
  const state = await session.request<BrowserProjectState>('component/control', { ...request, expectedRevision: 0, operations: [{ type: 'edit', parameter: 'gap', value: 33 }] });
  expect([state.document.revision, state.document.instances[id].values.gap, state.undoHistory]).toEqual([1, 33, { undo: 1, redo: 0 }]);
  const unbound = await failure(session.request('component/control', { ...request, expectedRevision: 1, operations: [{ type: 'edit', parameter: 'other', value: 1 }] }));
  expect([unbound.status, unbound.message]).toEqual([409, 'Control operation targets an unbound parameter']);
  const stale = await failure(session.request('component/control', { ...request, expectedRevision: 0, operations: [] }));
  expect(stale.message).toMatch(/Document changed/);
  expect((await failure(session.request('component/control', { ...request, control: undefined, expectedRevision: 1, operations: [] }))).message).toMatch(/declared component control/);
  expect(current(session).document.instances[id].values.other).toBe(20);
});

it('runs actions through the provided author runtime and checks its operations', async () => {
  const calls: string[] = [];
  const runAuthored = (async (kind: string, input: { buildId: string; document: CompositionDocument; request: Record<string, unknown> }) => {
    calls.push(kind);
    expect(input.buildId).toBe(buildId);
    return input.request.action === 'grow' ? [{ type: 'edit', parameter: 'gap', value: input.document.instances[id].values.gap as number * 2 }] : [{ type: 'rename', title: 'Escape' }];
  }) as BrowserAuthoredRunner;
  const session = await open({ runAuthored });
  const state = await session.request<BrowserProjectState>('component/action', { instanceId: id, action: 'grow', time: 0, expectedRevision: 0, expectedBuildId: buildId });
  expect([state.document.instances[id].values.gap, state.document.revision, state.editHistory?.[0].source]).toEqual([20, 1, 'ui']);
  const escape = await failure(session.request('component/action', { instanceId: id, action: 'escape', time: 0, expectedRevision: 1, expectedBuildId: buildId }));
  expect([escape.status, escape.message]).toEqual([409, 'Unsupported component operation: rename']);
  expect(calls).toEqual(['action', 'action']);
  expect(current(session).document.title).toBe(template.title);
});
