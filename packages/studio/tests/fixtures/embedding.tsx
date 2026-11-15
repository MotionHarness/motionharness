import { createRoot } from 'react-dom/client';
import { StrictMode, createRef, useState } from 'react';
import { defineComponent, defineComposition, discoverComposition, field, useTime } from '@motionharness/sdk';
import { createCompositionDocument } from '@motionharness/core/composition';
import { applyCompositionBatch } from '@motionharness/core/composition-commands';
import { Studio, createProjectSession, createOperationTransport, type ProjectState, type StudioHandle } from '@motionharness/studio';
import { directRuntime } from './work-runtime.js';

const makeComposition = (color: string) => defineComposition({
  id: 'embedded-proof', width: 640, height: 360, duration: 3, fps: 30,
  component: defineComponent({ id: 'poster', parameters: { caption: field.text({ label: 'Caption', default: 'One shared Studio' }) },
    component({ caption }) {
      const time = useTime();
      return <div data-proof-scene style={{ width: '100%', height: '100%', background: '#1b2435', display: 'grid', placeItems: 'center', color, font: '32px sans-serif' }}>
        <span style={{ transform: `translateX(${Math.sin(time) * 20}px)` }}>{caption}</span>
      </div>;
    },
  }),
});
const builds = new Map([['1', makeComposition('#e9b877')], ['2', makeComposition('#7ae2df')]]);
const schema = discoverComposition(builds.get('1')!);
let state: ProjectState = { document: createCompositionDocument(schema), schema, buildId: 'proof-1', generation: '1', styles: [], history: { revision: 0, cursor: null, entries: [] }, assets: [], sourceAssets: [], sourceCurrent: true };
const calls: string[] = [], disposed: string[] = [];
let fail = false;
const project = createProjectSession({ id: 'embedding-proof', pollInterval: 100,
  transport: createOperationTransport(async <T,>(path: string, body?: unknown) => {
    calls.push(path);
    await new Promise(resolve => setTimeout(resolve, 25));
    if (fail) throw new Error('Connection interrupted');
    if (path.startsWith('state')) return state as T;
    if (path === 'batch') {
      state = { ...state, document: applyCompositionBatch(state.document, state.schema, body as Parameters<typeof applyCompositionBatch>[2]) };
      return state as T;
    }
    if (path === 'studio/report') return { command: null } as T;
    return {} as T;
  }),
  content: {
    async loadBuild(next) { return { runtime: directRuntime(builds.get(next.generation)!), activate() {}, dispose() { disposed.push(next.generation); } }; },
    assetUrl: reference => `/assets/${reference.$asset}`,
    downloadProject: async () => new Blob(['fixture']), exportArtifactUrl: id => `/export/${id}`,
  },
});
const studio = createRef<StudioHandle>();
let setVisible!: (visible: boolean) => void;
const actions: string[] = [];
function Workbench() {
  const [visible, changeVisible] = useState(true); setVisible = changeVisible;
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  return <div style={{ display: 'grid', gridTemplateColumns: '240px 1100px', gap: 12, padding: 16 }}>
    <aside data-proof-chat style={{ background: '#eee', color: '#222', padding: 16 }}>
      <h2>Agent conversation</h2><textarea aria-label="Agent message" defaultValue="Chat remains independent" />
      <button data-proof-chat-action onClick={() => actions.push('chat')}>Chat action</button>
    </aside>
    <section data-proof-editor style={{ width: 1100, height: 780 }}>
      {visible && <Studio ref={studio} project={project} theme={theme} onThemeChange={setTheme} locale="en" onProjectAction={action => { actions.push(action); }} />}
    </section>
  </div>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><Workbench /></StrictMode>);
const proof = {
  read: () => ({ context: studio.current?.getContext(), state, calls, actions, disposed, connection: project.getSnapshot().connection }),
  seek: (time: number) => studio.current!.dispatch({ type: 'playback', operation: { type: 'seek', time } }),
  selectRoot: () => studio.current!.dispatch({ type: 'select', instances: [state.document.rootInstanceId] }),
  visible: (value: boolean) => setVisible(value),
  offline: (value: boolean) => { fail = value; },
  update: () => { state = { ...state, buildId: 'proof-2', generation: '2' }; },
  edit: async (caption: string) => {
    await project.request('batch', { operations: [{ type: 'edit', instanceId: state.document.rootInstanceId, parameter: 'caption', value: caption, time: 0 }], expectedRevision: state.document.revision, expectedBuildId: state.buildId });
  },
};
Object.assign(window, { embeddingProof: proof });
