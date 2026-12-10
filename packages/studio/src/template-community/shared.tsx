import {ArrowRight, ChevronRight, Heart, LayoutGrid, RefreshCw, Sparkles} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {ButtonGroup} from '@motionharness/ui/button-group';
import {CornerFrame} from '@motionharness/ui/decoration';
import {useCallback, useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode} from 'react';
import {useCommunity, type CommunityMessage} from './context.js';
import {HubError, type ProjectType, type SubmissionState, type TemplateCard} from './model.js';
import {shouldHandleClientNavigation} from './navigation.js';
import {templateLink} from './routes.js';
import {purposeLabel} from './taxonomy.js';

const errors: Record<string, CommunityMessage> = {
  hub_not_configured: '模板服务尚未配置。请稍后再来。',
  hub_disabled: '模板社区暂未开放。请稍后再来。',
  submissions_disabled: '投稿暂时关闭，已有投稿仍可查看。',
  network_error: '无法连接模板服务，请检查网络后重试。',
  invalid_response: '服务返回的数据无法读取，请稍后重试。',
  runtime_invalid: '运行文件清单校验失败，暂时无法体验此版本。',
  source_mismatch: '源码摘要与此版本不一致，请刷新页面。',
  login_required: '登录已过期，请刷新页面后重新登录。',
  auth_not_configured: '登录服务暂未开放，请稍后再试。',
  public_name_required: '请在账户页设置公开作者名，然后继续投稿。',
  favorites_limit: '收藏已满。请移除一个模板后再试。',
  not_found: '此内容不存在或已停止公开。',
  template_withdrawn: '此内容不存在或已停止公开。',
  upload_too_large: '工程包超过服务允许的大小，请缩小后重新投稿。',
  rate_limited: '请求过于频繁，请稍后再试。',
  experience_rate_limited: '此账户本小时的使用次数已达上限，请稍后再试。',
  download_rate_limited: '此账户本小时的使用次数已达上限，请稍后再试。',
  capability_expired: '访问授权已过期，请重新开始。',
  preview_video_required: '当前服务要求新投稿附带卡片预览视频，请升级 MotionHarness 后重试。',
  preview_video_invalid: '卡片预览视频校验未通过，请重新编译后重试。',
};

export function errorCode(error: unknown): string {
  if (error instanceof HubError) return error.code;
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : '';
}
export function hubErrorMessage(error: unknown): CommunityMessage {
  const code = errorCode(error);
  return Object.hasOwn(errors, code) ? errors[code] : '模板服务暂时不可用，请稍后重试。';
}

export function saveDownload(url: string, versionId: string) {
  const anchor = document.createElement('a'); anchor.href = url; anchor.rel = 'noreferrer'; anchor.referrerPolicy = 'no-referrer'; anchor.download = `MotionHarness-${versionId}.vmg`;
  document.body.append(anchor); anchor.click(); anchor.remove();
}

export function ErrorNotice({error, retry}: {error: unknown; retry?: () => void}) {
  const {t} = useCommunity();
  const code = errorCode(error);
  return <div className="hub-error" role="alert"><p>{t(hubErrorMessage(error))}</p>
    {code && <code>{code}</code>}{retry && <Button variant="outline" data-telemetry-id="studio.community.shared.retry" className="hub-button" onClick={retry}><RefreshCw size={14}/>{t('重新加载')}</Button>}</div>;
}

export function Loading({label}: {label?: string}) {
  const {t} = useCommunity();
  return <div className="hub-loading" role="status"><RefreshCw size={18}/>{label ?? t('正在加载模板…')}</div>;
}
export function Empty({title, icon, children}: {title: string; icon?: ReactNode; children?: ReactNode}) {
  return <div className="hub-empty"><span className="hub-empty-mark" aria-hidden="true">{icon ?? <LayoutGrid size={22}/>}</span><h2>{title}</h2>{children}</div>;
}
export function TypeBadge({type}: {type: ProjectType | null}) {
  const {t} = useCommunity();
  return <span className="hub-type" data-type={type ?? 'unknown'}>{type === 'pro' ? 'Pro' : type === 'standard' ? 'Standard' : t('识别中')}</span>;
}
export const stateMessages: Record<SubmissionState, CommunityMessage> = {
  uploading: '等待上传', processing: '处理中', pending_review: '待人工审核', failed: '处理失败', rejected: '未通过审核', published: '已发布', cancelled: '已取消',
};
export function PageHeading({title, description, action}: {title: ReactNode; description?: string; action?: ReactNode}) {
  return <header className="hub-heading"><div><h1>{title}</h1>{description&&<p>{description}</p>}</div>{action}</header>;
}

