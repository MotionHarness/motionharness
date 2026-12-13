import {useCallback, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode} from 'react';
import {ArrowLeft, Check, Component, Copy, Download, FolderPlus, Heart, Share2, Sparkles} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import {Dialog, DialogContent, DialogDescription, DialogTitle} from '@motionharness/ui/dialog';
import {Textarea} from '@motionharness/ui/textarea';
import {useCommunity} from './context.js';
import {Experience} from './Experience.js';
import {useOperation, useResource} from './hooks.js';
import {HubError, type CommunityClient, type RuntimePreview, type TemplateDetail} from './model.js';
import {shouldHandleClientNavigation} from './navigation.js';
import {templateLink} from './routes.js';
import {componentAgentPrompt, fixedTemplateUrl, installAgentPrompt, styleAgentPrompt, templateAgentPrompt} from './handoff.js';
import {ErrorNotice, Loading, saveDownload, TypeBadge} from './shared.js';
import {purposeLabel, styleLabel} from './taxonomy.js';
import {RelatedTemplates} from './RelatedTemplates.js';

type DetailExtension = (template: TemplateDetail, refresh: () => void, openLogin?: (returnTo?: string) => void) => ReactNode;

export type DetailAccount = {userId?: string; identityKey?: string | number} | null | undefined;

