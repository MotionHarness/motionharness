import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Check, Copy as CopyIcon, FileBox, FolderOpen, LayoutGrid, Play, RefreshCw, Save } from 'lucide-react';
import { ActionBar } from '@motionharness/ui/action-bar';
import { Badge } from '@motionharness/ui/badge';
import { Button } from '@motionharness/ui/button';
import { CornerFrame } from '@motionharness/ui/decoration';
import { FieldGroup } from '@motionharness/ui/field';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@motionharness/ui/tooltip';
import { MarkerCard } from '@motionharness/studio/local';
import { SubmissionFields, SubmissionPreparation, SubmissionTarget, hubErrorMessage, useCommunity, submissionMetadataReady, submissionTargets, type SubmissionMetadata, type SubmissionState, type SubmissionTargetOption } from '@motionharness/studio/template-community';
import type {StudioCommunityClient} from './studio-community-client.js';
import { localizedError, localUrl, readStored, writeStored, type AccountScope, type Copy, type HomeRequest } from './studio-home-client.js';
import { PublicationPreview } from './studio-home-publication-preview.js';

export type Metadata = SubmissionMetadata & {templateId?:string|null};
type TemplateChoices = {generation:number; items?:SubmissionTargetOption[]; withdrawn?:string[]; error?:string};
type Submission = {id:string;templateId:string;version?:number;state:SubmissionState;license?:string;authorName?:string|null;reviewReason?:string|null;job?:{state?:string;phase?:string;errorCode?:string|null;retryable?:boolean}|null;diagnostics?:{attempt:number;phase:string;code:string;message?:string|null}[]};
type Preparation = {
  state:'idle'|'creating'|'waiting'|'working'|'ready'|'changed'|'removed'|'interrupted'|'unavailable';
  markerId?:string; requestVersion?:number; summary?:string; guided?:boolean; manual?:boolean;
};
export type Draft = {
  id:string;revision:number;source:string;directory:string;metadata:Metadata;
  preparationStatus?:Preparation;
  inspection?:{key?:string;packageBytes:number;limitBytes:number;limitConfirmed?:boolean};
  compiled?:{key?:string;uploadBytes:number;uploadSha256:string;builtAt?:number};
  verification?:{key?:string;revision:number;packageBytes:number;sha256:string;previewedAt?:number};
  cover?:{key?:string;time:number;sha256:string};coverUrl?:string;
  frozen?:{key?:string;revision:number;packageBytes:number;sha256:string};
  submission?:Submission;accountId?:string;submissionOwner?:string;submissionAttempt?:{state:string;owner?:string;license?:string|null};
};
const draftMetadata = (id:string) => 'mh-studio-publish-metadata:'+id;
function bytes(value:number) {
  return value < 1024 ? value+' B' : value < 2**20 ? (value/1024).toFixed(1)+' KiB' : (value/2**20).toFixed(2)+' MiB';
}

const submissionProgress: Record<SubmissionState, {step:number; message:[string,string]; failed?:boolean}> = {
  uploading: {step:3, message:['投稿包上传尚未完成，可以继续上传。','The upload is incomplete. You can resume it.']},
  processing: {step:3, message:['投稿包已上传，正在校验。校验通过后会进入人工审核。','The package is uploaded and being checked. It will enter manual review once checks pass.']},
  pending_review: {step:4, message:['静态校验通过，正在等待人工审核。','Validation passed. The template is awaiting manual review.']},
  published: {step:5, message:['审核通过，模板已发布。','Review passed. The template is published.']},
  rejected: {step:4, failed:true, message:['未通过审核。请查看审核原因后准备新版本。','Review did not pass. Read the review notes before preparing a new version.']},
  failed: {step:3, failed:true, message:['校验或处理失败。请查看下方的错误信息。','Validation failed. See the error details below.']},
  cancelled: {step:5, message:['投稿已取消。','Submission cancelled.']},
};

function PublicationProgress({copy, preparing, compiling, compileFailed, uploading, resuming, lockedPackage, submission}: {
  copy:Copy;
  preparing:boolean;
  compiling:boolean;
  compileFailed?:boolean;
  uploading:boolean;
  resuming:boolean;
  lockedPackage:boolean;
  submission?:Submission;
}) {
  const steps = [
    copy('整理工程','Prepare project'),
    copy('模板编译','Compile template'),
    copy('核对资料与预览','Review details'),
    copy('上传投稿包','Upload'),
    copy('人工审核','Manual review'),
    copy('发布结果','Result'),
  ];
  const state = submission?.state;
  const waitingForReview = state === 'processing' || state === 'pending_review';
  const remote = state ? submissionProgress[state] : undefined;
  const readyToUpload = uploading || resuming || lockedPackage;
  const current = remote?.step ?? (preparing ? 0 : compiling ? 1 : readyToUpload ? 3 : 2);
  const failed = remote?.failed || (compiling && compileFailed);
  const message = remote ? copy(...remote.message)
    : compiling ? (compileFailed ? copy('模板编译失败。请查看下方错误，修改工程后重试。','Template compilation failed. Review the error below and retry.') : copy('正在本地编译模板发布产物，完成后将自动进入预览。','Compiling the template runtime locally. Preview opens automatically when finished.'))
    : uploading ? copy('正在上传投稿包。','Uploading the submission package.')
    : resuming ? copy(...submissionProgress.uploading.message) : undefined;
  return <div className="publish-progress">
    <ol aria-label={copy('投稿流程','Submission progress')}>
      {steps.map((label, index) => {
        const done = index < current && state !== 'cancelled';
        return <li key={label} aria-current={index === current ? 'step' : undefined}
          data-stage={done ? 'done' : index === current ? failed ? 'failed' : 'current' : 'pending'}>
          <span className="publish-step-icon" aria-hidden="true">{done ? <Check size={13}/> : index + 1}</span>
          <span>{label}</span>
          {done && <span className="sr-only">{copy('已完成','Completed')}</span>}
        </li>;
      })}
    </ol>
    {message && <p role="status">{message}{waitingForReview && <> {copy('您可以退出当前页面，等待审核通知。','You can leave this page and wait for the review notification.')}</>}</p>}
  </div>;
}

