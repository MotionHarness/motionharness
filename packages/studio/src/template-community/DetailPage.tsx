import {useCallback, useState} from 'react';
import {ArrowLeft, Bookmark, Check, Copy, Download, FolderPlus, LogIn, Share2} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import {Textarea} from '@motionharness/ui/textarea';
import {useCommunity} from './context.js';
import {Experience} from './Experience.js';
import {useOperation, useResource} from './hooks.js';
import {HubError, type CommunityClient, type RuntimePreview, type TemplateDetail} from './model.js';
import {templateLink} from './routes.js';
import {fixedTemplateUrl, templateAgentPrompt} from './handoff.js';
import {ErrorNotice, Loading, saveDownload, TypeBadge} from './shared.js';
import type {ReactNode} from 'react';

type DetailExtension = (template: TemplateDetail, refresh: () => void) => ReactNode;

/** undefined while the session loads; null when signed out. */
export type DetailAccount = {userId?: string; identityKey?: string | number} | null | undefined;

function Detail({client, template, account, renderSecondary, renderExtra, refresh}: {client: CommunityClient; template: TemplateDetail; account: DetailAccount; renderSecondary?: DetailExtension; renderExtra?: DetailExtension; refresh: () => void}) {
  const {t, siteOrigin, href, renderLogin, requestLogin, createLocal} = useCommunity();
  const fixedUrl = fixedTemplateUrl(template.id, template.versionNumber, siteOrigin);
  const [copied, setCopied] = useState<'agent' | 'share' | null>(null);
  const [clipboardFallback, setClipboardFallback] = useState<string | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);
  const [login, setLogin] = useState(() => new URLSearchParams(location.search).has('error'));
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
  const requireLogin = account === null ? requestLogin ?? (() => setLogin(true)) : undefined;
  if (login && account === null && renderLogin) {
    return <><Button variant="link" data-telemetry-id="studio.community.detail.back-from-login" className="hub-text-link hub-back" onClick={() => setLogin(false)}><ArrowLeft size={14}/>{t('返回模板详情')}</Button>
      {renderLogin(templateLink(template.id, template.versionNumber))}</>;
  }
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
  const saved = favorite ?? (favorites.resource.kind === 'ready' && favorites.resource.value);
  async function toggleFavorite() {
    if (!account) return;
    const next = await operation.run(`favorite:${template.id}:${!saved}`, (signal, idempotencyKey) => client.favorite(template.id, !saved, {idempotencyKey, signal}));
    if (next !== undefined) setFavorite(next);
  }
  async function copy(kind: 'agent' | 'share', content: string) {
    setCopied(null); setClipboardFallback(null);
    try { await navigator.clipboard.writeText(content); setCopied(kind); }
    catch { setClipboardFallback(content); }
  }
  const coverUrl = template.coverUrl || (runtime ? new URL(runtime.context.cover, runtime.runtimeBase).href : undefined);
  const agentPrompt = templateAgentPrompt(fixedUrl, t);
  const distinctAttribution = template.attribution && template.attribution !== template.author ? template.attribution : '';
  const favoriteLabel = t(saved ? '取消收藏' : '收藏模板');
  const shareLabel = t(copied === 'share' ? '公开链接已复制' : '分享此版本');

  return <><a className="hub-text-link hub-back" href={href('/templates/')}><ArrowLeft size={14}/>{t('全部模板')}</a>
    <div className="hub-detail-layout"><CornerFrame className="hub-detail-preview" tone="neutral"><Experience coverUrl={coverUrl} title={template.title} load={load} onRuntime={setRuntime} login={requireLogin} disabled={account === undefined}/></CornerFrame>
      <CornerFrame asChild tone="neutral" surface><aside className="hub-detail-info">
        <div className="hub-detail-header">
          <div className="hub-detail-version"><TypeBadge type={template.projectType}/><span>v{template.versionNumber}</span></div>
          <div className="hub-detail-header-actions">
            <Button variant="ghost" size="icon-sm" data-telemetry-id="studio.community.detail.toggle-favorite" className="hub-detail-icon-btn"
              aria-label={favoriteLabel} title={favoriteLabel} aria-pressed={saved}
              disabled={operation.pending || account === undefined || (!!account && favorite === null && favorites.resource.kind !== 'ready')}
              onClick={requireLogin ?? (() => void toggleFavorite())}><Bookmark size={15} fill={saved ? 'currentColor' : 'none'}/></Button>
            <Button variant="ghost" size="icon-sm" data-telemetry-id="studio.community.detail.copy-link" className="hub-detail-icon-btn"
              aria-label={shareLabel} title={shareLabel}
              onClick={() => void copy('share', fixedUrl)}>{copied === 'share' ? <Check size={15}/> : <Share2 size={15}/>}</Button>
          </div>
        </div>
        <h1 className="hub-detail-title">{template.title}</h1>
        <div className="hub-detail-meta">
          {template.author && <span>{template.author}</span>}
          <span>{template.license}</span>
          <code>{template.versionId}</code>
          {runtime && <><span>{runtime.context.settings.width} × {runtime.context.settings.height}</span>
            <span>{t('{0} 秒 · {1} fps', [runtime.context.settings.duration, runtime.context.settings.fps])}</span></>}
        </div>
        {template.description && <p className="hub-description">{template.description}</p>}
        {(distinctAttribution || template.externalSourceUrl) && <div className="hub-detail-credits">
          {distinctAttribution && <p className="hub-muted">{t(template.author ? '素材署名' : '署名')}：{distinctAttribution}</p>}
          {template.externalSourceUrl && <p className="hub-muted">{t('外部来源链接')}：<a href={template.externalSourceUrl} target="_blank" rel="noopener noreferrer">{template.externalSourceUrl}</a></p>}
        </div>}
        {template.latestVersionId && template.latestVersionId !== template.versionId && <p className="hub-muted">{t('此模板已有新版本。')} <a href={href(templateLink(template.id))}>{t('查看最新版本')}</a></p>}
        <div className="hub-detail-actions">
          <Button data-telemetry-id="studio.community.detail.copy-agent" className="hub-button hub-detail-primary" onClick={() => void copy('agent', agentPrompt)}>
            {copied === 'agent' ? <Check size={16}/> : <Copy size={16}/>}{t(copied === 'agent' ? '已复制给 Agent' : '复制给 Agent')}
          </Button>
          {renderSecondary?.(template, refresh)}
          {createLocal && <Button variant="outline" data-telemetry-id="studio.community.detail.create-local" className="hub-button" onClick={() => createLocal({link: fixedUrl, versionId: template.versionId})}>
            <FolderPlus size={16}/>{t('创建本地工程并打开…')}
          </Button>}
          <Button variant="outline" data-telemetry-id="studio.community.detail.download" className="hub-button hub-download" disabled={operation.pending || account === undefined} onClick={requireLogin ?? (() => void download())}>
            {requireLogin ? <LogIn size={15}/> : <Download size={15}/>}{t(requireLogin ? '登录后下载' : '下载原始模板')} <span>.vmg</span>
          </Button>
        </div>
        {clipboardFallback && <label className="hub-clipboard-fallback">{t('浏览器未能复制，请手动复制以下内容。')}<Textarea data-telemetry-id="studio.community.detail.clipboard-fallback" readOnly value={clipboardFallback} onFocus={event => event.target.select()}/></label>}
        {downloadUrl && <p className="hub-muted" role="status">{t('下载链接已准备好。')} <a href={downloadUrl} rel="noreferrer" referrerPolicy="no-referrer">{t('重新打开下载')}</a></p>}
        {account && favorites.resource.kind === 'error' && <ErrorNotice error={favorites.resource.error} retry={favorites.reload}/>}
        {operation.error != null && <ErrorNotice error={operation.error}/>}
        {renderExtra?.(template, refresh)}
      </aside></CornerFrame>
    </div></>;
}

/** `renderSecondary` places a host action right below the primary Agent handoff; `renderExtra` appends host tools at the bottom. */
export function DetailPage({client, templateId, versionId, account, renderSecondary, renderExtra}: {client: CommunityClient; templateId: string; versionId?: string; account: DetailAccount; renderSecondary?: DetailExtension; renderExtra?: DetailExtension}) {
  const {resource, reload} = useResource(useCallback((signal: AbortSignal) => client.template({templateId, versionId, signal}), [client, templateId, versionId]));
  if (resource.kind === 'loading') return <Loading/>;
  if (resource.kind === 'error') return <ErrorNotice error={resource.error} retry={reload}/>;
  return <Detail key={JSON.stringify([resource.value.versionId, account?.userId ?? null, account?.identityKey ?? null])} client={client} template={resource.value} account={account} renderSecondary={renderSecondary} renderExtra={renderExtra} refresh={reload}/>;
}