export const HOVER_PREVIEW_DELAY_MS = 250;

export const hoverPreviewCoordinator = (() => {
  let active: {id: string; stop: () => void} | null = null;
  let globalBound = false;
  const listeners = new Set<(busy: boolean) => void>();

  const notify = () => {
    const busy = active !== null;
    for (const listener of listeners) listener(busy);
  };
  const stopActive = () => {
    const current = active;
    active = null;
    unbindGlobal();
    notify();
    current?.stop();
  };
  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.hidden) stopActive();
  };
  const onBlur = () => {
    stopActive();
  };
  const bindGlobal = () => {
    if (globalBound || typeof window === 'undefined' || typeof document === 'undefined') return;
    globalBound = true;
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onBlur);
  };
  const unbindGlobal = () => {
    if (!globalBound || typeof window === 'undefined' || typeof document === 'undefined') return;
    globalBound = false;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('blur', onBlur);
  };

  return {
    activate(id: string, stop: () => void) {
      if (active && active.id !== id) {
        const previous = active;
        active = null;
        previous.stop();
      }
      active = {id, stop};
      bindGlobal();
      notify();
    },
    release(id: string) {
      if (active?.id === id) {
        active = null;
        unbindGlobal();
        notify();
      }
    },
    isBusy() {
      return active !== null;
    },
    subscribe(listener: (busy: boolean) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
})();

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function useTemplateHoverPreview(previewVideoUrl?: string) {
  const instanceId = useId();
  const [dwelling, setDwelling] = useState(false);
  const [dwellRun, setDwellRun] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const hoveringRef = useRef(false);
  const touchRef = useRef(false);
  const sessionRef = useRef(0);
  const frameReadyRef = useRef(false);
  const playStartedRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const teardownVideo = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch {
    }
  }, []);

  const stopPreview = useCallback((releaseHover = true) => {
    clearTimer();
    if (releaseHover) hoveringRef.current = false;
    sessionRef.current += 1;
    frameReadyRef.current = false;
    playStartedRef.current = false;
    hoverPreviewCoordinator.release(instanceId);
    teardownVideo();
    setDwelling(false);
    setPlaying(false);
    setVideoReady(false);
  }, [clearTimer, instanceId, teardownVideo]);

  const stopFromCoordinator = useCallback(() => {
    stopPreview(true);
  }, [stopPreview]);

  const schedulePreview = useCallback(() => {
    if (!previewVideoUrl || failedUrl === previewVideoUrl) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (hoveringRef.current) return;
    hoveringRef.current = true;
    clearTimer();
    setDwellRun(run => run + 1);
    setDwelling(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      if (!hoveringRef.current || (typeof document !== 'undefined' && document.hidden)) {
        stopPreview(true);
        return;
      }
      hoverPreviewCoordinator.activate(instanceId, stopFromCoordinator);
      sessionRef.current += 1;
      frameReadyRef.current = false;
      playStartedRef.current = false;
      setDwelling(false);
      setVideoReady(false);
      setPlaying(true);
    }, HOVER_PREVIEW_DELAY_MS);
  }, [clearTimer, failedUrl, instanceId, previewVideoUrl, stopFromCoordinator, stopPreview]);

  const onTouchStart = useCallback(() => {
    touchRef.current = true;
    stopPreview(true);
  }, [stopPreview]);

  const onPointerDown = useCallback((event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === 'touch') {
      touchRef.current = true;
      stopPreview(true);
    } else if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
      touchRef.current = false;
    }
  }, [stopPreview]);

  const onCoverPointerEnter = useCallback((event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === 'touch') {
      touchRef.current = true;
      stopPreview(true);
      return;
    }
    if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
      touchRef.current = false;
    } else if (touchRef.current) {
      return;
    }
    schedulePreview();
  }, [schedulePreview, stopPreview]);

  const onCoverMouseEnter = useCallback(() => {
    if (touchRef.current) return;
    schedulePreview();
  }, [schedulePreview]);

  const onCoverLeave = useCallback(() => {
    stopPreview(true);
  }, [stopPreview]);

  useEffect(() => {
    if (!dwelling || typeof window === 'undefined' || typeof document === 'undefined') return;
    const onVisibilityChange = () => {
      if (document.hidden) stopPreview(true);
    };
    const onBlur = () => {
      stopPreview(true);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onBlur);
    };
  }, [dwelling, stopPreview]);

  useEffect(() => {
    if (!playing || !previewVideoUrl) return;
    const video = videoRef.current;
    if (!video) return;
    const session = sessionRef.current;
    video.muted = true;
    video.defaultMuted = true;
    try {
      video.currentTime = 0;
    } catch {
    }
    const maybeShow = () => {
      if (sessionRef.current !== session || !hoveringRef.current) return;
      if (frameReadyRef.current && playStartedRef.current) setVideoReady(true);
    };
    const promise = video.play?.();
    if (promise && typeof promise.then === 'function') {
      promise.then(() => {
        if (sessionRef.current !== session || !hoveringRef.current) {
          teardownVideo();
          return;
        }
        playStartedRef.current = true;
        if (video.readyState >= 2) frameReadyRef.current = true;
        maybeShow();
      }).catch((cause: unknown) => {
        if (sessionRef.current !== session) return;
        const name = cause instanceof Error ? cause.name : '';
        if (name !== 'AbortError') stopPreview(false);
      });
    } else {
      playStartedRef.current = true;
      if (video.readyState >= 2) frameReadyRef.current = true;
      maybeShow();
    }
  }, [playing, previewVideoUrl, stopPreview, teardownVideo]);

  useEffect(() => () => {
    stopPreview(true);
  }, [previewVideoUrl, stopPreview]);

  const activeSession = sessionRef.current;
  const markFrameReady = () => {
    if (sessionRef.current !== activeSession || !hoveringRef.current) return;
    frameReadyRef.current = true;
    if (playStartedRef.current) setVideoReady(true);
  };
  const markPlaying = () => {
    if (sessionRef.current !== activeSession || !hoveringRef.current) return;
    playStartedRef.current = true;
    const video = videoRef.current;
    if (video && video.readyState >= 2) frameReadyRef.current = true;
    if (frameReadyRef.current) setVideoReady(true);
  };
  const handleVideoError = () => {
    if (sessionRef.current !== activeSession) return;
    if (previewVideoUrl) setFailedUrl(previewVideoUrl);
    stopPreview(false);
  };

  const hoverState = videoReady ? 'playing' : playing ? 'loading' : dwelling ? 'dwelling' : undefined;
  const showDwellBar = Boolean(previewVideoUrl) && (dwelling || playing);

  return {
    videoRef,
    playing,
    videoReady,
    dwellRun,
    hoverState,
    showDwellBar,
    onTouchStart,
    onPointerDown,
    onCoverPointerEnter,
    onCoverMouseEnter,
    onCoverLeave,
    markFrameReady,
    markPlaying,
    handleVideoError,
  };
}

