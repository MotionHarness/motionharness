import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowLeft, ArrowUpRight, ClipboardCopy, Heart, Play, Search, Download } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { Input } from '@motionharness/ui/input';
import { Textarea } from '@motionharness/ui/textarea';
import { createTemplateExperience, type TemplatePreviewState } from '@motionharness/core/template-preview';
import { readTemplateRuntime } from '@motionharness/project-format';
import {
  clipboardText, emptyHandoff, errorText, localUrl, templateLink, webUrl,
  type AccountScope, type Catalog, type Copy, type Handoff, type HomeRequest, type Template,
} from './studio-home-client.js';

type RuntimeGrant = {manifest: unknown; manifestSha256: string; baseUrl:string; entryUrl:string};
const initialPreview: TemplatePreviewState = {ready:false,playing:false,revision:0,time:0};
const noop = () => () => {};

function Playback({grant, template, copy, stop}: {grant: RuntimeGrant; template: Template; copy: Copy; stop():void}) {
  const container = useRef<HTMLDivElement>(null);
  const [controller, setController] = useState<ReturnType<typeof createTemplateExperience>>();
  const [error, setError] = useState('');
  const [duration, setDuration] = useState(0);
  useEffect(() => {
    try {
      if (!template.version.manifestSha256 || template.version.manifestSha256 !== grant.manifestSha256 ||
          !/^[0-9a-f]{64}$/.test(grant.manifestSha256)) throw new Error(copy('预览版本校验失败。','The preview does not match this version.'));
      const base = webUrl(grant.baseUrl);
      if (!base || new URL(base).origin === location.origin) throw new Error(copy('预览来源无效。','Invalid preview origin.'));
      const {files:_files, ...runtime} = readTemplateRuntime(grant.manifest, {sourceSha256: template.version.sourceSha256});
      if (new URL(runtime.entry, base).href !== grant.entryUrl) throw new Error(copy('预览入口校验失败。','The preview entry did not match.'));
      const experience = createTemplateExperience({container: container.current!, runtime, runtimeBase:base,
        versionId:template.version.id, manifestSha256:grant.manifestSha256, fit:'contain'});
      setDuration(runtime.settings.duration);
      setController(experience);
      return () => experience.dispose();
    } catch (cause) {setError(errorText(cause));}
  }, [grant, template]);
  const state = useSyncExternalStore(controller?.subscribe ?? noop, controller?.getSnapshot ?? (() => initialPreview));
  return <>
    <div className="home-preview-surface" ref={container}/>
    {(error || state.error) && <p role="alert">{error || state.error}</p>}
    {!error && !state.ready && <p role="status">{copy('正在准备画面…','Preparing preview…')}</p>}
    <div className="home-actions">
      <Button data-telemetry-id="studio.home.library.playback-toggle" disabled={!state.ready} onClick={() => state.playing ? controller?.pause() : controller?.play()}>{state.playing ? copy('暂停','Pause') : copy('播放','Play')}</Button>
      <input data-telemetry-id="studio.home.library.playback-seek" type="range" min={0} max={duration} step={0.01} value={state.time} disabled={!state.ready}
        aria-label={copy('预览时间','Preview time')} onChange={event => controller?.seek(Number(event.target.value))}/>
      <output>{state.time.toFixed(2)} / {duration.toFixed(2)} s</output>
      <Button data-telemetry-id="studio.home.library.playback-close" variant="ghost" onClick={stop}>{copy('结束预览','Close preview')}</Button>
    </div>
  </>;
}

