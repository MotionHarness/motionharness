import { randomUuid } from '@motionharness/core/browser-crypto';
import { createRoot } from 'react-dom/client';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowUpRight, Cloud, FolderOpen, Heart, LayoutGrid, Upload } from 'lucide-react';
import { getLocale, initializeBrowserI18n, setLocale, subscribeLocale } from '@motionharness/core/i18n';
import { ProjectLaunchDialog, StudioChrome, StudioMark, StudioWordmark, StudioThemeProvider, rememberTutorialHandoff } from '@motionharness/studio/local';
import { Button } from '@motionharness/ui/button';
import { ButtonGroup } from '@motionharness/ui/button-group';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@motionharness/ui/dialog';
import { LanguageMenu } from '@motionharness/ui/language-menu';
import '@motionharness/ui/styles.css';
import '@motionharness/studio/styles.css';
import '@motionharness/studio/template-community.css';
import {CatalogPage, CommunityNavigation, CommunityProvider, DetailPage, Empty, FavoritesPage, Loading, PageHeading, fixedTemplateUrl, parseTemplateDetail, type LocalTemplateIntent} from '@motionharness/studio/template-community';
import {createStudioCommunityClient} from './studio-community-client.js';
import './studio-home.css';
import {
  createHomeRequest, emptyHandoff, errorText, localUrl, readStored, updateAccountScope, webUrl, writeStored,
  type AccountScope, type Auth, type Copy, type Handoff, type HomeRequest, type HomeState, type RecentProject,
} from './studio-home-client.js';
import { Publishing } from './studio-home-publish.js';
import { RecentProjectsSection } from './studio-home-recent.js';
import { StudioSubmissionsPage } from './studio-home-submissions.js';
import { CloudReview } from './studio-home-cloud.js';
import { StudioHubAccount } from './studio-hub-account.js';

function existingProjectAgentPrompt(copy:Copy, link:string, directory:string) {
  return copy(
    `请在已创建的 MotionHarness 工程目录中继续创作：\n${directory}\n模板版本：${link}`,
    `Please work in this existing MotionHarness project directory:\n${directory}\nTemplate version: ${link}`);
}

