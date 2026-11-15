import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, ClipboardCopy, RefreshCw } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { Input } from '@motionharness/ui/input';
import { Textarea } from '@motionharness/ui/textarea';
import { errorText, localUrl, readStored, writeStored, type AccountScope, type Copy, type HomeRequest } from './studio-home-client.js';

export type Metadata = {title:string;description:string;license:string;attribution:string;templateId?:string|null;externalSourceUrl?:string|null};
type Media = {path:string;name?:string;bytes:number;originalBytes:number;kind:string;optimizable:boolean;modified?:boolean;issue?:string;recommendedMaxEdge?:number;dimensions?:{width:number;height:number}};
type Preferences = {resize:Record<string,boolean>;replacements:Record<string,string>;useOldSource:boolean};
type OwnSubmission = {templateId:string;title:string;version:number};
type TemplateChoices = {generation:number; items?:OwnSubmission[]; error?:string};
type Submission = {id:string;templateId:string;version?:number;state:string;reviewReason?:string|null;job?:{state?:string;phase?:string;errorCode?:string|null;retryable?:boolean}|null;diagnostics?:{attempt:number;phase:string;code:string;message?:string|null}[]};
export type Draft = {
  id:string;revision:number;source:string;sourceChanged:boolean;directory:string;metadata:Metadata;
  inspection?:{packageBytes:number;originalPackageBytes?:number;limitBytes:number;limitConfirmed?:boolean;items:Media[]};
  verification?:{revision:number;packageBytes:number;sha256:string;previewedAt?:number};studioUrl?:string;evidenceUrl?:string;
  frozen?:{revision:number;packageBytes:number;sha256:string};
  submission?:Submission;accountId?:string;submissionOwner?:string;submissionAttempt?:{state:string;owner?:string};
  task?:{id:string;status:'running'|'completed'|'cancelled'|'failed'|'interrupted';error?:string;beforePackageBytes?:number;afterPackageBytes?:number;results?:{resultPath:string;dimensions?:{width:number;height:number}}[]};
  preferences?:Partial<Preferences>;
  removedAuthorMarkers?:number;

};
const draftMetadata = (id:string) => 'mh-studio-publish-metadata:'+id;
function bytes(value:number) {
  return value < 1024 ? value+' B' : value < 2**20 ? (value/1024).toFixed(1)+' KiB' : (value/2**20).toFixed(2)+' MiB';
}

