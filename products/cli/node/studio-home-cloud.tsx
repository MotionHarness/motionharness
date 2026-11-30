import {useCallback, useEffect, useMemo, useState} from 'react';
import {
  ArrowLeft, Check, Cloud, Copy, ExternalLink, FileBox, FolderOpen, LayoutGrid, Link2, MessageSquare, RefreshCw, Trash2, Upload,
} from 'lucide-react';
import {ActionBar} from '@motionharness/ui/action-bar';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import {TypeBadge} from '@motionharness/studio/template-community';
import {localUrl, type Copy as CopyText, type HomeRequest, type RecentProject} from './studio-home-client.js';

type CloudDraft = {id: string; revision: number; directory: string; metadata?: {title?: string}; preparationStatus?: {state?: string}};
type CloudStatus = {
  status: 'not_linked' | 'linked';
  project?: {title?: string; projectType?: 'standard' | 'pro'; url?: string};
  share?: {active?: boolean}; commentsEnabled?: boolean;
  currentBuild?: {number?: number; state?: string}; latestBuild?: {number?: number; state?: string};
  openComments?: number; closedComments?: number; local?: {changed?: boolean}; next?: string;
};
type CloudMarker = {id?: string; number?: number; notes?: string; label?: string; start?: number};
type CloudProjectItem = {
  id: string;
  title: string;
  projectType?: 'standard' | 'pro';
  url?: string;
  share?: {active?: boolean};
  currentBuild?: {number?: number; state?: string} | null;
  openComments?: number;
  closedComments?: number;
  updatedAt?: number;
};

function promptFor(markers: CloudMarker[]) {
  const open = markers.filter(marker => marker.notes || marker.label);
  if (!open.length) return '请检查当前分享审阅项目，没有待处理评论。';
  return `请读取并逐条处理这些云端审阅评论，完成后说明每条评论的处理结果：${open.map(marker => `#${marker.number ?? '?'} ${marker.start == null ? '' : `${marker.start.toFixed(2)} 秒 `}${marker.notes || marker.label || ''}`.trim()).join('；')}`;
}

