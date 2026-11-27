import {useCallback, useState} from 'react';
import {ArrowUpRight, Plus, RefreshCw, X} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import {
  Empty, ErrorNotice, HubError, Loading, PageHeading, SubmissionStatus,
  templateLink, TypeBadge, useCommunity, useOperation, useResource,
} from '@motionharness/studio/template-community';
import type {CreatorSubmission, StudioCommunityClient} from './studio-community-client.js';
import type {Copy} from './studio-home-client.js';

const phases: Record<string, [string, string]> = {
  queued: ['排队中', 'Queued'],
  validating_source: ['校验原始工程', 'Checking original project'],
  freezing_source: ['固定原始工程', 'Freezing original project'],
  preparing_dependencies: ['准备依赖', 'Preparing dependencies'],
  building: ['构建动效', 'Building animation'],
  verifying_preview: ['验证预览与文件', 'Validating preview and files'],
  rendering_cover: ['生成封面', 'Generating cover'],
  cancelling: ['结束上次处理', 'Closing previous attempt'],
  done: ['处理完成', 'Processing complete'],
};

function Phase({phase, copy}: {phase: string; copy: Copy}) {
  const label = Object.hasOwn(phases, phase) ? copy(...phases[phase]) : copy('服务正在处理', 'Processing on the server');
  return <span>{label}<code className="hub-phase-code">{phase}</code></span>;
}

function TemplateWithdrawal({client, templateId, copy, withdrawn = false, onWithdraw}: {
  client: StudioCommunityClient;
  templateId: string;
  copy: Copy;
  withdrawn?: boolean;
  onWithdraw: () => void;
}) {
  const [view, setView] = useState<'idle' | 'confirming' | 'withdrawn'>('idle');
  const operation = useOperation();
  async function withdraw() {
    const result = await operation.run(`withdraw:${templateId}`, (signal, idempotencyKey) => client.withdrawTemplate(templateId, {signal, idempotencyKey}));
    if (result !== undefined) { setView('withdrawn'); onWithdraw(); }
  }
  if (withdrawn || view === 'withdrawn') {
    return <p className="hub-withdrawn" role="status">{copy('模板已停止新的公开授权。缓存与已下载副本不会立即收回。', 'New public grants have stopped. Caches and downloaded copies are not immediately recalled.')}</p>;
  }
  return <div className="hub-withdrawal">
    {view === 'idle'
      ? <Button variant="destructive" data-telemetry-id="studio.community.withdrawal.confirm-withdrawal" className="hub-button" onClick={() => setView('confirming')}>{copy('下架模板', 'Withdraw template')}</Button>
      : <div className="hub-withdraw-confirm">
        <p>{copy('下架将停止此模板的新发现、运行与下载授权。已发出的链接、缓存和下载副本仍可能可用。', 'Withdrawal stops new discovery, runtime access, and download grants. Existing links, caches, and downloaded copies may remain available.')}</p>
        <Button variant="destructive" data-telemetry-id="studio.community.withdrawal.withdraw" className="hub-button" disabled={operation.pending} onClick={() => void withdraw()}>{copy('确认下架整个模板', 'Confirm template withdrawal')}</Button>
        <Button variant="outline" data-telemetry-id="studio.community.withdrawal.keep-published" className="hub-button" disabled={operation.pending} onClick={() => setView('idle')}>{copy('保留公开', 'Keep public')}</Button>
      </div>}
    {operation.error != null && <ErrorNotice error={operation.error}/>}
  </div>;
}