type Tab = 'home'|'community'|'favorites'|'publish'|'submissions'|'cloud';
const signedOut:Auth = {status:'signed_out'};
const normalizeHandoff = (value?: Partial<Handoff> | null): Handoff => ({
  templateId: typeof value?.templateId === 'string' ? value.templateId : '',
  versionId: typeof value?.versionId === 'string' ? value.versionId : '',
  directory: typeof value?.directory === 'string' ? value.directory : '',
});
const handoffStorage = 'mh-studio-handoff-id';
const handoffKey = (id:string) => 'mh-studio-handoff:'+id;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const nowQuery = () => new URLSearchParams(location.search);
const selectedTab = (query: URLSearchParams) => {
  const requested = query.get('tab');
  return requested==='community'||requested==='favorites'||requested==='publish'||requested==='submissions'||requested==='cloud' ? requested : 'home';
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
  const [handoff,setHandoff] = useState(() => normalizeHandoff(readStored<Partial<Handoff>>(handoffKey(handoffId),emptyHandoff)));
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
    void request<Partial<Handoff>|null>('handoff/get',{id:handoffId},controller.signal).then(value=> {
      if (!controller.signal.aborted&&!handoffChanged.current&&typeof value?.templateId==='string') {const clean=normalizeHandoff(value);setHandoff(clean);writeStored(handoffKey(handoffId),clean);}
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
    if(next!=='publish'&&next!=='cloud')nextDraft='';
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
    const clean=normalizeHandoff(value);
    handoffChanged.current=true;setHandoff(clean);writeStored(handoffKey(handoffId),clean);
    // Serialize writes; an earlier selection cannot arrive after the latest.
    handoffWrite.current=handoffWrite.current.catch(()=>{}).then(()=>request('handoff/set',{id:handoffId,...clean})).catch(()=>{});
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
  const beginTemplateImport=(intent:LocalTemplateIntent)=>{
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
    const instructions=existingProjectAgentPrompt(copy,templateImport.link,result.directory);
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
  const showingPublish=!!state&&enabled&&(tab==='publish'||tab==='submissions');
  const activeNav: 'home'|'community'|'publish'|'cloud' =
    tab==='community'||tab==='favorites' ? 'community'
    : tab==='publish'||tab==='submissions' ? 'publish'
    : tab==='cloud' ? 'cloud'
    : 'home';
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

  const motionHub = enabled && tab !== 'home';
  useEffect(() => { document.title = motionHub ? 'Motion Hub' : 'MotionHarness Studio'; }, [motionHub]);
  return <StudioChrome className="mh-home">
    <header className="home-top"><div className="home-top-inner">
      <button data-telemetry-id="studio.home.wordmark" type="button" className="home-wordmark" aria-label="MotionHarness Studio" onClick={()=>switchTab('home')}>
        <StudioMark className="home-brand-mark"/>
        <StudioWordmark className="home-brand-lettering"/>
      </button>
      <CommunityNavigation className="home-nav" label={motionHub ? 'Motion Hub' : copy('Studio 导航','Studio navigation')} current={activeNav}
        items={([
          ['home',FolderOpen,copy('最近工程','Recent projects')],
          ['community',LayoutGrid,copy('模板社区','Template community')],
          ['publish',Upload,copy('我的投稿','My submissions')],
          ['cloud',Cloud,copy('分享审阅','Share & review')],
        ] as const).filter(([item])=>enabled||item==='home').map(([item,Icon,label])=>({
          id:item, telemetryId:`studio.home.tab.${item}`, content:<><Icon aria-hidden="true"/>{label}</>,
          select:()=>switchTab(item,item==='publish'&&tab==='publish'?draftId:item==='cloud'&&tab==='cloud'?draftId:''),
        }))}/>
      <div className="home-actions home-top-actions">
        <LanguageMenu data-telemetry-id="studio.home.change-language" label={copy('界面语言','Language')} value={locale} onValueChange={setLocale}/>
        {enabled&&<StudioHubAccount home={location.href} onOpenCommunity={()=>switchTab('community')} onOpenPublish={()=>switchTab('publish',tab==='publish'?draftId:'')} onOpenCloud={()=>switchTab('cloud',tab==='cloud'?draftId:'')} onOpenAccount={accountClick}/>}
      </div>
    </div></header>
    <main className={showingCommunity?'home-main home-main--community':'home-main'}>
      {loading===0&&!state&&!loadError && <p role="status">{copy('正在启动 Studio…','Starting Studio…')}</p>}
      {loadError && <p role="alert">{loadError} <Button data-telemetry-id="studio.home.retry-state" onClick={()=>setLoading(loading+1)}>{copy('重试','Retry')}</Button></p>}
      {tutorialBusy && <p role="status">{copy('正在准备独立的教程工程…','Preparing a separate tutorial project…')}</p>}
      {tutorialError && <p className="home-band home-error" role="alert">{tutorialError} <Button data-telemetry-id="studio.home.retry-tutorial" onClick={()=>void runTutorial()}>{copy('重试打开教程','Retry opening the tutorial')}</Button></p>}
      {state&&enabled&&tab==='cloud'&&<CloudReview
        request={request}
        draftId={draftId}
        recent={state.recent}
        copy={copy}
        site={site}
        openDraft={id=>switchTab('cloud',id)}
        back={()=>switchTab('home')}
        authLoaded={authLoaded}
        signedIn={Boolean(scope.accountId)}
        accountGeneration={scope.generation}
        requireAccount={accountClick}
      />}
      {state && (tab==='home'||!enabled) && <RecentProjectsSection
        recent={state.recent}
        enabled={enabled}
        copy={copy}
        request={request}
        opening={opening}
        openError={openError}
        tutorialBusy={tutorialBusy}
        latestVersions={latestVersions}
        communityHref={communityHref}
        onOpenRecent={openRecent}
        onUpdateRecent={(next: RecentProject[]) => setState(previous => previous ? { ...previous, recent: next } : previous)}
        onLaunch={(mode, opener) => { launchOpener.current = opener; setLaunch(mode); }}
        onStartTutorial={() => void runTutorial()}
        onBrowseCommunity={() => switchTab('community')}
      />}
      {showingCommunity && <CommunityProvider siteOrigin={new URL(site).origin} locale={locale} href={communityHref}
        requestLogin={accountClick} createLocal={beginTemplateImport}>
        <div className="mh-hub-studio"><div className="hub-main wrap">
          {(() => {
            const communitySubnav = <div className="home-community-subnav-wrap">
              <ButtonGroup className="hub-filters" variant="segmented" aria-label={copy('模板社区视图','Template community views')}>
                <Button
                  size="sm"
                  variant="ghost"
                  data-telemetry-id="studio.home.community.view-catalog"
                  aria-pressed={tab==='community'}
                  onClick={()=>switchTab('community')}
                ><LayoutGrid size={14} aria-hidden="true"/>{copy('全部模板','All templates')}</Button>
                <Button
                  size="sm"
                  variant="ghost"
                  data-telemetry-id="studio.home.tab.favorites"
                  aria-pressed={tab==='favorites'}
                  onClick={()=>switchTab('favorites')}
                ><Heart size={14} aria-hidden="true"/>{copy('我的收藏','Saved templates')}</Button>
              </ButtonGroup>
            </div>;
            const hubHeading = <PageHeading
              title={<span className="hub-wordmark">Motion Hub</span>}
              description={copy('在线查看动效，挑一个模板交给 Agent，在本地继续创作。','Preview motion templates online, then hand one to your Agent to customize locally.')}
            />;
            if (tab==='favorites') {
              if (!authLoaded) return <>{hubHeading}{communitySubnav}<Loading/></>;
              if (scope.accountId) return <FavoritesPage key={scope.generation} client={client} userId={scope.accountId} heading={hubHeading} afterHeading={communitySubnav}/>;
              return <>{hubHeading}{communitySubnav}<Empty title={copy('登录后查看收藏','Sign in to view your saved templates')}>
                <Button data-telemetry-id="studio.home.favorites.sign-in" onClick={accountClick}>{copy('登录','Sign in')}</Button>
              </Empty></>;
            }
            if (!handoffLoaded&&(seedIntent||templateId)) return <Loading/>;
            if (templateId) return <DetailPage key={JSON.stringify([templateId,versionId])} client={client} templateId={templateId} versionId={versionId||undefined} account={account}
              renderSecondary={template => template.studioAvailable ? <Button variant="outline" asChild><a data-telemetry-id="studio.community.detail.open-cloud-studio" className="hub-button hub-studio-link"
                href={new URL(`/templates/${encodeURIComponent(template.id)}/studio`, site).href} target="_blank" rel="noopener noreferrer">
                <Cloud size={16}/>{copy('云端Studio预览','Cloud Studio Preview')}<ArrowUpRight size={14} aria-hidden="true"/>
              </a></Button> : null}/>;
            return <CatalogPage client={client} afterHeading={communitySubnav}/>;
          })()}
        </div></div>
      </CommunityProvider>}
      {showingPublish&&<CommunityProvider siteOrigin={new URL(site).origin} locale={locale} href={communityHref}>
        <Publishing
          request={request}
          client={client}
          copy={copy}
          draftId={tab==='publish'?draftId:''}
          openDraft={id=>switchTab('publish',id)}
          scope={scope}
          scopeNow={scopeNow}
          requireAccount={accountClick}
          submissions={
            !authLoaded ? <Loading/>
            : scope.accountId ? <StudioSubmissionsPage key={scope.generation} embedded client={client} copy={copy} openPublish={()=>switchTab('publish')}/>
            : <section className="home-stack publish-submissions-section">
                <div className="publish-submissions-head">
                  <div>
                    <h2>{copy('已提交的模板','Submitted templates')}</h2>
                    <p>{copy('按模板管理已发布、审核中或已下架的版本。','Manage your published, pending, and withdrawn versions grouped by template.')}</p>
                  </div>
                </div>
                <div className="home-panel home-empty publish-submissions-empty">
                  <h2>{copy('登录后查看已提交的模板','Sign in to view your submitted templates')}</h2>
                  <Button data-telemetry-id="studio.home.submissions.sign-in" onClick={accountClick}>{copy('登录','Sign in')}</Button>
                </div>
              </section>
          }
        />
      </CommunityProvider>}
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
        </> : <Button data-telemetry-id="studio.home.start-authorization" disabled={accountAction} onClick={()=>void changeAccount('login')}>{copy('在浏览器中登录 / 注册','Sign in or register in browser')}</Button>}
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