function Detail({client, template, account, renderMeta, renderSecondary, renderExtra, renderFooter, refresh}: {
  client: CommunityClient;
  template: TemplateDetail;
  account: DetailAccount;
  renderMeta?: DetailExtension;
  renderSecondary?: DetailExtension;
  renderExtra?: DetailExtension;
  renderFooter?: DetailExtension;
  refresh: () => void;
}) {
  const {t, siteOrigin, href, navigate, canGoBack, goBack, onFavoriteChange, renderLogin, requestLogin, createLocal} = useCommunity();
  const fixedUrl = fixedTemplateUrl(template.id, template.versionNumber, siteOrigin);
  const detailPath = templateLink(template.id, template.versionNumber);
  const [copied, setCopied] = useState<'style' | 'agent' | 'component' | 'install' | 'share' | null>(null);
  const [clipboardFallback, setClipboardFallback] = useState<string | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [loginReturnTo, setLoginReturnTo] = useState<string | null>(() => new URLSearchParams(location.search).has('error') ? detailPath : null);
  const [favorite, setFavorite] = useState<boolean | null>(null);
  const [runtime, setRuntime] = useState<RuntimePreview | null>(null);
  const operation = useOperation();
  const favorites = useResource(useCallback(async (signal: AbortSignal) => {
    if (!account) return false;
    const rows = await client.favorites({signal});
    if (account.userId && rows.userId !== account.userId) throw new HubError('login_required', 401);
    return rows.items.some(item => item.id === template.id);
  }, [account, client, template.id]));
  const load = useCallback((signal: AbortSignal) => client.experienceRuntime({templateId: template.id, versionId: template.versionId,
    sourceSha256: template.sourceSha256, manifestSha256: template.runtimeManifestSha256, signal}), [client, template]);
  const openLogin = useCallback((returnTo = detailPath) => {
    if (requestLogin) requestLogin();
    else if (renderLogin) setLoginReturnTo(returnTo);
  }, [detailPath, renderLogin, requestLogin]);
  const requireLogin = account === null ? () => openLogin(detailPath) : undefined;

  async function download() {
    if (!account) return;
    setDownloadUrl(null);
    const grant = await operation.run(`download:${template.versionId}`, (signal, idempotencyKey) => client.download({templateId: template.id, versionId: template.versionId, sourceSha256: template.sourceSha256},
      {idempotencyKey, signal}));
    if (grant) {
      setDownloadUrl(grant.url);
      saveDownload(grant.url, template.versionId);
    }
  }
  const initialSaved = favorites.resource.kind === 'ready' && favorites.resource.value;
  const saved = favorite ?? initialSaved;
  const baseFavoriteCount = typeof template.favoriteCount === 'number' ? template.favoriteCount : undefined;
  const favoriteDelta = favorite === null ? 0 : (favorite ? 1 : 0) - (initialSaved ? 1 : 0);
  const favoriteCount = baseFavoriteCount !== undefined ? Math.max(0, baseFavoriteCount + favoriteDelta) : undefined;
  async function toggleFavorite() {
    if (!account) return;
    const next = await operation.run(`favorite:${template.id}:${!saved}`, (signal, idempotencyKey) => client.favorite(template.id, !saved, {idempotencyKey, signal}));
    if (next !== undefined) {
      setFavorite(next);
      const nextCount = baseFavoriteCount !== undefined
        ? Math.max(0, baseFavoriteCount + ((next ? 1 : 0) - (initialSaved ? 1 : 0)))
        : undefined;
      onFavoriteChange?.(template.id, next, nextCount);
    }
  }
  async function copy(kind: 'style' | 'agent' | 'component' | 'install' | 'share', content: string) {
    setCopied(null); setClipboardFallback(null);
    try { await navigator.clipboard.writeText(content); setCopied(kind); }
    catch { setClipboardFallback(content); }
  }
  const coverUrl = template.coverUrl || (runtime ? new URL(runtime.context.cover, runtime.runtimeBase).href : undefined);
  const stylePrompt = styleAgentPrompt(fixedUrl, t);
  const agentPrompt = templateAgentPrompt(fixedUrl, t);
  const componentPrompt = componentAgentPrompt(fixedUrl, t);
  const installPrompt = installAgentPrompt(t);
  const specWidth = runtime?.context.settings.width ?? template.reusable?.width;
  const specHeight = runtime?.context.settings.height ?? template.reusable?.height;
  const specDuration = runtime?.context.settings.duration ?? template.reusable?.duration;
  const specFps = runtime?.context.settings.fps ?? template.reusable?.fps;
  const editableParams = template.reusable?.editableParams ?? [];
  const reusableComponents = template.reusable?.components ?? [];
  const distinctAttribution = template.attribution && template.attribution !== template.author ? template.attribution : '';
  const favoriteLabel = t(saved ? '取消收藏' : '收藏模板');
  const favoriteAriaLabel = favoriteCount ? `${favoriteLabel} (${favoriteCount})` : favoriteLabel;
  const shareLabel = t(copied === 'share' ? '公开链接已复制' : '分享此版本');
  const loginOpen = Boolean(loginReturnTo && account === null && renderLogin);
  const loginHook = account === null ? openLogin : undefined;

  const backLabel = canGoBack ? t('返回') : t('全部模板');
  const onBackClick = (canGoBack && goBack) || navigate ? (event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (!shouldHandleClientNavigation(event)) return;
    event.preventDefault();
    if (canGoBack && goBack) goBack();
    else navigate?.('/templates/');
  } : undefined;
  const linkClick = (path: string) => navigate ? (event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (!shouldHandleClientNavigation(event)) return;
    event.preventDefault();
    navigate(path);
  } : undefined;

  return <><a className="hub-text-link hub-back" data-telemetry-id="hub.detail.back" href={href('/templates/')} onClick={onBackClick}><ArrowLeft size={14}/>{backLabel}</a>
    <div className="hub-detail-layout">
      <div className="hub-detail-stage">
        <CornerFrame className="hub-detail-preview" tone="neutral"><Experience coverUrl={coverUrl} previewVideoUrl={template.previewVideoUrl} title={template.title} load={load} onRuntime={setRuntime} login={requireLogin} disabled={account === undefined}/></CornerFrame>
      </div>
      <div className="hub-detail-sidebar">
      <CornerFrame asChild tone="neutral" surface><aside className="hub-detail-info">
        <div className="hub-detail-header">
          <div className="hub-detail-version"><TypeBadge type={template.projectType}/><span>v{template.versionNumber}</span></div>
          <div className="hub-detail-header-actions">
            <Button variant="outline" size={favoriteCount ? 'lg' : 'icon-lg'} data-telemetry-id="studio.community.detail.toggle-favorite"
              className={favoriteCount ? 'hub-detail-icon-btn hub-detail-favorite-count' : 'hub-detail-icon-btn'}
              aria-label={favoriteAriaLabel} title={favoriteLabel} aria-pressed={saved}
              disabled={operation.pending || account === undefined || (!!account && favorite === null && favorites.resource.kind !== 'ready')}
              onClick={requireLogin ?? (() => void toggleFavorite())}><Heart size={16} fill={saved ? 'currentColor' : 'none'}/>{favoriteCount ? <span>{favoriteCount}</span> : null}</Button>
            <Button variant="outline" size="icon-lg" data-telemetry-id="studio.community.detail.copy-link" className="hub-detail-icon-btn"
              aria-label={shareLabel} title={shareLabel}
              onClick={() => void copy('share', fixedUrl)}>{copied === 'share' ? <Check size={16}/> : <Share2 size={16}/>}</Button>
          </div>
        </div>
        <h1 className="hub-detail-title">{template.title}</h1>
        <div className="hub-detail-meta">
          {template.purpose && <a className="hub-detail-category-link" data-telemetry-id="hub.detail.purpose-link" href={href(`/templates/?purpose=${encodeURIComponent(template.purpose)}`)} onClick={linkClick(`/templates/?purpose=${encodeURIComponent(template.purpose)}`)}>{t(purposeLabel(template.purpose))}</a>}
          {template.styles?.map(style => <a key={style} className="hub-detail-category-link hub-detail-style-link" data-telemetry-id="hub.detail.style-link" href={href(`/templates/?styles=${encodeURIComponent(style)}`)} onClick={linkClick(`/templates/?styles=${encodeURIComponent(style)}`)}>{t(styleLabel(style))}</a>)}
          {renderMeta?.(template, refresh, loginHook)}
          {template.author && <span>{template.author}</span>}
          <span>{template.license}</span>
          <code>{template.versionId}</code>
          {specWidth && specHeight && <span>{specWidth} × {specHeight}</span>}
          {specDuration && specFps && <span>{t('{0} 秒 · {1} fps', [specDuration, specFps])}</span>}
        </div>
        {template.description && <p className="hub-description">{template.description}</p>}
        {(editableParams.length > 0 || reusableComponents.length > 0) && <div className="hub-detail-reusable">
          {editableParams.length > 0 && <div className="hub-detail-reusable-group">
            <span className="hub-detail-reusable-label">{t('可编辑项')}</span>
            <ul className="hub-detail-reusable-tags">
              {editableParams.map(param => <li key={param} className="hub-detail-reusable-tag">{param}</li>)}
            </ul>
          </div>}
          {reusableComponents.length > 0 && <div className="hub-detail-reusable-group">
            <span className="hub-detail-reusable-label">{t('包含组件')}</span>
            <ul className="hub-detail-reusable-tags">
              {reusableComponents.map(name => <li key={name} className="hub-detail-reusable-tag">{name}</li>)}
            </ul>
          </div>}
        </div>}
        {(distinctAttribution || template.externalSourceUrl) && <div className="hub-detail-credits">
          {distinctAttribution && <p className="hub-muted">{t(template.author ? '素材署名' : '署名')}：{distinctAttribution}</p>}
          {template.externalSourceUrl && <p className="hub-muted">{t('外部来源链接')}：<a href={template.externalSourceUrl} target="_blank" rel="noopener noreferrer">{template.externalSourceUrl}</a></p>}
        </div>}
        {template.latestVersionId && template.latestVersionId !== template.versionId && <p className="hub-muted">{t('此模板已有新版本。')} <a data-telemetry-id="studio.community.detail.view-latest" href={href(templateLink(template.id))} onClick={linkClick(templateLink(template.id))}>{t('查看最新版本')}</a></p>}
        <div className="hub-detail-actions">
          <Button data-telemetry-id="studio.community.detail.copy-style" className="hub-button hub-detail-primary" onClick={() => void copy('style', stylePrompt)}>
            {copied === 'style' ? <Check size={16}/> : <Sparkles size={16}/>}{t(copied === 'style' ? '已复制风格提示词' : '以该风格继续创作')}
          </Button>
          <div className="hub-detail-secondary-row">
            {renderSecondary?.(template, refresh, loginHook)}
            <div className="hub-detail-import-menu">
              <Button variant="outline" data-telemetry-id="studio.community.detail.copy-agent" className="hub-button" onClick={() => void copy('agent', agentPrompt)}>
                {copied === 'agent' ? <Check size={16}/> : <Copy size={16}/>}{t(copied === 'agent' ? '已复制建工程提示词' : '使用该模板建立工程')}
              </Button>
              <div className="hub-detail-import-popover-bridge">
                <CornerFrame asChild tone="neutral" surface>
                  <div className="hub-detail-import-popover">
                    <Button variant="ghost" data-telemetry-id="studio.community.detail.download" className="hub-button hub-download" disabled={operation.pending || account === undefined} onClick={requireLogin ?? (() => void download())}>
                      <Download size={15}/>{t('下载原始模板')} <span>.vmg</span>
                    </Button>
                  </div>
                </CornerFrame>
              </div>
            </div>
            <Button variant="outline" data-telemetry-id="studio.community.detail.copy-component" className="hub-button" onClick={() => void copy('component', componentPrompt)}>
              {copied === 'component' ? <Check size={16}/> : <Component size={16}/>}{t(copied === 'component' ? '已复制组件提示词' : '复用其中组件')}
            </Button>
          </div>
          {!createLocal && (copied === 'style' || copied === 'agent' || copied === 'component' || copied === 'install') && <p className="hub-detail-install-hint" role="status">
            <span>{t('已复制，粘贴到 Claude Code / Codex 即可开始。尚未安装 MotionHarness？')}</span>
            <span className="hub-detail-install-links">
              <button type="button" data-telemetry-id="studio.community.detail.copy-install" className="hub-detail-inline-action" onClick={() => void copy('install', installPrompt)}>
                {t(copied === 'install' ? '已复制安装指令' : '复制安装指令')}
              </button>
              <a href={href('/guide/#install')}>{t('安装指南')}</a>
            </span>
          </p>}
          {createLocal && <Button variant="outline" data-telemetry-id="studio.community.detail.create-local" className="hub-button" onClick={() => createLocal({link: fixedUrl, versionId: template.versionId})}>
            <FolderPlus size={16}/>{t('创建本地工程并打开…')}
          </Button>}
        </div>
        {clipboardFallback && <label className="hub-clipboard-fallback">{t('浏览器未能复制，请手动复制以下内容。')}<Textarea data-telemetry-id="studio.community.detail.clipboard-fallback" readOnly value={clipboardFallback} onFocus={event => event.target.select()}/></label>}
        {downloadUrl && <p className="hub-muted" role="status">{t('下载链接已准备好。')} <a href={downloadUrl} rel="noreferrer" referrerPolicy="no-referrer">{t('重新打开下载')}</a></p>}
        {account && favorites.resource.kind === 'error' && <ErrorNotice error={favorites.resource.error} retry={favorites.reload}/>}
        {operation.error != null && <ErrorNotice error={operation.error}/>}
        {renderExtra?.(template, refresh, loginHook)}
      </aside></CornerFrame>
      <CornerFrame asChild tone="neutral" surface><ol className="hub-detail-steps" aria-label={t('使用步骤')}>
        <li><span>1</span>{t('复制风格提示词')}</li>
        <li><span>2</span>{t('粘贴到 Claude Code / Codex')}</li>
        <li><span>3</span>{t('说出你想创作的内容')}</li>
      </ol></CornerFrame>
      </div>
    </div>
    <RelatedTemplates client={client} currentId={template.id} purpose={template.purpose} styles={template.styles}/>
    {renderFooter?.(template, refresh, loginHook)}
    {renderLogin && <Dialog open={loginOpen} onOpenChange={open => { if (!open) setLoginReturnTo(null); }}>
      <CornerFrame asChild tone="neutral" surface><DialogContent className="hub-login-dialog" closeLabel={t('关闭')}>
        <DialogTitle className="sr-only">{t('登录后继续')}</DialogTitle>
        <DialogDescription className="sr-only">{t('登录你的 MotionHarness 账户以继续操作。')}</DialogDescription>
        {loginReturnTo && renderLogin(loginReturnTo)}
      </DialogContent></CornerFrame>
    </Dialog>}</>;
}