function SubmissionCard({item, client, copy, openPublish, refresh}: {
  item: CreatorSubmission;
  client: StudioCommunityClient;
  copy: Copy;
  openPublish: () => void;
  refresh: () => void;
}) {
  const {locale, href} = useCommunity();
  const operation = useOperation();
  const [confirmedWithdrawn, setConfirmedWithdrawn] = useState(false);
  const withdrawn = confirmedWithdrawn || (item.state === 'published' && item.currentVersionId === null);
  const canCancel = ['uploading', 'processing', 'pending_review'].includes(item.state);
  const canRetry = item.state === 'failed' && item.job?.retryable;
  async function change(action: 'retry' | 'cancel') {
    const result = await operation.run(
      `${action}:${item.id}:${item.job?.attempt ?? 0}:${item.sourceSha256 ?? ''}`,
      (signal, idempotencyKey) => action === 'cancel'
        ? client.cancelSubmission(item.id, {signal, idempotencyKey})
        : client.retrySubmission(item.id, {signal, idempotencyKey}),
    );
    if (result !== undefined) refresh();
  }
  return <CornerFrame asChild tone="neutral" surface><article className="hub-submission" id={item.id} aria-busy={operation.pending}>
    <div className="hub-submission-heading">
      <div>
        <TypeBadge type={item.projectType}/>
        <h2>{item.title}</h2>
        <span className="hub-muted">v{item.versionNumber} · {new Date(item.createdAt * 1000).toLocaleDateString(locale)}</span>
      </div>
      {withdrawn ? <span className="hub-status" data-state="withdrawn">{copy('已下架', 'Withdrawn')}</span> : <SubmissionStatus state={item.state}/>}
    </div>
    {item.job && <p className="hub-job"><Phase phase={item.job.phase} copy={copy}/><span>{copy(`第 ${item.job.attempt} 次处理`, `Attempt ${item.job.attempt}`)}</span></p>}
    {item.job?.errorCode && <ErrorNotice error={new HubError(item.job.errorCode)}/>}
    {item.reviewReason && <div className="hub-review-reason"><strong>{copy('审核意见', 'Review notes')}</strong><p>{item.reviewReason}</p></div>}
    <details className="hub-submission-details">
      <summary>{copy('版本与来源', 'Version and provenance')}</summary>
      <dl className="hub-facts">
        <div><dt>{copy('固定版本', 'Pinned version')}</dt><dd><code>{item.id}</code></dd></div>
        <div><dt>SHA-256</dt><dd><code>{item.sourceSha256 ?? copy('等待校验', 'Awaiting validation')}</code></dd></div>
        <div><dt>{copy('许可', 'License')}</dt><dd>{item.license}</dd></div>
        {item.authorName && <div><dt>{copy('作者署名', 'Author credit')}</dt><dd>{item.authorName}</dd></div>}
        {item.attribution && <div><dt>{item.authorName ? copy('素材署名', 'Asset credits') : copy('署名', 'Attribution')}</dt><dd>{item.attribution}</dd></div>}
      </dl>
    </details>
    <div className="hub-submission-actions">
      {canCancel && <Button variant="outline" className="hub-button" disabled={operation.pending} onClick={() => void change('cancel')}><X size={14}/>{copy('取消投稿', 'Cancel submission')}</Button>}
      {canRetry && <Button variant="outline" className="hub-button" disabled={operation.pending} onClick={() => void change('retry')}><RefreshCw size={14}/>{copy('重试处理', 'Retry processing')}</Button>}
      <Button variant="outline" className="hub-button" onClick={openPublish}><Plus size={14}/>{copy('提交新版本', 'Submit a new version')}</Button>
      {item.state === 'published' && !withdrawn && <a className="hub-text-link" href={href(templateLink(item.templateId, item.versionNumber))}>{copy('查看公开版本', 'View published version')}<ArrowUpRight size={14}/></a>}
    </div>
    {item.state === 'published' && <TemplateWithdrawal client={client} templateId={item.templateId} copy={copy} withdrawn={withdrawn} onWithdraw={() => setConfirmedWithdrawn(true)}/>}
    {operation.error != null && <ErrorNotice error={operation.error}/>}
  </article></CornerFrame>;
}

export function StudioSubmissionsPage({client, copy, openPublish}: {
  client: StudioCommunityClient;
  copy: Copy;
  openPublish: () => void;
}) {
  const {resource, reload} = useResource(useCallback((signal: AbortSignal) => client.mySubmissions({signal}), [client]), true);
  return <>
    <PageHeading
      title={copy('我的投稿', 'My submissions')}
      description={copy('每个版本独立处理与审核。资料接纳后只读，修改请提交新版本。', 'Each version is processed and reviewed independently. Accepted details are read-only. Submit changes as a new version.')}
      action={<Button variant="outline" className="hub-button" onClick={reload}><RefreshCw size={14}/>{copy('刷新进度', 'Refresh progress')}</Button>}
    />
    {resource.kind === 'loading' && <Loading/>}
    {resource.kind === 'error' && <ErrorNotice error={resource.error} retry={reload}/>}
    {resource.kind === 'ready' && <>
      {resource.pollError != null && <ErrorNotice error={resource.pollError} retry={reload}/>}
      {resource.value.length === 0
        ? <Empty title={copy('你还没有投稿', 'No submissions yet')}>
          <Button variant="outline" className="hub-button" onClick={openPublish}>{copy('前往投稿工作台', 'Open publishing workspace')}</Button>
        </Empty>
        : <div className="hub-submissions">{resource.value.map(item => <SubmissionCard key={item.id} item={item} client={client} copy={copy} openPublish={openPublish} refresh={reload}/>)}</div>}
      <p className="hub-poll-note">{copy('每 5 秒更新一次。离开页面即停止查询。', 'Updates every 5 seconds. Polling stops when you leave this page.')}</p>
    </>}
  </>;
}
