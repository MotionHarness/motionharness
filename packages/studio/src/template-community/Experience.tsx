import {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import type {TemplateExperience, TemplatePreviewState} from '@motionharness/core/template-preview';
import {Pause, Play, RefreshCw, Square} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {RangeInput} from '@motionharness/ui/slider';
import {useCommunity} from './context.js';
import {useResource} from './hooks.js';
import type {RuntimePreview} from './model.js';
import {ErrorNotice, formatTime} from './shared.js';

const initialState: TemplatePreviewState = {ready: false, playing: false, time: 0, revision: 0};
const noSubscription = () => () => {};

function Player({preview, refresh, stop}: {preview: RuntimePreview; refresh: () => void; stop: () => void}) {
  const {locale, t} = useCommunity();
  const [experienceLocale] = useState(locale);
  const container = useRef<HTMLDivElement>(null);
  const [controller, setController] = useState<TemplateExperience | null>(null);
  const [mountError, setMountError] = useState<unknown | null>(null);
  useEffect(() => {
    if (!container.current) return;
    let experience: TemplateExperience | null = null;
    let disposed = false, generation = 0;
    const mount = async () => {
      const current = ++generation;
      experience?.dispose(); setController(null);
      try {
        const {createTemplateExperience} = await import('@motionharness/core/template-preview');
        if (disposed || current !== generation || !container.current) return;
        experience = createTemplateExperience({container: container.current!, runtime: preview.context, runtimeBase: preview.runtimeBase,
          versionId: preview.versionId, manifestSha256: preview.manifestSha256, locale: experienceLocale, fit: 'contain'});
        setController(experience); setMountError(null);
      } catch (error) { if (!disposed && current === generation) setMountError(error); }
    };
    const hide = () => { generation++; experience?.dispose(); };
    const show = (event: PageTransitionEvent) => { if (event.persisted) void mount(); };
    void mount();
    window.addEventListener('pagehide', hide); window.addEventListener('pageshow', show);
    return () => { disposed = true; generation++; window.removeEventListener('pagehide', hide); window.removeEventListener('pageshow', show); experience?.dispose(); };
  }, [preview, experienceLocale]);
  const state = useSyncExternalStore(
    useCallback(listener => controller ? controller.subscribe(listener) : noSubscription(), [controller]),
    useCallback(() => controller?.getSnapshot() ?? initialState, [controller]),
    () => initialState,
  );
  // Starting the experience plays it from the beginning once the first frame is ready.
  const autoplayed = useRef<TemplateExperience | null>(null);
  useEffect(() => {
    if (!controller || !state.ready || state.error || autoplayed.current === controller) return;
    autoplayed.current = controller;
    controller.seek(0); controller.play();
  }, [controller, state.ready, state.error]);
  const duration = preview.context.settings.duration;
  return <>
    <div className="hub-experience-stage">
      <div className="hub-experience-frame" ref={container}/>
      {!state.ready && !state.error && !mountError && <div role="status" className="hub-stage-status">{t('正在准备完整画面…')}</div>}
    </div>
    {mountError && <ErrorNotice error={mountError} retry={refresh}/>}
    {state.error && <div className="hub-error" role="alert"><p>{t('体验未能完成加载，请重试。')}</p><details><summary>{t('诊断信息')}</summary><p>{state.error}</p></details>
      <Button variant="outline" data-telemetry-id="studio.community.experience.retry-playback" className="hub-button" onClick={refresh}><RefreshCw size={14}/>{t('重试体验')}</Button></div>}
    {state.message && <p className="hub-preview-status" role="status">{state.message}</p>}
    <div className="hub-playbar">
      <Button variant="outline" size="icon" data-telemetry-id="studio.community.experience.toggle-playback" aria-label={t(state.playing ? '暂停体验' : '播放体验')} disabled={!controller || !!state.error || !!mountError} onClick={() => state.playing ? controller?.pause() : controller?.play()}>
        {state.playing ? <Pause size={17}/> : <Play size={17}/>}
      </Button>
      <RangeInput data-telemetry-id="studio.community.experience.seek" min={0} max={duration} step={1 / preview.context.settings.fps} value={state.time} aria-label={t('体验时间')} aria-valuetext={`${formatTime(state.time)} / ${formatTime(duration)}`}
        disabled={!controller || !!state.error || !!mountError} onChange={event => controller?.seek(Number(event.target.value))}/>
      <output>{formatTime(state.time)} <span>/ {formatTime(duration)}</span></output>
      <Button variant="outline" size="icon" data-telemetry-id="studio.community.experience.stop-playback" onClick={stop} aria-label={t('结束体验')} title={t('结束体验')}><Square size={12}/></Button>
    </div>
    <p className="hub-experience-note">{t('在此播放、暂停或定位。想修改这个模板，可以复制给 Agent。')}</p>
    {locale !== experienceLocale && <div className="hub-experience-note"><p>{t('重新开始体验可更新播放控件的语言。')}</p><Button variant="outline" data-telemetry-id="studio.community.experience.reload-language" className="hub-button" onClick={refresh}>{t('按新语言重新体验')}</Button></div>}
  </>;
}

function ActiveExperience<Preview extends RuntimePreview>({load, onRuntime, stop}: {load: (signal: AbortSignal) => Promise<Preview>; onRuntime?: (runtime: Preview) => void; stop: () => void}) {
  const {t} = useCommunity();
  const {resource, reload} = useResource(load);
  useEffect(() => { if (resource.kind === 'ready') onRuntime?.(resource.value); }, [resource, onRuntime]);
  if (resource.kind === 'loading') return <div className="hub-experience-stage"><div role="status" className="hub-stage-status">{t('正在准备完整画面…')}</div></div>;
  if (resource.kind === 'error') return <ErrorNotice error={resource.error} retry={reload}/>;
  return <Player preview={resource.value} refresh={reload} stop={stop}/>;
}

/** No runtime request or iframe is created until the visitor asks to experience it. With `login`, the start button asks the visitor to sign in instead. */
export function Experience<Preview extends RuntimePreview>({coverUrl, title, load, onRuntime, login, disabled = false}: {coverUrl?: string; title: string; load: (signal: AbortSignal) => Promise<Preview>; onRuntime?: (runtime: Preview) => void; login?: () => void; disabled?: boolean}) {
  const {t} = useCommunity();
  const [active, setActive] = useState(false);
  return <section className="hub-experience" aria-label={t('模板在线体验')}>
    {active ? <ActiveExperience load={load} onRuntime={onRuntime} stop={() => setActive(false)}/>
      : <div className="hub-experience-cover">{coverUrl && <img src={coverUrl} alt={title} referrerPolicy="no-referrer"/>}
        <Button variant="framed" size="lg" data-telemetry-id="studio.community.experience.start" className="hub-start" disabled={disabled} onClick={() => login ? login() : setActive(true)}><Play size={20}/>{t(login ? '登录后体验' : '开始体验')}</Button></div>}
  </section>;
}
