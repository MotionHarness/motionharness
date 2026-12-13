import {ArrowUpRight, Check, Heart, Sparkles} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {useCommunity} from './context.js';
import {fixedTemplateUrl, styleAgentPrompt} from './handoff.js';
import type {TemplateCard} from './model.js';
import {shouldHandleClientNavigation} from './navigation.js';
import {templateLink} from './routes.js';
import {
  HOVER_PREVIEW_DELAY_MS,
  hoverPreviewCoordinator,
  prefersReducedMotion,
  TypeBadge,
  useTemplateHoverPreview,
} from './shared.js';
import {purposeLabel} from './taxonomy.js';

export {useTemplateHoverPreview} from './shared.js';

function useHeroAutoplayVideo(previewVideoUrl?: string) {
  const [videoReady, setVideoReady] = useState(false);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [pausedByHover, setPausedByHover] = useState(() => hoverPreviewCoordinator.isBusy());
  const [pageHidden, setPageHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const reducedMotion = prefersReducedMotion();
  const canPlay = Boolean(previewVideoUrl) && failedUrl !== previewVideoUrl && !reducedMotion;
  const active = canPlay && !pausedByHover && !pageHidden;

  useEffect(() => hoverPreviewCoordinator.subscribe(setPausedByHover), []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibilityChange = () => setPageHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  useEffect(() => {
    setVideoReady(false);
    const video = videoRef.current;
    if (!video || !previewVideoUrl) return;
    if (video.getAttribute('src') !== previewVideoUrl) {
      video.src = previewVideoUrl;
    }
    return () => {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
      }
    };
  }, [previewVideoUrl]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !canPlay) return;
    video.muted = true;
    video.defaultMuted = true;
    if (video.readyState >= 2) setVideoReady(true);
    if (active) {
      const promise = video.play?.();
      if (promise && typeof promise.then === 'function') {
        promise.then(() => {
          if (video.readyState >= 2) setVideoReady(true);
        }).catch(() => {});
      }
    } else {
      try {
        video.pause();
      } catch {
      }
    }
  }, [active, canPlay, previewVideoUrl]);

  const markReady = useCallback(() => {
    setVideoReady(true);
  }, []);

  const handleError = useCallback(() => {
    if (previewVideoUrl) setFailedUrl(previewVideoUrl);
    setVideoReady(false);
  }, [previewVideoUrl]);

  return {
    videoRef,
    canPlay,
    videoReady,
    markReady,
    handleError,
  };
}