export function Publishing({draftId, openDraft, request, copy, scope, scopeNow, externalLinksAllowed, requireAccount}: {
  draftId:string;openDraft(id:string):void;request:HomeRequest;copy:Copy;scope:AccountScope;scopeNow():AccountScope;
  externalLinksAllowed:boolean;requireAccount():void;
}) {
  const [draft,setDraft] = useState<Draft>();
  const [drafts,setDrafts] = useState<Draft[]>();
  const [source,setSource] = useState('');
  const [metadata,setMetadata] = useState<Metadata>();
  const [sourceDecision,setSourceDecision] = useState('');
  const [pending,setPending] = useState('');
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');
  const [retry,setRetry] = useState(0);
  const [retryTemplates,setRetryTemplates] = useState(0);
  const [templateChoices,setTemplateChoices] = useState<TemplateChoices>();
  const [replacements,setReplacements] = useState<Record<string,string>>({});
  const [previewOpened,setPreviewOpened] = useState<number>();
  const [resize,setResize] = useState<Record<string,boolean>>({});
  const [previewUrl,setPreviewUrl] = useState('');
  const active = useRef(true), busy = useRef(false), currentId = useRef(draftId);
  const preferencesWrite=useRef<Promise<unknown>>(Promise.resolve());
  currentId.current = draftId;
  useEffect(() => {active.current = true;return () => {active.current = false;};},[]);
  useEffect(() => {
    const controller = new AbortController();
    setDraft(undefined);setDrafts(undefined);setMetadata(undefined);setSourceDecision(readStored('mh-studio-source-decision:'+draftId,''));setError('');setNotice('');setReplacements({});setResize({});setPreviewOpened(undefined);setPreviewUrl('');
    if (draftId) {
      void request<Draft>('publish/get',{id:draftId},controller.signal).then(item => {
        if (!controller.signal.aborted) {
          setDraft(item);
          setResize(item.preferences?.resize??{});setReplacements(item.preferences?.replacements??{});
          if(item.preferences?.useOldSource)setSourceDecision(item.id);
          const local=readStored<{revision:number;metadata:Metadata}|null>(draftMetadata(item.id),null);
          setMetadata(local?.revision===item.revision ? local.metadata : item.metadata);
        }
      },cause => {if (!controller.signal.aborted) setError(errorText(cause));});
    } else {
      void request<{items:Draft[]}>('publish/list',{},controller.signal).then(value => {
        if (!controller.signal.aborted) setDrafts(value.items);
      },cause => {if (!controller.signal.aborted) setError(errorText(cause));});
    }
    return () => controller.abort();
  },[draftId,request,retry]);
  useEffect(() => {
    if (!draftId || !scope.accountId || !scope.credentialId) return;
    const controller = new AbortController();
    const {accountId,credentialId,generation} = scope;
    const current = () => !controller.signal.aborted && scopeNow().generation === generation;
    setTemplateChoices({generation});
    void request<{items:OwnSubmission[]}>('hub/submissions',{accountId,credentialId},controller.signal).then(result => {
      if (!current()) return;
      const latest=new Map<string,OwnSubmission>();
      for(const item of result.items){
        const previous=latest.get(item.templateId);
        if(!previous||previous.version<item.version)latest.set(item.templateId,item);
      }
      setTemplateChoices({generation,items:[...latest.values()].sort((a,b)=>a.title.localeCompare(b.title))});
    }).catch(cause => {if(current())setTemplateChoices({generation,error:errorText(cause)});});
    return () => controller.abort();
  },[draftId,request,retryTemplates,scope.accountId,scope.credentialId,scope.generation,scopeNow]);
  const updateDraft = (item:Draft, expectedTask?:string) => setDraft(previous => {
    if (!previous||previous.id!==item.id)return expectedTask?previous:item;
    if (previous.revision>item.revision ||
        expectedTask&&(previous.task?.id!==expectedTask||previous.task.status!=='running')) return previous;
    return item;
  });
  useEffect(() => {
    if(draft?.task?.status!=='running')return;
    const controller=new AbortController();
    const timer=window.setInterval(()=>{
      void request<Draft>('publish/get',{id:draft.id},controller.signal).then(item=>{
        if(!controller.signal.aborted)updateDraft(item,draft.task?.id);
      },cause=>{if(!controller.signal.aborted)setError(errorText(cause));});
    },1250);
    return()=>{controller.abort();window.clearInterval(timer);};
  },[draft?.id,draft?.task?.id,draft?.task?.status,request]);
  useEffect(() => {
    if (!draft?.submission || !['processing','uploading'].includes(draft.submission.state) || !scope.accountId ||
        draft.submissionAttempt?.owner&&draft.submissionAttempt.owner!==scope.accountId) return;
    const controller=new AbortController();
    let checking=false;
    const timer=window.setInterval(()=>{
      if(busy.current||checking||document.hidden)return;
      checking=true;
      void request<Draft>('publish/status',{id:draft.id,revision:draft.revision,accountId:scope.accountId,credentialId:scope.credentialId},controller.signal)
        .then(item=>{if(!controller.signal.aborted&&scopeNow().generation===scope.generation)updateDraft(item);})
        .catch(()=>{/* Keep the visible state and allow explicit refresh. */}).finally(()=>{checking=false;});
    },5000);
    return()=>{controller.abort();window.clearInterval(timer);};
  },[draft?.id,draft?.revision,draft?.submission?.state,draft?.submissionAttempt?.owner,request,scope.accountId,scope.credentialId,scope.generation,scopeNow]);

  const run = async (label:string, handler:(valid:()=>boolean,current:AccountScope)=>Promise<void>, accountSensitive=false) => {
    if (busy.current) return;
    const id = currentId.current, captured = scopeNow();
    const valid = () => active.current && id===currentId.current && (!accountSensitive || captured.generation===scopeNow().generation && captured.accountId===scopeNow().accountId);
    busy.current = true;setPending(label);setError('');setNotice('');
    try {await handler(valid,captured);} catch (cause) {if (valid()) setError(errorText(cause));}
    finally {busy.current = false;if(active.current)setPending('');}
  };
  const create = (value:string) => run(copy('正在准备发布副本…','Preparing a publishing copy…'),async valid => {
    const result = await request<Draft>('publish/create',{source:value});
    if (valid()) openDraft(result.id);
  });
  const status = (label:string, operation:'status'|'retry'|'submit') => {
    if (!scope.accountId) {requireAccount();return;}
    if (!draft) return;
    void run(label,async(valid,current) => {
            try {
        const result = await request<Draft>('publish/'+operation,{id:draft.id,revision:draft.revision,accountId:current.accountId,credentialId:current.credentialId});
        if (valid()) updateDraft(result);
      } catch(cause) {
        // A dropped reply may follow a committed submission. Reconcile local durable state.
        if(valid()) {
          const saved=await request<Draft>('publish/get',{id:draft.id}).catch(()=>undefined);
          if(saved&&valid())updateDraft(saved);
        }
        throw cause;
      }
    },true);
  };
  const changePreferences = (patch:Partial<Preferences>) => {
    if(!draft)return;
    const preferences={resize,replacements,useOldSource:sourceDecision===draft.id,...patch};
    if(patch.resize)setResize(patch.resize);
    if(patch.replacements)setReplacements(patch.replacements);
    if(patch.useOldSource!==undefined){
      setSourceDecision(patch.useOldSource?draft.id:'');
      writeStored('mh-studio-source-decision:'+draft.id,patch.useOldSource?draft.id:'');
    }
    preferencesWrite.current=preferencesWrite.current.catch(()=>{}).then(()=>request('publish/preferences',{id:draft.id,revision:draft.revision,preferences})).catch(cause=>{
      if(active.current&&currentId.current===draft.id)setError(errorText(cause));
    });
  };
  const edit = (key:keyof Metadata, value:string) => {
    if (!metadata||!draft) return;
    const change = {...metadata,[key]:(key==='templateId'||key==='externalSourceUrl') ? value.trim()||null : value};
    setMetadata(change);writeStored(draftMetadata(draft.id),{revision:draft.revision,metadata:change});
  };
  const changeDraft = (action:string, body:Record<string,unknown>={}, label=copy('正在处理副本…','Working on the publishing copy…')) => {
    if (!draft) return;
    void run(label,async valid => {
      const item = await request<Draft>('publish/'+action,{id:draft.id,revision:draft.revision,...body});
      if (valid()) updateDraft(item);
    });
  };
  const saveMetadata = () => {
    if (!draft || !metadata) return;
    void run(copy('正在保存投稿资料…','Saving submission details…'),async valid => {
      const item = await request<Draft>('publish/metadata',{id:draft.id,revision:draft.revision,metadata});
      if (valid()) {updateDraft(item);setMetadata(item.metadata);writeStored(draftMetadata(item.id),{revision:item.revision,metadata:item.metadata});setNotice(copy('投稿资料已保存。','Submission details saved.'));}
    });
  };
  useEffect(()=>{
    if(!draft||!metadata||busy.current||pending||draft.task?.status==='running'||draft.submission||
       JSON.stringify(metadata)===JSON.stringify(draft.metadata)||Boolean(error))return;
    const timer=window.setTimeout(saveMetadata,1100);
    return()=>window.clearTimeout(timer);
  },[metadata,draft,pending,error]);
  if (!draftId) return <section className="home-stack">
    <h1>{copy('投稿工作台','Publishing workspace')}</h1>
    <p>{copy('从已有工程或 .vmg 制作独立的发布副本。处理素材不会改变原件。也可以从 Studio 打开的工程进入投稿。','Create a separate publishing copy from a project or .vmg. Media processing leaves the original intact. You can also start from the project open in Studio.')}</p>
    <form className="home-panel home-stack" onSubmit={event => {event.preventDefault();if(source.trim())void create(source.trim());}}>
      <label>{copy('工程目录或 .vmg 文件的绝对路径','Absolute path to a project directory or .vmg file')}<Input data-telemetry-id="studio.home.publish.source-path" value={source} required autoComplete="off" disabled={Boolean(pending)} onChange={event => setSource(event.target.value)}/></label>
      <Button data-telemetry-id="studio.home.publish.create-copy" type="submit" disabled={Boolean(pending)||!source.trim()}>{copy('建立发布副本并检查','Create and inspect publishing copy')}</Button>
    </form>
    {pending && <p role="status">{pending}</p>}
    {error && <p role="alert">{error} <Button data-telemetry-id="studio.home.publish.retry-list" size="sm" variant="outline" onClick={() => setRetry(retry+1)}>{copy('重试读取草稿','Retry loading drafts')}</Button></p>}
    <h2>{copy('继续投稿','Resume a draft')}</h2>
    {drafts?.length === 0 && <p>{copy('没有发布草稿。','There are no publishing drafts yet.')}</p>}
    <ul className="home-list">{drafts?.map(item => <li key={item.id}>
      <span><b>{item.metadata.title || copy('未命名草稿','Untitled draft')}</b><small>{item.source}</small></span>
      <Button data-telemetry-id="studio.home.publish.resume-draft" variant="outline" onClick={() => openDraft(item.id)}>{copy('继续','Resume')}</Button>
    </li>)}</ul>
  </section>;
  if (!draft || !metadata) return <section><Button data-telemetry-id="studio.home.publish.back" variant="ghost" onClick={() => openDraft('')}><ArrowLeft/>{copy('返回草稿','Back to drafts')}</Button>
    {error ? <p role="alert">{error} <Button data-telemetry-id="studio.home.publish.retry-draft" onClick={() => setRetry(retry+1)}>{copy('重试','Retry')}</Button></p> : <p role="status">{copy('正在读取草稿…','Loading draft…')}</p>}</section>;

  const candidate = draft.inspection, submission = draft.submission;
  const overLimit = candidate?.limitConfirmed===true && candidate.packageBytes>candidate.limitBytes;
  const issueCount = candidate?.items.filter(item => item.issue).length ?? 0;
  const optimized = candidate?.items.filter(item => item.optimizable&&!item.issue) ?? [];
  const optimize = (item:Media) => ({path:item.path,action:'optimize',...(item.recommendedMaxEdge&&resize[item.path]?{maxEdge:item.recommendedMaxEdge}:{})});
  const verification = draft.verification?.revision===draft.revision ? draft.verification : undefined;
  const savedPreview = verification && (previewUrl || (draft.studioUrl ? localUrl(draft.studioUrl).href : undefined));
  const evidence = verification&&draft.evidenceUrl ? localUrl(draft.evidenceUrl).href : undefined;
  const frozen = draft.frozen?.revision===draft.revision ? draft.frozen : undefined;
  const running = draft.task?.status==='running';
  const owner = draft.accountId??draft.submissionOwner??draft.submissionAttempt?.owner;
  const blockedByOwner = Boolean(owner&&owner!==scope.accountId);
  const modified = JSON.stringify(metadata)!==JSON.stringify(draft.metadata);
  const unresolvedSource = !submission && draft.submissionAttempt?.state!=='pending' && draft.sourceChanged && sourceDecision!==draft.id;
  const locked = Boolean(pending || submission || unresolvedSource || running || draft.submissionAttempt?.state==='pending');
  const required = Boolean(metadata.title.trim() && metadata.license.trim());
  const target = metadata.templateId ?? '';
  const availableTemplates = templateChoices?.generation === scope.generation ? templateChoices : undefined;
  const selectedTemplate = availableTemplates?.items?.find(item=>item.templateId===target);
  const unconfirmedTarget = Boolean(target && !selectedTemplate);
  const blockedTarget = unconfirmedTarget && draft.submissionAttempt?.state!=='pending';

  const states:Record<string,string> = {uploading:copy('等待上传','Awaiting upload'),processing:copy('正在构建和校验','Building and validating'),pending_review:copy('等待人工审核','Awaiting manual review'),published:copy('已发布','Published'),rejected:copy('未通过审核','Rejected'),failed:copy('构建失败','Build failed'),cancelled:copy('已取消','Cancelled')};
  return <section className="home-stack">
    <Button data-telemetry-id="studio.home.publish.back" variant="ghost" className="home-align-start" onClick={() => openDraft('')}><ArrowLeft/>{copy('返回草稿','Back to drafts')}</Button>
    <header><p className="home-kicker">{copy('发布副本','Publishing copy')} · {draft.revision}</p><h1>{draft.metadata.title||copy('准备投稿','Prepare a submission')}</h1><p className="home-path">{draft.directory}</p></header>
    {pending && <p className="home-band" role="status">{pending}</p>}{notice && <p role="status">{notice}</p>}
    {error && <p className="home-band home-error" role="alert">{error}</p>}
    {draft.removedAuthorMarkers ? <p className="home-band">{copy('发布副本已移除原工程的作者标记。','Author annotations were removed from the publishing copy.')} ({draft.removedAuthorMarkers})</p> : null}
    {running&&<div className="home-band home-actions"><p role="status">{copy('正在后台处理素材。你可以关闭此页，稍后继续。','Media preparation is running in the background. You can close this page and return later.')}</p><Button data-telemetry-id="studio.home.publish.cancel-processing" variant="outline" onClick={()=>changeDraft('cancel',{taskId:draft.task?.id})}>{copy('取消处理','Cancel processing')}</Button></div>}
    {draft.task && !running && ['failed','interrupted','cancelled'].includes(draft.task.status)&&<p role={draft.task.error?'alert':'status'}>{draft.task.error??(draft.task.status==='cancelled'?copy('已取消处理；副本没有被改写。','Processing cancelled; the copy was left unchanged.'):copy('处理未完成，可以重新开始。','Processing did not complete. You can start again.'))}</p>}
    {unresolvedSource && <div className="home-band home-stack"><p>{copy('原工程自创建副本以来已有变化。重新生成会建立另一个草稿，也可以明确继续使用此副本。','The original changed after this copy was created. Make a fresh copy or explicitly keep this one.')}</p>
      <div className="home-actions"><Button data-telemetry-id="studio.home.publish.regenerate" disabled={Boolean(pending)} onClick={() => {setPreviewOpened(undefined);setSourceDecision('');writeStored('mh-studio-source-decision:'+draft.id,'');changeDraft('regenerate');}}>{copy('从原工程重新生成','Create a fresh copy')}</Button><Button data-telemetry-id="studio.home.publish.keep-copy" variant="outline" onClick={() => changePreferences({useOldSource:true})}>{copy('继续使用此副本','Keep this copy')}</Button></div></div>}
    <section className="home-panel home-stack">
      <h2>{copy('检查与整理素材','Inspect and prepare media')}</h2>
      <p>{copy('配额内可以保留原始画质。素材操作只影响发布副本，可以逐项恢复。','Keep original quality if the package fits. Media changes affect only this copy and can be undone per file.')}</p>
      <div className="home-actions">
        <Button data-telemetry-id="studio.home.publish.inspect" variant="outline" disabled={locked} onClick={() => changeDraft('inspect')}>{candidate ? copy('重新检查','Check again') : copy('检查体积与素材','Inspect size and media')}</Button>
        <Button data-telemetry-id="studio.home.publish.optimize-recommended" variant="outline" disabled={locked||!optimized.length} onClick={() => changeDraft('process',{items:optimized.map(optimize)},copy('正在精简素材…','Optimizing media…'))}>{copy('按推荐方案精简','Apply recommended optimizations')}</Button>
      </div>
      {candidate && <>
        <p>{candidate.originalPackageBytes != null && <>{bytes(candidate.originalPackageBytes)} → </>}<b>{bytes(candidate.packageBytes)}</b> · {candidate.limitConfirmed ? copy('服务端上传上限','Server upload limit') : copy('离线参考上限；实际以上传时为准','Offline estimate; the server checks the limit on upload')}: {bytes(candidate.limitBytes)}{overLimit && <> · {copy('超出上传配额','Over the upload limit')}</>}</p>
        {draft.task?.status==='completed'&&draft.task.beforePackageBytes!=null&&draft.task.afterPackageBytes!=null&&<p role="status">{copy('本次处理后的投稿包','Package after this operation')}: {bytes(draft.task.beforePackageBytes)} → {bytes(draft.task.afterPackageBytes)}</p>}
        <ul className="home-list home-media">{candidate.items.map(item => {const dimensions=item.dimensions??draft.task?.results?.find(result=>result.resultPath===item.path)?.dimensions;return <li key={item.path}>
          <div><strong>{item.name??item.path}</strong><small>{item.kind} · {bytes(item.originalBytes)} → {bytes(item.bytes)}{dimensions && ' · '+dimensions.width+' × '+dimensions.height}</small>{item.issue && <p role="status">{item.issue}</p>}</div>
          <div className="home-stack">
            {item.recommendedMaxEdge && item.optimizable && <label className="home-checkbox"><input data-telemetry-id="studio.home.publish.resize-image" type="checkbox" disabled={locked} checked={Boolean(resize[item.path])} onChange={event=>changePreferences({resize:{...resize,[item.path]:event.target.checked}})}/>
                {copy('最长边上限','Longest edge limit')} {item.recommendedMaxEdge} px {copy('（超过才缩小）','(resize only if larger)')}</label>}
            <div className="home-actions">
              <Button data-telemetry-id="studio.home.publish.optimize-item" size="sm" variant="outline" disabled={locked||!item.optimizable||Boolean(item.issue)} onClick={() => changeDraft('process',{items:[optimize(item)]})}>{copy('精简','Optimize')}</Button>
              <Button data-telemetry-id="studio.home.publish.restore-item" size="sm" variant="outline" disabled={locked||!item.modified} onClick={() => changeDraft('restore',{path:item.path})}>{copy('恢复原件','Restore original')}</Button>
            </div>
            <form className="home-actions" onSubmit={event => {event.preventDefault();changeDraft('process',{items:[{path:item.path,action:'replace',source:replacements[item.path]?.trim()}]});}}>
              <Input data-telemetry-id="studio.home.publish.replacement-path" aria-label={copy('替换文件绝对路径','Absolute path of replacement file')+' '+item.path} placeholder={copy('替换文件绝对路径','Replacement file path')} disabled={locked} value={replacements[item.path]??''} onChange={event => setReplacements(values => ({...values,[item.path]:event.target.value}))} onBlur={event=>changePreferences({replacements:{...replacements,[item.path]:event.target.value}})}/>
              <Button data-telemetry-id="studio.home.publish.replace-item" size="sm" variant="outline" type="submit" disabled={locked||!replacements[item.path]?.trim()}>{copy('替换','Replace')}</Button>
            </form>
          </div>
        </li>;})}</ul>
        {issueCount>0 && <div className="home-band"><p>{copy('有些引用需要人工确认。可把问题交给 Agent，在副本中修正后重新检查。','Some references need review. Give these issues to an Agent and check the copy again after fixing them.')}</p>
          <Button data-telemetry-id="studio.home.publish.copy-reference-issues" variant="outline" onClick={() => void run(copy('正在复制…','Copying…'),async valid => {
            await navigator.clipboard.writeText(copy('请仅修正此 MotionHarness 发布副本中的素材引用，不要改原工程：','Fix media references only in this MotionHarness publishing copy. Leave the original alone:')+'\n'+draft.directory+'\n\n'+candidate.items.filter(item=>item.issue).map(item=>item.path+': '+item.issue).join('\n'));
            if(valid())setNotice(copy('已复制副本路径和问题。','Copied the publishing copy path and issues.'));
          })}><ClipboardCopy/>{copy('复制问题给 Agent','Copy issues for Agent')}</Button></div>}
      </>}
    </section>
    <section className="home-panel home-stack">
      <h2>{copy('预览与验证','Preview and validate')}</h2>
      <p>{copy('在预览中检查画面和声音，再锁定要上传的版本。修改副本后需要再次验证。','Inspect the picture and audio in Studio, then lock the version for upload. Validate again after editing the copy.')}</p>
      <div className="home-actions">
        <Button data-telemetry-id="studio.home.publish.preview" variant="outline" disabled={locked||!candidate} onClick={() => {
          // Open before the async request so browser popup policy does not block the preview.
          const windowRef=window.open('about:blank','_blank');
          if(windowRef)windowRef.opener=null;
          void run(copy('正在重开预览…','Reopening preview…'),async valid => {
            try {
              const result=await request<Draft & {studioUrl:string}>('publish/preview',{id:draft.id,revision:draft.revision});
              if(!valid()){windowRef?.close();return;}
              const url=localUrl(result.studioUrl);
              if(windowRef)windowRef.location.replace(url);
              setPreviewUrl(url.href);updateDraft(result);setPreviewOpened(result.revision);
            } catch(cause) {windowRef?.close();throw cause;}
          });
        }}>{copy('打开副本预览','Open publishing copy preview')}<ArrowUpRight size={14}/></Button>
        <Button data-telemetry-id="studio.home.publish.freeze" disabled={locked||!candidate||(!verification&&previewOpened!==draft.revision)||modified||!required||blockedTarget} onClick={() => changeDraft('freeze',{useOldSource:sourceDecision===draft.id},copy('正在验证并锁定投稿包…','Validating and locking the upload package…'))}>{copy('确认预览并锁定投稿包','Confirm preview and lock upload package')}</Button>
      </div>
      {savedPreview&&<a href={savedPreview} target="_blank" rel="noopener noreferrer">{copy('返回 Studio 播放预览','Return to Studio playback preview')} <ArrowUpRight size={14}/></a>}
      {evidence&&<a href={evidence} target="_blank" rel="noopener noreferrer">{copy('查看验证画面','View validation frames')} <ArrowUpRight size={14}/></a>}
      {verification && !frozen && <p role="status">{copy('当前副本已通过验证，可以锁定投稿包。','This copy was validated and can be locked for upload.')} {bytes(verification.packageBytes)}</p>}
      {frozen && <p role="status">{copy('已锁定经验证的投稿包。','Validated upload package is locked.')} {bytes(frozen.packageBytes)}</p>}
    </section>
    <section className="home-panel home-stack">
      <h2>{copy('投稿资料','Submission details')}</h2>
      <form className="home-stack" onSubmit={event=>{event.preventDefault();saveMetadata();}}>
        <div className="home-fields">
          <label>{copy('标题','Title')}<Input data-telemetry-id="studio.home.publish.title" maxLength={160} disabled={locked} value={metadata.title} onChange={event=>edit('title',event.target.value)}/></label>
          <label>{copy('许可','License')}<Input data-telemetry-id="studio.home.publish.license" maxLength={100} disabled={locked} value={metadata.license} placeholder="CC BY 4.0" onChange={event=>edit('license',event.target.value)}/></label>
        </div>
        <label>{copy('说明','Description')}<Textarea data-telemetry-id="studio.home.publish.description" maxLength={4000} disabled={locked} value={metadata.description} onChange={event=>edit('description',event.target.value)}/></label>
        <label>{copy('署名','Attribution')}<Input data-telemetry-id="studio.home.publish.attribution" maxLength={1000} disabled={locked} value={metadata.attribution} onChange={event=>edit('attribution',event.target.value)}/></label>
        {externalLinksAllowed || metadata.externalSourceUrl ? <label>{copy('外部来源链接（可选）','External source link (optional)')}<Input data-telemetry-id="studio.home.publish.external-source-url" type="url" disabled={locked||!externalLinksAllowed} placeholder="https://github.com/…" value={metadata.externalSourceUrl??''} onChange={event=>edit('externalSourceUrl',event.target.value)}/></label> : null}
        {!externalLinksAllowed&&metadata.externalSourceUrl&&<Button data-telemetry-id="studio.home.publish.clear-external-source-url" type="button" size="sm" variant="outline" disabled={locked} onClick={()=>edit('externalSourceUrl','')}>{copy('清除此草稿的外链','Clear the draft’s external link')}</Button>}
        {!submission && <>
          <label>{copy('投稿到','Publish to')}
            <select className="home-template-select" data-telemetry-id="studio.home.publish.template-target" disabled={locked}
              value={target} onChange={event=>edit('templateId',event.target.value)}>
              <option value="">{copy('新建模板','Create a new template')}</option>
              {unconfirmedTarget&&<option value={target} disabled>{copy('草稿所选模板（尚未确认）','Draft’s selected template (unconfirmed)')}</option>}
              {!!availableTemplates?.items?.length&&<optgroup label={copy('更新我的模板','Update one of my templates')}>
                {availableTemplates.items.map(item=><option key={item.templateId} value={item.templateId}>{item.title} · V{item.version}</option>)}
              </optgroup>}
            </select>
          </label>
          {!scope.accountId&&<p>{copy('登录后可以更新你的模板。','Sign in to update your templates.')}</p>}
          {scope.accountId&&!availableTemplates?.items&&!availableTemplates?.error&&<p role="status">{copy('正在读取我的模板…','Loading your templates…')}</p>}
          {availableTemplates?.error&&<p role="alert">{availableTemplates.error} <Button type="button" size="sm" variant="outline"
            data-telemetry-id="studio.home.publish.retry-template-targets" onClick={()=>setRetryTemplates(value=>value+1)}>{copy('重试读取我的模板','Retry loading your templates')}</Button></p>}
          {unconfirmedTarget&&availableTemplates?.items&&<p role="status">{copy('当前账号无法更新草稿所选模板。请切回原账号，或另选投稿目标。','This account can’t update the draft’s selected template. Switch to the original account or choose another target.')}</p>}
        </>}
        <p>{copy('更新现有模板会建立一个新的审核版本；其他用户已经创建的工程不会变化。','Updating a template creates another version for review. Projects already created by other users stay unchanged.')}</p>
        <Button data-telemetry-id="studio.home.publish.save-metadata" type="submit" variant="outline" disabled={locked||!modified}>{copy('保存投稿资料','Save submission details')}</Button>
      </form>
    </section>
    <section className="home-panel home-stack">
      <h2>{copy('上传与审核','Upload and review')}</h2>
      {!scope.accountId && <Button data-telemetry-id="studio.home.publish.sign-in" variant="outline" onClick={requireAccount}>{copy('登录投稿','Sign in to submit')}</Button>}
      {blockedByOwner && <p>{copy('此投稿属于另一账号。切回原账号后可以继续。','This submission belongs to a different account. Switch back to continue.')}</p>}
      {submission ? <>
        <p role="status"><strong>{states[submission.state]??submission.state}</strong>{submission.job?.phase ? ' · '+submission.job.phase : ''}</p>
        {submission.job?.errorCode && <p role="alert">{submission.job.errorCode}</p>}
        {submission.reviewReason && <p>{submission.reviewReason}</p>}
        {!!submission.diagnostics?.length&&<details><summary>{copy('构建诊断','Build diagnostics')}</summary><ul>{submission.diagnostics.map((item,index)=><li key={index}>{item.phase} · {item.code}{item.message?' · '+item.message:''}</li>)}</ul></details>}
        {submission.version&&<p>{copy('模板版本','Template version')} V{submission.version}</p>}
        {submission.state==='published'&&<Button data-telemetry-id="studio.home.publish.prepare-next-version" variant="outline" disabled={Boolean(pending)||blockedByOwner||!scope.accountId} onClick={()=>void run(copy('正在建立新版本草稿…','Creating the next version draft…'),async(valid)=>{
          const next=await request<Draft>('publish/create',{source:draft.source});
          if(!valid())return;
          await request<Draft>('publish/metadata',{id:next.id,revision:next.revision,metadata:{...metadata,templateId:submission.templateId}});
          if(valid())openDraft(next.id);
        },true)}>{copy('用原工程准备新版本','Prepare a new version from the original')}</Button>}
        <div className="home-actions"><Button data-telemetry-id="studio.home.publish.refresh-status" variant="outline" disabled={Boolean(pending)||!scope.accountId||blockedByOwner} onClick={()=>status(copy('正在读取审核状态…','Checking review status…'),'status')}><RefreshCw/>{copy('刷新状态','Refresh status')}</Button>
          {(submission.state==='uploading'||submission.job?.retryable) && <Button data-telemetry-id="studio.home.publish.retry-submission" disabled={Boolean(pending)||!scope.accountId||blockedByOwner} onClick={()=>status(copy('正在重试同一投稿…','Retrying the same submission…'),'retry')}>{copy('重试投稿','Retry submission')}</Button>}</div>
      </> : <Button data-telemetry-id="studio.home.publish.submit" disabled={Boolean(pending||running||unresolvedSource)||modified||!frozen||!required||!scope.accountId||blockedByOwner||blockedTarget} onClick={()=>status(copy('正在上传经验证的投稿包…','Uploading the validated package…'),'submit')}>{draft.submissionAttempt?.state==='pending'?copy('恢复同一投稿','Resume the same submission'):copy('上传并提交人工审核','Upload and submit for manual review')}</Button>}
    </section>
  </section>;
}