export function Library({request, copy, hubUrl, mode, scope, scopeNow, requireAccount, handoff, saveHandoff}: {
  request:HomeRequest; copy:Copy; hubUrl:string; mode:'community'|'favorites'; scope:AccountScope; scopeNow():AccountScope;
  requireAccount():void; handoff:Handoff; saveHandoff(value:Handoff):void;
}) {
  const [catalog,setCatalog] = useState<Catalog>();
  const [favoriteItems,setFavoriteItems] = useState<Template[]>();
  const [unavailable,setUnavailable] = useState<string[]>([]);
  const [favoritesGeneration,setFavoritesGeneration] = useState(-1);
  const favorites = favoritesGeneration===scope.generation ? favoriteItems : undefined;
  const [query,setQuery] = useState('');
  const [search,setSearch] = useState('');
  const [catalogError,setCatalogError] = useState('');
  const [catalogPending,setCatalogPending] = useState(false);
  const [favoriteError,setFavoriteError] = useState('');
  const [template,setTemplate] = useState<Template>();
  const [detailError,setDetailError] = useState('');
  const [retry,setRetry] = useState(0);
  const [creating,setCreating] = useState(false);
  const [action,setAction] = useState('');
  const [notice,setNotice] = useState('');
  const [actionError,setActionError] = useState('');
  const [created,setCreated] = useState<{directory:string;instructions:string}>();
  const [grant,setGrant] = useState<{runtime:RuntimeGrant; scope:AccountScope}>();
  const alive = useRef(true);
  const busy = useRef(false);
  const generation = useRef(0);
  const subject = (previous: AccountScope) => previous.generation === scopeNow().generation && previous.accountId === scopeNow().accountId;
  const detailId = useRef('');
  detailId.current = handoff.templateId+'/'+handoff.versionId;
  useEffect(() => {alive.current = true; return () => {alive.current = false;};}, []);
  useEffect(() => {
    if (mode !== 'community') return;
    const controller = new AbortController();
    ++generation.current;setCatalog(undefined);setCatalogError('');setCatalogPending(true);
    void request<Catalog>('hub/catalog',{query:search},controller.signal).then(value => {if (!controller.signal.aborted) setCatalog(value);}, error => {
      if (!controller.signal.aborted) setCatalogError(errorText(error));
    }).finally(() => {if (!controller.signal.aborted) setCatalogPending(false);});
    return () => controller.abort();
  }, [request,mode,search,retry]);
  useEffect(() => {
    setFavoriteItems(undefined);setFavoriteError('');setUnavailable([]);
    if (!scope.accountId) return;
    const controller = new AbortController(), captured = scope;
    void request<Catalog & {userId?:string; unavailableTemplateIds?:string[]}>('hub/favorites',{accountId:scope.accountId,credentialId:scope.credentialId},controller.signal).then(value => {
      if (!controller.signal.aborted && subject(captured) && (!value.userId||value.userId===captured.accountId)) {setFavoritesGeneration(captured.generation);setFavoriteItems(value.items);setUnavailable(value.unavailableTemplateIds??[]);}
    }, error => {if (!controller.signal.aborted && subject(captured)) setFavoriteError(errorText(error));});
    return () => controller.abort();
  }, [request,scope.accountId,scope.generation,retry]);
  useEffect(() => {
    setTemplate(undefined);setDetailError('');setActionError('');setNotice('');setCreated(undefined);setGrant(undefined);setCreating(false);
    if (!handoff.templateId || !handoff.versionId) return;
    const controller = new AbortController();
    void request<Template>('hub/template',{templateId:handoff.templateId,versionId:handoff.versionId},controller.signal).then(value => {
      if (!controller.signal.aborted) {
        if (value.id !== handoff.templateId || value.version.id !== handoff.versionId) {setDetailError(copy('没有找到所选模板版本。','The selected template version was not found.'));return;}
        setTemplate(value);
      }
    }, error => {if (!controller.signal.aborted) setDetailError(errorText(error));});
    return () => controller.abort();
  }, [request,handoff.templateId,handoff.versionId,retry]);

  const choose = (item:Template) => saveHandoff({...emptyHandoff,templateId:item.id,versionId:item.version.id});
  const chooseVersion = (versionId:string) => saveHandoff({...handoff,versionId});
  const perform = async (name:string, work:(current:AccountScope, valid:()=>boolean)=>Promise<void>, accountRequired=true) => {
    if (busy.current) return;
    const current = scopeNow(), selection = detailId.current;
    if (accountRequired && !current.accountId) {requireAccount();return;}
    busy.current = true;setAction(name);setActionError('');setNotice('');
    const valid = () => alive.current && subject(current) && selection === detailId.current;
    try {await work(current,valid);} catch (error) {if (valid()) setActionError(errorText(error));}
    finally {busy.current = false;if(alive.current)setAction('');}
  };
  const more = async () => {
    if (!catalog?.nextCursor || catalogPending) return;
    const id = generation.current;setCatalogPending(true);setCatalogError('');
    try {
      const next = await request<Catalog>('hub/catalog',{query:search,cursor:catalog.nextCursor});
      if (alive.current && generation.current === id) setCatalog({items:[...catalog.items,...next.items],nextCursor:next.nextCursor});
    } catch (error) {if (alive.current && generation.current === id) setCatalogError(errorText(error));}
    finally {if (alive.current && generation.current === id) setCatalogPending(false);}
  };

  if (handoff.templateId) {
    if (!template || template.id!==handoff.templateId || template.version.id!==handoff.versionId) return <section><Button data-telemetry-id="studio.home.library.back" variant="ghost" onClick={() => saveHandoff(emptyHandoff)}><ArrowLeft/>{copy('返回列表','Back to list')}</Button>
      {detailError ? <p role="alert">{detailError} <Button data-telemetry-id="studio.home.library.retry-template" onClick={() => setRetry(retry+1)}>{copy('重试','Retry')}</Button></p> : <p role="status">{copy('正在读取模板…','Loading template…')}</p>}</section>;
    const version = template.version, link = templateLink(hubUrl,template.id,version.id), cover = webUrl(template.coverUrl);
    const external = webUrl(version.externalSourceUrl);
    const saved = favorites?.some(item => item.id === template.id) ?? false;
    const fixedVersion = version.id !== template.currentVersionId;
    return <section>
      <Button data-telemetry-id="studio.home.library.back" variant="ghost" onClick={() => saveHandoff(emptyHandoff)}><ArrowLeft/>{copy('返回列表','Back to list')}</Button>
      <div className="home-template-detail">
        <div>
          {grant && subject(grant.scope) ? <Playback grant={grant.runtime} template={template} copy={copy} stop={() => setGrant(undefined)}/> : <div className="home-preview">
            {cover && <img src={cover} alt="" referrerPolicy="no-referrer"/>}
            <Button data-telemetry-id="studio.home.library.preview" disabled={Boolean(action)} onClick={() => void perform('preview',async(current,valid) => {
              const runtime = await request<RuntimeGrant>('hub/preview',{templateId:template.id,versionId:version.id,accountId:current.accountId,credentialId:current.credentialId});
              if (valid()) setGrant({runtime,scope:current});
            })}><Play/>{copy('预览模板','Preview template')}</Button>
          </div>}
          <a href={link} target="_blank" rel="noopener noreferrer">{copy('在官网观看此版本','Watch this version on the website')} <ArrowUpRight size={13}/></a>
        </div>
        <div className="home-stack">
          <p className="home-kicker">{version.projectType ?? ''} · V{version.version}</p>
          <h1>{version.title}</h1><p>{version.description}</p>
          <dl className="home-facts"><dt>{copy('许可','License')}</dt><dd>{version.license}</dd><dt>{copy('署名','Attribution')}</dt><dd>{version.attribution}</dd>
            {external && <><dt>{copy('外部来源','External source')}</dt><dd><a href={external} target="_blank" rel="noopener noreferrer">{new URL(external).hostname} <ArrowUpRight size={13}/></a></dd></>}
          </dl>
          {fixedVersion && <p className="home-band">{copy('有新版本。选择新版只更改本次模板选择，不会覆盖已建工程。','A newer version is available. Switching here leaves existing projects unchanged.')} <Button data-telemetry-id="studio.home.library.view-latest" size="sm" variant="outline" onClick={() => chooseVersion(template.currentVersionId)}>{copy('查看最新版','View latest')}</Button></p>}
          <label>{copy('你想怎么改？','What would you like to change?')}<Textarea data-telemetry-id="studio.home.library.requirements" value={handoff.requirements} maxLength={12000} onChange={event => saveHandoff({...handoff,requirements:event.target.value})}/></label>
          <p>{copy('复制后，新建一个 Agent 会话并粘贴提示词。Agent 会在独立目录中创建工程。','Open a new Agent session and paste the copied instructions. The Agent will create a project in a separate directory.')}</p>
          <div className="home-actions">
            <Button data-telemetry-id="studio.home.library.copy-agent-instructions" disabled={Boolean(action)} onClick={() => void perform('copy',async (_current,valid) => {
              await navigator.clipboard.writeText(clipboardText(copy,link,handoff.requirements));
              if (valid()) setNotice(copy('已复制。请新建 Agent 会话并粘贴。','Copied. Open a new Agent session and paste.'));
            },false)}><ClipboardCopy/>{copy('复制给 Agent','Copy for Agent')}</Button>
            <Button data-telemetry-id="studio.home.library.show-import" variant="outline" disabled={Boolean(action)} onClick={() => setCreating(!creating)}>{copy('创建本地工程并打开…','Create and open a local project…')}</Button>
            <Button data-telemetry-id="studio.home.library.import-directory" variant="ghost" disabled={Boolean(action)||Boolean(scope.accountId && !favorites)} aria-pressed={saved} onClick={() => void perform('favorite',async(current,valid) => {
              const result = await request<{saved:boolean}>('hub/favorite',{templateId:template.id,saved:!saved,accountId:current.accountId,credentialId:current.credentialId});
              if (valid()) setFavoriteItems(items => [...(items ?? []).filter(item => item.id !== template.id), ...(result.saved ? [template] : [])]);
            })}><Heart fill={saved?'currentColor':'none'}/>{saved ? copy('已收藏','Saved') : copy('收藏','Save')}</Button>
          </div>
          {creating && <form className="home-band home-stack" onSubmit={event => {
            event.preventDefault();void perform('create',async(current,valid) => {
              const result = await request<{studioUrl?:string;directory:string;openError?:string}>('hub/import',{link,directory:handoff.directory.trim(),accountId:current.accountId,credentialId:current.credentialId});
              if (!valid()) return;
              const instructions = clipboardText(copy,link,handoff.requirements,result.directory);
              if (!result.studioUrl) {
                setCreated({directory:result.directory,instructions});
                throw new Error(result.openError??copy('工程已创建，但无法自动打开。','The project was created but could not be opened automatically.'));
              }
              const next = localUrl(result.studioUrl);
              // Keep the absolute directory in the project document's own tab; never in a URL.
              try {sessionStorage.setItem('mh-studio-template-created',JSON.stringify({path:next.pathname,instructions}));} catch {/* Optional convenience. */}
              location.assign(next);
            });
          }}><label>{copy('新工程的绝对路径','Absolute path of the new project')}<Input data-telemetry-id="studio.home.library.toggle-favorite" required value={handoff.directory} autoComplete="off" onChange={event => saveHandoff({...handoff,directory:event.target.value})}/></label>
            <p>{copy('选择一个尚不存在的目录。你的当前工程不会被覆盖。','Choose a directory that does not exist yet. Your current project will stay unchanged.')}</p>
            <Button data-telemetry-id="studio.home.library.import" type="submit" disabled={Boolean(action)||!handoff.directory.trim()}>{copy('创建并打开','Create and open')}</Button></form>}
          {created&&<div className="home-band"><p>{copy('工程已保存到','Project saved at')}: <code>{created.directory}</code></p><Button data-telemetry-id="studio.home.library.copy-imported-project-instructions" variant="outline" onClick={() => void perform('copy',async(_current,valid) => {await navigator.clipboard.writeText(created.instructions);if(valid())setNotice(copy('已复制。','Copied.'));},false)}>{copy('复制已建工程的 Agent 指令','Copy Agent instructions for the created project')}</Button></div>}
          <details><summary>{copy('更多操作','More actions')}</summary>
            <Button data-telemetry-id="studio.home.library.download-original" disabled={Boolean(action)} variant="ghost" onClick={() => void perform('download',async(current,valid) => {
              const result = await request<{url:string}>('hub/download',{link,accountId:current.accountId,credentialId:current.credentialId});
              if (!valid()) return;
              const url = webUrl(result.url);if (!url) throw new Error(copy('下载地址无效。','Invalid download address.'));
              const anchor = document.createElement('a');anchor.referrerPolicy='no-referrer';anchor.href=url;anchor.rel='noopener noreferrer';anchor.target='_blank';anchor.click();
            })}><Download/>{copy('下载原始 .vmg','Download original .vmg')}</Button>
          </details>
          {notice && <p role="status">{notice}</p>}{action && <p role="status">{copy('正在处理…','Working…')}</p>}
          {actionError && <p role="alert">{actionError}</p>}
          {favoriteError && <p role="alert">{favoriteError} <Button data-telemetry-id="studio.home.library.retry-favorites" size="sm" onClick={() => setRetry(retry+1)}>{copy('重试读取收藏','Retry loading saved templates')}</Button></p>}
        </div>
      </div>
    </section>;
  }

  const items = mode === 'community' ? catalog?.items : favorites;
  const error = mode === 'community' ? catalogError : favoriteError;
  return <section className="home-stack">
    <h1>{mode === 'community' ? copy('模板社区','Template community') : copy('我的收藏','Saved templates')}</h1>
    {mode === 'community' && <form className="home-actions" onSubmit={event => {event.preventDefault();setSearch(query.trim());}}>
      <Input data-telemetry-id="studio.home.library.search-query" value={query} aria-label={copy('搜索模板','Search templates')} placeholder={copy('搜索模板','Search templates')} onChange={event => setQuery(event.target.value)}/>
      <Button data-telemetry-id="studio.home.library.search" type="submit" variant="outline"><Search/>{copy('搜索','Search')}</Button>
    </form>}
    {error && <p role="alert">{error} <Button data-telemetry-id="studio.home.library.retry-list" size="sm" onClick={() => setRetry(retry+1)}>{copy('重试','Retry')}</Button></p>}
    {!error && !items && (mode !== 'favorites' || scope.accountId) && <p role="status">{copy('正在读取模板…','Loading templates…')}</p>}
    {mode === 'favorites' && !scope.accountId && <p>{copy('登录后，可以在 Studio 和官网同步收藏。','Sign in to sync saved templates between Studio and the website.')} <Button data-telemetry-id="studio.home.library.sign-in" onClick={requireAccount}>{copy('登录','Sign in')}</Button></p>}
    {mode === 'favorites' && favoritesGeneration===scope.generation && unavailable.map(id => <p className="home-band" key={id}>{copy('这条收藏的模板已下架。','This saved template was withdrawn.')} <Button data-telemetry-id="studio.home.library.remove-unavailable-favorite" variant="outline" size="sm" disabled={Boolean(action)} onClick={() => void perform('remove',async(current,valid) => {
      await request('hub/favorite',{templateId:id,saved:false,accountId:current.accountId,credentialId:current.credentialId});
      if(valid())setUnavailable(ids=>ids.filter(saved=>saved!==id));
    })}>{copy('移除收藏','Remove saved template')}</Button></p>)}
    {mode === 'favorites' && actionError && <p role="alert">{actionError}</p>}
    {items?.length === 0 && <p>{copy('这里还没有模板。','There are no templates here yet.')}</p>}
    <div className="home-template-grid">{items?.map(item => <button data-telemetry-id="studio.home.library.select-template" className="home-template-card" key={item.id} onClick={() => choose(item)}>
      <span className="home-template-cover">{webUrl(item.coverUrl) && <img src={webUrl(item.coverUrl)} alt="" loading="lazy" referrerPolicy="no-referrer"/>}</span>
      <strong>{item.version.title}</strong><small>{item.version.projectType} · V{item.version.version}</small><p>{item.version.description}</p>
    </button>)}</div>
    {mode === 'community' && catalog?.nextCursor && <Button data-telemetry-id="studio.home.library.load-more" disabled={catalogPending} variant="outline" onClick={() => void more()}>{copy('加载更多','Load more')}</Button>}
  </section>;
}
