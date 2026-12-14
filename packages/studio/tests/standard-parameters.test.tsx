import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setLocale } from '@motionharness/core/i18n';
import type { StandardState } from '@motionharness/core/standard-viewport';
import type { StandardParameter, StandardValues } from '@motionharness/sdk/standard';
import { StudioThemeProvider } from '../src/lib/theme.js';
import { createProjectSession } from '../src/studio/project-session.js';
import { createOperationTransport } from '../src/studio/transport.js';
import { mountStandardWorkStudio, type StandardPreview, type StandardPreviewCallbacks, type StandardWorkRuntime } from '../src/standard/index.js';
import { StandardParametersPanel } from '../src/standard/StandardParametersPanel.js';
import {
  groupStandardParameters,
  plainRowsToTableRows,
  resolveStandardPreviewValues,
  standardParameterToSchema,
} from '../src/standard/standard-parameters.js';

const activeDisposers: Array<() => void> = [];

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: (entries: unknown[]) => void) {}
    observe() { this.callback([]); }
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
});

afterEach(() => {
  while (activeDisposers.length) activeDisposers.pop()!();
});

const sampleParameters: Record<string, StandardParameter> = {
  headline: { kind: 'text', label: '标题', default: 'Hello', group: 'Content' },
  speed: { kind: 'number', default: 1.5, min: 0, max: 4, step: 0.5, unit: 'x', group: 'Motion' },
  subtitle: { kind: 'text', label: '副标题', default: 'Sub', group: 'Content' },
  accent: { kind: 'color', label: '强调色', default: '#ff6a1a' },
  showGrid: { kind: 'boolean', label: '显示网格', default: true, group: 'Motion' },
  align: {
    kind: 'select',
    label: '对齐方式',
    default: 'center',
    options: [
      { label: '左对齐', value: 'left' },
      { label: '居中', value: 'center' },
      { label: '右对齐', value: 'right' },
    ],
    group: 'Content',
  },
  items: {
    kind: 'table',
    label: '数据项',
    group: 'Data',
    identity: 'id',
    columns: {
      id: { kind: 'text', label: '标识', default: '' },
      name: { kind: 'text', label: '名称', default: '' },
      score: { kind: 'number', label: '分值', default: 0, min: 0 },
    },
    default: [
      { id: 'a', name: 'Alpha', score: 10 },
      { id: 'b', name: 'Beta', score: 20 },
    ],
  },
};

const sampleValues: StandardValues = {
  headline: 'Hello',
  speed: 1.5,
  subtitle: 'Sub',
  accent: '#ff6a1a',
  showGrid: true,
  align: 'center',
  items: [
    { id: 'a', name: 'Alpha', score: 10 },
    { id: 'b', name: 'Beta', score: 20 },
  ],
};

function createStandardState(options: {
  parameters?: Record<string, StandardParameter>;
  values?: StandardValues;
  followDefaults?: string[];
  historyOperation?: { kind: string };
} = {}): StandardState {
  const schema = {
    version: 3 as const,
    projectType: 'standard' as const,
    runtimeVersion: 1 as const,
    entry: 'scene.ts',
    width: 1280,
    height: 720,
    duration: 4,
    fps: 30,
    ...(options.parameters ? { parameters: options.parameters } : {}),
  };
  return {
    projectType: 'standard',
    schema,
    buildId: 'build-1',
    generation: '1',
    styles: [],
    document: {
      revision: 0,
      title: 'Standard test',
      settings: { width: 1280, height: 720, duration: 4, fps: 30 },
      audio: [],
      ...(options.values !== undefined ? { values: structuredClone(options.values) } : {}),
      ...(options.followDefaults !== undefined ? { followDefaults: [...options.followDefaults] } : {}),
    },
    sourceCurrent: true,
    undoHistory: { undo: 0, redo: 0 },
    ...(options.historyOperation ? { historyOperation: options.historyOperation } : {}),
  } as StandardState;
}

