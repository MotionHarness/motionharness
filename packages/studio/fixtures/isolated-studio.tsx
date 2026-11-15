// Parent page for scripts/verify-studio-isolation.mjs: the real Studio with the
// browser host and the isolated work runtime, against a Hub-built template.
import { createRoot } from 'react-dom/client';
import { createRef } from 'react';
import { Studio, createBrowserProjectSession, createIsolatedWorkRuntime, type StudioHandle } from '@motionharness/studio';
import '@motionharness/ui/styles.css';
import '@motionharness/studio/styles.css';

interface ProofConfig { runtimeBase: string; versionId: string; manifestSha256: string; manifest: Record<string, any> }
const config = JSON.parse(document.getElementById('proof-config')!.textContent!) as ProofConfig;
const { manifest } = config;
const statuses: string[] = [];
const runtime = createIsolatedWorkRuntime({
  runtimeBase: config.runtimeBase, versionId: config.versionId, manifestSha256: config.manifestSha256, buildId: manifest.buildId, schema: manifest.schema,
  locale: 'zh-CN', theme: 'dark', heartbeatTimeout: 3000, onStatus: status => statuses.push(status.state),
});
const session = await createBrowserProjectSession({
  id: 'isolation-proof',
  initialState: { document: manifest.document, schema: manifest.schema, buildId: manifest.buildId, generation: '1', styles: [], sourceAssets: manifest.assets.map((asset: { reference: unknown }) => asset.reference) },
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
  <section data-proof-editor style={{ height: '100%' }}><Studio ref={studio} project={session} locale="zh-CN" theme="dark" /></section>
  <aside><button data-proof-outside onClick={() => { (window as any).outsideClicks = ((window as any).outsideClicks ?? 0) + 1; }}>outside</button></aside>
</div>);
Object.assign(window, {
  isolationProof: {
    runtime, session, statuses,
    context: () => studio.current?.getContext(),
    state: () => session.getSnapshot().state,
    seek: (time: number) => studio.current!.dispatch({ type: 'playback', operation: { type: 'seek', time } }),
    select: (instances: string[]) => studio.current!.dispatch({ type: 'select', instances }),
  },
});
