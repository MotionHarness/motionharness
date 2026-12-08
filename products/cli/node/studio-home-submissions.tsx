import {useCallback, useLayoutEffect, useMemo, useState} from 'react';
import {ArrowUpRight, Plus, RefreshCw, RotateCcw, Trash2, Upload, X} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import {
  Empty, ErrorNotice, errorCode, HubError, Loading, PageHeading, SubmissionStatus,
  purposeLabel, shouldHandleClientNavigation, styleLabel, templateLink, TypeBadge, useCommunity, useOperation, useResource,
} from '@motionharness/studio/template-community';
import type {CreatorSubmission, StudioCommunityClient} from './studio-community-client.js';
import type {Copy} from './studio-home-client.js';

const phases: Record<string, [string, string]> = {
  queued: ['排队中', 'Queued'],
  source: ['校验原始工程', 'Checking original project'],
  prepare: ['校验原始工程', 'Checking original project'],
  validating_source: ['校验原始工程', 'Checking original project'],
  freezing_source: ['固定原始工程', 'Freezing original project'],
  preparing_dependencies: ['准备依赖', 'Preparing dependencies'],
  build: ['构建动效', 'Building animation'],
  building: ['构建动效', 'Building animation'],
  validate: ['验证预览与文件', 'Validating preview and files'],
  verifying_preview: ['验证预览与文件', 'Validating preview and files'],
  artifacts: ['整理运行产物', 'Preparing runtime artifacts'],
  rendering_cover: ['生成封面', 'Generating cover'],
  cancelling: ['结束上次处理', 'Closing previous attempt'],
  done: ['处理完成', 'Processing complete'],
};

const submissionErrors: Record<string, [string, string]> = {
  preview_failed: ['预览校验失败，请检查素材与场景后提交新版本。', 'Preview validation failed. Check the assets and scene, then submit a new version.'],
  build_failed: ['工程构建失败，请在本地修复后提交新版本。', 'The project did not build. Fix it locally and submit a new version.'],
  dependency_unavailable: ['工程依赖无法获取，请检查锁文件后提交新版本。', 'Project dependencies could not be fetched. Check the lockfile and submit a new version.'],
  archive_invalid: ['工程包无效，请在 MotionHarness 中重新打包。', 'The project package is invalid. Package it again in MotionHarness.'],
  admin_withdrawn: ['此模板已由平台下架，无法自行重新上架。', 'This template was withdrawn by the platform and cannot be republished.'],
};

function Phase({phase, copy}: {phase: string; copy: Copy}) {
  const label = Object.hasOwn(phases, phase) ? copy(...phases[phase]) : copy('服务正在处理', 'Processing on the server');
  return <span>{label}</span>;
}

function SubmissionErrorNotice({error, copy}: {error: unknown; copy: Copy}) {
  const code = errorCode(error);
  if (Object.hasOwn(submissionErrors, code)) {
    return <div className="hub-error" role="alert"><p>{copy(...submissionErrors[code])}</p><code>{code}</code></div>;
  }
  return <ErrorNotice error={error}/>;
}

type TemplateGroup = {
  templateId: string;
  versions: CreatorSubmission[];
  latest: CreatorSubmission;
  publishedVersion: CreatorSubmission | undefined;
  activePublished: boolean;
  withdrawn: boolean;
  withdrawnByAdmin: boolean;
};

function groupSubmissionsByTemplate(items: CreatorSubmission[]): TemplateGroup[] {
  const map = new Map<string, CreatorSubmission[]>();
  for (const item of items) {
    const list = map.get(item.templateId);
    if (list) list.push(item);
    else map.set(item.templateId, [item]);
  }
  const groups: TemplateGroup[] = [];
  for (const [templateId, list] of map) {
    const versions = [...list].sort((a, b) => b.versionNumber - a.versionNumber || b.createdAt - a.createdAt);
    const latest = versions[0];
    const publishedVersion = versions.find(v => v.id === latest.currentVersionId) ?? versions.find(v => v.state === 'published');
    const withdrawn = latest.templateVisibility === 'withdrawn' || (publishedVersion !== undefined && latest.currentVersionId === null);
    const activePublished = Boolean(publishedVersion) && !withdrawn;
    const withdrawnByAdmin = withdrawn && latest.withdrawnBy === 'admin';
    groups.push({templateId, versions, latest, publishedVersion, activePublished, withdrawn, withdrawnByAdmin});
  }
  return groups;
}