function createMockRuntime() {
  const targets: Array<Parameters<StandardPreview['setTarget']>[0]> = [];
  const invalidations: number[] = [];
  let activeCallbacks: StandardPreviewCallbacks | undefined;
  let activeState: StandardState | undefined;
  let lastTarget: Parameters<StandardPreview['setTarget']>[0] | undefined;
  let nextFrameId = 0;

  const runtime: StandardWorkRuntime = {
    mode: 'direct',
    capabilities: { exportPreview: false },
    createPreview(container, state, callbacks) {
      const element = document.createElement('div');
      container.append(element);
      activeCallbacks = callbacks;
      activeState = state;
      return {
        element,
        setTarget(value) {
          lastTarget = structuredClone(value);
          targets.push(lastTarget);
        },
        invalidate(epoch) {
          invalidations.push(epoch);
        },
        async dispose() {
          element.remove();
        },
      };
    },
    audioSources: async () => [],
  };

  return {
    runtime,
    targets,
    invalidations,
    presentLatest() {
      if (!activeCallbacks || !activeState || !lastTarget) throw new Error('No target to present');
      activeCallbacks.presented({
        id: ++nextFrameId,
        epoch: lastTarget.epoch,
        revision: lastTarget.revision,
        time: lastTarget.time,
        buildId: activeState.buildId,
        generation: activeState.generation,
      });
    },
  };
}

function mountHarness(options: {
  parameters?: Record<string, StandardParameter>;
  values?: StandardValues;
  editing?: boolean;
  historyOperation?: { kind: string };
} = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  let state = createStandardState({
    parameters: options.parameters,
    values: options.values,
    followDefaults: options.parameters ? Object.keys(options.parameters) : undefined,
    historyOperation: options.historyOperation,
  });
  const undoStack: StandardValues[] = [];
  const requests: Array<{ path: string; body: unknown }> = [];
  const acks: unknown[] = [];

  const transport = createOperationTransport(async <T,>(path: string, body?: unknown) => {
    const route = path.split('?')[0];
    requests.push({ path: route, body });
    if (route === 'studio/attach') return { ok: true } as T;
    if (route === 'studio/report') return { command: null } as T;
    if (route === 'state') return structuredClone(state) as T;
    if (route === 'preview/ack') {
      acks.push(body);
      return { ok: true } as T;
    }
    if (route === 'edit') {
      const input = body as { parameter: string; value: unknown; expectedRevision: number; expectedBuildId: string };
      undoStack.push(structuredClone(state.document.values!));
      const nextValues = { ...(state.document.values as Record<string, unknown>), [input.parameter]: input.value } as StandardValues;
      state = {
        ...state,
        document: { ...state.document, revision: state.document.revision + 1, values: nextValues },
        undoHistory: { undo: undoStack.length, redo: 0 },
      };
      return structuredClone(state) as T;
    }
    if (route === 'table') {
      const input = body as { parameter: string; rows?: Record<string, unknown>[]; text?: string; delimiter?: ',' | '\t' };
      undoStack.push(structuredClone(state.document.values!));
      const nextValues = {
        ...(state.document.values as Record<string, unknown>),
        [input.parameter]: input.rows ?? state.document.values?.[input.parameter],
      } as StandardValues;
      state = {
        ...state,
        document: { ...state.document, revision: state.document.revision + 1, values: nextValues },
        undoHistory: { undo: undoStack.length, redo: 0 },
      };
      return structuredClone(state) as T;
    }
    if (route === 'reset') {
      const input = body as { parameters: Array<{ parameter: string }> };
      undoStack.push(structuredClone(state.document.values!));
      const nextValues = { ...(state.document.values as Record<string, unknown>) };
      for (const item of input.parameters) {
        const declaration = state.schema.parameters?.[item.parameter] as { default?: unknown } | undefined;
        if (declaration) nextValues[item.parameter] = structuredClone(declaration.default);
      }
      state = {
        ...state,
        document: { ...state.document, revision: state.document.revision + 1, values: nextValues as StandardValues },
        undoHistory: { undo: undoStack.length, redo: 0 },
      };
      return structuredClone(state) as T;
    }
    if (route === 'undo') {
      const previous = undoStack.pop();
      if (previous) {
        state = {
          ...state,
          document: { ...state.document, revision: state.document.revision + 1, values: previous },
          undoHistory: { undo: undoStack.length, redo: 1 },
        };
      }
      return structuredClone(state) as T;
    }
    if (route === 'clients/release') return { ok: true } as T;
    return { ok: true } as T;
  });

  const project = createProjectSession({
    id: 'standard-test',
    transport,
    content: {},
    initialState: state,
    clientId: 'client-1',
    pollInterval: 60000,
  });
  const mock = createMockRuntime();
  const studio = mountStandardWorkStudio({
    root: container,
    project,
    runtime: mock.runtime,
    clientId: 'client-1',
    urls: {
      storageKey: 'standard-test',
      asset: ref => `/assets/${ref.$asset}`,
      exportArtifact: id => `/exports/${id}`,
    },
    features: {
      agent: true,
      export: false,
      checkpoints: false,
      projectFiles: false,
      editing: options.editing ?? true,
    },
  });

  activeDisposers.push(() => {
    studio.dispose();
    project.dispose();
    container.remove();
  });

  return { container, requests, acks, mock, getState: () => state };
}

