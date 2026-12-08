import { localizeMessage } from '@motionharness/core/i18n';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Download, LockKeyhole, RefreshCw } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { localizedError, localUrl, type Copy, type HomeRequest } from './studio-home-client.js';
import type { Draft } from './studio-home-publish.js';
import './studio-home-publication-preview.css';

type Cursor = { time: number; completed?: number; duration: number; playing: boolean };
type Preview = { previewUrl: string; previewToken: string };

function isPosition(value: Record<string, unknown>): value is Cursor & Record<string, unknown> {
  const { time, duration, completed, playing } = value;
  const validTime = (at: unknown): at is number => typeof at === 'number' && Number.isFinite(at) && at >= 0;
  return validTime(duration) && duration > 0 && validTime(time) && time <= duration && typeof playing === 'boolean' &&
    (completed === undefined || validTime(completed) && completed <= duration);
}

export function PublicationPreview({ draft, allowed, disabled, freezeAllowed, update, copy, locale, request, run }: {
  draft: Draft;
  allowed: boolean;
  disabled: boolean;
  freezeAllowed: boolean;
  update(value: Draft): void;
  copy: Copy;
  locale: string;
  request: HomeRequest;
  run(label: string, work: (valid: () => boolean) => Promise<void>): Promise<void>;
}) {
  const { id, revision } = draft;
  const [preview, setPreview] = useState<Preview>();
  const [requested, setRequested] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [height, setHeight] = useState(255);
  const [cursor, setCursor] = useState<Cursor>();
  const frame = useRef<HTMLIFrameElement>(null);
  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  const updateRef = useRef(update);
  updateRef.current = update;

  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    let token: string | undefined;
    const payload = () => ({id, previewToken: token});
    setPreview(undefined); setCursor(undefined); setHeight(255); setError(''); setLoading(true);
    let retain: number | undefined;
    void request<Draft & Preview>('publish/preview', {id, revision:revisionRef.current}, controller.signal).then(result => {
      token = result.previewToken;
      if (controller.signal.aborted) return;
      if (!token || !result.previewUrl) throw new Error('Invalid publishing preview');
      const url = new URL(result.previewUrl);
      if (url.username || url.password || url.protocol !== location.protocol || !/^https?:$/.test(url.protocol) ||
          url.pathname !== '/s/' + token + '/preview/publication') throw new Error('Invalid publishing preview address');
      if (result.cover) url.searchParams.set('time', String(result.cover.time));
      setPreview({previewUrl:url.href, previewToken:token});
      updateRef.current(result);
      retain = window.setInterval(() => { if (!document.hidden) void request('publish/retain-preview', payload()).catch(() => {}); }, 20000);
    }).catch(async cause => {
      if (controller.signal.aborted) return;
      setError(localizedError(cause, copy));
      const latest = await request<Draft>('publish/get',{id},controller.signal).catch(() => undefined);
      if (latest && !controller.signal.aborted) updateRef.current(latest);
    })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); clearInterval(retain); };
  }, [allowed, id, requested, request]);

  const previewSrc = useMemo(() => {
    if (!preview) return undefined;
    const url = new URL(preview.previewUrl);
    url.searchParams.set('locale', locale);
    url.searchParams.set('theme', document.querySelector('.mh-home')?.getAttribute('data-studio-theme') ?? 'dark');
    return url;
  }, [locale, preview]);
  useEffect(() => { setCursor(undefined); }, [previewSrc]);
  const previewOrigin = previewSrc?.origin;
  useEffect(() => {
    if (!previewOrigin) return;
    const controls = () => frame.current?.contentWindow?.postMessage({type:'publication-preview-controls', disabled}, previewOrigin);
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== previewOrigin || !event.data || typeof event.data !== 'object') return;
      const value = event.data;
      if (value.type === 'publication-preview-mounted') controls();
      if (value.type === 'publication-preview-height' && Number.isFinite(value.height)) setHeight(Math.min(740, Math.max(140, value.height)));
      if (value.type === 'publication-preview-position' && isPosition(value)) setCursor(value);
      if (value.type === 'publication-preview-error' && typeof value.message === 'string') setError(localizeMessage(value.message.slice(0, 512)));
    };
    window.addEventListener('message', receive);
    controls();
    return () => window.removeEventListener('message', receive);
  }, [disabled, previewOrigin]);

  const cover = draft.cover;
  const frameReady = !!cursor && cursor.completed === cursor.time && !cursor.playing;
  const canCapture = !!preview && frameReady && !disabled && !error;
  const canFreeze = freezeAllowed && canCapture;
  const updateFromAction = async (action: 'frame' | 'freeze', input: Record<string,unknown>, valid: () => boolean) => {
    try {
      const result = await request<Draft>('publish/'+action,{id,revision,...input});
      if (valid()) update(result);
    } catch (cause) {
      const latest = valid() ? await request<Draft>('publish/get',{id}).catch(() => undefined) : undefined;
      if (latest && valid()) update(latest);
      throw cause;
    }
  };
  const captureFrame = () => {
    if (!cursor || !preview || !canCapture) return;
    void run(copy('正在截取封面…', 'Capturing the cover…'),
      valid => updateFromAction('frame',{previewToken:preview.previewToken,time:cursor.time},valid));
  };
  const freeze = () => {
    if (!canFreeze) return;
    void run(copy('正在锁定投稿包…', 'Locking the upload package…'),
      valid => updateFromAction('freeze',{},valid));
  };
  return <section className="home-stack publish-preview">
    {allowed && <div className="publish-preview-monitor">
      {allowed && loading && <p role="status">{copy('正在准备投稿预览…', 'Preparing the publishing preview…')}</p>}
      {allowed && previewSrc && !error && <iframe ref={frame} src={previewSrc.href} allow="autoplay" sandbox="allow-scripts allow-same-origin"
        title={copy('投稿预览','Publishing preview')} height={height}/>}
      {error && <div className="home-stack"><p role="alert">{error}</p><Button data-telemetry-id="studio.home.publish.reload-preview" type="button" variant="outline" onClick={() => setRequested(value => value+1)}><RefreshCw size={15}/>{copy('重新加载预览','Reload preview')}</Button></div>}
    </div>}
    {allowed && <div className="home-actions publish-preview-actions">
      <Button data-telemetry-id="studio.home.publish.capture-cover" type="button" variant="secondary" disabled={!canCapture} onClick={captureFrame}>
        <Camera size={15}/>{copy('截取封面','Capture cover')}
      </Button>
      {!error && <Button data-telemetry-id="studio.home.publish.refresh-preview" type="button" variant="ghost" disabled={disabled || loading} onClick={() => setRequested(value => value+1)}><RefreshCw size={14}/>{copy('刷新预览','Refresh preview')}</Button>}
    </div>}
    {draft.coverUrl && cover && <div className="publish-captured-frame">
      <img src={localUrl(draft.coverUrl).href} alt="" />
      <div><b>{copy('已截帧','Captured frame')}</b><small>{copy(`第 ${Number(cover.time.toFixed(3))} 秒`,`At ${Number(cover.time.toFixed(3))} s`)}</small></div>
      <Button data-telemetry-id="studio.home.publish.download-cover" variant="ghost" size="icon" asChild><a aria-label={copy('下载截图','Download captured frame')} href={localUrl(draft.coverUrl).href} download="template-frame.png"><Download size={15}/></a></Button>
    </div>}
    {allowed && <div className="publish-freeze home-actions">
      <Button type="button" data-telemetry-id="studio.home.publish.freeze" variant={canFreeze && !draft.frozen ? 'default' : 'outline'} disabled={!canFreeze} onClick={freeze}>
        <LockKeyhole size={15}/>{copy('确认预览并锁定投稿包','Confirm preview and lock upload package')}
      </Button>
    </div>}
  </section>;
}
