import { randomUuid } from '@motionharness/core/browser-crypto';
import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowUpRight, BookOpen, ChevronRight, ClipboardList, Cloud, FileInput, FolderOpen, Heart, LayoutGrid, MonitorPlay, Plus, Upload, UserRound } from 'lucide-react';
import { getLocale, initializeBrowserI18n, setLocale, subscribeLocale } from '@motionharness/core/i18n';
import { ProjectLaunchDialog, StudioChrome, StudioMark, StudioWordmark, StudioThemeProvider, rememberTutorialHandoff } from '@motionharness/studio/local';
import { Button } from '@motionharness/ui/button';
import { CornerFrame } from '@motionharness/ui/decoration';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@motionharness/ui/dialog';
import { LanguageMenu } from '@motionharness/ui/language-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@motionharness/ui/tooltip';
import '@motionharness/ui/styles.css';
import '@motionharness/studio/styles.css';
import '@motionharness/studio/template-community.css';
import {CatalogPage, CommunityNavigation, CommunityProvider, DetailPage, Empty, FavoritesPage, Loading, PageHeading, TypeBadge, fixedTemplateUrl, matchesVersion, parseTemplateDetail, templateLink, type LocalTemplateIntent} from '@motionharness/studio/template-community';
import {createStudioCommunityClient} from './studio-community-client.js';
import './studio-home.css';
import {
  createHomeRequest, emptyHandoff, errorText, localUrl, readStored, updateAccountScope, webUrl, writeStored,
  type AccountScope, type Auth, type Copy, type Handoff, type HomeRequest, type HomeState,
} from './studio-home-client.js';
import { Publishing } from './studio-home-publish.js';
import { StudioSubmissionsPage } from './studio-home-submissions.js';

function RecentProjectThumbnail({src}: {src?: string}) {
  const [failed, setFailed] = useState(false);
  return <span className="hub-cover home-project-thumbnail" aria-hidden="true">
    {src && !failed ? <img src={src} alt="" loading="lazy" decoding="async" onError={()=>setFailed(true)}/> : <FolderOpen size={28}/>}
  </span>;
}

function existingProjectAgentPrompt(copy:Copy, link:string, requirements:string, directory:string) {
  return copy(
    `请在已创建的 MotionHarness 工程目录中继续创作：\n${directory}\n模板版本：${link}\n\n我的需求：\n${requirements.trim() || '[填写你要做的修改]'}`,
    `Please work in this existing MotionHarness project directory:\n${directory}\nTemplate version: ${link}\n\nMy requirements:\n${requirements.trim() || '[Describe your requested changes]'}`);
}

type Tab = 'home'|'community'|'favorites'|'publish'|'submissions';
const signedOut:Auth = {status:'signed_out'};
const handoffStorage = 'mh-studio-handoff-id';
const handoffKey = (id:string) => 'mh-studio-handoff:'+id;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const nowQuery = () => new URLSearchParams(location.search);
const selectedTab = (query: URLSearchParams) => {
  const requested = query.get('tab');
  return requested==='community'||requested==='favorites'||requested==='publish'||requested==='submissions' ? requested : 'home';
};
const openLocal = (value:string) => location.assign(localUrl(value));

