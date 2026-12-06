import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { compositionAssetReferences } from '@motionharness/core/composition-assets';
import { createStandardViewport, type StandardState } from '@motionharness/core/standard-viewport';
import type { Composition } from '@motionharness/sdk';
import type { StandardAudioTrack } from '@motionharness/sdk/standard';
import { StudioViewer, type ProViewSource, type StandardPlaybackRuntime, type StudioViewSource, type StudioViewerPosition } from '@motionharness/studio/view';
import viewCss from '@motionharness/studio/view.css?inline';

type PublicationState = StandardState | {
  projectType: 'pro'; buildId: string; generation: string;
  document: ProViewSource['frame']['document']; schema: ProViewSource['frame']['schema'];
  sourceAssets: Parameters<typeof compositionAssetReferences>[2]; styles: string[];
};
type Host = { buildId: string } & ({ composition: Composition<any> } | { audio: readonly StandardAudioTrack[] });

function Player({ source, initialTime, parentOrigin, locale, theme }: {
  source: StudioViewSource; initialTime: number; parentOrigin: string; locale: 'en' | 'zh-CN'; theme: 'light' | 'dark';
}) {
  const [disabled, setDisabled] = useState(true);
  const container = useRef<HTMLDivElement>(null);
  const { width, height } = (source.kind === 'standard' ? source.state.document : source.frame.document).settings;
  useEffect(() => {
    const observe = new ResizeObserver(([entry]) => parent.postMessage({ type: 'publication-preview-height', height: Math.ceil(entry.target.getBoundingClientRect().height) }, parentOrigin));
    observe.observe(container.current!);
    const configure = (event: MessageEvent) => {
      if (event.source !== parent || event.origin !== parentOrigin || event.data?.type !== 'publication-preview-controls') return;
      setDisabled(event.data.disabled === true);
    };
    addEventListener('message', configure);
    parent.postMessage({ type: 'publication-preview-mounted' }, parentOrigin);
    return () => { observe.disconnect(); removeEventListener('message', configure); };
  }, [parentOrigin]);
  const position = (value: StudioViewerPosition) => parent.postMessage({ type: 'publication-preview-position', ...value }, parentOrigin);
  const failed = (message: string) => parent.postMessage({ type: 'publication-preview-error', message }, parentOrigin);
  return <div ref={container} style={{ height: `calc(50px + min(270px, ${100 * height / width}vw))` }}>
    <StudioViewer source={source} initialTime={initialTime} locale={locale} theme={theme} disabled={disabled} onPositionChange={position} onError={failed}/>
  </div>;
}

/** Already on the read-only scene origin. The same viewport also renders CLI exports. */
function standardRuntime(base: string, audio: readonly StandardAudioTrack[]): StandardPlaybackRuntime {
  return {
    audioSources: async () => audio,
    createPreview(container, state, callbacks, options) {
      const viewport = createStandardViewport(container, base, state, undefined, options.doubleBuffered, options.drawingPixelRatio);
      type Target = Parameters<ReturnType<StandardPlaybackRuntime['createPreview']>['setTarget']>[0];
      let pending: (Target & { id: number }) | undefined, id = 0, busy = false, disposed = false;
      const drain = async () => {
        if (busy || disposed) return;
        busy = true;
        try {
          while (pending && !disposed) {
            const target = pending; pending = undefined;
            const current = () => !disposed && id === target.id;
            try {
              if (await viewport.prepareFrame(target.time, current) && current()) callbacks.presented({ ...target, generation: state.generation, buildId: state.buildId });
            } catch (error) { if (current()) callbacks.failed(error instanceof Error ? error : new Error(String(error))); }
          }
        } finally { busy = false; }
      };
      return {
        element: viewport.element,
        setTarget(target) { if (!disposed) { pending = { ...target, id: ++id }; void drain(); } },
        invalidate() { id++; pending = undefined; },
        dispose() { disposed = true; pending = undefined; return viewport.dispose(); },
      };
    },
  };
}

