// Parent page for scripts/verify-studio-isolation.mjs: the real Studio with the
// browser host and the isolated work runtime, against a Hub-built template.
import { createRoot } from 'react-dom/client';
import { createRef } from 'react';
import { Studio, createBrowserProjectSession, createIsolatedWorkRuntime, type BrowserMarkerStore, type StudioComments, type StudioFeatures, type StudioHandle } from '@motionharness/studio';
import '@motionharness/ui/styles.css';
import '@motionharness/studio/styles.css';

interface ProofConfig { runtimeBase: string; versionId: string; manifestSha256: string; manifest: Record<string, any> }
const config = JSON.parse(document.getElementById('proof-config')!.textContent!) as ProofConfig;
const { manifest } = config;
const statuses: string[] = [];
// ?mode=review (a client) or ?mode=author (the owner): read-only Studio with review comments
// kept in a fake server that numbers them, plus one comment someone else wrote.
const mode = new URLSearchParams(location.search).get('mode');
const authors = new Map<string, { name: string; avatar?: string }>([['seed-comment', { name: '甲方 王经理' }]]);
const mine = new Set<string>();
const stored: Record<string, Record<string, unknown>> = mode ? { 'seed-comment': { id: 'seed-comment', label: '甲方 王经理', notes: '标题再大一点', timeSpace: 'project', start: 0.5, number: 100, anchor: { x: 120, y: 80, width: 200, height: 90 }, color: '#169cff' } } : {};
let nextNumber = 100;
const commentStore: BrowserMarkerStore = {
  async commit({ after }) {
    for (const id of Object.keys(stored)) if (!(id in after)) {
      if (!(mode === 'author' || mine.has(id))) throw new Error('不能删除别人的评论');
      delete stored[id];
    }
    for (const [id, marker] of Object.entries(after)) {
      const known = stored[id];
      if (known && JSON.stringify({ ...known, number: undefined }) !== JSON.stringify({ ...(marker as object), number: undefined }) && !mine.has(id)) throw new Error('不能修改别人的评论');
      if (!known) { mine.add(id); authors.set(id, { name: '我' }); }
      stored[id] = { ...(marker as Record<string, unknown>), number: known?.number ?? ++nextNumber };
    }
    return structuredClone(stored);
  },
};
const comments: StudioComments = { author: id => authors.get(id), canEdit: id => mine.has(id), canDelete: id => mode === 'author' || mine.has(id) };
const features: Partial<StudioFeatures> | undefined = mode ? { export: false, checkpoints: false, assets: false, agent: false, projectFiles: false, editing: false, layout: mode === 'review' ? 'review' : 'full', comments } : undefined;
const runtime = createIsolatedWorkRuntime({
  runtimeBase: config.runtimeBase, versionId: config.versionId, manifestSha256: config.manifestSha256, buildId: manifest.buildId, schema: manifest.schema,
  locale: 'zh-CN', theme: 'dark', heartbeatTimeout: 3000, onStatus: status => statuses.push(status.state),
});
const session = await createBrowserProjectSession({
  id: 'isolation-proof',
  ...(mode ? { readOnly: true, markers: commentStore } : {}),
  initialState: { document: mode ? { ...manifest.document, version: Math.max(2, manifest.document.version), timeMarkers: structuredClone(stored), markerSequence: 100 } : manifest.document, schema: manifest.schema, buildId: manifest.buildId, generation: '1', styles: [], sourceAssets: manifest.assets.map((asset: { reference: unknown }) => asset.reference) },
  content: {
    loadBuild: async () => ({ runtime, activate() {}, dispose() {} }),
    // Studio prepares fonts and originals on the page too; they come from the same capability base.
    assetUrl: reference => new URL(manifest.assets.find((asset: { reference: { $asset: string } }) => asset.reference.$asset === reference.$asset)?.file ?? 'missing', config.runtimeBase).href,
    downloadProject: async () => { throw new Error('Unavailable'); },
    exportArtifactUrl: () => 'about:blank',
  },
  runAuthored: async (kind, input) => (kind === 'action'
    ? runtime.evaluateAction(input.schema, input.document, input.request as never)
    : runtime.sampleOutputs(input.schema, input.document, (input as { request: never }).request)) as never,
});
const studio = createRef<StudioHandle>();
createRoot(document.getElementById('root')!).render(<div style={{ display: 'grid', gridTemplateColumns: '1500px 200px', height: '100vh' }}>
  <section data-proof-editor style={{ height: '100%' }}><Studio ref={studio} project={session} locale="zh-CN" theme="dark" features={features} /></section>
  <aside><button data-proof-outside onClick={() => { (window as any).outsideClicks = ((window as any).outsideClicks ?? 0) + 1; }}>outside</button></aside>
</div>);
Object.assign(window, {
  isolationProof: {
    runtime, session, statuses, stored, mode,
    context: () => studio.current?.getContext(),
    state: () => session.getSnapshot().state,
    seek: (time: number) => studio.current!.dispatch({ type: 'playback', operation: { type: 'seek', time } }),
    select: (instances: string[]) => studio.current!.dispatch({ type: 'select', instances }),
  },
});