it('groups parameters in declaration order, adapts plain table rows, and resolves drafts without mutating state', () => {
  const groups = groupStandardParameters(sampleParameters);
  expect(groups.map(group => [group.title ?? 'default', group.entries.map(entry => entry.key)])).toEqual([
    ['Content', ['headline', 'subtitle', 'align']],
    ['Motion', ['speed', 'showGrid']],
    ['default', ['accent']],
    ['Data', ['items']],
  ]);

  const speedSchema = standardParameterToSchema('speed', sampleParameters.speed);
  expect(speedSchema.label).toBe('speed');
  expect(speedSchema.min).toBe(0);
  expect(speedSchema.max).toBe(4);
  expect(speedSchema.step).toBe(0.5);

  const plainRows = [{ id: 'a', name: 'Alpha', score: 10 }, { id: 'b', name: 'Beta', score: 20 }];
  const wrapped = plainRowsToTableRows(plainRows, 'id');
  expect(wrapped).toEqual([
    { id: 'string:a', values: plainRows[0] },
    { id: 'string:b', values: plainRows[1] },
  ]);

  expect(resolveStandardPreviewValues(undefined)).toBeUndefined();
  const committed = structuredClone(sampleValues);
  const drafted = resolveStandardPreviewValues(committed, {
    parameter: 'speed',
    value: 3,
    buildId: 'build-1',
    generation: '1',
    revision: 0,
  }) as Record<string, unknown>;
  expect(drafted.speed).toBe(3);
  expect((committed as Record<string, unknown>).speed).toBe(1.5);
});