export function TemplateTile({template, action}: {template: TemplateCard; action?: ReactNode}) {
  const {t, href, navigate} = useCommunity();
  const detailPath = templateLink(template.id, template.versionNumber);
  const previewVideoUrl = template.previewVideoUrl;
  const preview = useTemplateHoverPreview(previewVideoUrl);

  return <CornerFrame asChild tone="neutral">
    <article className="hub-template-tile">
      <a
        className="hub-template-card"
        data-telemetry-id="hub.card.open"
        href={href(detailPath)}
        onClick={navigate ? event => {
          if (!shouldHandleClientNavigation(event)) return;
          event.preventDefault();
          navigate(detailPath);
        } : undefined}
        onTouchStart={preview.onTouchStart}
        onPointerDown={preview.onPointerDown}
      >
        <div
          className="hub-cover"
          data-hover-preview={preview.hoverState}
          onPointerEnter={preview.onCoverPointerEnter}
          onPointerLeave={preview.onCoverLeave}
          onMouseEnter={preview.onCoverMouseEnter}
          onMouseLeave={preview.onCoverLeave}
        >
          <img src={template.coverUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"/>
          {preview.playing && previewVideoUrl && (
            <video
              ref={preview.videoRef}
              className={preview.videoReady ? 'hub-cover-video hub-cover-video--ready' : 'hub-cover-video'}
              src={previewVideoUrl}
              muted
              loop
              playsInline
              autoPlay
              preload="auto"
              aria-hidden="true"
              tabIndex={-1}
              disablePictureInPicture
              controlsList="nodownload noplaybackrate noremoteplayback"
              onLoadedData={preview.markFrameReady}
              onCanPlay={preview.markFrameReady}
              onPlaying={preview.markPlaying}
              onError={preview.handleVideoError}
            />
          )}
          {preview.showDwellBar && (
            <span
              key={preview.dwellRun}
              className={preview.videoReady ? 'hub-cover-dwell hub-cover-dwell--done' : 'hub-cover-dwell'}
              data-state={preview.videoReady ? 'done' : preview.playing ? 'waiting' : 'dwelling'}
              style={{'--hub-dwell-duration': `${HOVER_PREVIEW_DELAY_MS}ms`} as CSSProperties}
              aria-hidden="true"
            >
              <span className="hub-cover-dwell-fill"/>
            </span>
          )}
          {template.featured && <span className="hub-featured-badge"><Sparkles size={11} aria-hidden="true"/>{t('精选')}</span>}
        </div>
        <div className="hub-card-body">
          <div className="hub-card-title"><h3 title={template.title}>{template.title}</h3><ChevronRight size={16} aria-hidden="true"/></div>
          <div className="hub-card-meta">
            <TypeBadge type={template.projectType}/>
            {template.purpose && <span className="hub-card-category">{t(purposeLabel(template.purpose))}</span>}
            {!!template.favoriteCount && <span className="hub-card-favorites" aria-label={t('收藏数 {0}', [template.favoriteCount])}><Heart size={12} aria-hidden="true"/>{template.favoriteCount}</span>}
            {template.author && <span className="hub-card-author" title={template.author}>{template.author}</span>}
          </div>
        </div>
      </a>
      {action&&<div className="hub-card-actions">{action}</div>}
    </article>
  </CornerFrame>;
}
export function CommunityHeading({action}: {action?: ReactNode} = {}) {
  const {t, headingAction} = useCommunity();
  return <PageHeading title={<span className="hub-wordmark">Motion Hub</span>} description={t('在线查看动效，挑一个模板交给 Agent，在本地继续创作。')} action={action ?? headingAction}/>;
}

type ViewTarget = {href: string; select?: never} | {href?: never; select(): void};
export function CommunityViews({current, catalog, favorites}: {current: 'catalog' | 'favorites'; catalog: ViewTarget; favorites: ViewTarget}) {
  const {t, navigate} = useCommunity();
  const item = (id: 'catalog' | 'favorites', target: ViewTarget, content: ReactNode) => {
    const telemetry = `studio.community.view-${id}`;
    return target.href === undefined
      ? <Button size="sm" variant="ghost" data-telemetry-id={telemetry} aria-pressed={current === id} onClick={target.select}>{content}</Button>
      : <Button size="sm" variant="ghost" data-telemetry-id={telemetry} aria-pressed={current === id} asChild>
        <a data-telemetry-id={telemetry} href={target.href} aria-current={current === id ? 'page' : undefined} onClick={navigate ? event => {
          if (!shouldHandleClientNavigation(event)) return;
          event.preventDefault();
          navigate(target.href);
        } : undefined}>{content}</a>
      </Button>;
  };
  return <ButtonGroup className="hub-filters hub-community-views" variant="segmented" aria-label={t('模板社区视图')}>
    {item('catalog', catalog, <><LayoutGrid size={14} aria-hidden="true"/>{t('全部模板')}</>)}
    {item('favorites', favorites, <><Heart size={14} aria-hidden="true"/>{t('我的收藏')}</>)}
  </ButtonGroup>;
}

export function CatalogLink() {
  const {t, href, navigate} = useCommunity();
  return <a href={href('/templates/')} className="hub-text-link" data-telemetry-id="hub.catalog-link" onClick={navigate ? event => {
    if (!shouldHandleClientNavigation(event)) return;
    event.preventDefault();
    navigate('/templates/');
  } : undefined}>{t('浏览模板')}<ArrowRight size={14}/></a>;
}
export function formatTime(time: number): string {
  return `${Math.floor(time / 60).toString().padStart(2, '0')}:${Math.floor(time % 60).toString().padStart(2, '0')}.${Math.floor(time % 1 * 10)}`;
}