function VersionBlock({item, client, copy, refresh, compact = false}: {
  item: CreatorSubmission;
  client: StudioCommunityClient;
  copy: Copy;
  refresh: () => void;
  compact?: boolean;
}) {
  const {locale, t} = useCommunity();
  const operation = useOperation();
  const canCancel = ['uploading', 'processing', 'pending_review'].includes(item.state);
  const canRetry = item.state === 'failed' && item.job?.retryable;
  const canDeleteRecord = ['failed', 'rejected', 'cancelled'].includes(item.state);
  async function change(action: 'retry' | 'cancel' | 'delete') {
    const result = await operation.run(
      `${action}:${item.id}:${item.job?.attempt ?? 0}:${item.sourceSha256 ?? ''}`,
      (signal, idempotencyKey) => action === 'cancel'
        ? client.cancelSubmission(item.id, {signal, idempotencyKey})
        : action === 'retry'
          ? client.retrySubmission(item.id, {signal, idempotencyKey})
          : client.deleteSubmission(item.id, {signal, idempotencyKey}),
    );
    if (result !== undefined) refresh();
  }
  return <div className={compact ? 'hub-version-row' : 'hub-version-primary'} id={item.id} aria-busy={operation.pending}>
    <div className="hub-version-head">
      <span className="hub-muted">v{item.versionNumber} · {new Date(item.createdAt * 1000).toLocaleDateString(locale)}</span>
      <SubmissionStatus state={item.state}/>
    </div>
    {item.job && item.state !== 'published' && <p className="hub-job"><Phase phase={item.job.phase} copy={copy}/><span>{copy(`第 ${item.job.attempt} 次处理`, `Attempt ${item.job.attempt}`)}</span></p>}
    {item.job?.errorCode && <SubmissionErrorNotice error={new HubError(item.job.errorCode)} copy={copy}/>}
    {item.reviewReason && <div className="hub-review-reason"><strong>{copy('审核意见', 'Review notes')}</strong><p>{item.reviewReason}</p></div>}
    <details className="hub-submission-details">
      <summary>{copy('版本与来源', 'Version and provenance')}</summary>
      <dl className="hub-facts">
        <div><dt>{copy('固定版本', 'Pinned version')}</dt><dd><code>{item.id}</code></dd></div>
        <div><dt>SHA-256</dt><dd><code>{item.sourceSha256 ?? copy('等待校验', 'Awaiting validation')}</code></dd></div>
        <div><dt>{copy('许可', 'License')}</dt><dd>{item.license}</dd></div>
        <div><dt>{copy('用途', 'Purpose')}</dt><dd>{t(purposeLabel(item.purpose))}</dd></div>
        {item.styles.length>0&&<div><dt>{copy('风格', 'Styles')}</dt><dd>{item.styles.map(style=>t(styleLabel(style))).join(' · ')}</dd></div>}
        {item.authorName && <div><dt>{copy('作者署名', 'Author credit')}</dt><dd>{item.authorName}</dd></div>}
        {item.attribution && <div><dt>{item.authorName ? copy('素材署名', 'Asset credits') : copy('署名', 'Attribution')}</dt><dd>{item.attribution}</dd></div>}
      </dl>
    </details>
    {(canCancel || canRetry || canDeleteRecord) && <div className="hub-submission-actions">
      {canCancel && <Button data-telemetry-id="studio.community.submission.cancel" variant="outline" size="sm" className="hub-button" disabled={operation.pending} onClick={() => void change('cancel')}><X size={14}/>{copy('取消投稿', 'Cancel submission')}</Button>}
      {canRetry && <Button data-telemetry-id="studio.community.submission.retry" variant="outline" size="sm" className="hub-button" disabled={operation.pending} onClick={() => void change('retry')}><RefreshCw size={14}/>{copy('重试处理', 'Retry processing')}</Button>}
      {canDeleteRecord && <Button data-telemetry-id="studio.community.submission.delete" variant="ghost" size="sm" className="hub-button" disabled={operation.pending} onClick={() => void change('delete')}><Trash2 size={14}/>{copy('删除记录', 'Delete record')}</Button>}
    </div>}
    {operation.error != null && <SubmissionErrorNotice error={operation.error} copy={copy}/>}
  </div>;
}

