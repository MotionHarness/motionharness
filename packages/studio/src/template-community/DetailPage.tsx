import {useCallback, useState} from 'react';
import {ArrowLeft, Bookmark, Check, Copy, Download, FolderPlus, LogIn, Share2} from 'lucide-react';
import {useCommunity} from './context.js';
import {Experience} from './Experience.js';
import {useOperation, useResource} from './hooks.js';
import {HubError, type HubClient, type RuntimePreview, type TemplateDetail} from './model.js';
import {templateLink} from './routes.js';
import {fixedTemplateUrl, openTemplateInStudioCommand, readTemplateRequest, storeTemplateRequest, templateAgentPrompt} from './handoff.js';
import {ErrorNotice, Loading, saveDownload, TypeBadge} from './shared.js';
import {Withdrawal} from './Withdrawal.js';

/** undefined while the session loads; null when signed out. */
export type DetailAccount = {csrfToken?: string; userId?: string; identityKey?: string | number} | null | undefined;

function Detail({client, template, account, adminCsrfToken, refresh}: {client: HubClient; template: TemplateDetail; account: DetailAccount; adminCsrfToken?: string; refresh: () => void}) {
  const {t, siteOrigin, href, renderLogin, requestLogin, createLocal, readRequirements, saveRequirements} = useCommunity();
  const fixedUrl = fixedTemplateUrl(template.id, template.versionId, siteOrigin);
  const [request, setRequest] = useState(() => readRequirements ? readRequirements(fixedUrl) ?? '' : readTemplateRequest(fixedUrl));
  const [copied, setCopied] = useState<'agent' | 'share' | 'command' | null>(null);
  const [clipboardFallback, setClipboardFallback] = useState<string | null>(null);
  const [local, setLocal] = useState(false);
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
    return <><button data-telemetry-id="studio.community.detail.back-from-login" className="hub-text-link hub-back" onClick={() => setLogin(false)}><ArrowLeft size={14}/>{t('返回模板详情')}</button>
      {renderLogin(templateLink(template.id, template.versionId))}</>;
  }
  async function download() {
    if (!account) return;
    setDownloadUrl(null);
    const grant = await operation.run(`download:${template.versionId}`, (signal, idempotencyKey) => client.download({templateId: template.id, versionId: template.versionId, sourceSha256: template.sourceSha256},
      {csrfToken: account.csrfToken, idempotencyKey, signal}));
    if (grant) {
      setDownloadUrl(grant.url);
      saveDownload(grant.url, template.versionId);
    }
  }
  const saved = favorite ?? (favorites.resource.kind === 'ready' && favorites.resource.value);
  async function toggleFavorite() {
    if (!account) return;
    const next = await operation.run(`favorite:${template.id}:${!saved}`, (signal, idempotencyKey) => client.favorite(template.id, !saved, {csrfToken: account.csrfToken, idempotencyKey, signal}));
    if (next !== undefined) setFavorite(next);
  }
  async function copy(kind: 'agent' | 'share' | 'command', content: string) {
    setCopied(null); setClipboardFallback(null);
    try { await navigator.clipboard.writeText(content); setCopied(kind); }
    catch { setClipboardFallback(content); }
  }
  async function removeSource() {
    if (!adminCsrfToken) return;
    const result = await operation.run(`remove-source:${template.versionId}`, async (signal, idempotencyKey) => {
      await client.removeExternalSource(template.versionId, {csrfToken: adminCsrfToken, idempotencyKey, signal});
      return true;
    });
    if (result) refresh();
  }
  const coverUrl = template.coverUrl || (runtime ? new URL(runtime.context.cover, runtime.runtimeBase).href : undefined);
  const powershell = /windows/i.test(navigator.userAgent);
  const command = openTemplateInStudioCommand(fixedUrl, request, powershell);
  const agentPrompt = templateAgentPrompt(fixedUrl, request, t);
  function openLocal() {
    if (createLocal) createLocal({link: fixedUrl, requirements: request});
    else setLocal(value => !value);
  }
  return <><a className="hub-text-link hub-back" href={href('/templates/')}><ArrowLeft size={14}/>{t('全部模板')}</a>
    <div className="hub-detail-layout"><div className="hub-detail-preview"><Experience coverUrl={coverUrl} title={template.title} load={load} onRuntime={setRuntime} login={requireLogin} disabled={account === undefined}/></div>
      <aside className="hub-detail-info"><div className="hub-detail-version"><TypeBadge type={template.projectType}/><span>v{template.versionNumber}</span></div>
        <h1>{template.title}</h1>{template.author && <p className="hub-author">{t('作者')} <strong>{template.author}</strong></p>}<p className="hub-description">{template.description}</p>
        <dl className="hub-facts"><div><dt>{t('固定版本')}</dt><dd><code>{template.versionId}</code></dd></div>
          {runtime && <><div><dt>{t('画面尺寸')}</dt><dd>{runtime.context.settings.width} × {runtime.context.settings.height}</dd></div>
            <div><dt>{t('时长与帧率')}</dt><dd>{t('{0} 秒 · {1} fps', [runtime.context.settings.duration, runtime.context.settings.fps])}</dd></div></>}
          <div><dt>{t('许可')}</dt><dd>{template.license}</dd></div><div><dt>{t('署名')}</dt><dd>{template.attribution || template.author}</dd></div>
          {template.externalSourceUrl && <div><dt>{t('外部来源链接')}</dt><dd><a href={template.externalSourceUrl} target="_blank" rel="noopener noreferrer">{template.externalSourceUrl}</a></dd></div>}
        </dl>
        {template.latestVersionId && template.latestVersionId !== template.versionId && <p className="hub-muted">{t('此模板已有新版本。')} <a href={href(templateLink(template.id, template.latestVersionId))}>{t('查看最新版本')}</a></p>}
        <label className="hub-template-request">{t('你想怎么改？')}<textarea data-telemetry-id="studio.community.detail.requirements" maxLength={4000} value={request} rows={3} onChange={event => {
          const value = event.target.value;
          setRequest(value);
          if (saveRequirements) saveRequirements(fixedUrl, value);
          else storeTemplateRequest(fixedUrl, value);
          setCopied(null);
        }}/></label>
        <button data-telemetry-id="studio.community.detail.copy-agent" className="hub-button hub-button-primary hub-download" onClick={() => void copy('agent', agentPrompt)}>{copied === 'agent' ? <Check size={16}/> : <Copy size={16}/>} {t(copied === 'agent' ? '已复制给 Agent' : '复制给 Agent')}</button>
        <p className="hub-local-note">{t('新建一个 Agent 会话，再粘贴。Agent 会在独立的新目录里创建工程。')}</p>
        <button data-telemetry-id="studio.community.detail.create-local" className="hub-button" aria-expanded={createLocal ? undefined : local} onClick={openLocal}><FolderPlus size={16}/>{t('创建本地工程并打开…')}</button>
        {local && <div className="hub-local-create">
          <p className="hub-local-note">{t('在 {0} 运行这条命令，然后在本地 Studio 中选择一个独立的新目录。', [powershell ? 'PowerShell' : t('终端')])}</p>
          <p className="hub-local-note">{t('如需登录，请在本地 Studio 授权。官网登录不会授予本机权限。')}</p>
          <button data-telemetry-id="studio.community.detail.copy-command" className="hub-button" onClick={() => void copy('command', command)}><Copy size={15}/>{t(copied === 'command' ? '命令已复制' : '复制打开 Studio 命令')}</button>
          <a className="hub-text-link" href={href('/guide/#install')}>{t('安装或更新 MotionHarness')}</a>
        </div>}
        {clipboardFallback && <label className="hub-template-request">{t('浏览器未能复制，请手动复制以下内容。')}<textarea data-telemetry-id="studio.community.detail.clipboard-fallback" readOnly value={clipboardFallback} onFocus={event => event.target.select()}/></label>}
        <button data-telemetry-id="studio.community.detail.toggle-favorite" className="hub-button hub-share" aria-pressed={saved} disabled={operation.pending || account === undefined || (!!account && favorite === null && favorites.resource.kind !== 'ready')} onClick={requireLogin ?? (() => void toggleFavorite())}><Bookmark size={15}/>{t(saved ? '取消收藏' : '收藏模板')}</button>
        {account && favorites.resource.kind === 'error' && <ErrorNotice error={favorites.resource.error} retry={favorites.reload}/>}
        <details className="hub-template-more"><summary>{t('更多操作')}</summary>
          <button data-telemetry-id="studio.community.detail.download" className="hub-button" disabled={operation.pending || account === undefined} onClick={requireLogin ?? (() => void download())}>{requireLogin ? <LogIn size={15}/> : <Download size={15}/>} {t(requireLogin ? '登录后下载' : '下载原始模板')} <span>.vmg</span></button>
          <button data-telemetry-id="studio.community.detail.copy-link" className="hub-button hub-share" onClick={() => void copy('share', fixedUrl)}>{copied === 'share' ? <Check size={15}/> : <Share2 size={15}/>} {t(copied === 'share' ? '公开链接已复制' : '分享此版本')}</button>
          {downloadUrl && <p className="hub-muted" role="status">{t('下载链接已准备好。')} <a href={downloadUrl} rel="noreferrer" referrerPolicy="no-referrer">{t('重新打开下载')}</a></p>}
        </details>
        {operation.error != null && <ErrorNotice error={operation.error}/>}
        {adminCsrfToken && template.externalSourceUrl && <details className="hub-template-more"><summary>{t('管理外部来源链接')}</summary>
          <p className="hub-muted">{t('只撤下此版本的链接，模板与其他版本继续公开。')}</p>
          <button data-telemetry-id="studio.community.detail.remove-external-source" className="hub-button hub-danger" disabled={operation.pending} onClick={() => void removeSource()}>{t('撤下此版本的链接')}</button>
        </details>}
        {adminCsrfToken && <Withdrawal client={client} templateId={template.id} csrfToken={adminCsrfToken}/>}
      </aside>
    </div></>;
}

export function DetailPage({client, templateId, versionId, account, adminCsrfToken}: {client: HubClient; templateId: string; versionId?: string; account: DetailAccount; adminCsrfToken?: string}) {
  const {resource, reload} = useResource(useCallback((signal: AbortSignal) => client.template({templateId, versionId, signal}), [client, templateId, versionId]));
  if (resource.kind === 'loading') return <Loading/>;
  if (resource.kind === 'error') return <ErrorNotice error={resource.error} retry={reload}/>;
  return <Detail key={JSON.stringify([resource.value.versionId, account?.userId ?? account?.csrfToken ?? null, account?.identityKey ?? null])} client={client} template={resource.value} account={account} adminCsrfToken={adminCsrfToken} refresh={reload}/>;
}