/** The CLI chooses a separate viewer entry on the immutable, read-only origin. */
async function mountPublicationPlayer(options: Host) {
  const meta = (name: string) => document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content;
  const parentOrigin = meta('mh-parent-origin'), base = meta('mh-base');
  const serialized = document.getElementById('mh-publication-state')?.textContent;
  const container = document.getElementById('root');
  if (!parentOrigin || !base || !serialized || !container || parent === window) return;
  let cleanup = () => {};
  try {
    const state = JSON.parse(serialized) as PublicationState;
    if (options.buildId !== state.buildId) throw new Error('The publication preview does not match this build.');
    const query = new URLSearchParams(location.search);
    // Studio Home passes the person's language; a bare link follows the browser.
    const requested = query.get('locale');
    const browser = (navigator.languages?.length ? navigator.languages : [navigator.language])
      .map(language => String(language).split('-')[0].toLowerCase()).find(primary => primary === 'en' || primary === 'zh');
    const locale: 'en' | 'zh-CN' = requested === 'en' || requested === 'zh-CN' ? requested : browser === 'en' ? 'en' : 'zh-CN';
    const theme = query.get('theme') === 'light' ? 'light' : 'dark';
    let source: StudioViewSource;
    let dispose = () => {};
    const style = document.createElement('style');
    style.textContent = viewCss + '\nbody { margin: 0; overflow: hidden; }';
    document.head.append(style);
    const root = createRoot(container);
    let closed = false;
    cleanup = () => { if (!closed) { closed = true; root.unmount(); dispose(); style.remove(); } };
    addEventListener('pagehide', cleanup, { once: true });
    if (state.projectType === 'standard') {
      if (!('audio' in options)) throw new Error('The publication preview is missing the Standard build.');
      source = { kind: 'standard', state, runtime: standardRuntime(base, options.audio) };
    } else {
      if (!('composition' in options)) throw new Error('The publication preview is missing the Pro build.');
      const [{ createDirectPlaybackRuntime }, { compositionAssetReferences }, { createCompositionResources }] = await Promise.all([
        import('@motionharness/studio/view/pro'), import('@motionharness/core/composition-assets'), import('@motionharness/core/composition-resources'),
      ]);
      if (closed) return;
      const assetUrl = (asset: { $asset: string }) => new URL(`${base}/preview/assets/${encodeURIComponent(asset.$asset)}`, location.href).href;
      const resources = createCompositionResources(assetUrl);
      dispose = () => resources.dispose();
      await resources.prepare(compositionAssetReferences(state.document, state.schema, state.sourceAssets), state.schema.fonts);
      if (closed) return;
      const built = new URL(`${base}/build/${encodeURIComponent(state.generation)}/`, location.href).href;
      const viewport = {
        entry: new URL('view-frame.js', built).href,
        styles: state.styles.map(path => new URL(path, built).href),
        imports: JSON.parse(document.querySelector('script[type="importmap"]')?.textContent || '{"imports":{}}').imports as Record<string,string>,
        assets: state.sourceAssets ?? [],
        assetUrl,
      };
      source = { kind: 'pro', runtime: createDirectPlaybackRuntime({ composition: options.composition, viewport }), buildId: state.buildId, generation: state.generation,
        frame: { document: state.document, schema: state.schema, resources } };
    }
    const time = Number(query.get('time'));
    const initialTime = time >= 0 && time <= state.document.settings.duration ? time : 0;
    root.render(<Player source={source} initialTime={initialTime} parentOrigin={parentOrigin} locale={locale} theme={theme}/>);
  } catch (error) {
    cleanup();
    parent.postMessage({ type: 'publication-preview-error', message: error instanceof Error ? error.message : String(error) }, parentOrigin);
  }
}

export { mountPublicationPlayer as mountStandardHost, mountPublicationPlayer as mountCompositionHost };