function TemplateGroupCard({group, client, copy, openPublish, refresh}: {
  group: TemplateGroup;
  client: StudioCommunityClient;
  copy: Copy;
  openPublish: () => void;
  refresh: () => void;
}) {
  const {href, navigate, viewCache} = useCommunity();
  const operation = useOperation();
  const [confirm, setConfirm] = useState<'none' | 'withdraw' | 'delete'>('none');
  const {latest, versions, publishedVersion, activePublished, withdrawn, withdrawnByAdmin} = group;
  const history = versions.slice(1);
  const displayTitle = publishedVersion?.title ?? latest.title;
  const displayType = publishedVersion?.projectType ?? latest.projectType;

  async function runTemplateAction(action: 'withdraw' | 'republish' | 'delete') {
    const result = await operation.run(
      `${action}:${group.templateId}:${latest.id}:${withdrawn ? 'w' : 'p'}`,
      (signal, idempotencyKey) => action === 'withdraw'
        ? client.withdrawTemplate(group.templateId, {signal, idempotencyKey})
        : action === 'republish'
          ? client.republishTemplate(group.templateId, {signal, idempotencyKey})
          : client.deleteTemplate(group.templateId, {signal, idempotencyKey}),
    );
    if (result !== undefined) {
      viewCache?.invalidateCatalog();
      setConfirm('none');
      refresh();
    }
  }

  return <CornerFrame asChild tone="neutral" surface><article className="hub-submission" aria-busy={operation.pending}>
    <div className="hub-submission-heading">
      <div>
        <TypeBadge type={displayType}/>
        <h2>{displayTitle}</h2>
        <span className="hub-muted">{copy(`共 ${versions.length} 个版本`, `${versions.length} versions`)}</span>
      </div>
      {withdrawn ? <span className="hub-status" data-state="withdrawn">{copy('已下架', 'Withdrawn')}</span>
        : activePublished ? <SubmissionStatus state="published"/>
        : <SubmissionStatus state={latest.state}/>}
    </div>

    <div className="hub-submission-actions">
      {activePublished && publishedVersion && (() => {
        const path = templateLink(group.templateId, publishedVersion.versionNumber);
        return <a className="hub-text-link" data-telemetry-id="studio.community.submission.view-published" href={href(path)} onClick={navigate ? event => {
          if (!shouldHandleClientNavigation(event)) return;
          event.preventDefault();
          navigate(path);
        } : undefined}>{copy('查看公开版本', 'View published version')}<ArrowUpRight size={14}/></a>;
      })()}
      {!withdrawn && <Button data-telemetry-id="studio.community.submission.new-version" variant="outline" className="hub-button" onClick={openPublish}><Plus size={14}/>{copy('提交新版本', 'Submit a new version')}</Button>}
      {activePublished && <Button variant="outline" data-telemetry-id="studio.community.withdrawal.confirm-withdrawal" className="hub-button" disabled={operation.pending} onClick={() => setConfirm(confirm === 'withdraw' ? 'none' : 'withdraw')}>{copy('下架模板', 'Withdraw template')}</Button>}
      {withdrawn && !withdrawnByAdmin && publishedVersion && <Button data-telemetry-id="studio.community.submission.republish" variant="secondary" className="hub-button" disabled={operation.pending} onClick={() => void runTemplateAction('republish')}><RotateCcw size={14}/>{copy('重新上架', 'Republish')}</Button>}
      <Button data-telemetry-id="studio.community.submission.delete-template" variant="destructive" className="hub-button" disabled={operation.pending} onClick={() => setConfirm(confirm === 'delete' ? 'none' : 'delete')}><Trash2 size={14}/>{copy('删除模板', 'Delete template')}</Button>
    </div>

    {withdrawnByAdmin && <p className="hub-withdrawn" role="status">{copy('此模板已由平台下架，无法自行重新上架。', 'This template was withdrawn by the platform and cannot be republished.')}</p>}

    {confirm === 'withdraw' && <div className="hub-withdraw-confirm">
      <p>{copy('下架将暂停此模板在社区的公开展示与新授权，后续可以随时重新上架。', 'Withdrawing pauses public listing and new grants. You can republish it anytime.')}</p>
      <Button variant="destructive" data-telemetry-id="studio.community.withdrawal.withdraw" className="hub-button" disabled={operation.pending} onClick={() => void runTemplateAction('withdraw')}>{copy('确认下架模板', 'Confirm withdrawal')}</Button>
      <Button variant="outline" data-telemetry-id="studio.community.withdrawal.keep-published" className="hub-button" disabled={operation.pending} onClick={() => setConfirm('none')}>{copy('保留公开', 'Keep public')}</Button>
    </div>}

    {confirm === 'delete' && <div className="hub-withdraw-confirm">
      <p>{copy('删除后将从社区和「我的投稿」中彻底移除该模板及其全部版本，且无法恢复。', 'Deleting permanently removes this template and all its versions from the community and My submissions.')}</p>
      <Button data-telemetry-id="studio.community.submission.confirm-delete" variant="destructive" className="hub-button" disabled={operation.pending} onClick={() => void runTemplateAction('delete')}>{copy('确认彻底删除', 'Confirm permanent delete')}</Button>
      <Button data-telemetry-id="studio.community.submission.cancel-delete" variant="outline" className="hub-button" disabled={operation.pending} onClick={() => setConfirm('none')}>{copy('取消', 'Cancel')}</Button>
    </div>}

    {operation.error != null && <SubmissionErrorNotice error={operation.error} copy={copy}/>}

    <VersionBlock item={latest} client={client} copy={copy} refresh={refresh}/>

    {history.length > 0 && <details className="hub-version-history">
      <summary>{copy(`历史版本（${history.length}）`, `Version history (${history.length})`)}</summary>
      <div className="hub-version-list">
        {history.map(item => <VersionBlock key={item.id} item={item} client={client} copy={copy} refresh={refresh} compact/>)}
      </div>
    </details>}
  </article></CornerFrame>;
}

