import type { Composition, CompositionSchema } from '@motionharness/sdk';
import { createProjectSession, type ProjectSession, type ProjectState } from './project-session.js';
import { createStudioTransport } from './transport.js';
import { loadCompositionGeneration } from './source-update.js';
import { requestProjectDownload } from './project-download.js';
import { createDirectWorkRuntime } from './work-runtime-direct.js';

/** HTTP is one connection adapter, not a dependency of the Studio React component. */
export function createHttpProjectSession(options: {
  id: string;
  apiUrl: string;
  buildBaseUrl: string;
  fetch?: typeof fetch;
  clientId?: string;
  initialState?: ProjectState;
  initialBuild?: { composition: Composition<any>; schema: CompositionSchema; buildId: string; styles?: readonly HTMLLinkElement[] };
  pollInterval?: number;
}): ProjectSession {
  const fetcher = options.fetch ?? fetch;
  const api = options.apiUrl.replace(/\/$/, '');
  const base = options.buildBaseUrl.replace(/\/$/, '');
  let initialUsed = false;
  const initialStyles = new Set(options.initialBuild?.styles ?? []);
  const clearInitialStyles = () => { for (const style of initialStyles) style.remove(); initialStyles.clear(); };
  return createProjectSession({
    id: options.id, clientId: options.clientId, initialState: options.initialState, pollInterval: options.pollInterval,
    transport: createStudioTransport(api, fetcher),
    content: {
      async loadBuild(state, context) {
        const viewport = {
          entry: new URL(`${base}/build/${encodeURIComponent(state.generation)}/frame.js`, context.document.baseURI).href,
          styles: state.styles.map(path => new URL(`${base}/build/${encodeURIComponent(state.generation)}/${path}`, context.document.baseURI).href),
          imports: JSON.parse(context.document.querySelector('script[type="importmap"]')?.textContent || '{"imports":{}}').imports,
          assets: state.sourceAssets,
          assetUrl: (reference: import('@motionharness/sdk').AssetReference) => new URL(`${api}/assets/${encodeURIComponent(reference.$asset)}`, context.document.baseURI).href,
        };
        const initial = options.initialBuild;
        if (!initialUsed && initial && initial.buildId === state.buildId) {
          initialUsed = true;
          context.signal.throwIfAborted();
          if (JSON.stringify(initial.schema) !== JSON.stringify(state.schema)) throw new Error('Component declarations changed between discovery and rendering; use deterministic contracts');
          const ownedStyles = [...initialStyles];
          initialStyles.clear();
          return { runtime: createDirectWorkRuntime({ composition: initial.composition, viewport }), activate() {}, dispose() { for (const style of ownedStyles) style.remove(); } };
        }
        const prepared = await loadCompositionGeneration(state, { ...context, base });
        return { runtime: createDirectWorkRuntime({ composition: prepared.composition, viewport }), activate() { prepared.activate(); clearInitialStyles(); }, dispose: () => prepared.dispose() };
      },
      assetUrl: reference => `${api}/assets/${encodeURIComponent(reference.$asset)}`,
      downloadProject: () => requestProjectDownload(`${api}/project/download`, fetcher),
      exportArtifactUrl: id => `${api}/exports/${encodeURIComponent(id)}/artifact`,
    },
  });
}
