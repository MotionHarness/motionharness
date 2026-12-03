import { DavinciExportActions, type BridgePendingStorage } from './bridge-export.js';
import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Composition, CompositionSchema } from '@motionharness/sdk';
import { applyHostLocale, getLocale, initializeBrowserI18n, setLocale, subscribeLocale, type Locale } from '@motionharness/core/i18n';
import { Studio, createHttpProjectSession, type StudioHandle, type StudioTheme, type StudioProjectAction } from '@motionharness/studio';
import { ProjectLaunchDialog, ProjectSavePanel, saveProjectFile, StudioThemeProvider, installStudioTelemetry, createStudioTelemetryController, TelemetryControls, restoreTutorialHandoff, useLocalExportCapabilities, createDiscardInputConfirmation, DiscardInputDialog, sessionExportDismissal } from '@motionharness/studio/local';
import { createProjectRecovery } from './project-recovery.js';
import { SoftwareUpdateButton } from './software-update.js';
import { ProjectHomeActions, createCloudReviewer, createProjectPublisher, isDemo, localHome } from './project-home-actions.js';
import { StudioProjectTopbar, publicationPreviewFeatures } from './studio-project-topbar.js';
import type { StudioContext } from '@motionharness/studio';

/** The local product owns page metadata, React mounting, paths, preferences and navigation. */
export async function mountCompositionHost(options: { composition: Composition<any>; schema: CompositionSchema; buildId: string }) {
  initializeBrowserI18n();
  const meta = (name: string) => document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content;
  const api = meta('mh-api'), base = meta('mh-base');
  const container = document.getElementById('root');
  if (!api || base === undefined || !container) throw new Error('Local Studio page is missing its host configuration');
  container.style.height = '100dvh';
  const project = createHttpProjectSession({ id: base, apiUrl: api, buildBaseUrl: base, clientId: meta('mh-client'), initialBuild: { ...options, styles: [...document.querySelectorAll<HTMLLinkElement>('link[data-mh-style]')] } });
  const entry = meta('mh-project-entry');
  const stableEntry = entry?.startsWith('/projects/') ? entry : undefined;
  if (stableEntry && !new URLSearchParams(location.search).has('telemetry')) history.replaceState(null, '', stableEntry + '/' + location.search + location.hash);
  let activeStudio: StudioHandle | null = null;
  const projectIdentity = stableEntry?.split('/').at(-1) ?? base;
  const restoreKey = 'mh-project-recovery:' + projectIdentity;
  const exportDismissal = sessionExportDismissal(projectIdentity);
  type ViewState = Pick<StudioContext, 'playback' | 'viewport' | 'selection' | 'timeline'>;
  let restored: ViewState | undefined;
  try { const value = sessionStorage.getItem(restoreKey); if (value) restored = JSON.parse(value); sessionStorage.removeItem(restoreKey); } catch { /* Optional view restoration. */ }
  if (location.hash.startsWith('#mh-resume=') && location.hash.length < 512 * 1024) {
    try { restored = JSON.parse(decodeURIComponent(location.hash.slice('#mh-resume='.length))); } catch { /* A malformed resume fragment cannot change project data. */ }
    history.replaceState(null, '', location.pathname + location.search);
  }
  const openingAnimation=!restored&&new URLSearchParams(location.search).get('telemetry')!=='preview';
  const discardInput = createDiscardInputConfirmation();
  const recovery = stableEntry ? createProjectRecovery({ project, entry: stableEntry, sessionUrl: new URL(base, location.origin).href, events: window,
    beforeReload: async manual => {
      try { await activeStudio?.prepareProjectReopen(); }
      catch (error) {
        if (!manual || !await discardInput.request()) throw error;
        await activeStudio?.prepareProjectReopen({ discardDraft: true });
      }
      if (activeStudio) {
        const { playback, viewport, selection, timeline } = activeStudio.getContext();
        try { sessionStorage.setItem(restoreKey, JSON.stringify({ playback, viewport, selection, timeline })); } catch { /* Optional local storage. */ }
      }
    },
    reload: () => location.replace(stableEntry + '/' + location.search + location.hash),
  }) : undefined;
  try { await project.refresh(); }
  catch (error) {
    recovery?.dispose(); project.dispose();
    if (stableEntry) { const query = new URLSearchParams(location.search); query.set('recover', '1'); location.replace(stableEntry + '/?' + query); return; }
    throw error;
  }
  const idleRecovery = Object.freeze({ pending: false });
  const pendingKey = 'mh-bridge-davinci-pending:' + JSON.stringify([projectIdentity]);
  const bridgePending: BridgePendingStorage = {
    read: () => { const value = sessionStorage.getItem(pendingKey); return value === null ? undefined : JSON.parse(value); },
    write: value => sessionStorage.setItem(pendingKey, JSON.stringify(value)),
    remove: expectedKey => {
      const raw = sessionStorage.getItem(pendingKey); if (raw === null) return;
      const value = JSON.parse(raw);
      if (value?.schemaVersion === 1 && value.action?.request?.idempotencyKey === expectedKey) sessionStorage.removeItem(pendingKey);
    },
  };
  const saveTheme=async (theme:StudioTheme)=>{await project.request('studio/preferences',{theme});await project.refresh();};
  // The language is the person's, saved with the theme; this tab switches at once.
  const saveLocale=(locale:Locale)=>{setLocale(locale);void project.request('studio/preferences',{locale}).then(()=>project.refresh()).catch(()=>{});};
  const demo=isDemo(), publication=meta('mh-studio-publication-preview')==='true', tutorialUrl=localHome('tutorial');
  const acknowledgeWelcome=meta('mh-studio-welcome')==='pending'?async()=>{
    const result=await project.request<{homeUrl?:string}>('studio/welcome/acknowledge',{}, {keepalive:true});
    if(demo){
      const fallback=localHome('community');
      const destination=new URL(result.homeUrl??fallback??'',location.href);
      if(!fallback||destination.origin!==location.origin||destination.pathname!==new URL(fallback).pathname)throw new Error('Invalid Studio homepage address');
      restoreTutorialHandoff(destination);
      location.replace(destination);
    }
  }:undefined;
  const telemetry = !demo&&!publication ? createStudioTelemetryController(api) : undefined;
  const navigate = (url: string) => { recovery?.dispose(); location.assign(url); };
  const publishProject = publication ? undefined : createProjectPublisher(project.request, navigate);
  const cloudReviewer = publication ? undefined : createCloudReviewer(project.request, navigate);
  function LocalStudio() {
    const exportCapabilities = useLocalExportCapabilities(publication ? undefined : project.request);
    const studio = useRef<StudioHandle>(null);
    const recoveryState = useSyncExternalStore(recovery?.subscribe ?? (() => () => {}), recovery?.getSnapshot ?? (() => idleRecovery));
    const [navigationError,setNavigationError]=useState('');
    const openHome=async(url:string)=>{
      try {await studio.current?.prepareProjectReopen();await project.transport.flush();navigate(url);}
      catch(cause){setNavigationError(cause instanceof Error?cause.message:String(cause));}
    };
    const [action, setAction] = useState<StudioProjectAction | null>(null);
    const opener = useRef<HTMLElement | null>(null);
    const [launchProjectType,setLaunchProjectType]=useState<"standard"|"pro">("standard");
    const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
    const state = useSyncExternalStore(project.subscribe, project.getSnapshot, project.getSnapshot).state;
    useEffect(() => {
      if (state?.projectEntry?.startsWith('/projects/') && stableEntry && !new URLSearchParams(location.search).has('telemetry'))
        history.replaceState(null, '', state.projectEntry + '/' + location.search + location.hash);
    }, [state?.projectEntry]);
    const theme=state?.uiPreferences?.theme;
    const hostLocale=state?.uiPreferences?.locale;
    useEffect(()=>{applyHostLocale(hostLocale);},[hostLocale]);
    const publish=publishProject?()=>publishProject(async()=>{
      if(!studio.current)throw new Error(locale==='en'?'Studio is still opening.':'Studio 正在打开。');
      await studio.current.prepareProjectArchive();
    }):undefined;
    return <>
      <Studio features={publication?publicationPreviewFeatures:undefined} notice={publication?'发布副本预览 · 只读':undefined} theme={theme} onThemeChange={saveTheme} ref={handle => { studio.current = handle; activeStudio = handle; }} project={project} hostVersion={meta('mh-version')} locale={locale} onLocaleChange={saveLocale}
        acknowledgeWelcome={acknowledgeWelcome} managedTutorial={demo} openingAnimation={openingAnimation} onStartQuickStart={!demo&&!publication&&tutorialUrl?()=>void openHome(tutorialUrl):undefined}
        topbarActions={publication?undefined:({busy})=><StudioProjectTopbar busy={busy} templates={!demo} publishProject={publish}
          cloudReview={cloudReviewer ? () => cloudReviewer(async()=>{await studio.current?.prepareProjectArchive();}) : undefined}/>}
        hostActions={!telemetry?undefined:clientId => <><ProjectHomeActions prepare={async()=>{await studio.current?.prepareProjectReopen();await project.transport.flush();}} navigate={navigate}/>{navigationError&&<span className="studio-product-notice" role="alert">{navigationError}</span>}<TelemetryControls controller={telemetry}/><SoftwareUpdateButton request={project.request} currentVersion={meta('mh-version') ?? ''} clientId={clientId} navigate={navigate}/></>}
        projectRecovery={!demo&&recovery ? { ...recoveryState, reopen: recovery.reopen } : undefined}
        onContextChange={() => {
          if (!restored || !studio.current || project.getSnapshot().connection !== 'connected') return;
          const saved = restored; restored = undefined;
          requestAnimationFrame(() => requestAnimationFrame(() => {
            const handle = studio.current, state = project.getSnapshot().state;
            if (!handle || !state) return;
            try {
              if (Number.isFinite(saved.playback?.time)) handle.dispatch({ type: 'playback', operation: { type: 'seek', time: Math.max(0, Math.min(state.document.settings.duration, saved.playback.time)) } });
              if (saved.selection?.instances) handle.dispatch({ type: 'select', instances: saved.selection.instances.filter(id => Boolean(state.document.instances[id])) });
              if (saved.viewport && [saved.viewport.x, saved.viewport.y, saved.viewport.scale].every(Number.isFinite) && saved.viewport.scale > 0) {
                const context = handle.dispatch({ type: 'viewport', operation: { type: 'zoom', scale: saved.viewport.scale, anchor: { x: 0, y: 0 } } });
                handle.dispatch({ type: 'viewport', operation: { type: 'pan', delta: { x: saved.viewport.x - context.viewport.x, y: saved.viewport.y - context.viewport.y } } });
              }
              if (saved.timeline && Number.isFinite(saved.timeline.pixelsPerSecond) && saved.timeline.pixelsPerSecond > 0 && Number.isFinite(saved.timeline.scroll)) {
                const context = handle.dispatch({ type: 'timeline', operation: { type: 'zoom', pixelsPerSecond: saved.timeline.pixelsPerSecond, anchorPixel: 0 } });
                handle.dispatch({ type: 'timeline', operation: { type: 'scroll', delta: saved.timeline.scroll - context.timeline.scroll } });
              }
            } catch { /* A changed project may invalidate transient view state. */ }
          }));
        }}
        exportPerformance exportCapabilities={exportCapabilities} presentExport={task=>!task.owner?.startsWith('bridge-davinci:')}
        exportActions={demo?undefined:context => <DavinciExportActions context={context} request={project.request} pendingStorage={bridgePending} sourceVersion={state ? `${state.buildId}:${state.document.revision}:${state.sourceRevision ?? 0}` : undefined}/>}
        onProjectAction={demo?undefined:(next, options) => { opener.current = document.activeElement as HTMLElement | null; setLaunchProjectType(options?.projectType ?? "standard"); setAction(next); }}
        projectSave={({ locked, prepare }) => <ProjectSavePanel locked={locked}
          save={() => saveProjectFile({ name: state?.document.title ?? options.schema.id, prepare, download: () => project.content.downloadProject() })}
          publish={publish}/>}
        exportDismissal={exportDismissal}
        />
      <StudioThemeProvider theme={theme} persist={false}>
        <DiscardInputDialog confirmation={discardInput}/>
        <ProjectLaunchDialog projectType={launchProjectType} returnFocusTo={opener.current} key={action ?? 'closed'} mode={action === 'save-copy' ? null : action} close={() => setAction(null)}
          pickPath={(kind,english)=>project.request('project/pick-path',{kind,english})}
          launch={async change => { await studio.current?.prepareProjectAction(); return project.request('project/launch', change); }}
          navigate={url => { const target = new URL(url, location.href); if (target.origin !== location.origin || target.username || target.password) throw new Error('工程宿主地址无效'); window.location.assign(target.href); }} />
      </StudioThemeProvider>
    </>;
  }
  const root = createRoot(container);
  // This standalone page also owns the local path-picker portals outside the React container.
  const stopTelemetry = telemetry?installStudioTelemetry(telemetry):undefined;
  root.render(<LocalStudio />);
  window.addEventListener('pagehide', () => { discardInput.settle(false); recovery?.dispose(); stopTelemetry?.(); telemetry?.dispose(); root.unmount(); project.dispose(); }, { once: true });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
}
