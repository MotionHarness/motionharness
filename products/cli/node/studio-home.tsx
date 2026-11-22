import { randomUuid } from '@motionharness/core/browser-crypto';
import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowUpRight, BookOpen, FolderOpen, Heart, LayoutGrid, MonitorPlay, Plus, Upload, UserRound } from 'lucide-react';
import { getLocale, initializeBrowserI18n, setLocale, subscribeLocale } from '@motionharness/core/i18n';
import { ProjectLaunchDialog, StudioThemeProvider, rememberTutorialHandoff } from '@motionharness/studio/local';
import { Button } from '@motionharness/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@motionharness/ui/dialog';
import '@motionharness/ui/styles.css';
import '@motionharness/studio/template-community.css';
import {CatalogPage, CommunityProvider, DetailPage, FavoritesPage, Loading, matchesVersion, parseTemplateDetail, templateLink, type LocalTemplateIntent} from '@motionharness/studio/template-community';
import {createStudioCommunityClient} from './studio-community-client.js';
import './studio-home.css';
import {
  createHomeRequest, emptyHandoff, errorText, localUrl, readStored, webUrl, writeStored,
  type AccountScope, type Auth, type Copy, type Handoff, type HomeRequest, type HomeState,
} from './studio-home-client.js';
import { Publishing } from './studio-home-publish.js';

function existingProjectAgentPrompt(copy:Copy, link:string, requirements:string, directory:string) {
  return copy(
    `请在已创建的 MotionHarness 工程目录中继续创作：\n${directory}\n模板版本：${link}\n\n我的需求：\n${requirements.trim() || '[填写你要做的修改]'}`,
    `Please work in this existing MotionHarness project directory:\n${directory}\nTemplate version: ${link}\n\nMy requirements:\n${requirements.trim() || '[Describe your requested changes]'}`);
}