export function DetailPage({client, templateId, versionId, account, renderMeta, renderSecondary, renderExtra, renderFooter}: {
  client: CommunityClient;
  templateId: string;
  versionId?: string;
  account: DetailAccount;
  renderMeta?: DetailExtension;
  renderSecondary?: DetailExtension;
  renderExtra?: DetailExtension;
  renderFooter?: DetailExtension;
}) {
  const {onViewReady} = useCommunity();
  const {resource, reload} = useResource(useCallback((signal: AbortSignal) => client.template({templateId, versionId, signal}), [client, templateId, versionId]));
  useLayoutEffect(() => {
    if (resource.kind !== 'loading') onViewReady?.();
  }, [resource.kind, onViewReady]);
  const accountIdentity = account === undefined ? undefined : JSON.stringify([account?.userId ?? null, account?.identityKey ?? null]);
  const settledAccount = useRef<string | undefined>(accountIdentity);
  const accountEpoch = useRef(0);
  if (accountIdentity !== undefined) {
    if (settledAccount.current !== undefined && settledAccount.current !== accountIdentity) {
      accountEpoch.current += 1;
    }
    settledAccount.current = accountIdentity;
  }
  if (resource.kind === 'loading') return <Loading/>;
  if (resource.kind === 'error') return <ErrorNotice error={resource.error} retry={reload}/>;
  return <Detail key={`${resource.value.versionId}:${accountEpoch.current}`} client={client} template={resource.value} account={account} renderMeta={renderMeta} renderSecondary={renderSecondary} renderExtra={renderExtra} renderFooter={renderFooter} refresh={reload}/>;
}
