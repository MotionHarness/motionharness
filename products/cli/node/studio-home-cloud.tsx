import {useCallback, useEffect, useMemo, useState} from 'react';
import {ArrowLeft, Cloud, Copy, ExternalLink, Link2, MessageSquare, RefreshCw, Upload} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import {PageHeading, TypeBadge} from '@motionharness/studio/template-community';
import type {Copy as CopyText, HomeRequest} from './studio-home-client.js';

type CloudDraft = {id: string; revision: number; directory: string; metadata?: {title?: string}; preparationStatus?: {state?: string}};
type CloudStatus = {
  status: 'not_linked' | 'linked';
  project?: {title?: string; projectType?: 'standard' | 'pro'; url?: string};
  share?: {active?: boolean}; commentsEnabled?: boolean;
  currentBuild?: {number?: number; state?: string}; latestBuild?: {number?: number; state?: string};
  openComments?: number; closedComments?: number; local?: {changed?: boolean}; next?: string;
};
type CloudMarker = {id?: string; number?: number; notes?: string; label?: string; start?: number};

function promptFor(markers: CloudMarker[]) {
  const open = markers.filter(marker => marker.notes || marker.label);
  if (!open.length) return '请检查当前云端审阅项目，没有待处理评论。';
  return `请读取并逐条处理这些云端审阅评论，完成后说明每条评论的处理结果：${open.map(marker => `#${marker.number ?? '?'} ${marker.start == null ? '' : `${marker.start.toFixed(2)} 秒 `}${marker.notes || marker.label || ''}`.trim()).join('；')}`;
}