export function TemplateCoverMedia({
  coverUrl,
  previewVideoUrl,
  preview,
  priority = false,
  className = '',
  onImageError,
  children,
}: {
  coverUrl: string;
  previewVideoUrl?: string;
  preview?: ReturnType<typeof useTemplateHoverPreview>;
  priority?: boolean;
  className?: string;
  onImageError?: () => void;
  children?: ReactNode;
}) {
  return (
    <div
      className={className ? `hub-cover hub-web-cover ${className}` : 'hub-cover hub-web-cover'}
      data-hover-preview={preview?.hoverState}
      onPointerEnter={preview?.onCoverPointerEnter}
      onPointerLeave={preview?.onCoverLeave}
      onMouseEnter={preview?.onCoverMouseEnter}
      onMouseLeave={preview?.onCoverLeave}
    >
      <img
        className="hub-cover-backdrop"
        src={coverUrl}
        alt=""
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        referrerPolicy="no-referrer"
        aria-hidden="true"
      />
      <img
        className="hub-cover-image"
        src={coverUrl}
        alt=""
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        referrerPolicy="no-referrer"
        onError={onImageError}
      />
      {preview?.playing && previewVideoUrl && (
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
      {preview?.showDwellBar && (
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
      {children}
    </div>
  );
}

export function CatalogGridCard({
  template,
  rank,
  favoriteSaved = false,
  favoriteCount,
  favoritePending = false,
  favoriteDisabled = false,
  onToggleFavorite,
}: {
  template: TemplateCard;
  rank?: number;
  favoriteSaved?: boolean;
  favoriteCount?: number;
  favoritePending?: boolean;
  favoriteDisabled?: boolean;
  onToggleFavorite?: () => void;
}) {
  const {t, href, navigate} = useCommunity();
  const detailPath = templateLink(template.id, template.versionNumber);
  const preview = useTemplateHoverPreview(template.previewVideoUrl);
  const isPro = template.projectType === 'pro';
  const count = typeof favoriteCount === 'number' ? Math.max(0, favoriteCount) : (template.favoriteCount ?? 0);
  const isFeatured = Boolean(template.featured);
  const editableCount = template.reusable?.editableParams?.length ?? 0;
  const componentCount = template.reusable?.components?.length ?? 0;
  const reusableTag = editableCount > 0
    ? t('{0} 项可调', [editableCount])
    : componentCount > 0
      ? t('{0} 个组件', [componentCount])
      : '';
  const subtitle = [
    template.purpose ? t(purposeLabel(template.purpose)) : '',
    reusableTag,
    template.author ?? '',
  ].filter(Boolean).join(' · ');
  const favoriteLabel = t(favoriteSaved ? '取消收藏' : '收藏模板');
  const favoriteAriaLabel = `${favoriteLabel} (${count})`;

  return (
    <article className="hub-web-grid-tile">
      <a
        className="hub-template-card hub-web-grid-card"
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
        <CornerFrame asChild tone="accent">
          <div className="hub-web-grid-media">
            <TemplateCoverMedia
              coverUrl={template.coverUrl}
              previewVideoUrl={template.previewVideoUrl}
              preview={preview}
              className="hub-web-grid-cover"
            >
              {rank !== undefined && (
                <span className="hub-web-card-rank" aria-hidden="true">
                  {String(rank).padStart(2, '0')}
                </span>
              )}
              {(isPro || isFeatured) && (
                <div className="hub-web-card-badges">
                  {isPro && <span className="hub-web-card-badge hub-web-card-badge--pro">PRO</span>}
                  {isFeatured && (
                    <span className="hub-web-card-badge hub-web-card-badge--featured">
                      {t('精选')}
                    </span>
                  )}
                </div>
              )}
            </TemplateCoverMedia>
          </div>
        </CornerFrame>
        <div className="hub-web-grid-caption">
          <h3 title={template.title}>{template.title}</h3>
          {subtitle && <p className="hub-web-grid-sub" title={subtitle}>{subtitle}</p>}
        </div>
      </a>
      <button
        type="button"
        className={favoriteSaved ? 'hub-web-grid-fav-btn hub-web-grid-fav-btn--saved' : 'hub-web-grid-fav-btn'}
        data-telemetry-id="website.catalog.card.toggle-favorite"
        data-telemetry-template-id={template.id}
        aria-pressed={favoriteSaved}
        aria-label={favoriteAriaLabel}
        title={favoriteLabel}
        disabled={favoriteDisabled || favoritePending || !onToggleFavorite}
        onClick={onToggleFavorite}
      >
        <Heart
          size={14}
          strokeWidth={1.9}
          fill={favoriteSaved ? 'currentColor' : 'none'}
          aria-hidden="true"
        />
        <span
          className={
            count > 0 || favoriteSaved
              ? 'hub-web-grid-fav-count'
              : 'hub-web-grid-fav-count hub-web-grid-fav-count--zero'
          }
        >
          {count}
        </span>
      </button>
    </article>
  );
}

export function SpotlightHeroCard({template}: {template: TemplateCard}) {
  const {t, href, navigate, siteOrigin} = useCommunity();
  const detailPath = templateLink(template.id, template.versionNumber);
  const autoplay = useHeroAutoplayVideo(template.previewVideoUrl);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setCopied(false);
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, [template.id, template.versionId]);

  const handleCopyStyle = useCallback(async () => {
    const link = fixedTemplateUrl(template.id, template.versionNumber, siteOrigin);
    const prompt = styleAgentPrompt(link, t);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard_unavailable');
      await navigator.clipboard.writeText(prompt);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 2500);
    } catch {
      if (navigate) navigate(detailPath);
      else location.assign(href(detailPath));
    }
  }, [detailPath, href, navigate, siteOrigin, t, template.id, template.versionNumber]);

  return (
    <article className="hub-web-hero-tile">
      <a
        className="hub-template-card hub-web-hero-card"
        data-telemetry-id="hub.card.open"
        href={href(detailPath)}
        onClick={navigate ? event => {
          if (!shouldHandleClientNavigation(event)) return;
          event.preventDefault();
          navigate(detailPath);
        } : undefined}
      >
        <TemplateCoverMedia
          coverUrl={template.coverUrl}
          priority
          className="hub-web-hero-cover"
        >
          {autoplay.canPlay && template.previewVideoUrl && (
            <video
              key={template.previewVideoUrl}
              ref={autoplay.videoRef}
              className={autoplay.videoReady ? 'hub-cover-video hub-cover-video--ready' : 'hub-cover-video'}
              src={template.previewVideoUrl}
              muted
              loop
              playsInline
              autoPlay
              preload="auto"
              aria-hidden="true"
              tabIndex={-1}
              disablePictureInPicture
              controlsList="nodownload noplaybackrate noremoteplayback"
              onLoadedData={autoplay.markReady}
              onCanPlay={autoplay.markReady}
              onPlaying={autoplay.markReady}
              onError={autoplay.handleError}
            />
          )}
        </TemplateCoverMedia>
        <div className="hub-web-hero-scrim">
          <div className="hub-web-hero-meta">
            <TypeBadge type={template.projectType}/>
            {template.purpose && <span className="hub-card-category">{t(purposeLabel(template.purpose))}</span>}
            {template.author && <span className="hub-web-hero-author" title={template.author}>{template.author}</span>}
            {!!template.favoriteCount && (
              <span className="hub-card-favorites" aria-label={t('收藏数 {0}', [template.favoriteCount])}>
                <Heart size={11} strokeWidth={1.7} aria-hidden="true"/>{template.favoriteCount}
              </span>
            )}
          </div>
          <h3 className="hub-web-hero-title" title={template.title}>{template.title}</h3>
        </div>
      </a>
      <div className="hub-web-hero-actions">
        <Button
          type="button"
          size="sm"
          data-telemetry-id="website.catalog.hero.copy-style"
          data-telemetry-template-id={template.id}
          className="hub-web-hero-primary"
          onClick={() => void handleCopyStyle()}
        >
          {copied
            ? <Check size={12} strokeWidth={1.8} aria-hidden="true"/>
            : <Sparkles size={12} strokeWidth={1.65} aria-hidden="true"/>}
          <span>{copied ? t('已复制风格提示词') : t('以该风格创作')}</span>
        </Button>
        <Button variant="outline" size="sm" asChild data-telemetry-id="website.catalog.hero.view-detail" className="hub-web-hero-secondary">
          <a
            data-telemetry-id="website.catalog.hero.view-detail"
            href={href(detailPath)}
            onClick={navigate ? event => {
              if (!shouldHandleClientNavigation(event)) return;
              event.preventDefault();
              navigate(detailPath);
            } : undefined}
          >
            <span>{t('查看详情')}</span>
            <ArrowUpRight size={12} strokeWidth={1.65} aria-hidden="true"/>
          </a>
        </Button>
      </div>
    </article>
  );
}

export function SpotlightRailItem({
  template,
  selected,
  onSelect,
}: {
  template: TemplateCard;
  selected: boolean;
  onSelect: () => void;
}) {
  const {t} = useCommunity();

  return (
    <CornerFrame asChild tone={selected ? 'accent' : 'neutral'} active={selected}>
      <article className={selected ? 'hub-web-rail-tile hub-web-rail-tile--active' : 'hub-web-rail-tile'}>
        <button
          type="button"
          className="hub-web-rail-btn"
          data-telemetry-id="website.catalog.spotlight.select"
          data-telemetry-template-id={template.id}
          aria-pressed={selected}
          onClick={onSelect}
        >
          <TemplateCoverMedia
            coverUrl={template.coverUrl}
            priority
            className="hub-web-rail-cover"
          />
          <div className="hub-web-rail-info">
            <div className="hub-web-rail-top">
              <h3 title={template.title}>{template.title}</h3>
              {!!template.favoriteCount && (
                <span className="hub-card-favorites" aria-label={t('收藏数 {0}', [template.favoriteCount])}>
                  <Heart size={11} strokeWidth={1.7} aria-hidden="true"/>{template.favoriteCount}
                </span>
              )}
            </div>
            <div className="hub-web-rail-meta">
              <TypeBadge type={template.projectType}/>
              {template.purpose && <span className="hub-card-category">{t(purposeLabel(template.purpose))}</span>}
              {template.author && <span className="hub-web-rail-author" title={template.author}>{template.author}</span>}
            </div>
          </div>
        </button>
      </article>
    </CornerFrame>
  );
}
