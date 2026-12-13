import { createCompositionDocument, type CompositionDocument } from '@motionharness/core/composition';
import { applyCompositionBatch } from '@motionharness/core/composition-commands';
import { editCompositionMarkers } from '@motionharness/core/composition-markers';
import { defineComponent, defineComposition, discoverComposition, field, type ComponentDefinition, type Composition, type CompositionSchema, type ParameterMap } from '@motionharness/sdk';
import { afterEach, vi, type Mock } from 'vitest';
import { createOperationTransport } from '../../src/studio/transport.js';
import { createProjectSession, type PreparedComposition, type ProjectSession, type ProjectState } from '../../src/studio/project-session.js';
import { directRuntime } from '../fixtures/work-runtime.js';

const activeProjects: ProjectSession[] = [];
afterEach(async () => {
  if (!activeProjects.length) return;
  await Promise.resolve();
  activeProjects.splice(0).forEach(project => project.dispose());
});

export function createTestComposition(options: {
  id?: string;
  componentId?: string;
  width?: number;
  height?: number;
  fps?: number;
  duration?: number;
  parameters?: ParameterMap;
  root?: ComponentDefinition<any>;
  component?: (props: Record<string, unknown>) => unknown;
} = {}) {
  const composition = defineComposition({
    id: options.id ?? 'test',
    width: options.width ?? 200,
    height: options.height ?? 100,
    fps: options.fps ?? 30,
    duration: options.duration ?? 5,
    component: options.root ?? defineComponent({
      id: options.componentId ?? 'item',
      parameters: options.parameters ?? {
        x: field.number({ label: 'X', default: 0, animatable: true, defaultAnimation: { keyframes: [{ time: 1, value: 1 }] } }),
      },
      component: (options.component ?? (() => null)) as never,
    }),
  });
  const schema = discoverComposition(composition);
  const document = createCompositionDocument(schema);
  return { composition, schema, document };
}

export interface EmbeddedProjectFixture {
  project: ProjectSession;
  calls: { path: string; body?: any }[];
  composition: Composition<any>;
  schema: CompositionSchema;
  document: CompositionDocument;
  loadBuild: Mock<() => Promise<PreparedComposition>>;
  activateBuild: Mock<() => void>;
  disposeBuild: Mock<() => void>;
  readonly state: ProjectState;
  read: () => ProjectState;
  setState: (next: ProjectState) => void;
  set: (next: ProjectState) => void;
  intercept: (next: ((path: string, body?: unknown) => Promise<unknown> | undefined) | undefined) => void;
}

export function createEmbeddedProjectFixture(options: {
  id?: string;
  composition?: Composition<any>;
  schema?: CompositionSchema;
  document?: CompositionDocument;
  buildId?: string;
  generation?: string;
  pollInterval?: number;
  assetUrl?: (reference: { $asset: string }) => string;
  wrapRuntime?: (runtime: ReturnType<typeof directRuntime>) => ReturnType<typeof directRuntime>;
  request?: (path: string, body?: unknown) => Promise<unknown> | unknown;
  stateOverrides?: Partial<ProjectState>;
} = {}): EmbeddedProjectFixture {
  const built = options.composition && options.schema
    ? { composition: options.composition, schema: options.schema, document: options.document ?? createCompositionDocument(options.schema) }
    : createTestComposition();
  let state: ProjectState = {
    document: built.document,
    schema: built.schema,
    buildId: options.buildId ?? options.id ?? 'b1',
    generation: options.generation ?? '1',
    styles: [],
    history: { revision: 0, cursor: null, entries: [] },
    assets: [],
    sourceAssets: [],
    sourceCurrent: true,
    ...options.stateOverrides,
  };
  const calls: { path: string; body?: any }[] = [];
  let intercept: ((path: string, body?: unknown) => Promise<unknown> | undefined) | undefined;
  const disposeBuild = vi.fn();
  const activateBuild = vi.fn();
  const loadBuild = vi.fn(async () => {
    const base = directRuntime(built.composition);
    return { runtime: options.wrapRuntime ? options.wrapRuntime(base) : base, activate: activateBuild, dispose: disposeBuild };
  });
  const project = createProjectSession({
    id: options.id ?? 'test-project',
    pollInterval: options.pollInterval ?? 50,
    transport: createOperationTransport(async <T,>(path: string, body?: unknown) => {
      calls.push({ path, body });
      const intercepted = intercept?.(path, body);
      if (intercepted !== undefined) return await intercepted as T;
      if (options.request) {
        const handled = await options.request(path, body);
        if (handled !== undefined) return handled as T;
      }
      if (path.startsWith('state')) return state as T;
      if (path === 'studio/report') return { command: null } as T;
      if (path === 'agent-sync') return { enabled: false, agents: [] } as T;
      if (path === 'studio/preferences') {
        state = { ...state, uiPreferences: { theme: 'light', ...state.uiPreferences, ...body as object } };
        return state.uiPreferences as T;
      }
      if (path === 'markers') {
        state = { ...state, document: editCompositionMarkers(state.document, state.schema, body as Parameters<typeof editCompositionMarkers>[2]) };
        return state as T;
      }
      if (path === 'batch') {
        state = { ...state, document: applyCompositionBatch(state.document, state.schema, body as Parameters<typeof applyCompositionBatch>[2]) };
        return state as T;
      }
      return {} as T;
    }),
    content: {
      loadBuild,
      assetUrl: options.assetUrl ?? (reference => `https://assets.invalid/${reference.$asset}`),
      downloadProject: async () => new Blob(['archive']),
      exportArtifactUrl: id => `https://exports.invalid/${id}`,
    },
  });
  activeProjects.push(project);
  return {
    project,
    calls,
    composition: built.composition,
    schema: built.schema,
    document: built.document,
    loadBuild,
    activateBuild,
    disposeBuild,
    get state() { return state; },
    read: () => state,
    setState(next: ProjectState) { state = next; },
    set: (next: ProjectState) => { state = next; },
    intercept: (next: typeof intercept) => { intercept = next; },
  };
}

export function installTimelineLayoutMocks(options: { withSvgRect?: boolean } = {}) {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.classList.contains('studio-timeline-scroll') ? 180 : 800;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(10000);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this.classList.contains('studio-timeline-rows') ? 32 - (this.closest('.studio-timeline-scroll')?.scrollTop ?? 0) : 0;
    return { x: 0, y: top, left: 0, top, right: 1200, bottom: top + 800, width: 1200, height: 800, toJSON: () => ({}) };
  });
  if (options.withSvgRect) {
    vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800, toJSON: () => ({}) });
  }
  const computedStyle = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => {
    const style = computedStyle(element);
    if (element.classList.contains('studio-timeline-scroll')) Object.defineProperty(style, 'overflowY', { value: 'auto' });
    return style;
  });
}
