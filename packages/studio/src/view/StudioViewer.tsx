import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { Pause, Play, Volume2 } from 'lucide-react';
import { RangeInput } from '@motionharness/ui/slider';
import { Spinner } from '@motionharness/ui/spinner';
import type { CompositionAudio } from '@motionharness/core/composition-audio';
import { createCompositionAudioPlayer } from '@motionharness/core/composition-audio-player';
import { hasCompositionAudio } from '@motionharness/core/composition-audio-visibility';
import type { Locale } from '@motionharness/core/i18n';
import type { DisplayedFrame } from '@motionharness/core/composition-surface';
import type { StandardAudioTrack } from '@motionharness/sdk/standard';
import type { StudioTheme } from '../lib/theme.js';
import { timecode } from '../lib/timecode.js';
import { createPlaybackController } from '../studio/playback.js';
import { defaultPreviewPlaybackRate, previewPlaybackRates, type PreviewPlaybackRate } from '../studio/preview-settings.js';
import { usePreviewPlayback } from '../studio/usePreviewPlayback.js';
import type { StandardViewSource, StudioViewSource } from './source.js';
import { ViewerScene } from './Scene.js';

export interface StudioViewerPosition {
  /** Current target in project seconds. */
  time: number;
  /** Last fully presented picture, if any. Can lag behind time during a seek. */
  completed?: number;
  duration: number;
  playing: boolean;
}

export interface StudioViewerProps {
  source: StudioViewSource;
  initialTime?: number;
  locale?: Locale;
  theme?: StudioTheme;
  /** Pause and temporarily disable user playback controls. */
  disabled?: boolean;
  onPositionChange?(position: StudioViewerPosition): void;
  onError?(message: string): void;
  className?: string;
  style?: CSSProperties;
}

/** View-only: no ProjectSession, edit controls or write operations. */
export function StudioViewer(props: StudioViewerProps) {
  const { source } = props;
  const [buildId, generation, revision] = source.kind === 'standard'
    ? [source.state.buildId, source.state.generation, source.state.document.revision]
    : [source.buildId, source.generation, source.frame.document.revision];
  return <Player key={JSON.stringify([source.kind, buildId, generation, revision])} {...props}/>;
}