export function Publishing({draftId, openDraft, request, client, copy, scope, scopeNow, requireAccount, submissions}: {
  draftId:string;openDraft(id:string):void;request:HomeRequest;client:StudioCommunityClient;copy:Copy;scope:AccountScope;scopeNow():AccountScope;
  requireAccount():void;submissions?:ReactNode;
}) {
  const {t,locale} = useCommunity();
  const [draft,setDraft] = useState<Draft>();
  const [drafts,setDrafts] = useState<Draft[]>();
  const [source,setSource] = useState('');
  const [metadata,setMetadata] = useState<Metadata>();
  const [pending,setPending] = useState('');
  const [uploading,setUploading] = useState(false);
  const [compilingBusy,setCompilingBusy] = useState(false);
  const [compileError,setCompileError] = useState('');
  const [compileAttempt,setCompileAttempt] = useState(0);
  const [error,setError] = useState('');
  const [savingMetadata,setSavingMetadata] = useState(false);
  const [retry,setRetry] = useState(0);
  const [retryTemplates,setRetryTemplates] = useState(0);
  const [templateChoices,setTemplateChoices] = useState<TemplateChoices>();
  const [author,setAuthor] = useState<{generation:number; name?:string|null}>();
  const publicName = author?.generation === scope.generation ? author.name : undefined;
  const [handoffCopied,setHandoffCopied] = useState(false);
  const active = useRef(true), busy = useRef(false), currentId = useRef(draftId), latestMetadata = useRef(metadata);
  currentId.current = draftId;
  latestMetadata.current = metadata;
  useEffect(() => {active.current = true;return () => {active.current = false;};},[]);
  useEffect(() => {
    const controller = new AbortController();
    setDraft(undefined);setDrafts(undefined);setMetadata(undefined);setError('');setSavingMetadata(false);setHandoffCopied(false);setCompileError('');setCompilingBusy(false);
    if (draftId) {
      void request<Draft>('publish/get',{id:draftId},controller.signal).then(item => {
        if (!controller.signal.aborted) {
          setDraft(item);
          const local=readStored<{revision:number;metadata:Metadata}|null>(draftMetadata(item.id),null);
          const saved = local?.revision===item.revision ? local.metadata : item.metadata;
          const {title, description, license, attribution, templateId, purpose, styles} = saved;
          setMetadata({title,description,license,attribution,templateId,purpose:purpose??null,styles:styles??[]});
        }
      },cause => {if (!controller.signal.aborted) setError(localizedError(cause,copy));});
    } else {
      void request<{items:Draft[]}>('publish/list',{},controller.signal).then(value => {
        if (!controller.signal.aborted) setDrafts(value.items);
      },cause => {if (!controller.signal.aborted) setError(localizedError(cause,copy));});
    }
    return () => controller.abort();
  },[draftId,request,retry]);
  const phase = draft?.preparationStatus?.state;
  const markerId = draft?.preparationStatus?.markerId;
  useEffect(() => {
    if (!draftId || (phase !== 'waiting' && phase !== 'working' && phase !== 'interrupted')) return;
    const controller = new AbortController();
    let checking = false;
    const refresh = async () => {
      if (checking || document.hidden || busy.current) return;
      checking = true;
      try {
        const preparationStatus = await request<Preparation>('publish/preparation-status',{id:draftId},controller.signal);
        if (!controller.signal.aborted && !busy.current) {
          setDraft(current => current?.id===draftId && current.preparationStatus?.markerId===markerId
            ? {...current,preparationStatus} : current);
          if (preparationStatus.state === 'ready') window.scrollTo(0,0);
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(localizedError(cause,copy));
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(() => void refresh(),1250);
    window.addEventListener('focus',refresh);
    return () => {controller.abort();window.clearInterval(timer);window.removeEventListener('focus',refresh);};
  },[draftId,markerId,phase,request]);
  useEffect(() => {
    if (!draftId || !scope.accountId || !scope.credentialId) return;
    const controller = new AbortController();
    const {generation} = scope;
    const current = () => !controller.signal.aborted && scopeNow().generation === generation;
    setTemplateChoices({generation});
    void client.submissions({signal:controller.signal}).then(result => {
      if (!current()) return;
      setTemplateChoices({generation,items:submissionTargets(result).sort((a,b)=>a.title.localeCompare(b.title)),
        withdrawn:result.filter(item=>item.templateVisibility==='withdrawn').map(item=>item.templateId)});
    }).catch(cause => {if(current())setTemplateChoices({generation,error:t(hubErrorMessage(cause))});});
    return () => controller.abort();
  },[draftId,client,retryTemplates,scope.accountId,scope.credentialId,scope.generation,scopeNow,t]);
  useEffect(() => {
    if (!draftId || !scope.accountId || !scope.credentialId) return;
    let controller: AbortController | undefined;
    const refresh = () => {
      controller?.abort();
      const current = controller = new AbortController();
      void client.publicAuthorName({signal:current.signal}).then(name => {
        if (!current.signal.aborted && scopeNow().generation === scope.generation) setAuthor({generation:scope.generation,name});
      }).catch(() => {});
    };
    refresh();
    window.addEventListener('focus',refresh);
    return () => {
      controller?.abort();
      window.removeEventListener('focus',refresh);
    };
  },[draftId,client,scope.accountId,scope.credentialId,scope.generation,scopeNow]);
  const updateDraft = (item:Draft) => setDraft(previous =>
    previous?.id===item.id && previous.revision>item.revision ? previous : item);
  useEffect(() => {
    if (!draft?.submission || !['processing','uploading','pending_review'].includes(draft.submission.state) || !scope.accountId ||
        draft.submissionAttempt?.owner&&draft.submissionAttempt.owner!==scope.accountId) return;
    const controller=new AbortController();
    let checking=false;
    const refresh=()=>{
      if(busy.current||checking||document.hidden)return;
      checking=true;
      void request<Draft>('publish/status',{id:draft.id,revision:draft.revision,accountId:scope.accountId,credentialId:scope.credentialId},controller.signal)
        .then(item=>{if(!controller.signal.aborted&&!busy.current&&scopeNow().generation===scope.generation)updateDraft(item);})
        .catch(()=>{/* Keep the visible state and allow explicit refresh. */}).finally(()=>{checking=false;});
    };
    window.addEventListener('focus',refresh);
    document.addEventListener('visibilitychange',refresh);
    refresh();
    const timer=window.setInterval(refresh,draft.submission.state==='pending_review'?15000:5000);
    return()=>{
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus',refresh);
      document.removeEventListener('visibilitychange',refresh);
    };
  },[draft?.id,draft?.revision,draft?.submission?.state,draft?.submissionAttempt?.owner,request,scope.accountId,scope.credentialId,scope.generation,scopeNow,t]);

  const run = async (label:string, handler:(valid:()=>boolean,current:AccountScope)=>Promise<void>, accountSensitive=false) => {
    if (busy.current) return;
    const id = currentId.current, captured = scopeNow();
    const valid = () => active.current && id===currentId.current && (!accountSensitive || captured.generation===scopeNow().generation && captured.accountId===scopeNow().accountId);
    busy.current = true;setPending(label);setError('');
    try {await handler(valid,captured);} catch (cause) {if (valid()) setError(localizedError(cause,copy));}
    finally {busy.current = false;if(active.current)setPending('');}
  };
  const create = () => {
    if (!scopeNow().accountId) {
      requireAccount();
      return;
    }
    return run(copy('正在创建投稿草稿…','Creating a submission draft…'),async valid => {
      const result = await request<Draft>('publish/create',{source,guided:true});
      if (valid()) openDraft(result.id);
    });
  };
  const chooseProject = () =>
    run(copy('请在系统窗口中完成选择…','Complete your selection in the system dialog…'),async valid => {
      const {path} = await request<{path:string|null}>('project/pick-path',{kind:'directory',english:locale==='en'});
      if (path && valid()) setSource(path);
    });
  const status = (label:string, operation:'status'|'retry'|'submit') => {
    if (!scope.accountId) {requireAccount();return;}
    if (!draft || busy.current) return;
    if (operation === 'submit') setUploading(true);
    void run(label,async(valid,current) => {
      try {
        const result = await request<Draft>('publish/'+operation,{
          id:draft.id,revision:draft.revision,accountId:current.accountId,credentialId:current.credentialId,
        });
        if (valid()) updateDraft(result);
      } catch(cause) {
        // A dropped reply may follow a committed submission. Reconcile local durable state.
        if(valid()) {
          const saved=await request<Draft>('publish/get',{id:draft.id}).catch(()=>undefined);
          if(saved&&valid())updateDraft(saved);
        }
        throw cause;
      }
    },true).finally(() => {if (active.current && operation === 'submit') setUploading(false);});
  };
  const edit = <Key extends keyof Metadata>(key:Key, value:Metadata[Key]) => {
    if (!metadata||!draft) return;
    const change = {...metadata,[key]:key==='templateId' ? (value as string|null|undefined)?.trim()||null : value};
    setMetadata(change);writeStored(draftMetadata(draft.id),{revision:draft.revision,metadata:change});
  };
  const changeDraft = (action:'abandon-preparation'|'preparation-ready'|'start-preparation', label:string, details:Record<string,unknown>={}) => {
    if (!draft) return;
    void run(label,async valid => {
      const item = await request<Draft>('publish/'+action,{id:draft.id,revision:draft.revision,...details});
      if (valid()) {
        updateDraft(item);
        if (action==='abandon-preparation' && item.preparationStatus?.state==='idle') window.scrollTo(0,0);
      }
    });
  };
  // Saving details runs in place: the form stays editable and the heading tag reports progress,
  // so autosave never shifts the page or interrupts typing.
  const saveMetadata = () => {
    if (!draft || !metadata || busy.current) return;
    const id = currentId.current, sent = metadata;
    const valid = () => active.current && id===currentId.current;
    busy.current = true;setSavingMetadata(true);setError('');
    void request<Draft>('publish/metadata',{id:draft.id,revision:draft.revision,metadata:sent}).then(item => {
      if (!valid()) return;
      // Keep edits typed while the request was in flight; they are saved on the next round.
      const next = latestMetadata.current===sent ? item.metadata : latestMetadata.current ?? item.metadata;
      updateDraft(item);setMetadata(next);writeStored(draftMetadata(item.id),{revision:item.revision,metadata:next});
    },cause => {if (valid()) setError(localizedError(cause,copy));})
      .finally(() => {busy.current = false;if (active.current) setSavingMetadata(false);});
  };
  const compiledReady = Boolean(draft?.compiled?.key && (!draft.inspection?.key || draft.compiled.key === draft.inspection.key));
  const needsCompile = Boolean(
    draft && !draft.submission && draft.submissionAttempt?.state !== 'pending' &&
    draft.preparationStatus?.state !== 'unavailable' &&
    (!draft.preparationStatus || draft.preparationStatus.state === 'ready') &&
    !compiledReady,
  );
  useEffect(() => {
    if (!draft || !needsCompile) return;
    const controller = new AbortController();
    setCompilingBusy(true);
    setCompileError('');
    void request<Draft>('publish/compile', {id: draft.id, revision: draft.revision}, controller.signal)
      .then(item => {
        if (!controller.signal.aborted) {
          updateDraft(item);
          setCompileError('');
        }
      }, cause => {
        if (!controller.signal.aborted) setCompileError(localizedError(cause,copy));
      })
      .finally(() => {
        if (!controller.signal.aborted) setCompilingBusy(false);
      });
    return () => controller.abort();
  }, [draft?.id, draft?.revision, needsCompile, compileAttempt, request]);

  const modified = Boolean(draft && metadata && (
    draft.metadata.title !== metadata.title || draft.metadata.description !== metadata.description ||
    draft.metadata.license !== metadata.license || draft.metadata.attribution !== metadata.attribution ||
    (draft.metadata.templateId ?? null) !== (metadata.templateId ?? null) ||
    (draft.metadata.purpose ?? null) !== (metadata.purpose ?? null) || (draft.metadata.styles ?? []).join() !== (metadata.styles ?? []).join()
  ));
  useEffect(()=>{
    if(!draft||!modified||busy.current||pending||error||draft.submission||
       (draft.preparationStatus && draft.preparationStatus.state !== 'ready'))return;
    const timer=window.setTimeout(saveMetadata,1100);
    return()=>window.clearTimeout(timer);
  },[metadata,draft,modified,pending,error,savingMetadata]);
  if (!draftId) return <section className="home-stack publish-index">
    <header className="hub-heading">
      <div>
        <h1>{copy('我的投稿','My submissions')}</h1>
        <p>{copy('管理已提交的模板与审核进度，或在下方选择本地工程发起/继续投稿。','Manage your submitted templates and review progress, or select a local project below to start or resume a submission.')}</p>
      </div>
    </header>
    {submissions}
    <section className="home-stack home-secondary-section" aria-label={copy('从本地工程投稿','Submit from a local project')}>
      <div className="publish-submissions-head">
        <div>
          <h2>{copy('新建或继续投稿','Start or resume a submission')}</h2>
          <p>{copy('也可以直接从本地工程目录发起新投稿，或继续未完成的草稿。','You can also start a submission from a local project folder or resume an existing draft.')}</p>
        </div>
      </div>
      <div className="publish-index-grid">
      <CornerFrame asChild tone="neutral" surface><form className="home-panel home-stack publish-source" onSubmit={event => {event.preventDefault();if(source)void create();}}>
        <h2>{copy('选择投稿工程','Select a project to submit')}</h2>
        <p className={source ? 'home-path' : 'hub-muted'}>{source || copy('选择要发布的本地工程文件夹。','Choose the local project folder to publish.')}</p>
        {pending && <p role="status">{pending}</p>}
        {error && <p role="alert">{error} {!drafts&&<Button data-telemetry-id="studio.home.publish.retry-list" type="button" size="sm" variant="outline" onClick={() => setRetry(retry+1)}>{copy('重试读取草稿','Retry loading drafts')}</Button>}</p>}
        <ActionBar>
          <Button data-telemetry-id="studio.home.publish.choose-folder" type="button" variant="outline" disabled={Boolean(pending)} onClick={()=>void chooseProject()}><FolderOpen size={16}/>{copy('选择工程文件夹…','Choose project folder…')}</Button>
          <Button data-telemetry-id="studio.home.publish.create-draft" type="submit" disabled={Boolean(pending)||!source}>{copy('准备投稿','Prepare submission')}</Button>
        </ActionBar>
      </form></CornerFrame>
      <CornerFrame asChild tone="neutral" surface><section className="home-panel home-stack">
      <h2>{copy('继续投稿','Resume a draft')}</h2>
      {drafts?.length === 0 && <p>{copy('没有发布草稿。','There are no publishing drafts yet.')}</p>}
      <ul className="home-list">{drafts?.map(item => <li key={item.id}>
        <div className="home-project-identity"><span className="home-file-icon"><FileBox size={17} aria-hidden="true"/></span><span><b>{item.metadata.title || copy('未命名草稿','Untitled draft')}</b><small title={item.source}>{item.source}</small></span></div>
        <Button data-telemetry-id="studio.home.publish.resume-draft" variant="outline" onClick={() => { if (!scopeNow().accountId) { requireAccount(); return; } openDraft(item.id); }}>{copy('继续','Resume')}</Button>
      </li>)}</ul>
      </section></CornerFrame>
      </div>
    </section>
  </section>;
  const workbenchButton = <Button data-telemetry-id="studio.home.publish.back" variant="ghost" size="sm" onClick={() => openDraft('')}>
    <LayoutGrid size={15}/>{copy('返回我的投稿','Back to my submissions')}
  </Button>;
  if (!draft || !metadata) return <section className="home-stack">{workbenchButton}
    {error ? <p role="alert">{error} <Button data-telemetry-id="studio.home.publish.retry-draft" onClick={() => setRetry(retry+1)}>{copy('重试','Retry')}</Button></p> : <p role="status">{copy('正在读取草稿…','Loading draft…')}</p>}</section>;

  const candidate = draft.inspection, submission = draft.submission;
  const overLimit = candidate?.limitConfirmed===true && candidate.packageBytes>candidate.limitBytes;
  const verification = draft.verification?.revision===draft.revision ? draft.verification : undefined;
  const frozen = draft.frozen?.revision===draft.revision ? draft.frozen : undefined;
  const owner = draft.accountId??draft.submissionOwner??draft.submissionAttempt?.owner;
  const blockedByOwner = Boolean(owner&&owner!==scope.accountId);
  const preparation = draft.preparationStatus;
  const missingProject = preparation?.state==='unavailable';
  const resuming = draft.submissionAttempt?.state==='pending';
  const locked = Boolean(pending || submission || missingProject || resuming);
  const returnToProject = () => run(copy('正在打开工程…','Opening project…'),async valid => {
    const {studioUrl} = await request<{studioUrl?:string}>('project/launch',{operation:'open',directory:draft.directory});
    if (valid()) {
      if (!studioUrl) throw new Error(copy('无法打开这份草稿的工程。','Could not open the project for this draft.'));
      location.assign(localUrl(studioUrl));
    }
  });
  const preparing = Boolean(preparation && preparation.state!=='ready' && !submission && draft.submissionAttempt?.state!=='pending');
  const waiting = preparation?.state==='waiting'||preparation?.state==='working';
  const legacyDraft = draft.directory!==draft.source;
  const handoff = waiting ? copy(
    `请用 MotionHarness 读取工程 ${draft.directory} 中的「投稿前整理」AI 标记（ID ${preparation?.markerId}）。先在标记上报告「开始整理」，按说明在该工程中处理，完成时用读到的请求版本提交标记回执。`,
    `Use MotionHarness to read preparation marker ${preparation?.markerId} in the project at ${draft.directory}. Report that you started on the marker, follow its instructions in that project, then complete the marker using the request version you read.`,
  ) : '';
  const required = submissionMetadataReady(metadata);
  const target = metadata.templateId ?? '';
  const availableTemplates = templateChoices?.generation === scope.generation ? templateChoices : undefined;
  const selectedTemplate = availableTemplates?.items?.find(item=>item.templateId===target);
  const unconfirmedTarget = Boolean(target && !selectedTemplate);
  const withdrawnTarget = Boolean(target && availableTemplates?.withdrawn?.includes(target));
  const blockedTarget = unconfirmedTarget && !resuming;
  const submittedLicense = submission?.license ?? (resuming ? draft.submissionAttempt?.license : undefined);
  const progress = <PublicationProgress copy={copy} preparing={preparing} compiling={needsCompile} compileFailed={Boolean(compileError)} uploading={uploading} resuming={resuming}
    lockedPackage={Boolean(frozen && !modified && required)} submission={submission}/>;

  return <section className={preparing || needsCompile ? "home-stack publish-workspace publish-workspace--preparing" : "home-stack publish-workspace"}>
    <header className="publish-heading">
      <div className="home-actions">
        <Button data-telemetry-id="studio.home.publish.back-to-project" variant="ghost" size="sm" disabled={Boolean(pending)||missingProject} onClick={returnToProject}>
          <ArrowLeft size={15}/>{copy('回到工程','Back to project')}
        </Button>
        {workbenchButton}
      </div>
      <div className="home-heading publish-title-heading">
        <h1>{draft.metadata.title||copy('准备投稿','Prepare a submission')}</h1>
        {draft.directory && <div className="home-project-path-bar" title={draft.directory}>
          <FolderOpen size={13} aria-hidden="true"/>
          <code>{draft.directory}</code>
          <button
            type="button"
            data-telemetry-id="studio.home.publish.copy-path"
            className="home-path-copy"
            aria-label={copy('复制工程路径','Copy project path')}
            title={copy('复制工程路径','Copy project path')}
            onClick={() => void navigator.clipboard?.writeText(draft.directory).catch(() => {})}
          ><CopyIcon size={12}/></button>
        </div>}
      </div>
    </header>
    {pending && <p className="home-band" role="status">{pending}</p>}
    {error && <p className="home-band home-error" role="alert">{error}</p>}
    {legacyDraft && <p className="home-band">{copy('这份旧草稿使用此前保存的整理版本。','This older draft uses its saved project.')}</p>}
    {missingProject && <div className="home-band home-actions" role="alert">
      <p>{copy('找不到这份草稿的工程。恢复工程目录后可以继续。','The draft project is unavailable. Restore its directory to continue.')}</p>
      <Button data-telemetry-id="studio.home.publish.retry-project" variant="outline" onClick={() => setRetry(value=>value+1)}>{copy('重试','Retry')}</Button>
    </div>}
    {preparing ? <CornerFrame asChild tone="neutral" surface><section className="home-panel home-stack publish-preparation-page">
      {progress}
      <SubmissionPreparation actions={prompt => <>
        {waiting ? <div className="home-stack publish-marker-handoff" aria-live="polite">
          <div className="studio-note-head publish-marker-status">
            <MarkerCard size="lane" color="#ff6a1a" label="AI"/>
            <strong>{preparation?.state==='working' ? copy('整理中','Preparing') : copy('等待 Agent 开始','Waiting for the agent')}</strong>
          </div>
          {preparation?.summary && <p>{preparation.summary}</p>}
          <label>{copy('发给 Agent 的读取指令','Instructions to send to the agent')}
            <textarea data-telemetry-id="studio.home.publish.preparation-instructions" rows={4} readOnly value={handoff} onFocus={event => event.currentTarget.select()}/>
          </label>
          <div className="home-actions">
            <Button data-telemetry-id="studio.home.publish.copy-instructions" disabled={locked} variant="outline" onClick={() => {
              setHandoffCopied(false);
              void navigator.clipboard?.writeText(handoff).then(() => setHandoffCopied(true)).catch(() => {});
            }}><CopyIcon size={15}/>{copy('复制读取指令','Copy reading instructions')}</Button>
            <Button data-telemetry-id="studio.home.publish.abandon-preparation" disabled={locked} variant="outline"
              title={copy('已写入工程的改动会保留','Edits already saved to the project are kept')}
              onClick={() => {
                setHandoffCopied(false);
                changeDraft('abandon-preparation',copy('正在放弃整理…','Abandoning preparation…'),{
                  markerId:preparation?.markerId,
                  requestVersion:preparation?.requestVersion,
                });
              }}>{copy('放弃整理','Abandon preparation')}</Button>
            {handoffCopied && <span role="status">{copy('已复制读取指令。','Reading instructions copied.')}</span>}
          </div>
        </div> : <>
          {preparation?.state==='changed' && <p role="status">{copy('工程有新改动，请重新确认整理结果。','The project changed. Confirm its preparation again.')}</p>}
          {(preparation?.state==='removed'||preparation?.state==='interrupted') && <p role="status">{copy('整理标记需要重新确认。','The preparation marker needs confirmation.')}</p>}
          <div className="home-actions">
            <TooltipProvider delayDuration={200}><Tooltip>
              <TooltipTrigger asChild>
                <Button data-telemetry-id="studio.home.publish.start-preparation" disabled={locked} onClick={() => {
                  setHandoffCopied(false);
                  changeDraft('start-preparation',copy('正在创建整理标记…','Creating the preparation marker…'),{prompt,label:copy('投稿前整理','Prepare your template')});
                }}><Play size={15}/>{copy('开始整理','Start preparation')}</Button>
              </TooltipTrigger>
              <TooltipContent className="publish-preparation-tooltip" side="top" align="start" sideOffset={8} collisionPadding={12} showArrow={false}>
                <ul>
                  <li className="publish-preparation-benefit"><strong>{copy('收益','Benefit')}</strong> {legacyDraft
                    ? copy('合并重复逻辑、减少重复计算，优化留在当前工程。','Consolidates duplicate logic and calculations in this project.')
                    : copy('合并重复逻辑、减少重复计算，优化留在原工程。','Consolidates duplicate logic and calculations in the original project.')}</li>
                  <li className="publish-preparation-risk"><strong>{copy('影响','Impact')}</strong> {copy('改动会直接写入工程，含个人信息的素材可能被移除。','Changes apply directly to the project, and assets containing personal information may be removed.')}</li>
                </ul>
              </TooltipContent>
            </Tooltip></TooltipProvider>
            <Button data-telemetry-id="studio.home.publish.confirm-preparation" disabled={locked} variant="secondary" onClick={() => changeDraft('preparation-ready',copy('正在确认整理结果…','Confirming preparation…'))}>{copy('我已整理，继续','Prepared, continue')}</Button>
          </div>
        </>}
      </>}/>
    </section></CornerFrame> : needsCompile ? <CornerFrame asChild tone="neutral" surface><section className="home-panel home-stack publish-compile-page">
      {progress}
      <div className="publish-compile-body">
        <h2>{compileError ? copy('模板编译失败','Template compilation failed') : copy('正在编译模板…','Compiling template…')}</h2>
        {compileError ? <>
          <p className="home-band home-error" role="alert">{compileError}</p>
          <div className="home-actions">
            <Button data-telemetry-id="studio.home.publish.retry-compile" disabled={compilingBusy} onClick={() => setCompileAttempt(value => value + 1)}><RefreshCw size={15}/>{copy('重新编译','Retry compile')}</Button>
            <Button data-telemetry-id="studio.home.publish.compile-back-to-project" variant="outline" disabled={Boolean(pending)||missingProject} onClick={returnToProject}><ArrowLeft size={15}/>{copy('回到工程修改','Back to project')}</Button>
          </div>
        </> : <>
          <p className="hub-muted" role="status">{copy('正在本地打包源码并编译模板运行产物，校验通过后会自动进入「核对资料与预览」。','Packing source and building the template runtime locally. Preview will open automatically once finished.')}</p>
          <div className="publish-compile-bar" role="progressbar" aria-label={copy('模板编译进度','Template compilation progress')}><span/></div>
        </>}
      </div>
    </section></CornerFrame> : <>
    {preparation?.guided && !submission && draft.submissionAttempt?.state!=='pending' && <CornerFrame asChild tone="neutral" surface>
      <p className="home-band publish-prepared" role="status">{copy('整理与模板编译已完成。请预览并核对投稿资料。','Preparation and compilation complete. Preview and review the submission details.')}</p>
    </CornerFrame>}
    <div className="publish-grid"><div className="publish-edit">
    {candidate && <CornerFrame className="home-panel home-stack" tone="neutral" surface>
      <div className="publish-quota" data-over-limit={overLimit||undefined}>
        <div><p>{copy('投稿包体积','Package size')}</p><strong>{bytes(candidate.packageBytes)}</strong></div>
        {candidate.limitBytes>0&&<meter aria-label={copy('投稿包体积占上传上限的比例','Package size as a share of the upload limit')}
          min={0} max={candidate.limitBytes} value={Math.min(candidate.packageBytes,candidate.limitBytes)}/>}
        <p>{candidate.limitConfirmed ? copy('服务端上传上限','Server upload limit') : copy('离线上限估算，上传时确认','Estimated limit offline, confirmed on upload')} {bytes(candidate.limitBytes)}
          {overLimit && <> · {copy('超出上传配额','Over the upload limit')}</>}
        </p>
      </div>
    </CornerFrame>}
    <CornerFrame asChild tone="neutral" surface><section className="home-panel home-stack publish-details">
      <div className="publish-details-head">
        <h2>{copy('投稿资料','Submission details')}</h2>
        {!submission && <Badge className="publish-save-state" size="sm" variant="outline" tone={modified&&!savingMetadata ? 'accent' : 'neutral'}
          role="status" data-state={savingMetadata ? 'saving' : modified ? 'unsaved' : 'saved'}>
          {savingMetadata ? copy('保存中','Saving') : modified ? copy('未保存','Unsaved') : copy('已保存','Saved')}
        </Badge>}
      </div>
      <FieldGroup asChild variant="inset"><form className="home-stack hub-form" onSubmit={event=>{event.preventDefault();saveMetadata();}}>
        <SubmissionFields value={{...metadata, license: submittedLicense ?? metadata.license}} onChange={edit} disabled={locked}
          authorName={submission ? submission.authorName : publicName} showAuthorNameHint={!submission && Boolean(scope.accountId)}/>
        {!submission && <>
          <SubmissionTarget target={target} options={availableTemplates?.items??[]} disabled={locked}
            unconfirmed={unconfirmedTarget} onChange={value=>edit('templateId',value)}/>
          {!scope.accountId&&<p>{copy('登录后可以更新你的模板。','Sign in to update your templates.')}</p>}
          {scope.accountId&&!availableTemplates?.items&&!availableTemplates?.error&&<p role="status">{copy('正在读取我的模板…','Loading your templates…')}</p>}
          {availableTemplates?.error&&<p role="alert">{availableTemplates.error} <Button type="button" size="sm" variant="outline"
            data-telemetry-id="studio.home.publish.retry-template-targets" onClick={()=>setRetryTemplates(value=>value+1)}>{copy('重试读取我的模板','Retry loading your templates')}</Button></p>}
          {withdrawnTarget&&<p role="alert">{copy('所选模板已下架，不能再提交新版本。请将投稿方式改为「创建新模板」或其他模板。','The selected template was withdrawn and cannot take new versions. Choose “Create a new template” or another template.')}</p>}
          {unconfirmedTarget&&!withdrawnTarget&&availableTemplates?.items&&<p role="status">{copy('当前账户无法更新草稿所选模板。请切回原账户，或另选投稿目标。','This account can’t update the draft’s selected template. Switch to the original account or choose another target.')}</p>}
        </>}
        {target&&<p>{copy('更新模板会提交新版本审核。','Updating a template submits a new version for review.')}</p>}
        <ActionBar className="publish-details-actions">
          <Button data-telemetry-id="studio.home.publish.save-metadata" type="submit" variant="secondary" disabled={locked||!modified||savingMetadata}><Save size={15} aria-hidden="true"/>{copy('保存投稿资料','Save submission details')}</Button>
        </ActionBar>
      </form></FieldGroup>
    </section></CornerFrame>
    </div><CornerFrame asChild tone="neutral" surface><aside className="home-panel home-stack publish-rail">
      <h2>{submission || resuming ? copy('投稿状态','Submission status') : copy('发布预览','Publishing preview')}</h2>
      {progress}
      <PublicationPreview key={draft.id} draft={draft}
        allowed={!submission && !resuming} disabled={locked}
        freezeAllowed={Boolean(verification && !modified && required && !blockedTarget && !overLimit)}
        update={updateDraft} copy={copy} locale={locale} request={request} run={run}/>
    <section className="home-stack publish-review">
      {frozen && <p role="status">{copy('已锁定经验证的投稿包。','Validated upload package is locked.')} {bytes(frozen.packageBytes)}</p>}
      {!scope.accountId && <Button data-telemetry-id="studio.home.publish.sign-in" variant="outline" onClick={requireAccount}>{copy('登录投稿','Sign in to submit')}</Button>}
      {blockedByOwner && <p>{copy('此投稿属于另一账户。切回原账户后可以继续。','This submission belongs to a different account. Switch back to continue.')}</p>}
      {submission ? <>
        {submission.job?.errorCode && <p role="alert">{localizedError(submission.job.errorCode,copy)}</p>}
        {submission.reviewReason && <p>{submission.reviewReason}</p>}
        {!!submission.diagnostics?.length&&<details><summary>{copy('构建诊断','Build diagnostics')}</summary><ul>{submission.diagnostics.map((item,index)=><li key={index}>{item.phase} · {item.code}{item.message?' · '+item.message:''}</li>)}</ul></details>}
        {submission.version&&<p>{copy('模板版本','Template version')} V{submission.version}</p>}
        {(submission.state==='published'||submission.state==='rejected')&&<Button data-telemetry-id="studio.home.publish.prepare-next-version" variant="outline"
          disabled={Boolean(pending)||blockedByOwner||!scope.accountId||!scope.credentialId}
          onClick={()=>void run(copy('正在建立新版本草稿…','Creating the next version draft…'),async(valid,current)=>{
            const next=await request<Draft>('publish/next-version',{
              id:draft.id,revision:draft.revision,accountId:current.accountId,credentialId:current.credentialId,
            });
            if(valid())openDraft(next.id);
          },true)}>{copy('准备新版本','Prepare a new version')}</Button>}
        <div className="home-actions"><Button data-telemetry-id="studio.home.publish.refresh-status" variant="outline" disabled={Boolean(pending)||!scope.accountId||blockedByOwner} onClick={()=>status(copy('正在读取审核状态…','Checking review status…'),'status')}><RefreshCw/>{copy('刷新状态','Refresh status')}</Button>
          {(submission.state==='uploading'||submission.job?.retryable) && <Button data-telemetry-id="studio.home.publish.retry-submission" disabled={Boolean(pending)||!scope.accountId||blockedByOwner} onClick={()=>status(copy('正在重试同一投稿…','Retrying the same submission…'),'retry')}>{copy('重试投稿','Retry submission')}</Button>}</div>
      </> : <Button data-telemetry-id="studio.home.publish.submit" disabled={Boolean(pending)||!scope.accountId||blockedByOwner||(!resuming&&(modified||!frozen||!required||blockedTarget||publicName===null))} onClick={()=>status(copy('正在上传经验证的投稿包…','Uploading the validated package…'),'submit')}>{resuming?copy('恢复同一投稿','Resume the same submission'):copy('上传并提交人工审核','Upload and submit for manual review')}</Button>}
    </section>
    </aside></CornerFrame></div></>}
  </section>;
}
