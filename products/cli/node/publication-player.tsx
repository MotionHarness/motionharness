import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { compositionAssetReferences } from '@motionharness/core/composition-assets';
import { createCompositionResources } from '@motionharness/core/composition-resources';
import { getLocale, initializeBrowserI18n, setLocale } from '@motionharness/core/i18n';
import type { StandardState } from '@motionharness/core/standard-viewport';
import type { Composition, CompositionSchema } from '@motionharness/sdk';
import { createDirectWorkRuntime, type ProjectState } from '@motionharness/studio';
import { createDirectStandardRuntime } from '@motionharness/studio/standard';
import { ExportPreviewMonitor, ExportRangeTimeline, StudioChrome, StudioThemeProvider, useExportPreviewPlayback, type ExportPreviewSource } from '@motionharness/studio/local';
import uiCss from '@motionharness/ui/styles.css?inline';
import studioCss from '@motionharness/studio/styles.css?inline';

type Settings = { duration: number; fps: number; width: number; height: number };

function Player({ input, settings, parentOrigin, initialTime }: {
  input: ExportPreviewSource; settings: Settings; parentOrigin: string; initialTime: number;
}) {
  const [time, setTime] = useState(initialTime);
  const [completed, setCompleted] = useState<number>();
  const [disabled, setDisabled] = useState(true);
  const container = useRef<HTMLDivElement>(null);
  const fullTimeline = { start: 0, end: settings.duration };
  const playback = useExportPreviewPlayback({ input, time, range: fullTimeline, fps: settings.fps, enabled: !disabled, seek: setTime });
  const english = getLocale() === 'en';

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
  useEffect(() => {
    parent.postMessage({ type: 'publication-preview-position', time, completed, duration: settings.duration, playing: playback.playing }, parentOrigin);
  }, [time, completed, settings.duration, playback.playing, parentOrigin]);
  useEffect(() => {
    if (playback.error) parent.postMessage({ type: 'publication-preview-error', message: playback.error }, parentOrigin);
  }, [playback.error, parentOrigin]);

  const seek = (at: number) => { playback.pause(); setTime(at); };
  return <StudioChrome><div ref={container} className="publication-player-root">
    <ExportPreviewMonitor input={input} time={time} width={settings.width} height={settings.height} disabled={disabled}
      playable playing={playback.playing} playLabel={english ? 'Play preview' : '播放预览'}
      toggle={playback.toggle} pause={playback.pause} ready={at => {playback.ready(at);setCompleted(at);}} error={playback.error}/>
    <ExportRangeTimeline duration={settings.duration} fps={settings.fps} time={time} disabled={disabled}
      seek={seek} begin={playback.pause} previewLabel={english ? 'Preview position' : '预览位置'}/>
  </div></StudioChrome>;
}

/** Existing export transport, scoped to the immutable publication session on the read-only preview origin. */
export async function mountPublicationPlayer(options: { composition: Composition<any>; schema: CompositionSchema; buildId: string } | { buildId: string }) {
  const meta = (name: string) => document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content;
  const parentOrigin = meta('mh-parent-origin');
  const base = meta('mh-base');
  const serialized = document.getElementById('mh-publication-state')?.textContent;
  const container = document.getElementById('root');
  if (!parentOrigin || !base || !serialized || !container || parent === window) return;
  const state = JSON.parse(serialized) as (ProjectState & {projectType: 'pro'}) | StandardState;
  if (options.buildId !== state.buildId) throw new Error('The publication preview does not match this build.');
  initializeBrowserI18n();
  const query = new URLSearchParams(location.search);
  setLocale(query.get('locale') === 'en' ? 'en' : 'zh-CN');
  const theme = query.get('theme') === 'light' ? 'light' : 'dark';

  const style = document.createElement('style');
  style.textContent = uiCss + studioCss + `
    body { margin: 0; background: transparent !important; overflow: hidden; }
    .publication-player-root { display: grid; min-width: 0; gap: 12px; color: var(--studio-ink); }
    .publication-player-root .studio-export-monitor-heading,
    .publication-player-root [data-telemetry-id="export.preview.expand"] { display: none; }
    .publication-player-root .studio-export-screen-bezel,
    .publication-player-root .studio-export-screen-bezel .studio-export-preview-viewport { border-radius: 0; }
    .publication-player-root .studio-export-monitor-foot { margin-top: 8px; }
  `;
  document.head.append(style);
  // Authored styles belong to the scene iframe, not to the player controls.
  const authoredStyles = [...document.querySelectorAll<HTMLLinkElement>('link[data-mh-style]')];
  for (const link of authoredStyles) link.remove();
  const root = createRoot(container);
  let dispose = () => {};
  const cleanup = () => { root.unmount(); dispose(); };
  addEventListener('pagehide', cleanup, { once: true });
  try {
    let input: ExportPreviewSource;
    if (state.projectType === 'standard') {
      input = { kind: 'standard', state, runtime: createDirectStandardRuntime({ base }), buildId: state.buildId, generation: state.generation };
    } else {
      if (!('composition' in options)) throw new Error('The publication preview is missing its composition.');
      const assetUrl = (asset: { $asset: string }) => new URL(`${base}/preview/assets/${encodeURIComponent(asset.$asset)}`, location.href).href;
      const resources = createCompositionResources(assetUrl);
      dispose = () => resources.dispose();
      await resources.prepare(compositionAssetReferences(state.document, state.schema, state.sourceAssets), state.schema.fonts);
      const scopedBase = new URL(base, location.href).href;
      const viewport = {
        entry: `${scopedBase}/build/${encodeURIComponent(state.generation)}/frame.js`,
        styles: state.styles.map(path => new URL(`${scopedBase}/build/${encodeURIComponent(state.generation)}/${path}`, location.href).href),
        imports: JSON.parse(document.querySelector('script[type="importmap"]')?.textContent || '{"imports":{}}').imports as Record<string,string>,
        assets: state.sourceAssets,
        assetUrl,
      };
      input = { runtime: createDirectWorkRuntime({ composition: options.composition, viewport }), buildId: state.buildId, generation: state.generation,
        frame: { document: state.document, schema: state.schema, resources } };
    }
    const settings = state.document.settings;
    const time = Number(query.get('time'));
    const initialTime = time >= 0 && time <= settings.duration ? time : 0;
    root.render(<StudioThemeProvider theme={theme} persist={false}><Player input={input} settings={settings} parentOrigin={parentOrigin} initialTime={initialTime}/></StudioThemeProvider>);
  } catch (error) {
    parent.postMessage({ type: 'publication-preview-error', message: error instanceof Error ? error.message : String(error) }, parentOrigin);
  }
}