it('renders grouped parameters with unit, translated labels, plain-row table editing, per-parameter reset, and lock state', async () => {
  const onPreview = vi.fn();
  const onCommit = vi.fn(async () => {});
  const onCommitTable = vi.fn(async () => {});
  const onReset = vi.fn(async () => {});

  setLocale('en');
  const view = render(
    <StudioThemeProvider>
      <StandardParametersPanel
        parameters={sampleParameters}
        values={sampleValues}
        buildId="build-1"
        generation="1"
        revision={0}
        disabled={false}
        onPreview={onPreview}
        onCommit={onCommit}
        onCommitTable={onCommitTable}
        onReset={onReset}
      />
    </StudioThemeProvider>,
  );

  const sections = [...view.container.querySelectorAll<HTMLElement>('[data-standard-parameter-group]')];
  expect(sections.map(section => section.dataset.standardParameterGroup)).toEqual(['Content', 'Motion', 'default', 'Data']);
  expect(screen.getByText('General')).toBeTruthy();
  expect(screen.getByText('x')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Reset speed' }));
  await waitFor(() => expect(onReset).toHaveBeenCalledWith('speed'));

  fireEvent.click(screen.getByRole('button', { name: 'Reset 数据项' }));
  await waitFor(() => expect(onReset).toHaveBeenCalledWith('items'));

  const scoreCell = await screen.findByRole('spinbutton', { name: '1 · 分值' });
  fireEvent.focus(scoreCell);
  fireEvent.change(scoreCell, { target: { value: '42' } });
  fireEvent.blur(scoreCell);
  await waitFor(() => expect(onCommitTable).toHaveBeenCalledWith('items', {
    rows: [
      { id: 'a', name: 'Alpha', score: 42 },
      { id: 'b', name: 'Beta', score: 20 },
    ],
  }));

  view.rerender(
    <StudioThemeProvider>
      <StandardParametersPanel
        parameters={sampleParameters}
        values={sampleValues}
        buildId="build-1"
        generation="1"
        revision={0}
        disabled={true}
        onPreview={onPreview}
        onCommit={onCommit}
        onCommitTable={onCommitTable}
        onReset={onReset}
      />
    </StudioThemeProvider>,
  );

  expect((screen.getByRole('spinbutton', { name: 'speed' }) as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Reset speed' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Reset 数据项' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'New row' }) as HTMLButtonElement).disabled).toBe(true);
});

it('keeps baseline Standard projects unchanged when no parameters are declared', () => {
  const { container, mock } = mountHarness();
  expect(container.querySelector('[data-telemetry-id="dock.parameters"]')).toBeNull();
  expect(mock.targets.length).toBeGreaterThan(0);
  expect('values' in mock.targets[0]).toBe(false);
});

it('previews live slider drags without saving or acknowledging, commits once on release, and clears draft on Escape', async () => {
  const { container, requests, acks, mock } = mountHarness({
    parameters: sampleParameters,
    values: sampleValues,
  });

  const main = container.querySelector<HTMLElement>('main[data-studio-shell]')!;
  mock.presentLatest();
  expect(main.dataset.previewCurrent).toBe('true');
  await waitFor(() => expect(acks.length).toBe(1));
  expect((mock.targets.at(-1)?.values as Record<string, unknown>).speed).toBe(1.5);

  fireEvent.click(screen.getByRole('button', { name: '参数 PARAMS' }));
  const slider = await screen.findByRole('slider', { name: 'speed滑条' });

  fireEvent.pointerDown(slider);
  fireEvent.change(slider, { target: { value: '2.5' } });
  fireEvent.change(slider, { target: { value: '3' } });

  expect(requests.filter(item => item.path === 'edit')).toHaveLength(0);
  expect((mock.targets.at(-1)?.values as Record<string, unknown>).speed).toBe(3);

  mock.presentLatest();
  expect(main.dataset.previewCurrent).toBe('false');
  expect(acks.length).toBe(1);

  fireEvent.keyDown(slider, { key: 'Escape' });
  fireEvent.pointerUp(slider);
  expect(requests.filter(item => item.path === 'edit')).toHaveLength(0);
  expect((mock.targets.at(-1)?.values as Record<string, unknown>).speed).toBe(1.5);

  mock.presentLatest();
  expect(main.dataset.previewCurrent).toBe('true');
  await waitFor(() => expect(acks.length).toBe(2));

  fireEvent.pointerDown(slider);
  fireEvent.change(slider, { target: { value: '2' } });
  fireEvent.change(slider, { target: { value: '3.5' } });
  expect(requests.filter(item => item.path === 'edit')).toHaveLength(0);

  fireEvent.pointerUp(slider);
  await waitFor(() => expect(requests.filter(item => item.path === 'edit')).toHaveLength(1));
  const editBody = requests.find(item => item.path === 'edit')!.body as Record<string, unknown>;
  expect(editBody).toMatchObject({
    parameter: 'speed',
    value: 3.5,
    expectedRevision: 0,
    expectedBuildId: 'build-1',
  });
  expect('instanceId' in editBody).toBe(false);

  await waitFor(() => expect((mock.targets.at(-1)?.values as Record<string, unknown>).speed).toBe(3.5));
  mock.presentLatest();
  expect(main.dataset.previewCurrent).toBe('true');
  await waitFor(() => expect(acks.length).toBe(3));
});