export function CloudReview({request, draftId, copy, site, back}: {request: HomeRequest; draftId: string; copy: CopyText; site: string; back(): void}) {
  const [draft, setDraft] = useState<CloudDraft>();
  const [status, setStatus] = useState<CloudStatus>();
  const [markers, setMarkers] = useState<CloudMarker[]>([]);
  const [shareUrl, setShareUrl] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const title = draft?.metadata?.title || copy('云端审阅','Cloud review');
  const load = useCallback(async () => {
    setError('');
    try {
      const nextDraft = await request<CloudDraft>('publish/get', {id: draftId});
      const nextStatus = await request<CloudStatus>('cloud/status', {id: draftId});
      setDraft(nextDraft); setStatus(nextStatus);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  }, [draftId, request]);
  useEffect(() => { if (draftId) void load(); }, [draftId, load]);
  const run = async (action: 'push' | 'pull' | 'share', extra: Record<string, unknown> = {}) => {
    if (busy) return;
    setBusy(action); setError(''); setNotice('');
    try {
      const result = await request<Record<string, unknown>>(`cloud/${action}`, {id: draftId, ...extra});
      if (action === 'share' && typeof result.url === 'string') {
        setShareUrl(result.url);
        setNotice(copy('分享链接已创建，请复制并发送给审阅者。','The share link is ready. Copy it and send it to reviewers.'));
      } else if (action === 'pull') {
        const pulled = Array.isArray(result.markers) ? result.markers as CloudMarker[] : [];
        setMarkers(pulled);
        setNotice(copy(`已拉取 ${pulled.length} 条云端评论。`,`Pulled ${pulled.length} cloud comments.`));
      } else {
        const closed = typeof result.closedComments === 'number' ? result.closedComments : 0;
        setNotice(closed
          ? copy(`本地构建并上传完成，已关闭 ${closed} 条待处理评论。`,`The local build was uploaded and ${closed} open comment(s) were closed.`)
          : copy('本地构建并上传完成。现在可以创建分享链接。','The local build was uploaded. You can create a share link now.'));
      }
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(''); }
  };
  const prompt = useMemo(() => promptFor(markers), [markers]);
  const copyPrompt = async () => {
    try { await navigator.clipboard.writeText(prompt); setCopied(true); window.setTimeout(() => setCopied(false), 2200); }
    catch { setError(copy('复制失败，请手动选择文字复制。','Copy failed. Select the text and copy it manually.')); }
  };
  if (!draftId) return <section className="home-stack cloud-review-workspace">
    <header className="home-heading"><div><h1>{copy('云端审阅','Cloud review')}</h1><p>{copy('请从已打开的本地工程进入云端审阅。','Open a local project first, then enter cloud review from its account menu.')}</p></div></header>
    <CornerFrame asChild tone="neutral" surface><div className="home-panel home-empty"><Cloud size={30}/><p>{copy('当前没有绑定的本地工程。','There is no local project attached to this review workspace.')}</p><Button variant="outline" onClick={back}>{copy('回到最近工程','Back to recent projects')}</Button></div></CornerFrame>
  </section>;
  return <section className="home-stack cloud-review-workspace">
    <header className="publish-heading">
      <div className="home-actions"><Button data-telemetry-id="studio.home.cloud.back" variant="ghost" size="sm" onClick={back}><ArrowLeft size={15}/>{copy('回到最近工程','Back to recent projects')}</Button></div>
      <div className="home-heading"><h1>{title}</h1></div>
    </header>
    {notice && <p className="home-band" role="status">{notice}</p>}
    {error && <p className="home-band home-error" role="alert">{error}</p>}
    <div className="publish-grid cloud-review-grid">
      <div className="publish-edit home-stack">
        <CornerFrame asChild tone="neutral" surface><section className="home-panel home-stack">
          <PageHeading title={copy('上传到云端','Upload to cloud')} description={copy('MotionHarness 在本机完成打包和运行产物构建，再上传可播放版本。','MotionHarness packages the project and builds its runtime locally before uploading the playable version.')} />
          <div className="home-actions">
            <Button data-telemetry-id="studio.home.cloud.push" disabled={Boolean(busy)} onClick={() => void run('push')}><Upload size={15}/>{busy === 'push' ? copy('正在本地构建…','Building locally…') : copy('构建并上传','Build and upload')}</Button>
            <Button data-telemetry-id="studio.home.cloud.refresh" variant="outline" disabled={Boolean(busy)} onClick={() => void load()}><RefreshCw size={15}/>{copy('刷新状态','Refresh status')}</Button>
          </div>
          {status?.status === 'linked' && <dl className="cloud-review-facts">
            <div><dt>{copy('当前版本','Current build')}</dt><dd>{status.currentBuild?.number ? `V${status.currentBuild.number}` : copy('未构建','Not built')}</dd></div>
            <div><dt><MessageSquare size={13}/>{copy('待处理评论','Open comments')}</dt><dd>{status.openComments ?? 0}</dd></div>
            <div><dt><Link2 size={13}/>{copy('分享链接','Share link')}</dt><dd>{status.share?.active ? copy('已开启','Active') : copy('未创建','Not created')}</dd></div>
          </dl>}
        </section></CornerFrame>
        <CornerFrame asChild tone="neutral" surface><section className="home-panel home-stack">
          <PageHeading title={copy('分享审阅','Share for review')} description={copy('先完成上传，再单独创建分享链接。创建成功后会在这里提示并提供复制入口。','Upload first, then create a separate review link. The link and its copy action appear here after creation.')} />
          <div className="home-actions">
            <Button data-telemetry-id="studio.home.cloud.create-share" variant="secondary" disabled={Boolean(busy)||status?.status!=='linked'||!status.currentBuild} onClick={() => void run('share')}><Link2 size={15}/>{copy('创建分享链接','Create share link')}</Button>
            {status?.share?.active && <Button data-telemetry-id="studio.home.cloud.open-project" variant="outline" asChild><a href={status.project?.url || new URL('/projects/',site).href} target="_blank" rel="noopener noreferrer"><ExternalLink size={15}/>{copy('打开我的项目','Open my projects')}</a></Button>}
          </div>
          {shareUrl && <div className="cloud-review-share"><input readOnly value={shareUrl} aria-label={copy('分享链接','Share link')} onFocus={event => event.currentTarget.select()}/><Button size="sm" variant="outline" onClick={() => void navigator.clipboard.writeText(shareUrl)}><Copy size={14}/>{copy('复制','Copy')}</Button></div>}
        </section></CornerFrame>
      </div>
      <aside className="home-panel home-stack cloud-review-rail">
        <PageHeading title={copy('云端评论','Cloud comments')} description={copy('将评论拉回本地后，编辑器会把它们作为可定位的评论标记。','Pull comments into the local project as markers with time and canvas positions.')} />
        <div className="home-actions">
          <Button data-telemetry-id="studio.home.cloud.pull" variant="outline" disabled={Boolean(busy)||status?.status!=='linked'} onClick={() => void run('pull')}><MessageSquare size={15}/>{busy === 'pull' ? copy('正在拉取…','Pulling…') : copy('拉取评论','Pull comments')}</Button>
          <Button data-telemetry-id="studio.home.cloud.export-prompt" variant="outline" disabled={!markers.length} onClick={() => void copyPrompt()}><Copy size={14}/>{copied ? copy('已复制意见提示词','Prompt copied') : copy('意见导出','Export feedback')}</Button>
        </div>
        {markers.length ? <ul className="cloud-review-markers">{markers.map(marker => <li key={marker.id || marker.number}><strong>#{marker.number ?? '—'}</strong><span>{marker.notes || marker.label || copy('没有文字内容','No text')}</span></li>)}</ul> : <div className="cloud-review-empty"><Cloud size={24}/><p>{copy('拉取评论后会显示在这里。','Pulled comments will appear here.')}</p></div>}
      </aside>
    </div>
  </section>;
}