export function StudioHome({request}: {request:HomeRequest}) {
  const locale = useSyncExternalStore(subscribeLocale,getLocale,getLocale);
  const copy:Copy = (zh,en) => locale==='en' ? en : zh;
  const [routeSearch,setRouteSearch] = useState(()=>location.search);
  const routeQuery=new URLSearchParams(routeSearch);
  const tab=selectedTab(routeQuery);
  const draftId=routeQuery.get('draft')??'';
  const [state,setState] = useState<HomeState>();
  const [loadError,setLoadError] = useState('');
  const [loading,setLoading] = useState(0);
  const [tutorialBusy,setTutorialBusy] = useState(false);
  const [tutorialError,setTutorialError] = useState('');
  const triedTutorial = useRef(false);
  const [handoffId] = useState(() => {
    const explicit=nowQuery().get('handoff');
    if(explicit&&uuid.test(explicit))return explicit;
    const fromTab=readStored(handoffStorage,'');
    return uuid.test(fromTab) ? fromTab : randomUuid();
  });
  const [handoff,setHandoff] = useState(() => readStored<Handoff>(handoffKey(handoffId),emptyHandoff));
  const [handoffLoaded,setHandoffLoaded] = useState(false);
  const handoffChanged = useRef(false);
  const handoffWrite = useRef<Promise<unknown>>(Promise.resolve());
  const launchOpener = useRef<HTMLElement|null>(null);
  const [launch,setLaunch] = useState<'create'|'open'|'import'|null>(null);
  const [openError,setOpenError] = useState('');
  const [opening,setOpening] = useState('');
  const [latestVersions,setLatestVersions] = useState<Record<string,{versionId:string; versionNumber:number}>>({});
  const [auth,setAuth] = useState<Auth>(signedOut);
  const [authLoaded,setAuthLoaded] = useState(false);
  const [templateImport,setTemplateImport] = useState<LocalTemplateIntent>();
  const [pendingTemplateImport,setPendingTemplateImport] = useState<LocalTemplateIntent>();
  const [importRecovery,setImportRecovery] = useState<{directory:string;instructions:string;reason:string}>();
  const authLive = useRef<Auth>(signedOut);
  const [scope,setScope] = useState<AccountScope>({generation:0});
  const liveScope = useRef<AccountScope>(scope);
  const scopeNow = useCallback(() => liveScope.current,[]);
  const site = state?.hubUrl ?? 'https://motionharness.top/';
  const client = useMemo(() => createStudioCommunityClient({request,scopeNow,site,apiOrigin:state?.hubApiOrigin??undefined}), [request,scopeNow,site,state?.hubApiOrigin]);
  const [accountOpen,setAccountOpen] = useState(() => nowQuery().get('account') === '1');
  const [accountError,setAccountError] = useState('');
  const [accountAction,setAccountAction] = useState(false);
  const authRequest = useRef(0), changingAccount = useRef(false);

  const publishAuth = useCallback((next:Auth) => {
    if (next.status==='signed_in' && !next.user?.id) throw new Error('The CLI authorization response did not include an account.');
    const updated = updateAccountScope(liveScope.current, authLive.current, next);
    if (updated !== liveScope.current) {liveScope.current=updated;setScope(updated);}
    authLive.current=next;setAuth(next);setAuthLoaded(true);
  },[]);
  const refreshAuth = useCallback(async (signal?:AbortSignal) => {
    if(changingAccount.current||authLive.current.status==='authorization_pending')return;
    const id=++authRequest.current;
    try {
      const next=await request<Auth>('account/status',{},signal);
      if(!signal?.aborted&&id===authRequest.current){publishAuth(next);setAccountError('');}
    } catch(cause) {if(!signal?.aborted&&id===authRequest.current){setAccountError(errorText(cause));setAuthLoaded(true);}}
  },[request,publishAuth]);
  useEffect(() => {
    const controller=new AbortController();
    void request<HomeState>('state',{},controller.signal).then(value=>{if(!controller.signal.aborted){setState(value);setLoadError('');}},error=>{if(!controller.signal.aborted)setLoadError(errorText(error));});
    return()=>controller.abort();
  },[request,loading]);
  useEffect(() => {
    const controller=new AbortController();
    writeStored(handoffStorage,handoffId);
    rememberTutorialHandoff();
    void request<Handoff|null>('handoff/get',{id:handoffId},controller.signal).then(value=> {
      if (!controller.signal.aborted&&!handoffChanged.current&&typeof value?.templateId==='string') {setHandoff(value);writeStored(handoffKey(handoffId),value);}
    }).catch(()=>{}).finally(()=>{if(!controller.signal.aborted)setHandoffLoaded(true);});
    const pulse = () => {void request('page',{},controller.signal).catch(()=>{});};
    const timer=window.setInterval(pulse,20000);pulse();
    return()=>{controller.abort();window.clearInterval(timer);};
  },[request,handoffId]);
  useEffect(() => {
    const controller=new AbortController();
    const refresh=()=>{if(!document.hidden&&state?.hubEnabled===true)void refreshAuth(controller.signal);};
    refresh();
    window.addEventListener('focus',refresh);document.addEventListener('visibilitychange',refresh);
    const timer=window.setInterval(refresh,8000);
    return()=>{controller.abort();window.clearInterval(timer);window.removeEventListener('focus',refresh);document.removeEventListener('visibilitychange',refresh);};
  },[refreshAuth,state?.hubEnabled]);
  useEffect(() => {
    if(auth.status!=='authorization_pending')return;
    const controller=new AbortController();
    let timeout:number|undefined;
    const wait=async()=>{
      if(changingAccount.current){schedule();return;}
      const generation=authRequest.current;
      try{
        const next=await request<Auth>('account/wait',{},controller.signal);
        if(controller.signal.aborted||generation!==authRequest.current)return;
        if(next.status!=='authorization_pending'){publishAuth(next);setAccountError('');return;}
        publishAuth({...authLive.current,...next});schedule();
      }catch(cause){
        if(!controller.signal.aborted&&generation===authRequest.current){
          setAccountError(errorText(cause));
          if (authLive.current.expiresAt && Date.now() >= authLive.current.expiresAt * (authLive.current.expiresAt < 1e12 ? 1000 : 1)) {
            publishAuth(signedOut);return;
          }
          schedule();
        }
      }
    };
    const schedule=()=>{timeout=window.setTimeout(()=>void wait(),Math.max(1000,(authLive.current.interval??5)*1000));};
    schedule();
    return()=>{controller.abort();window.clearTimeout(timeout);};
  },[auth.status,request,publishAuth]);

  useEffect(()=>{
    if(tab!=='home'||state?.hubEnabled===false)return;
    const ids=[...new Set(state?.recent.flatMap(item=>item.template?.templateId?[item.template.templateId]:[])??[])];
    if(!ids.length)return;
    const controller=new AbortController();
    // The project list is local. A late or failed update check never blocks it.
    void Promise.allSettled(ids.map(templateId=>client.template({templateId,signal:controller.signal})))
      .then(results=>{if(!controller.signal.aborted)setLatestVersions(Object.fromEntries(results.flatMap((result,index)=>
        result.status==='fulfilled'&&result.value.id===ids[index] ? [[ids[index],{versionId:result.value.versionId,versionNumber:result.value.versionNumber}]] : [])));});
    return()=>controller.abort();
  },[client,state,tab]);

  const runTutorial=useCallback(async()=>{
    if(triedTutorial.current)return;
    triedTutorial.current=true;setTutorialBusy(true);setTutorialError('');
    try {
      const result=await request<{studioUrl:string}>('tutorial/start');
      const query=nowQuery();
      const resume=query.get('handoff');
      rememberTutorialHandoff(!query.has('view')?resume:null);
      openLocal(result.studioUrl);
    }
    catch(cause){setTutorialError(errorText(cause));triedTutorial.current=false;setTutorialBusy(false);}
  },[request]);
  useEffect(() => {
    if(state?.tutorialPending || nowQuery().get('tutorial')==='1') void runTutorial();
  },[state,runTutorial]);

  const switchTab=(next:Tab,nextDraft='')=>{
    if(next!=='publish')nextDraft='';
    const url=new URL(location.href);
    if(next==='home') url.searchParams.delete('tab'); else url.searchParams.set('tab',next);
    for(const key of ['view','template','version'])url.searchParams.delete(key);
    if(next==='community')url.searchParams.set('view','catalog');
    if(nextDraft) url.searchParams.set('draft',nextDraft);else url.searchParams.delete('draft');
    url.searchParams.delete('tutorial');
    history.pushState(null,'',url);setRouteSearch(url.search);setOpenError('');
  };
  useEffect(()=>{
    const restore=()=>{setRouteSearch(location.search);setOpenError('');};
    window.addEventListener('popstate',restore);return()=>window.removeEventListener('popstate',restore);
  },[]);
  const saveHandoff=(value:Handoff)=>{
    handoffChanged.current=true;setHandoff(value);writeStored(handoffKey(handoffId),value);
    // Serialize writes; an earlier selection cannot arrive after the latest.
    handoffWrite.current=handoffWrite.current.catch(()=>{}).then(()=>request('handoff/set',{id:handoffId,...value})).catch(()=>{});
  };
  const accountClick=()=>{setAccountOpen(true);};
  const communityHref=(path:string)=>{
    const url=new URL(path,site);
    if(url.origin!==new URL(site).origin)return url.href;
    const detail=parseTemplateDetail(url);
    const view=detail?'detail':/^\/templates\/?$/.test(url.pathname)?'catalog':null;
    if(!view)return url.href;
    const local=new URL(location.pathname,location.origin);
    local.searchParams.set('handoff',handoffId);
    local.searchParams.set('tab','community');
    local.searchParams.set('view',view);
    if(detail){
      local.searchParams.set('template',detail.templateId);
      if(detail.versionId)local.searchParams.set('version',detail.versionId);
    }
    return local.href;
  };
  const byLink=(link:string)=>parseTemplateDetail(new URL(link));
  const requirementsKey=(link:string)=>'mh-studio-requirements:'+handoffId+':'+link;
  const persistRequirements=(link:string,requirements:string,actualVersionId?:string)=>{
    writeStored(requirementsKey(link),requirements);
    const route=byLink(link);
    if(route?.versionId)saveHandoff({templateId:route.templateId,versionId:route.versionId,requirements,
      directory:handoff.templateId===route.templateId&&[route.versionId,actualVersionId].includes(handoff.versionId)?handoff.directory:''});
  };
  const getRequirements=(link:string,actualVersionId:string)=>{
    const route=byLink(link);
    if(route?.templateId===handoff.templateId&&[route.versionId,actualVersionId].includes(handoff.versionId))return handoff.requirements;
    if(!route)return '';
    return readStored(requirementsKey(link),'');
  };
  const beginTemplateImport=(intent:LocalTemplateIntent)=>{
    persistRequirements(intent.link,intent.requirements,intent.versionId);
    launchOpener.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    setImportRecovery(undefined);
    if(!scopeNow().accountId||!scopeNow().credentialId){setPendingTemplateImport(intent);accountClick();return;}
    setTemplateImport(intent);
  };
  const launchTemplate=async({directory}:{directory:string})=>{
    if(!templateImport)throw new Error(copy('没有选择模板。','Choose a template first.'));
    const original=scopeNow();
    if(!original.accountId||!original.credentialId){accountClick();throw new Error(copy('请先登录，再创建工程。','Sign in before creating a project.'));}
    const result=await request<{studioUrl?:string;directory:string;openError?:string}>('hub/import',{
      link:templateImport.link,directory,accountId:original.accountId,credentialId:original.credentialId,
    });
    if(scopeNow().generation!==original.generation)throw new Error(copy('授权已改变，请重新检查当前账号。','Authorization changed. Check the active account.'));
    const instructions=existingProjectAgentPrompt(copy,templateImport.link,templateImport.requirements,result.directory);
    if(!result.studioUrl){
      const reason=result.openError??copy('工程已创建，但无法自动打开。','The project was created but could not be opened automatically.');
      setImportRecovery({directory:result.directory,instructions,reason});
      setTemplateImport(undefined);
      return {url:'',directory:result.directory};
    }
    const next=localUrl(result.studioUrl);
    writeStored('mh-studio-template-created',{path:next.pathname,instructions});
    return {url:next.href,directory:result.directory};
  };
  const changeAccount=async(action:'login'|'logout')=>{
    if(changingAccount.current)return;
    changingAccount.current=true;setAccountAction(true);setAccountError('');
    const id=++authRequest.current;
    if(action==='logout'){
      liveScope.current={generation:liveScope.current.generation+1};setScope(liveScope.current);
    }
    try{
      const next=await request<Auth>('account/'+action);
      if(id===authRequest.current)publishAuth(next);
    }catch(cause){if(id===authRequest.current){setAccountError(errorText(cause));if(action==='logout'){changingAccount.current=false;void refreshAuth();}}}
    finally{changingAccount.current=false;setAccountAction(false);}
  };
  const openRecent=async(directory:string)=>{
    if(opening)return;
    setOpening(directory);setOpenError('');
    try{const result=await request<{studioUrl?:string;url?:string}>('recent/open',{directory});openLocal(result.studioUrl??result.url??'');}
    catch(cause){setOpenError(errorText(cause));}
    finally{setOpening('');}
  };
  const enabled=state?.hubEnabled===true;
  const authUrl=webUrl(auth.verificationUriComplete??auth.verificationUri);
  const showingCommunity=!!state&&enabled&&(tab==='community'||tab==='favorites'||tab==='submissions');
  const localQuery=routeQuery;
  const seedIntent=!!localQuery.get('handoff')&&!localQuery.get('view');
  const templateId=tab==='community'?(localQuery.get('template')||(seedIntent?handoff.templateId:'')):'';
  const versionId=localQuery.get('version')||(seedIntent?handoff.versionId:'');
  const account=useMemo(()=>!authLoaded?undefined:scope.accountId?{userId:scope.accountId,identityKey:String(scope.generation)}:null,
    [authLoaded,scope.accountId,scope.generation]);
  useEffect(()=>{
    if(!pendingTemplateImport)return;
    const route=byLink(pendingTemplateImport.link);
    if(tab!=='community'||route?.templateId!==templateId||(versionId&&route.versionId!==versionId&&pendingTemplateImport.versionId!==versionId)){
      setPendingTemplateImport(undefined);return;
    }
    if(scope.accountId&&scope.credentialId){
      setTemplateImport(pendingTemplateImport);setPendingTemplateImport(undefined);setAccountOpen(false);
    }
  },[pendingTemplateImport,scope.accountId,scope.credentialId,tab,templateId,versionId]);

  const accountLabel = auth.user?.displayName || auth.user?.id || copy('登录 / 注册','Sign in / Sign up');
  const motionHub = enabled && tab !== 'home';
  useEffect(() => { document.title = motionHub ? 'Motion Hub' : 'MotionHarness Studio'; }, [motionHub]);
  return <StudioChrome className="mh-home">
    <header className="home-top"><div className="home-top-inner">
      <button data-telemetry-id="studio.home.wordmark" type="button" className="home-wordmark" aria-label="MotionHarness Studio" onClick={()=>switchTab('home')}>
        <StudioMark className="home-brand-mark"/>
        <StudioWordmark className="home-brand-lettering"/>
      </button>
      <CommunityNavigation className="home-nav" label={motionHub ? 'Motion Hub' : copy('Studio 导航','Studio navigation')} current={tab}
        items={([['home',FolderOpen,copy('最近工程','Recent projects')],['community',LayoutGrid,copy('模板社区','Template community')],['favorites',Heart,copy('我的收藏','Saved templates')],['publish',Upload,copy('投稿工作台','Publishing workspace')],['submissions',ClipboardList,copy('我的投稿','My submissions')]] as const).filter(([item])=>enabled||item==='home').map(([item,Icon,label])=>({
          id:item, telemetryId:`studio.home.tab.${item}`, content:<><Icon aria-hidden="true"/>{label}</>,
          select:()=>switchTab(item,item==='publish'?draftId:''),
        }))}/>
      <div className="home-actions home-top-actions">
        <LanguageMenu data-telemetry-id="studio.home.change-language" label={copy('界面语言','Language')} value={locale} onValueChange={setLocale}/>
        {enabled&&<CornerFrame asChild active><Button data-telemetry-id="studio.home.account" variant="ghost"
          onClick={accountClick} aria-label={accountLabel}><UserRound size={16} aria-hidden="true"/><span>{accountLabel}</span></Button></CornerFrame>}
      </div>
    </div></header>
    <main className={showingCommunity?'home-main home-main--community':'home-main'}>
      {loading===0&&!state&&!loadError && <p role="status">{copy('正在启动 Studio…','Starting Studio…')}</p>}
      {loadError && <p role="alert">{loadError} <Button data-telemetry-id="studio.home.retry-state" onClick={()=>setLoading(loading+1)}>{copy('重试','Retry')}</Button></p>}
      {tutorialBusy && <p role="status">{copy('正在准备独立的教程工程…','Preparing a separate tutorial project…')}</p>}
      {tutorialError && <p className="home-band home-error" role="alert">{tutorialError} <Button data-telemetry-id="studio.home.retry-tutorial" onClick={()=>void runTutorial()}>{copy('重试打开教程','Retry opening the tutorial')}</Button></p>}
      {state && (tab==='home'||!enabled) && <section className="home-stack home-recent">
        <header className="home-heading"><div><h1>{copy('最近工程','Recent projects')}</h1>
        <p>{enabled?copy('打开本机工程，或从社区模板开始。','Open a local project or start with a community template.'):copy('打开本机工程。','Open a local project.')}</p></div>
        <div className="home-actions">
          <Button data-telemetry-id="studio.home.new-project" onClick={event=>{launchOpener.current=event.currentTarget;setLaunch('create');}}><Plus/>{copy('新建工程','New project')}</Button>
          <Button data-telemetry-id="studio.home.open-project" variant="secondary" onClick={event=>{launchOpener.current=event.currentTarget;setLaunch('open');}}><FolderOpen/>{copy('打开工程','Open project')}</Button>
          <Button data-telemetry-id="studio.home.import-package" variant="secondary" onClick={event=>{launchOpener.current=event.currentTarget;setLaunch('import');}}><FileInput/>{copy('导入 .vmg','Import .vmg')}</Button>
          <Button data-telemetry-id="studio.home.start-tutorial" variant="ghost" onClick={()=>void runTutorial()} disabled={tutorialBusy}><BookOpen/>{copy('快速上手','Quick start')}</Button>
        </div></header>
        {state.recent.length===0 && <div className="home-panel home-empty"><MonitorPlay size={36}/><h2>{copy('这里还没有最近工程','No recent projects yet')}</h2>{enabled&&<Button data-telemetry-id="studio.home.browse-community" variant="outline" onClick={()=>switchTab('community')}>{copy('浏览社区模板','Browse community templates')}</Button>}</div>}
        {openError && <p role="alert">{openError}</p>}
        {!!state.recent.length&&<TooltipProvider delayDuration={300}><ul className="hub-grid home-project-grid">{state.recent.map(project=>{
          const pinned=project.template, latest=pinned&&latestVersions[pinned.templateId];
          const title=project.title || project.directory.split(/[\\/]/).filter(Boolean).at(-1) || copy('未命名工程','Untitled project');
          const isOpening=opening===project.directory;
          return <CornerFrame key={project.directory} asChild tone="neutral"><li className="hub-template-tile">
            <button type="button" className="hub-template-card home-project-open" data-telemetry-id="studio.home.open-recent"
              aria-label={copy('打开工程 '+title,'Open '+title)} aria-description={project.directory} aria-busy={isOpening||undefined}
              disabled={Boolean(opening)} onClick={()=>void openRecent(project.directory)}>
              <RecentProjectThumbnail key={project.previewUrl} src={project.previewUrl}/>
              <span className="hub-card-body">
                <span className="hub-card-title">
                  <strong title={title}>{isOpening ? copy('正在打开…','Opening…') : title}</strong><ChevronRight size={16} aria-hidden="true"/>
                </span>
                <span className="hub-card-meta">
                  {project.projectType && <TypeBadge type={project.projectType}/>}
                  <Tooltip>
                    <TooltipTrigger asChild><span className="home-project-path">{project.directory}</span></TooltipTrigger>
                    <TooltipContent className="home-project-path-tooltip" side="bottom" align="start" sideOffset={6} collisionPadding={12} showArrow={false}>
                      {project.directory}
                    </TooltipContent>
                  </Tooltip>
                </span>
              </span>
            </button>
            {pinned&&latest&&!matchesVersion(pinned.versionId,latest)&&<div className="hub-card-actions">
              <Button data-telemetry-id="studio.home.view-new-template-version" size="sm" variant="ghost" className="hub-button" onClick={()=>{
                location.assign(communityHref(templateLink(pinned.templateId,latest.versionNumber)));
              }}>{copy('有新版模板','New template version')}</Button>
            </div>}
          </li></CornerFrame>;
        })}</ul></TooltipProvider>}
      </section>}
      {showingCommunity && <CommunityProvider siteOrigin={new URL(site).origin} locale={locale} href={communityHref}
        requestLogin={accountClick} createLocal={beginTemplateImport} readRequirements={getRequirements} saveRequirements={persistRequirements}>
        <div className="mh-hub-studio"><div className="hub-main wrap">
          {tab==='favorites' ? (!authLoaded?<Loading/>:scope.accountId?
            <FavoritesPage key={scope.generation} client={client} userId={scope.accountId}/>:
            <><PageHeading title={copy('我的收藏','Saved templates')}/><Empty title={copy('登录后查看收藏','Sign in to view your saved templates')}>
              <Button data-telemetry-id="studio.home.favorites.sign-in" onClick={accountClick}>{copy('登录','Sign in')}</Button>
            </Empty></>)
          : tab==='submissions' ? (!authLoaded?<Loading/>:scope.accountId?
            <StudioSubmissionsPage key={scope.generation} client={client} copy={copy} openPublish={()=>switchTab('publish')}/>:
            <><PageHeading title={copy('我的投稿','My submissions')}/><Empty title={copy('登录后查看我的投稿','Sign in to view your submissions')}>
              <Button data-telemetry-id="studio.home.submissions.sign-in" onClick={accountClick}>{copy('登录','Sign in')}</Button>
            </Empty></>)
          : !handoffLoaded&&(seedIntent||templateId)?<Loading/>
          : templateId?<DetailPage key={JSON.stringify([templateId,versionId])} client={client} templateId={templateId} versionId={versionId||undefined} account={account}
            renderPrimary={template => template.studioAvailable ? <div className="hub-studio-entry">
              <Button variant="secondary" asChild><a data-telemetry-id="studio.community.detail.open-cloud-studio" className="hub-button hub-studio-link"
                href={new URL(`/templates/${encodeURIComponent(template.id)}/studio`, site).href} target="_blank" rel="noopener noreferrer">
                <Cloud size={16}/>{copy('云端Studio预览','Cloud Studio Preview')}<ArrowUpRight size={14} aria-hidden="true"/>
              </a></Button>
              <p className="hub-local-note">{copy('在浏览器里直接修改参数和画面，修改保存在本浏览器。','Edit parameters and the scene right in your browser. Changes are saved in this browser.')}</p>
            </div> : null}/>
          : <CatalogPage client={client}/>}
        </div></div>
      </CommunityProvider>}
      {state&&enabled&&tab==='publish'&&<CommunityProvider siteOrigin={new URL(site).origin} locale={locale}><Publishing request={request} client={client} copy={copy} draftId={draftId} openDraft={id=>switchTab('publish',id)} scope={scope} scopeNow={scopeNow} requireAccount={accountClick}/></CommunityProvider>}
    </main>
    <Dialog open={enabled && accountOpen} onOpenChange={open=>{setAccountOpen(open);if(!open)setPendingTemplateImport(undefined);}}>
      <DialogContent className="home-account">
        <DialogTitle>{copy('MotionHarness 账号','MotionHarness account')}</DialogTitle>
        <DialogDescription>{copy('Studio 使用 CLI 设备授权。即使已登录官网，也请在浏览器里确认此安装的授权。','Studio uses CLI device authorization. Confirm this installation in your browser even if you already signed in on the website.')}</DialogDescription>
        {auth.status==='signed_in' ? <>
          <p>{auth.user?.displayName || auth.user?.id}</p>
          <div className="home-actions">
            <Button asChild data-telemetry-id="studio.home.account.settings" variant="outline">
              <a href={new URL('/account/',site).href} target="_blank" rel="noopener noreferrer">{copy('账户设置','Account settings')}<ArrowUpRight aria-hidden="true" size={14}/></a>
            </Button>
            <Button data-telemetry-id="studio.home.sign-out" variant="outline" disabled={accountAction} onClick={()=>void changeAccount('logout')}>{copy('退出登录','Sign out')}</Button>
          </div>
        </> : auth.status==='authorization_pending' ? <>
          <p role="status">{copy('等待在浏览器确认授权…','Waiting for authorization in the browser…')}</p>
          {auth.userCode && <p>{copy('设备代码','Device code')}: <code>{auth.userCode}</code></p>}
          {authUrl && <a href={authUrl} target="_blank" rel="noopener noreferrer">{copy('打开授权页','Open authorization page')} <ArrowUpRight size={13}/></a>}
          <Button data-telemetry-id="studio.home.cancel-authorization" variant="outline" disabled={accountAction} onClick={()=>void changeAccount('logout')}>{copy('取消授权','Cancel authorization')}</Button>
        </> : <Button data-telemetry-id="studio.home.start-authorization" disabled={accountAction} onClick={()=>void changeAccount('login')}>{copy('在浏览器中登录并授权','Sign in and authorize in browser')}</Button>}
        {accountError && <p role="alert">{accountError}</p>}
      </DialogContent>
    </Dialog>
    {templateImport && <ProjectLaunchDialog mode="create" returnFocusTo={launchOpener.current} close={()=>setTemplateImport(undefined)}
      pickPath={(kind,english)=>request('project/pick-path',{kind,english})}
      launch={launchTemplate} navigate={url=>{if(url)openLocal(url);}}
      template={{initialDirectory:handoff.directory,onDirectoryChange:directory=>saveHandoff({...handoff,directory})}}/>}
    {importRecovery && <Dialog open onOpenChange={open=>{if(!open)setImportRecovery(undefined);}}>
      <DialogContent><DialogTitle>{copy('工程已创建','Project created')}</DialogTitle>
        <DialogDescription>{importRecovery.reason}</DialogDescription>
        <p className="home-path">{importRecovery.directory}</p>
        <textarea data-telemetry-id="studio.home.template.recovery-instructions" readOnly aria-label={copy('交给 Agent 的指令','Agent instructions')} value={importRecovery.instructions} onFocus={event=>event.target.select()}/>
        <Button data-telemetry-id="studio.home.template.copy-recovery" onClick={()=>void navigator.clipboard.writeText(importRecovery.instructions).catch(()=>{})}>{copy('复制已建工程的 Agent 指令','Copy Agent instructions for this project')}</Button>
      </DialogContent>
    </Dialog>}
    <ProjectLaunchDialog key={launch??'closed'} mode={launch} returnFocusTo={launchOpener.current} close={()=>setLaunch(null)}
      pickPath={(kind,english)=>request('project/pick-path',{kind,english})}
      launch={body=>request('project/launch',body)} navigate={openLocal}/>
  </StudioChrome>;
}

export function mountStudioHome() {
  initializeBrowserI18n();
  const root = document.getElementById('root');
  const endpoint = document.querySelector<HTMLMetaElement>('meta[name="mh-home-api"]')?.content;
  if (!root || !endpoint) throw new Error('Missing Studio home configuration');
  const app=createRoot(root);
  const request=createHomeRequest(endpoint);
  app.render(<StudioThemeProvider theme="dark" persist={false}><StudioHome request={request}/></StudioThemeProvider>);
  window.addEventListener('pagehide',()=>app.unmount(),{once:true});
  window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
}
if (document.querySelector('meta[name="mh-home-api"]')) mountStudioHome();