export function CloudReview({
  request, draftId, recent, copy, site, openDraft, back, authLoaded, signedIn, accountGeneration, requireAccount,
}: {
  request: HomeRequest;
  draftId: string;
  recent: RecentProject[];
  copy: CopyText;
  site: string;
  openDraft(id: string): void;
  back(): void;
  authLoaded: boolean;
  signedIn: boolean;
  accountGeneration: number;
  requireAccount(): void;
}) {
  const [draft, setDraft] = useState<CloudDraft>();
  const [status, setStatus] = useState<CloudStatus>();
  const [markers, setMarkers] = useState<CloudMarker[]>([]);
  const [shareUrl, setShareUrl] = useState('');
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const [cloudProjects, setCloudProjects] = useState<CloudProjectItem[]>();
  const [cloudListLoading, setCloudListLoading] = useState(false);
  const [cloudListError, setCloudListError] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const [deletingProjectId, setDeletingProjectId] = useState('');

  const title = draft?.metadata?.title || copy('分享审阅', 'Share & review');

  const load = useCallback(async () => {
    setError('');
    try {
      const nextDraft = await request<CloudDraft>('publish/get', {id: draftId});
      const nextStatus = await request<CloudStatus>('cloud/status', {id: draftId});
      setDraft(nextDraft);
      setStatus(nextStatus);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [draftId, request]);

  const loadCloudProjects = useCallback(async (signal?: AbortSignal) => {
    if (!signedIn) {
      setCloudProjects(undefined);
      setCloudListError('');
      return;
    }
    setCloudListLoading(true);
    setCloudListError('');
    try {
      const result = await request<{items?: CloudProjectItem[]}>('cloud/list', {}, signal);
      if (!signal?.aborted) {
        setCloudProjects(Array.isArray(result.items) ? result.items : []);
      }
    } catch (cause) {
      if (!signal?.aborted) {
        setCloudListError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (!signal?.aborted) setCloudListLoading(false);
    }
  }, [request, signedIn]);

  useEffect(() => {
    setDraft(undefined);
    setStatus(undefined);
    setMarkers([]);
    setShareUrl('');
    setNotice('');
    setError('');
    if (draftId) void load();
  }, [draftId, load]);

  useEffect(() => {
    if (draftId || !authLoaded) return;
    const controller = new AbortController();
    void loadCloudProjects(controller.signal);
    return () => controller.abort();
  }, [draftId, authLoaded, signedIn, accountGeneration, loadCloudProjects]);

  const attachDirectory = async (directory: string) => {
    if (busy || !directory) return;
    if (!signedIn) {
      requireAccount();
      return;
    }
    setBusy('attach:' + directory);
    setError('');
    try {
      const created = await request<{id: string}>('publish/create', {directory});
      openDraft(created.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy('');
    }
  };

  const chooseFolder = async () => {
    if (busy) return;
    setError('');
    try {
      const picked = await request<{path?: string | null; cancelled?: boolean}>('project/pick-path', {
        kind: 'open-directory',
        english: copy('zh', 'en') === 'en',
      });
      if (!picked.cancelled && picked.path) setSource(picked.path);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const deleteCloudProject = async (projectId: string) => {
    if (deletingProjectId) return;
    setDeletingProjectId(projectId);
    setCloudListError('');
    try {
      await request('cloud/delete', {projectId});
      setConfirmDeleteId('');
      setCloudProjects(previous => previous ? previous.filter(item => item.id !== projectId) : previous);
    } catch (cause) {
      setCloudListError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setDeletingProjectId('');
    }
  };

  const run = async (action: 'push' | 'pull' | 'share', extra: Record<string, unknown> = {}) => {
    if (busy) return;
    if (!signedIn) {
      requireAccount();
      return;
    }
    setBusy(action); setError(''); setNotice('');
    try {
      const result = await request<Record<string, unknown>>(`cloud/${action}`, {id: draftId, ...extra});
      if (action === 'share' && typeof result.url === 'string') {
        setShareUrl(result.url);
        setNotice(copy('分享链接已创建，请复制并发送给审阅者。', 'The share link is ready. Copy it and send it to reviewers.'));
      } else if (action === 'pull') {
        const pulled = Array.isArray(result.markers) ? result.markers as CloudMarker[] : [];
        setMarkers(pulled);
        setNotice(copy(`已拉取 ${pulled.length} 条云端评论。`, `Pulled ${pulled.length} cloud comments.`));
      } else {
        const closed = typeof result.closedComments === 'number' ? result.closedComments : 0;
        setNotice(closed
          ? copy(`本地构建并上传完成，已关闭 ${closed} 条待处理评论。`, `The local build was uploaded and ${closed} open comment(s) were closed.`)
          : copy('本地构建并上传完成。现在可以创建分享链接。', 'The local build was uploaded. You can create a share link now.'));
      }
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy('');
    }
  };

  const prompt = useMemo(() => promptFor(markers), [markers]);
  const copyPrompt = async () => {
    try { await navigator.clipboard.writeText(prompt); setCopied(true); window.setTimeout(() => setCopied(false), 2200); }
    catch { setError(copy('复制失败，请手动选择文字复制。', 'Copy failed. Select the text and copy it manually.')); }
  };

  const openOriginalProject = async () => {
    if (busy || !draft?.directory) return;
    setBusy('open-project'); setError('');
    try {
      const result = await request<{studioUrl?: string}>('project/launch', {operation: 'open', directory: draft.directory});
      if (!result.studioUrl) throw new Error(copy('无法打开原工程。', 'Could not open the original project.'));
      window.open(localUrl(result.studioUrl), '_blank', 'noopener,noreferrer');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy('');
    }
  };

  const cloudProjectsUrl = new URL('/projects/', site).href;

  if (!draftId) return <section className="home-stack cloud-review-workspace">
    <header className="home-heading">
      <div>
        <h1>{copy('分享审阅', 'Share & review')}</h1>
        <p>{copy('查看并管理已上传的云端项目与审阅进度，或在下方选择本地工程上传并分享。', 'Manage your uploaded cloud projects and review progress, or select a local project below to upload and share.')}</p>
      </div>
    </header>
    {error && <p className="home-band home-error" role="alert">{error}</p>}

    <section className="home-stack publish-submissions-section" aria-label={copy('云端项目管理', 'Cloud projects')}>
      <div className="publish-submissions-head">
        <div>
          <h2>{copy('云端项目', 'Cloud projects')}</h2>
          <p>{copy('已上传到云端的工程，可在线观看审阅、查看批注进度或删除云端副本（不影响本地文件）。', 'Projects uploaded to the cloud. Open online review, track comments, or delete the cloud copy without affecting local files.')}</p>
        </div>
        {signedIn && <Button
          data-telemetry-id="studio.home.cloud.refresh-projects"
          variant="outline"
          size="sm"
          disabled={cloudListLoading}
          onClick={() => void loadCloudProjects()}
        >
          <RefreshCw size={14}/>{copy('刷新列表', 'Refresh')}
        </Button>}
      </div>

      {!authLoaded ? (
        <p role="status">{copy('正在检查登录状态…', 'Checking sign-in status…')}</p>
      ) : !signedIn ? (
        <div className="home-panel home-empty publish-submissions-empty">
          <Cloud size={30}/>
          <h2>{copy('登录后查看云端项目', 'Sign in to view cloud projects')}</h2>
          <p>{copy('登录 MotionHarness 账号后，可以在这里管理所有已上传的云端工程与分享审阅。', 'Sign in to manage all uploaded cloud projects and review shares here.')}</p>
          <Button data-telemetry-id="studio.home.cloud.sign-in" onClick={requireAccount}>{copy('登录', 'Sign in')}</Button>
        </div>
      ) : (
        <>
          {cloudListError && <p className="home-band home-error" role="alert">{cloudListError}</p>}
          {cloudListLoading && !cloudProjects ? (
            <p role="status">{copy('正在读取云端项目…', 'Loading cloud projects…')}</p>
          ) : !cloudProjects?.length ? (
            <div className="home-panel home-empty publish-submissions-empty">
              <Cloud size={30}/>
              <h2>{copy('还没有云端项目', 'No cloud projects yet')}</h2>
              <p>{copy('在下方选择一个本地工程进入审阅并上传，即可生成分享链接并在此管理。', 'Select a local project below and upload it to create a review link and manage it here.')}</p>
            </div>
          ) : (
            <div className="cloud-projects-grid">
              {cloudProjects.map(item => {
                const projectUrl = item.url || new URL(`/projects/${encodeURIComponent(item.id)}/`, site).href;
                const confirming = confirmDeleteId === item.id;
                const deleting = deletingProjectId === item.id;
                return <CornerFrame key={item.id} asChild tone="neutral" surface>
                  <article className="home-panel cloud-project-card">
                    <div className="cloud-project-card-head">
                      <div className="cloud-project-card-title">
                        <h3>{item.title}</h3>
                        {item.projectType && <TypeBadge type={item.projectType}/>}
                      </div>
                      <div className="home-actions">
                        <Button data-telemetry-id="studio.home.cloud.open-online" variant="outline" size="sm" asChild>
                          <a href={projectUrl} target="_blank" rel="noopener noreferrer">
                            <ExternalLink size={14}/>{copy('在线审阅', 'Open review')}
                          </a>
                        </Button>
                        <Button
                          data-telemetry-id="studio.home.cloud.delete-project"
                          variant="ghost"
                          size="sm"
                          disabled={Boolean(deletingProjectId)}
                          onClick={() => setConfirmDeleteId(confirming ? '' : item.id)}
                        >
                          <Trash2 size={14}/>{copy('删除', 'Delete')}
                        </Button>
                      </div>
                    </div>
                    <dl className="cloud-project-card-meta">
                      <div>
                        <dt>{copy('当前版本', 'Current build')}</dt>
                        <dd>{item.currentBuild?.number ? `V${item.currentBuild.number}` : copy('未构建', 'Not built')}</dd>
                      </div>
                      <div>
                        <dt><MessageSquare size={12}/>{copy('待处理评论', 'Open comments')}</dt>
                        <dd>{item.openComments ?? 0}</dd>
                      </div>
                      <div>
                        <dt><Link2 size={12}/>{copy('分享链接', 'Share link')}</dt>
                        <dd>{item.share?.active ? copy('已开启', 'Active') : copy('未创建', 'Not created')}</dd>
                      </div>
                    </dl>
                    {confirming && <div className="hub-withdraw-confirm cloud-project-delete-confirm">
                      <p>{copy('删除云端项目将使分享链接失效并移除云端评论，不会删除你本机的工程文件。', 'Deleting the cloud project invalidates its share link and removes cloud comments. Local project files are not affected.')}</p>
                      <Button variant="destructive" size="sm" disabled={deleting} onClick={() => void deleteCloudProject(item.id)}>
                        {deleting ? copy('正在删除…', 'Deleting…') : copy('确认删除云端项目', 'Confirm delete')}
                      </Button>
                      <Button variant="outline" size="sm" disabled={deleting} onClick={() => setConfirmDeleteId('')}>
                        {copy('取消', 'Cancel')}
                      </Button>
                    </div>}
                  </article>
                </CornerFrame>;
              })}
            </div>
          )}
        </>
      )}
    </section>

    <section className="home-stack home-secondary-section" aria-label={copy('从本地工程发起分享审阅', 'Start share & review from a local project')}>
      <div className="publish-submissions-head">
        <div>
          <h2>{copy('上传本地工程', 'Upload a local project')}</h2>
          <p>{copy('也可以直接从本机目录或最近工程进入上传与分享流程。', 'Start uploading and sharing from a local folder or one of your recent projects.')}</p>
        </div>
      </div>
      <div className="publish-index-grid">
        <CornerFrame asChild tone="neutral" surface>
          <form className="home-panel home-stack publish-source" onSubmit={event => { event.preventDefault(); if (source) void attachDirectory(source); }}>
            <h2>{copy('选择本地工程', 'Select a local project')}</h2>
            <p className={source ? 'home-path' : 'hub-muted'}>{source || copy('选择要上传并进行分享审阅的本地工程文件夹。', 'Choose a local project folder to upload and share for review.')}</p>
            <ActionBar>
              <Button data-telemetry-id="studio.home.cloud.choose-folder" type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void chooseFolder()}>
                <FolderOpen size={16}/>{copy('选择工程文件夹…', 'Choose project folder…')}
              </Button>
              <Button data-telemetry-id="studio.home.cloud.start" type="submit" disabled={Boolean(busy) || !source}>
                {busy.startsWith('attach:') ? copy('正在准备…', 'Preparing…') : copy('进入分享审阅', 'Open review')}
              </Button>
            </ActionBar>
          </form>
        </CornerFrame>

        <CornerFrame asChild tone="neutral" surface>
          <section className="home-panel home-stack">
            <h2>{copy('从最近工程开始', 'Start from recent projects')}</h2>
            {recent.length === 0 ? (
              <div className="home-empty cloud-review-empty-recent">
                <Cloud size={26}/>
                <p>{copy('这里还没有最近工程，可先在左侧选择本地工程文件夹。', 'No recent projects yet. Choose a local folder on the left.')}</p>
                <Button variant="outline" size="sm" onClick={back}>{copy('前往最近工程', 'Go to recent projects')}</Button>
              </div>
            ) : (
              <ul className="home-list">
                {recent.slice(0, 8).map(project => {
                  const name = project.title || project.directory.split(/[\\/]/).filter(Boolean).at(-1) || copy('未命名工程', 'Untitled project');
                  const attaching = busy === 'attach:' + project.directory;
                  return <li key={project.directory}>
                    <div className="home-project-identity">
                      <span className="home-file-icon"><FileBox size={17} aria-hidden="true"/></span>
                      <span>
                        <b>{name}</b>
                        <small title={project.directory}>{project.directory}</small>
                      </span>
                    </div>
                    <Button
                      data-telemetry-id="studio.home.cloud.select-recent"
                      variant="outline"
                      disabled={Boolean(busy)}
                      onClick={() => void attachDirectory(project.directory)}
                    >
                      {attaching ? copy('准备中…', 'Opening…') : copy('进入审阅', 'Open review')}
                    </Button>
                  </li>;
                })}
              </ul>
            )}
          </section>
        </CornerFrame>
      </div>
    </section>
  </section>;

  const linked = status?.status === 'linked' && Boolean(status.currentBuild);
  const shareActive = Boolean(linked && status?.share?.active);
  const currentStep = !linked ? 0 : !shareActive ? 1 : 2;
  const steps = [
    copy('构建并上传', 'Build & upload'),
    copy('创建分享链接', 'Share link'),
    copy('收集与拉取批注', 'Collect feedback'),
  ];
  const stepMessage = busy === 'push'
    ? copy('正在本机打包并编译可播放版本，完成后将自动上传到云端…', 'Packaging and building the playable runtime locally before uploading…')
    : busy === 'share'
      ? copy('正在创建分享审阅链接…', 'Creating a share link for review…')
      : busy === 'pull'
        ? copy('正在拉取云端审阅批注…', 'Pulling cloud review comments…')
        : !linked
          ? copy('第一步：先将当前工程在本地构建并上传到云端。', 'Step 1: Build and upload this project to the cloud.')
          : !shareActive
            ? copy('已上传到云端。下一步：创建分享链接发给审阅者。', 'Uploaded to the cloud. Next: create a share link for reviewers.')
            : status?.local?.changed
              ? copy('分享链接已开启；检测到本地有新改动，可随时重新构建并上传更新版本。', 'Share link is active. Local changes detected — rebuild and upload anytime to update.')
              : copy('分享链接已开启，随时可以拉取审阅者的批注并同步回本地编辑器。', 'Share link is active. Pull reviewer comments back into the local editor anytime.');

  return <section className="home-stack publish-workspace cloud-review-detail">
    <header className="publish-heading">
      <div className="home-actions">
        <Button
          data-telemetry-id="studio.home.cloud.back-to-project"
          variant="ghost"
          size="sm"
          disabled={Boolean(busy) || !draft?.directory}
          onClick={() => void openOriginalProject()}
        >
          <ArrowLeft size={15}/>{busy === 'open-project' ? copy('正在打开…', 'Opening…') : copy('回到工程', 'Back to project')}
        </Button>
        <Button data-telemetry-id="studio.home.cloud.back" variant="ghost" size="sm" onClick={() => openDraft('')}>
          <LayoutGrid size={15}/>{copy('返回分享审阅', 'Back to share & review')}
        </Button>
      </div>
      <div className="home-heading">
        <div>
          <h1>{title}</h1>
          {draft?.directory && <p className="home-path">{draft.directory}</p>}
        </div>
        {linked && <div className="home-actions">
          <Button data-telemetry-id="studio.home.cloud.open-online" variant="outline" size="sm" asChild>
            <a href={status?.project?.url || cloudProjectsUrl} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={14}/>{copy('在线审阅页', 'Open online review')}
            </a>
          </Button>
        </div>}
      </div>
    </header>

    {notice && <p className="home-band" role="status">{notice}</p>}
    {error && <p className="home-band home-error" role="alert">{error}</p>}

    <CornerFrame asChild tone="neutral" surface>
      <section className="home-panel home-stack cloud-workflow-card">
        <div className="publish-progress cloud-progress">
          <ol aria-label={copy('分享审阅流程', 'Share and review progress')}>
            {steps.map((label, index) => {
              const done = index < currentStep;
              return <li key={label} aria-current={index === currentStep ? 'step' : undefined}
                data-stage={done ? 'done' : index === currentStep ? 'current' : 'pending'}>
                <span className="publish-step-icon" aria-hidden="true">{done ? <Check size={13}/> : index + 1}</span>
                <span>{label}</span>
                {done && <span className="sr-only">{copy('已完成', 'Completed')}</span>}
              </li>;
            })}
          </ol>
          <p role="status">{stepMessage}</p>
        </div>

        {linked && <div className="cloud-status-bar">
          <dl className="cloud-review-facts">
            <div><dt>{copy('当前版本', 'Current build')}</dt><dd>{status?.currentBuild?.number ? `V${status.currentBuild.number}` : copy('未构建', 'Not built')}</dd></div>
            <div><dt><MessageSquare size={13}/>{copy('待处理评论', 'Open comments')}</dt><dd>{status?.openComments ?? 0}</dd></div>
            <div><dt><Link2 size={13}/>{copy('分享链接', 'Share link')}</dt><dd>{shareActive ? copy('已开启', 'Active') : copy('未创建', 'Not created')}</dd></div>
          </dl>
          <div className="home-actions">
            <Button data-telemetry-id="studio.home.cloud.push" variant={status?.local?.changed ? 'default' : 'outline'} size="sm" disabled={Boolean(busy)} onClick={() => void run('push')}>
              <Upload size={14}/>{busy === 'push' ? copy('正在构建上传…', 'Uploading…') : copy('重新构建并上传', 'Rebuild & upload')}
            </Button>
            <Button data-telemetry-id="studio.home.cloud.refresh" variant="ghost" size="sm" disabled={Boolean(busy)} onClick={() => void load()}>
              <RefreshCw size={14}/>{copy('刷新状态', 'Refresh')}
            </Button>
          </div>
        </div>}

        {currentStep === 0 && <div className="home-stack cloud-step-panel">
          <div>
            <h2>{copy('构建并上传到云端', 'Build and upload to cloud')}</h2>
            <p>{copy('MotionHarness 在本机完成打包和运行产物构建，再上传可在线播放的版本。', 'MotionHarness packages the project and builds its runtime locally before uploading the playable version.')}</p>
          </div>
          <div className="home-actions">
            <Button data-telemetry-id="studio.home.cloud.push" disabled={Boolean(busy)} onClick={() => void run('push')}>
              <Upload size={15}/>{busy === 'push' ? copy('正在本地构建…', 'Building locally…') : copy('构建并上传', 'Build and upload')}
            </Button>
            <Button data-telemetry-id="studio.home.cloud.refresh" variant="outline" disabled={Boolean(busy)} onClick={() => void load()}>
              <RefreshCw size={15}/>{copy('刷新状态', 'Refresh status')}
            </Button>
          </div>
        </div>}

        {currentStep === 1 && <div className="home-stack cloud-step-panel">
          <div>
            <h2>{copy('创建分享链接', 'Create a share link')}</h2>
            <p>{copy('创建专属审阅链接并发送给协作者，对方可在浏览器中直接观看并在画面与时间轴上批注。', 'Create a review link for collaborators to watch in the browser and leave time-stamped annotations.')}</p>
          </div>
          <div className="home-actions">
            <Button data-telemetry-id="studio.home.cloud.create-share" disabled={Boolean(busy)} onClick={() => void run('share')}>
              <Link2 size={15}/>{busy === 'share' ? copy('正在创建…', 'Creating…') : copy('创建分享链接', 'Create share link')}
            </Button>
          </div>
        </div>}

        {currentStep === 2 && <div className="home-stack cloud-step-panel">
          <div>
            <h2>{copy('分享链接与云端批注', 'Share link & cloud comments')}</h2>
            <p>{copy('将审阅者的批注拉回本地后，编辑器会把它们转为可定位的评论标记，也可以一键导出提示词交给 Agent 处理。', 'Pull reviewer comments into the local project as positioned markers, or export them as a prompt for your Agent.')}</p>
          </div>
          {shareUrl && <div className="cloud-review-share">
            <input readOnly value={shareUrl} aria-label={copy('分享链接', 'Share link')} onFocus={event => event.currentTarget.select()}/>
            <Button size="sm" variant="outline" onClick={() => void navigator.clipboard.writeText(shareUrl)}><Copy size={14}/>{copy('复制链接', 'Copy link')}</Button>
          </div>}
          <div className="home-actions">
            <Button data-telemetry-id="studio.home.cloud.pull" disabled={Boolean(busy)} onClick={() => void run('pull')}>
              <MessageSquare size={15}/>{busy === 'pull' ? copy('正在拉取…', 'Pulling…') : copy('拉取评论', 'Pull comments')}
            </Button>
            <Button data-telemetry-id="studio.home.cloud.export-prompt" variant="outline" disabled={!markers.length} onClick={() => void copyPrompt()}>
              <Copy size={14}/>{copied ? copy('已复制意见提示词', 'Prompt copied') : copy('意见导出', 'Export feedback')}
            </Button>
            <Button data-telemetry-id="studio.home.cloud.create-share" variant="outline" disabled={Boolean(busy)} onClick={() => void run('share')}>
              <Link2 size={14}/>{copy('重新生成分享链接', 'Regenerate share link')}
            </Button>
          </div>
          {markers.length > 0 ? (
            <ul className="cloud-review-markers">
              {markers.map(marker => <li key={marker.id || marker.number}><strong>#{marker.number ?? '—'}</strong><span>{marker.notes || marker.label || copy('没有文字内容', 'No text')}</span></li>)}
            </ul>
          ) : (
            <div className="cloud-review-empty">
              <Cloud size={22}/>
              <p>{copy('拉取评论后会显示在这里。', 'Pulled comments will appear here.')}</p>
            </div>
          )}
        </div>}
      </section>
    </CornerFrame>
  </section>;
}