type Tab = 'home'|'community'|'favorites'|'publish';
const signedOut:Auth = {status:'signed_out'};
const handoffStorage = 'mh-studio-handoff-id';
const handoffKey = (id:string) => 'mh-studio-handoff:'+id;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const nowQuery = () => new URLSearchParams(location.search);
const selectedTab = (query: URLSearchParams) => {
  const requested = query.get('tab');
  return requested==='community'||requested==='favorites'||requested==='publish' ? requested : 'home';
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
  const [latestVersions,setLatestVersions] = useState<Record<string,{versionId:string;versionNumber:number}>>({});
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
  const [accountOpen,setAccountOpen] = useState(false);
  const [accountError,setAccountError] = useState('');
  const [accountAction,setAccountAction] = useState(false);
  const authRequest = useRef(0), changingAccount = useRef(false);
  const [hubAccount,setHubAccount] = useState<(Awaited<ReturnType<typeof client.me>> & {generation:number})>();
  const scopedHubAccount = hubAccount?.generation === scope.generation ? hubAccount : undefined;

  const publishAuth = useCallback((next:Auth) => {
    if (next.status==='signed_in' && !next.user?.id) throw new Error('The CLI authorization response did not include an account.');
    const accountId = next.status==='signed_in' ? next.user!.id : undefined;
    const nextEpoch = next.authorizationEpoch ?? next.credential?.id;
    const oldEpoch = authLive.current.authorizationEpoch ?? authLive.current.credential?.id;
    if (liveScope.current.accountId!==accountId || oldEpoch!==nextEpoch) {
      liveScope.current={accountId,credentialId:next.credential?.id,generation:liveScope.current.generation+1};setScope(liveScope.current);
    }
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
    if (!scope.accountId) return;
    let controller: AbortController | undefined;
    const refresh = () => {
      controller?.abort();
      const {signal} = controller = new AbortController();
      void client.me({signal}).then(value => {
        if (!signal.aborted && scopeNow().generation === scope.generation && value.userId === scope.accountId) {
          setHubAccount({...value, generation:scope.generation});
        }
      }).catch(() => {});
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {controller?.abort(); window.removeEventListener('focus', refresh);};
  },[client,scope.accountId,scope.generation,scopeNow,accountOpen]);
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
  const persistRequirements=(link:string,requirements:string)=>{
    writeStored(requirementsKey(link),requirements);
    const route=byLink(link);
    if(route?.versionId)saveHandoff({templateId:route.templateId,versionId:route.versionId,requirements,
      directory:handoff.templateId===route.templateId&&handoff.versionId===route.versionId?handoff.directory:''});
  };
  const getRequirements=(link:string)=>{
    const route=byLink(link);
    if(route?.templateId===handoff.templateId&&route?.versionId===handoff.versionId)return handoff.requirements;
    return readStored(requirementsKey(link),'');
  };
  const beginTemplateImport=(intent:LocalTemplateIntent)=>{
    persistRequirements(intent.link,intent.requirements);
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
  const showingCommunity=!!state&&enabled&&(tab==='community'||tab==='favorites');
  const localQuery=routeQuery;
  const seedIntent=!!localQuery.get('handoff')&&!localQuery.get('view');
  const templateId=tab==='community'?(localQuery.get('template')||(seedIntent?handoff.templateId:'')):'';
  const versionId=localQuery.get('version')||(seedIntent?handoff.versionId:'');
  const account=useMemo(()=>!authLoaded?undefined:scope.accountId?{userId:scope.accountId,identityKey:String(scope.generation)}:null,
    [authLoaded,scope.accountId,scope.generation]);
  useEffect(()=>{
    if(!pendingTemplateImport)return;
    const route=byLink(pendingTemplateImport.link);
    if(tab!=='community'||route?.templateId!==templateId||(versionId&&route.versionId!==versionId)){
      setPendingTemplateImport(undefined);return;
    }
    if(scope.accountId&&scope.credentialId){
      setTemplateImport(pendingTemplateImport);setPendingTemplateImport(undefined);setAccountOpen(false);
    }
  },[pendingTemplateImport,scope.accountId,scope.credentialId,tab,templateId,versionId]);

  return <div className="mh-home" data-mh-ui="" data-mh-ui-theme="dark">
    <header className="home-top">
      <button data-telemetry-id="studio.home.wordmark" className="home-wordmark" onClick={()=>switchTab('home')}>MotionHarness <span>Studio</span></button>
      <nav aria-label={copy('Studio 导航','Studio navigation')}>
        {([['home',FolderOpen,copy('最近工程','Recent projects')],['community',LayoutGrid,copy('模板社区','Template community')],['favorites',Heart,copy('我的收藏','Saved templates')],['publish',Upload,copy('投稿工作台','Publishing workspace')]] as const).filter(([item])=>enabled||item==='home').map(([item,Icon,label])=>
          <Button data-telemetry-id={`studio.home.tab.${item}`} key={item} variant={tab===item?'secondary':'ghost'} aria-current={tab===item?'page':undefined} onClick={()=>switchTab(item,item==='publish'?draftId:'')}><Icon size={16}/>{label}</Button>)}
      </nav>
      <div className="home-actions">
        <Button data-telemetry-id="studio.home.change-language" variant="ghost" onClick={()=>setLocale(locale==='en'?'zh-CN':'en')} aria-label={copy('切换界面语言','Change language')}>{locale==='en'?'中文':'English'}</Button>
        {enabled&&<Button data-telemetry-id="studio.home.account" variant="outline" onClick={accountClick}><UserRound size={16}/>{auth.user?.displayName || auth.user?.id || copy('账号','Account')}</Button>}
      </div>
    </header>
    <main className={showingCommunity?'home-main home-main--community':'home-main'}>
      {loading===0&&!state&&!loadError && <p role="status">{copy('正在启动 Studio…','Starting Studio…')}</p>}
      {loadError && <p role="alert">{loadError} <Button data-telemetry-id="studio.home.retry-state" onClick={()=>setLoading(loading+1)}>{copy('重试','Retry')}</Button></p>}
      {tutorialBusy && <p role="status">{copy('正在准备独立的教程工程…','Preparing a separate tutorial project…')}</p>}
      {tutorialError && <p className="home-band home-error" role="alert">{tutorialError} <Button data-telemetry-id="studio.home.retry-tutorial" onClick={()=>void runTutorial()}>{copy('重试打开教程','Retry opening the tutorial')}</Button></p>}
      {state && (tab==='home'||!enabled) && <section className="home-stack">
        <p className="home-kicker">MotionHarness Studio {state.version ? '· '+state.version : ''}</p>
        <h1>{copy('最近工程','Recent projects')}</h1>
        <p>{enabled?copy('打开本机工程，或从社区模板开始。','Open a local project or start with a community template.'):copy('打开本机工程。','Open a local project.')}</p>
        <div className="home-actions">
          <Button data-telemetry-id="studio.home.new-project" onClick={event=>{launchOpener.current=event.currentTarget;setLaunch('create');}}><Plus/>{copy('新建工程','New project')}</Button>
          <Button data-telemetry-id="studio.home.open-project" variant="outline" onClick={event=>{launchOpener.current=event.currentTarget;setLaunch('open');}}><FolderOpen/>{copy('打开工程','Open project')}</Button>
          <Button data-telemetry-id="studio.home.import-package" variant="outline" onClick={event=>{launchOpener.current=event.currentTarget;setLaunch('import');}}>{copy('导入 .vmg','Import .vmg')}</Button>
          <Button data-telemetry-id="studio.home.start-tutorial" variant="ghost" onClick={()=>void runTutorial()} disabled={tutorialBusy}><BookOpen/>{copy('快速上手','Quick start')}</Button>
        </div>
        {state.recent.length===0 && <div className="home-panel home-empty"><MonitorPlay size={36}/><h2>{copy('这里还没有最近工程','No recent projects yet')}</h2>{enabled&&<Button data-telemetry-id="studio.home.browse-community" variant="outline" onClick={()=>switchTab('community')}>{copy('浏览社区模板','Browse community templates')}</Button>}</div>}
        {openError && <p role="alert">{openError}</p>}
        <ul className="home-list">{state.recent.map(project=>{
          const pinned=project.template, latest=pinned&&latestVersions[pinned.templateId];
          return <li key={project.directory}>
          <span><strong>{project.title || project.directory.split(/[\\/]/).filter(Boolean).at(-1) || project.directory}</strong><small>{project.directory}</small></span>
          <div className="home-actions">
            {pinned&&latest&&!matchesVersion(String(pinned.versionId),latest)&&<Button data-telemetry-id="studio.home.view-new-template-version" size="sm" variant="ghost" onClick={()=>{
              location.assign(communityHref(templateLink(pinned.templateId,latest.versionNumber)));
            }}>{copy('有新版模板','New template version')}</Button>}
            <Button data-telemetry-id="studio.home.open-recent" variant="outline" disabled={Boolean(opening)} onClick={()=>void openRecent(project.directory)}>{opening===project.directory ? copy('正在打开…','Opening…') : copy('打开','Open')}</Button>
          </div>
        </li>;})}</ul>
      </section>}
      {showingCommunity && <CommunityProvider siteOrigin={new URL(site).origin} locale={locale} href={communityHref}
        requestLogin={accountClick} createLocal={beginTemplateImport} readRequirements={getRequirements} saveRequirements={persistRequirements}>
        <div className="mh-hub-studio"><div className="hub-main wrap">
          {tab==='favorites' ? (!authLoaded?<Loading/>:scope.accountId?
            <FavoritesPage key={scope.generation} client={client} userId={scope.accountId}/>:
            <div className="hub-empty panel"><h2>{copy('登录后查看收藏','Sign in to view your saved templates')}</h2><Button data-telemetry-id="studio.home.favorites.sign-in" onClick={accountClick}>{copy('登录','Sign in')}</Button></div>)
          : !handoffLoaded&&(seedIntent||templateId)?<Loading/>
          : templateId?<DetailPage key={JSON.stringify([templateId,versionId])} client={client} templateId={templateId} versionId={versionId||undefined} account={account}/>
          : <CatalogPage client={client}/>}
        </div></div>
      </CommunityProvider>}
      {state&&enabled&&tab==='publish'&&<CommunityProvider siteOrigin={new URL(site).origin} locale={locale}><Publishing request={request} client={client} copy={copy} draftId={draftId} openDraft={id=>switchTab('publish',id)} scope={scope} scopeNow={scopeNow} externalLinksAllowed={scopedHubAccount?.externalSourceLinksAllowed ?? false} publicName={scopedHubAccount?.publicName} requireAccount={accountClick}/></CommunityProvider>}
    </main>
    <Dialog open={accountOpen} onOpenChange={open=>{setAccountOpen(open);if(!open)setPendingTemplateImport(undefined);}}>
      <DialogContent className="home-account">
        <DialogTitle>{copy('MotionHarness 账号','MotionHarness account')}</DialogTitle>
        <DialogDescription>{copy('Studio 使用 CLI 设备授权。即使已登录官网，也请在浏览器里确认此安装的授权。','Studio uses CLI device authorization. Confirm this installation in your browser even if you already signed in on the website.')}</DialogDescription>
        {auth.status==='signed_in' ? <>
          <p>{auth.user?.displayName || auth.user?.id}</p>
          <Button data-telemetry-id="studio.home.sign-out" variant="outline" disabled={accountAction} onClick={()=>void changeAccount('logout')}>{copy('退出登录','Sign out')}</Button>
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
  </div>;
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