function Player({ source, initialTime, className, style, locale = 'zh-CN', theme = 'dark', disabled, onPositionChange, onError }: StudioViewerProps) {
  const en = locale === 'en';
  const document = source.kind === 'standard' ? source.state.document : source.frame.document;
  const { duration, fps, width, height } = document.settings;
  const buildId = source.kind === 'standard' ? source.state.buildId : source.buildId;
  const generation = source.kind === 'standard' ? source.state.generation : source.generation;
  const [playback] = useState(() => createPlaybackController({ duration, time: initialTime }));
  const { view } = useSyncExternalStore(playback.subscribe, playback.read, playback.read);
  const [player] = useState(() => createCompositionAudioPlayer({ metering: false }));
  const [rate, setRate] = useState<PreviewPlaybackRate>(defaultPreviewPlaybackRate);
  const [volume, setVolume] = useState(1);
  const [attempt, setAttempt] = useState(0), [epoch, setEpoch] = useState(0);
  const [completed, setCompleted] = useState<number>(), [firstFrame, setFirstFrame] = useState(false), [frameError, setFrameError] = useState('');
  const [size, setSize] = useState({ width: 0, height: 0 });
  const monitor = useRef<HTMLDivElement>(null);
  const displayed = useRef<DisplayedFrame | undefined>(undefined), displayedAt = useRef(0);
  const runtime = source.runtime, standard = source.kind === 'standard' ? source.state : undefined;
  const schema = source.kind === 'pro' ? source.frame.schema : undefined, resources = source.kind === 'pro' ? source.frame.resources : undefined;
  const hasAudio = source.kind === 'standard' ? source.state.document.audio.length > 0 : hasCompositionAudio(source.frame.document, source.frame.schema);
  const loadAudio = useMemo(() => {
    if (!hasAudio) return undefined;
    const entry: { controller?: AbortController; pending?: Promise<CompositionAudio> } = {};
    const load = (signal: AbortSignal): Promise<CompositionAudio> => {
      if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Audio load cancelled'));
      if (!entry.controller || entry.controller.signal.aborted) entry.controller = new AbortController();
      const controller = entry.controller;
      entry.pending ??= (source.kind === 'standard'
        ? loadStandardAudio(source.runtime, source.state, controller.signal)
        : Promise.resolve().then(() => source.runtime.createAudio(source.frame.document, source.frame.schema, source.frame.resources))
      ).catch(error => { if (entry.controller === controller) entry.pending = undefined; throw error; });
      const current = entry.pending;
      return new Promise<CompositionAudio>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new Error('Audio load cancelled'));
        signal.addEventListener('abort', onAbort, { once: true });
        current.then(
          value => { signal.removeEventListener('abort', onAbort); resolve(value); },
          error => { signal.removeEventListener('abort', onAbort); reject(error); },
        );
      });
    };
    return Object.assign(load, {
      dispose() { entry.controller?.abort(); entry.controller = undefined; entry.pending = undefined; },
    });
  }, [hasAudio, runtime, standard, document, schema, resources]);
  useEffect(() => () => loadAudio?.dispose(), [loadAudio]);
  usePreviewPlayback({ playing: view.playing, playback, audio: loadAudio, audioPlayer: player, fps, buildId, generation,
    revision: document.revision, displayed, displayedAt, once: true, framePlayback: false, mode: rate, waitForFrame: true });
  useLayoutEffect(() => { if (disabled) playback.dispatch({ type: 'pause' }); }, [disabled, playback]);
  useLayoutEffect(() => {
    const element = monitor.current!;
    const measure = () => setSize(current => {
      const width = element.clientWidth, height = element.clientHeight;
      return current.width === width && current.height === height ? current : { width, height };
    });
    measure(); const observer = new ResizeObserver(measure); observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const owner = monitor.current!.ownerDocument;
    const hide = () => { if (owner.hidden) playback.dispatch({ type: 'pause' }); };
    owner.addEventListener('visibilitychange', hide);
    return () => { owner.removeEventListener('visibilitychange', hide); void player.dispose().catch(() => {}); };
  }, [playback, player]);
  useEffect(() => { onPositionChange?.({ time: view.time, completed, duration, playing: view.playing }); }, [onPositionChange, view.time, completed, duration, view.playing]);
  const error = frameError || view.error;
  useEffect(() => { if (error) onError?.(error); }, [error, onError]);

  const seek = (time: number) => {
    playback.dispatch({ type: 'pause' });
    displayed.current = undefined;
    setCompleted(undefined);
    setEpoch(value => value + 1);
    playback.dispatch({ type: 'seek', time });
  };
  const retry = () => {
    loadAudio?.dispose();
    seek(view.time); playback.started();
    setFrameError(''); setFirstFrame(false); setAttempt(value => value + 1);
  };
  const presented = (frame: DisplayedFrame) => {
    if (frame.draft || frame.buildId !== buildId || frame.generation !== generation || frame.revision !== document.revision
      || frame.requestId !== epoch || frame.time !== playback.read().view.time) return;
    displayed.current = frame; displayedAt.current = performance.now(); setCompleted(frame.time); setFirstFrame(true);
  };
  const failed = (message: string) => { playback.dispatch({ type: 'pause' }); setFrameError(message); };
  const scale = Math.min(size.width / width, size.height / height);
  const fill = (ratio: number) => ({ '--mh-viewer-fill': `${Math.min(100, Math.max(0, ratio * 100))}%` }) as CSSProperties;

  return <div className={className} style={style} data-mh-studio-viewer="" data-theme={theme} data-mh-ui-theme={theme} lang={locale}>
    <div ref={monitor} className="mh-viewer-monitor" data-presented-time={completed} aria-busy={completed === undefined && !error}>
      {scale > 0 && <div className="mh-viewer-frame" style={{ width: width * scale, height: height * scale }}>
        <div className="mh-viewer-scene" inert style={{ width, height, transform: `scale(${scale})` }}>
          <ViewerScene key={attempt} source={source} time={view.time} epoch={epoch} doubleBuffered presented={presented} failed={failed}/>
        </div>
      </div>}
      {!firstFrame && !error && <div className="mh-viewer-status" role="status" data-mh-ui="" data-mh-ui-theme={theme}><Spinner/>{en ? 'Preparing preview…' : '正在准备预览…'}</div>}
      {error && <div className="mh-viewer-status" role="alert"><span>{error}</span><button type="button" data-telemetry-id="viewer.retry" disabled={disabled} onClick={retry}>{en ? 'Retry' : '重试'}</button></div>}
    </div>
    <div className="mh-viewer-controls" data-mh-ui="" data-mh-ui-theme={theme}>
      <button type="button" data-telemetry-id="viewer.play" aria-label={view.playing ? en ? 'Pause preview' : '暂停预览' : en ? 'Play preview' : '播放预览'}
        disabled={disabled || completed === undefined && !view.playing || Boolean(error)}
        onClick={() => playback.dispatch({ type: view.playing ? 'pause' : 'play' })}>{view.playing ? <Pause size={16}/> : <Play size={16}/>}</button>
      <RangeInput data-telemetry-id="viewer.position" className="mh-viewer-range mh-viewer-progress" style={fill(duration > 0 ? view.time / duration : 0)} min={0} max={duration} step="any" value={view.time} disabled={disabled || Boolean(frameError)}
        aria-label={en ? 'Preview position' : '预览位置'} aria-valuetext={timecode(view.time)} onChange={event => seek(event.currentTarget.valueAsNumber)}/>
      <small>{timecode(view.time)} / {timecode(duration)}</small>
      <select className="mh-viewer-rate" data-telemetry-id="viewer.rate" data-active={rate !== 1 || undefined}
        aria-label={en ? 'Playback speed' : '播放倍速'} title={en ? 'Playback speed' : '播放倍速'}
        value={String(rate)} disabled={disabled}
        onChange={event => { const next = Number(event.currentTarget.value) as PreviewPlaybackRate; if (previewPlaybackRates.includes(next)) setRate(next); }}>
        {previewPlaybackRates.map(option => <option key={option} value={String(option)}>{`${option}×`}</option>)}
      </select>
      {hasAudio && <label className="mh-viewer-volume"><Volume2 size={16} aria-hidden="true"/>
        <RangeInput data-telemetry-id="viewer.volume" className="mh-viewer-range" style={fill(volume)} aria-label={en ? 'Volume' : '音量'} min={0} max={1} step={0.01} value={volume} disabled={disabled}
          onChange={event => { const next = event.currentTarget.valueAsNumber; player.setMonitorVolume(next === 0 ? -1000 : 20 * Math.log10(next)); setVolume(next); }}/>
      </label>}
    </div>
  </div>;
}

async function loadStandardAudio(runtime: StandardViewSource['runtime'], state: StandardViewSource['state'], signal: AbortSignal) {
  const [{ createStandardAudio, resolveStandardAudioTracks }, declared] = await Promise.all([
    import('@motionharness/core/standard-audio'), runtime.audioSources(state.generation),
  ]);
  signal.throwIfAborted();
  return createStandardAudio(resolveStandardAudioTracks(state.document.audio as readonly StandardAudioTrack[], declared), signal);
}