it('commits plain-row table edits, resets parameters and tables without instanceId, and restores values on undo', async () => {
  const { requests, mock } = mountHarness({
    parameters: sampleParameters,
    values: sampleValues,
  });
  mock.presentLatest();

  fireEvent.click(screen.getByRole('button', { name: '参数 PARAMS' }));

  const scoreCell = await screen.findByRole('spinbutton', { name: '1 · 分值' });
  fireEvent.focus(scoreCell);
  fireEvent.change(scoreCell, { target: { value: '99' } });
  fireEvent.blur(scoreCell);

  await waitFor(() => expect(requests.filter(item => item.path === 'table')).toHaveLength(1));
  const tableBody = requests.find(item => item.path === 'table')!.body as Record<string, unknown>;
  expect(tableBody).toMatchObject({
    parameter: 'items',
    rows: [
      { id: 'a', name: 'Alpha', score: 99 },
      { id: 'b', name: 'Beta', score: 20 },
    ],
    expectedRevision: 0,
    expectedBuildId: 'build-1',
  });
  expect('instanceId' in tableBody).toBe(false);
  await waitFor(() => expect((mock.targets.at(-1)?.values as Record<string, unknown>).items).toEqual([
    { id: 'a', name: 'Alpha', score: 99 },
    { id: 'b', name: 'Beta', score: 20 },
  ]));

  fireEvent.click(screen.getByRole('button', { name: '重置数据项' }));
  await waitFor(() => expect(requests.filter(item => item.path === 'reset')).toHaveLength(1));
  const resetBody = requests.find(item => item.path === 'reset')!.body as Record<string, unknown>;
  expect(resetBody).toMatchObject({
    parameters: [{ parameter: 'items' }],
    expectedRevision: 1,
    expectedBuildId: 'build-1',
  });
  expect('instanceId' in resetBody).toBe(false);
  await waitFor(() => expect((mock.targets.at(-1)?.values as Record<string, unknown>).items).toEqual([
    { id: 'a', name: 'Alpha', score: 10 },
    { id: 'b', name: 'Beta', score: 20 },
  ]));

  const undoButton = screen.getByRole('button', { name: '撤销' }) as HTMLButtonElement;
  await waitFor(() => expect(undoButton.disabled).toBe(false));
  fireEvent.click(undoButton);
  await waitFor(() => expect(requests.filter(item => item.path === 'undo')).toHaveLength(1));
  await waitFor(() => expect((mock.targets.at(-1)?.values as Record<string, unknown>).items).toEqual([
    { id: 'a', name: 'Alpha', score: 99 },
    { id: 'b', name: 'Beta', score: 20 },
  ]));
});

it('disables parameter controls when editing capability is disabled or studio is locked', async () => {
  const readonlyHarness = mountHarness({
    parameters: sampleParameters,
    values: sampleValues,
    editing: false,
  });
  readonlyHarness.mock.presentLatest();
  fireEvent.click(screen.getByRole('button', { name: '参数 PARAMS' }));
  expect((await screen.findByRole('slider', { name: 'speed滑条' }) as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: '重置speed' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: '重置数据项' }) as HTMLButtonElement).disabled).toBe(true);
  expect(readonlyHarness.requests.filter(item => item.path === 'edit')).toHaveLength(0);

  while (activeDisposers.length) activeDisposers.pop()!();

  const lockedHarness = mountHarness({
    parameters: sampleParameters,
    values: sampleValues,
    historyOperation: { kind: 'restore' },
  });
  fireEvent.click(screen.getByRole('button', { name: '参数 PARAMS' }));
  expect((await screen.findByRole('slider', { name: 'speed滑条' }) as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: '重置speed' }) as HTMLButtonElement).disabled).toBe(true);
  expect(lockedHarness.requests.filter(item => item.path === 'edit')).toHaveLength(0);
});