export function StudioSubmissionsPage({client, copy, openPublish, embedded = false}: {
  client: StudioCommunityClient;
  copy: Copy;
  openPublish: () => void;
  embedded?: boolean;
}) {
  const {onViewReady} = useCommunity();
  const {resource, reload} = useResource(useCallback((signal: AbortSignal) => client.mySubmissions({signal}), [client]), true);
  useLayoutEffect(() => {
    if (resource.kind !== 'loading') onViewReady?.();
  }, [resource.kind, onViewReady]);
  const groups = useMemo(() => resource.kind === 'ready' ? groupSubmissionsByTemplate(resource.value) : [], [resource]);
  return <section className={embedded ? 'home-stack publish-submissions-section' : undefined}>
    {embedded ? (
      <div className="publish-submissions-head">
        <div>
          <h2>{copy('已提交的模板', 'Submitted templates')}</h2>
          <p>{copy('按模板管理已发布、审核中或已下架的版本。', 'Manage your published, pending, and withdrawn versions grouped by template.')}</p>
        </div>
        <Button data-telemetry-id="studio.community.submissions.refresh" variant="outline" size="sm" className="hub-button" onClick={reload}><RefreshCw size={14}/>{copy('刷新进度', 'Refresh progress')}</Button>
      </div>
    ) : (
      <PageHeading
        title={copy('我的投稿', 'My submissions')}
        description={copy('按模板管理已发布、审核中或已下架的版本。', 'Manage your published, pending, and withdrawn versions grouped by template.')}
        action={<Button data-telemetry-id="studio.community.submissions.refresh" variant="outline" className="hub-button" onClick={reload}><RefreshCw size={14}/>{copy('刷新进度', 'Refresh progress')}</Button>}
      />
    )}
    {resource.kind === 'loading' && <Loading label={copy('正在加载投稿…', 'Loading submissions…')}/>}
    {resource.kind === 'error' && <ErrorNotice error={resource.error} retry={reload}/>}
    {resource.kind === 'ready' && <>
      {resource.pollError != null && <ErrorNotice error={resource.pollError} retry={reload}/>}
      {groups.length === 0
        ? <Empty icon={<Upload size={22}/>} title={copy('你还没有投稿', 'No submissions yet')}>
          <p>{copy('在下方选择本地工程或继续草稿，完成编译和预览后即可投稿。', 'Select a local project or resume a draft below to submit your first template.')}</p>
        </Empty>
        : <div className="hub-submissions">{groups.map(group => <TemplateGroupCard key={group.templateId} group={group} client={client} copy={copy} openPublish={openPublish} refresh={reload}/>)}</div>}
    </>}
  </section>;
}
