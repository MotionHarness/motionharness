import {useCallback, useEffect, useMemo, useState} from 'react';
import {
  AlertTriangle, ArrowLeft, Check, Cloud, Copy, ExternalLink, Eye, EyeOff, FileBox, FolderOpen, Hammer,
  LayoutGrid, Link2, Lock, MessageSquare, RefreshCw, Trash2, Upload,
} from 'lucide-react';
import {ActionBar} from '@motionharness/ui/action-bar';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import {Input} from '@motionharness/ui/input';
import {Empty, Loading, TypeBadge} from '@motionharness/studio/template-community';
import {HomeRequestError, localUrl, type Copy as CopyText, type HomeRequest, type RecentProject} from './studio-home-client.js';

type CloudDraft = {id: string; revision: number; directory: string; metadata?: {title?: string}; preparationStatus?: {state?: string}};
type CloudStatus = {
  status: 'not_linked' | 'linked';
  project?: {id?: string; title?: string; projectType?: 'standard' | 'pro'; url?: string};
  share?: {active?: boolean; passwordProtected?: boolean}; commentsEnabled?: boolean;
  currentBuild?: {number?: number; state?: string}; latestBuild?: {number?: number; state?: string};
  openComments?: number; closedComments?: number; local?: {changed?: boolean; shareUrl?: string; sharePassword?: string}; next?: string;
};
type LocalBuildReceipt = {
  sourceBytes: number;
  uploadBytes: number;
  limitBytes: number;
  overLimit: boolean;
  sourceSha256: string;
  uploadSha256: string;
};
type CloudMarker = {
  id?: string;
  number?: number;
  notes?: string;
  label?: string;
  start?: number;
  end?: number;
  anchor?: {x?: number; y?: number};
  target?: {name?: string; selector?: string; parameter?: string; instanceId?: string};
};
type CloudCommentPreviewItem = {
  id: string;
  number: number;
  author?: {name?: string | null};
  marker?: CloudMarker;
};
type CloudProjectItem = {
  id: string;
  title: string;
  projectType?: 'standard' | 'pro';
  url?: string;
  share?: {active?: boolean; passwordProtected?: boolean};
  currentBuild?: {number?: number; state?: string} | null;
  openComments?: number;
  closedComments?: number;
  commentsEnabled?: boolean;
  updatedAt?: number;
};

function cloudErrorText(cause: unknown, copy: CopyText) {
  const code = cause instanceof HomeRequestError ? cause.code : undefined;
  const raw = cause instanceof Error ? cause.message : String(cause);
  const detected = code || /^([a-z][a-z0-9_]+):/.exec(raw)?.[1];
  switch (detected) {
    case 'not_found':
      return copy('云端项目不存在或已被删除，请刷新状态后重试。', 'Cloud project was not found or has been deleted. Refresh and try again.');
    case 'project_limit':
      return copy('已达到当前账户的云端工程数量上限，请先删除旧的云端项目后再上传。', 'Cloud project limit reached. Delete an existing cloud project first, then upload again.');
    case 'upload_too_large':
      return copy('构建产物超过单次上传体积上限，请压缩工程中的大体积素材后重新构建。', 'The build archive exceeds the maximum upload size. Compress large assets and rebuild.');
    case 'daily_upload_limit':
      return copy('今日云端上传流量已达上限，请稍后再试。', 'Daily cloud upload limit reached. Please try again later.');
    case 'build_limit':
      return copy('当前有其他云端构建正在处理中，请稍候再试。', 'Another cloud build is still processing. Please wait a moment and try again.');
    case 'build_conflict':
      return copy('检测到更新的云端构建版本，请刷新状态后重试。', 'A newer cloud build replaced this one. Refresh status and try again.');
    case 'share_exists':
      return copy('该项目已存在有效分享链接，请重新生成或刷新状态。', 'An active share link already exists. Regenerate or refresh status.');
    case 'invalid_share_password':
      return copy('访问密码格式无效，请使用 4~64 位不含控制字符的密码。', 'Invalid share password. Use 4–64 characters without control characters.');
    case 'login_required':
    case 'invalid_token':
    case 'cli_session_required':
    case 'unauthorized':
      return copy('当前登录状态已失效，请重新登录 MotionHarness 账户。', 'Your sign-in session has expired. Please sign in again.');
    case 'rate_limited':
      return copy('请求过于频繁，请稍等一分钟后再试。', 'Too many requests. Please wait a minute and try again.');
    case 'network_error':
      return copy('网络连接异常，请检查网络后重试。', 'Network error. Check your connection and try again.');
    case 'studio_unavailable':
      return copy('该构建暂不支持在线 Studio，请重新本地构建并上传。', 'This build does not support online Studio yet. Rebuild locally and upload again.');
    default:
      return raw;
  }
}

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatCloudMarkerLocation(marker?: CloudMarker) {
  if (!marker) return '';
  const parts: string[] = [];
  if (typeof marker.start === 'number') {
    const end = typeof marker.end === 'number' && marker.end > marker.start ? `–${marker.end.toFixed(2)}s` : '';
    parts.push(`${marker.start.toFixed(2)}s${end}`);
  }
  if (marker.anchor && typeof marker.anchor.x === 'number' && typeof marker.anchor.y === 'number') {
    parts.push(`画布点选(${Number(marker.anchor.x.toFixed(1))}, ${Number(marker.anchor.y.toFixed(1))})`);
  }
  if (marker.target && typeof marker.target === 'object') {
    const label = [marker.target.name, marker.target.selector, marker.target.parameter, marker.target.instanceId]
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .join(' / ');
    if (label) parts.push(`目标:${label}`);
  }
  return parts.length ? `[${parts.join(' · ')}]` : '';
}

function promptFor(markers: CloudMarker[]) {
  const open = markers.filter(marker => marker.notes || marker.label);
  if (!open.length) return '请检查当前云端审阅项目，没有待处理评论。';
  return `请读取并逐条处理这些云端审阅评论，完成后说明每条评论的处理结果：${open.map(marker => {
    const loc = formatCloudMarkerLocation(marker);
    return `#${marker.number ?? '?'}${loc ? ` ${loc}` : ''} ${marker.notes || marker.label || ''}`.trim();
  }).join('；')}`;
}

function promptForProjectComments(title: string, items: CloudCommentPreviewItem[]) {
  if (!items.length) return `请检查云端审阅项目「${title}」，目前没有待处理评论。`;
  const details = items.map(item => {
    const notes = String(item.marker?.notes ?? item.marker?.label ?? '').replace(/[\r\n]+/g, ' ').trim();
    const loc = formatCloudMarkerLocation(item.marker);
    const who = item.author?.name || '评论者';
    return `#${item.number} ${who}${loc ? ` ${loc}` : ''} ${notes}`.trim();
  }).join('；');
  return `请读取并逐条处理云端审阅项目「${title}」的待处理评论，完成后说明每条评论的处理结果：${details}`;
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
  const [localBuild, setLocalBuild] = useState<LocalBuildReceipt | null>(null);
  const [forceStep, setForceStep] = useState<0 | 1 | null>(null);
  const [markers, setMarkers] = useState<CloudMarker[]>([]);
  const [shareUrl, setShareUrl] = useState('');
  const [shareProtected, setShareProtected] = useState(false);
  const [sharePassword, setSharePassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [editingPassword, setEditingPassword] = useState(false);
  const [passwordDraft, setPasswordDraft] = useState('');
  const [passwordCopied, setPasswordCopied] = useState(false);
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [pathCopied, setPathCopied] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);

  const [cloudProjects, setCloudProjects] = useState<CloudProjectItem[]>();
  const [maxProjects, setMaxProjects] = useState(1);
  const [cloudListLoading, setCloudListLoading] = useState(false);
  const [cloudListError, setCloudListError] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const [deletingProjectId, setDeletingProjectId] = useState('');
  const [projectComments, setProjectComments] = useState<Record<string, {loading: boolean; items: CloudCommentPreviewItem[]; error?: string}>>({});
  const [exportedProjectId, setExportedProjectId] = useState('');

  const title = draft?.metadata?.title || copy('云端审阅', 'Cloud review');

  const load = useCallback(async () => {
    setError('');
    try {
      const nextDraft = await request<CloudDraft>('publish/get', {id: draftId});
      const nextStatus = await request<CloudStatus>('cloud/status', {id: draftId});
      setDraft(nextDraft);
      setStatus(nextStatus);
      if (typeof nextStatus.share?.passwordProtected === 'boolean') {
        setShareProtected(nextStatus.share.passwordProtected);
      }
      if (typeof nextStatus.local?.shareUrl === 'string' && nextStatus.local.shareUrl) {
        setShareUrl(nextStatus.local.shareUrl);
      }
      if (nextStatus.share?.passwordProtected) {
        if (typeof nextStatus.local?.sharePassword === 'string') {
          setSharePassword(nextStatus.local.sharePassword);
        }
      } else {
        setSharePassword('');
      }
    } catch (cause) {
      setError(cloudErrorText(cause, copy));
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
      const result = await request<{items?: CloudProjectItem[]; maxProjects?: number}>('cloud/list', {}, signal);
      if (!signal?.aborted) {
        const items = Array.isArray(result.items) ? result.items : [];
        setCloudProjects(items);
        if (typeof result.maxProjects === 'number' && result.maxProjects > 0) {
          setMaxProjects(result.maxProjects);
        }
        const withComments = items.filter(item => (item.openComments ?? 0) > 0);
        if (withComments.length === 0) {
          setProjectComments({});
        } else {
          setProjectComments(previous => {
            const next = {...previous};
            for (const item of withComments) next[item.id] = {loading: true, items: previous[item.id]?.items ?? []};
            return next;
          });
          await Promise.all(withComments.map(async item => {
            try {
              const res = await request<{items?: CloudCommentPreviewItem[]}>('cloud/comments', {projectId: item.id}, signal);
              if (!signal?.aborted) {
                setProjectComments(previous => ({...previous, [item.id]: {loading: false, items: Array.isArray(res.items) ? res.items : []}}));
              }
            } catch (cause) {
              if (!signal?.aborted) {
                setProjectComments(previous => ({...previous, [item.id]: {loading: false, items: [], error: cloudErrorText(cause, copy)}}));
              }
            }
          }));
        }
      }
    } catch (cause) {
      if (!signal?.aborted) {
        setCloudListError(cloudErrorText(cause, copy));
      }
    } finally {
      if (!signal?.aborted) setCloudListLoading(false);
    }
  }, [request, signedIn]);

  useEffect(() => {
    setDraft(undefined);
    setStatus(undefined);
    setLocalBuild(null);
    setForceStep(null);
    setMarkers([]);
    setShareUrl('');
    setSharePassword('');
    setShowPassword(false);
    setEditingPassword(false);
    setPasswordDraft('');
    setNotice('');
    setError('');
    if (draftId) void load();
  }, [draftId, load]);

  useEffect(() => {
    if (!authLoaded) return;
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
      setError(cloudErrorText(cause, copy));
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
      setError(cloudErrorText(cause, copy));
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
      setCloudListError(cloudErrorText(cause, copy));
    } finally {
      setDeletingProjectId('');
    }
  };

  const runBuild = async () => {
    if (busy) return;
    setBusy('build'); setError(''); setNotice('');
    try {
      const receipt = await request<LocalBuildReceipt>('cloud/build', {id: draftId});
      setLocalBuild(receipt);
      setForceStep(1);
      if (receipt.overLimit) {
        setError(copy(
          `构建产物（${formatBytes(receipt.uploadBytes)}）超过上限（${formatBytes(receipt.limitBytes)}），请压缩素材后重新构建。`,
          `Build archive (${formatBytes(receipt.uploadBytes)}) exceeds the ${formatBytes(receipt.limitBytes)} limit. Compress assets and rebuild.`,
        ));
      } else {
        setNotice(copy('本地构建完成。请确认体积与分享设置后上传并创建链接。', 'Local build ready. Review size and share settings, then upload and create the link.'));
      }
    } catch (cause) {
      setError(cloudErrorText(cause, copy));
    } finally {
      setBusy('');
    }
  };

  const runUploadAndShare = async () => {
    if (busy) return;
    if (!signedIn) {
      requireAccount();
      return;
    }
    setBusy('upload-share'); setError(''); setNotice('');
    try {
      const pushResult = await request<Record<string, unknown>>('cloud/push', {id: draftId});
      const alreadyHasShare = Boolean(status?.share?.active);
      const shareBody: Record<string, unknown> = alreadyHasShare
        ? {id: draftId, action: 'reset', preservePassword: shareProtected}
        : {id: draftId, action: 'create'};
      const shareResult = await request<Record<string, unknown>>('cloud/share', shareBody);
      if (typeof shareResult.url === 'string') {
        setShareUrl(shareResult.url);
      }
      const nextProtected = Boolean((shareResult.share as {passwordProtected?: boolean} | undefined)?.passwordProtected);
      setShareProtected(nextProtected);
      if (typeof shareResult.password === 'string') {
        setSharePassword(shareResult.password);
      } else if (!nextProtected) {
        setSharePassword('');
      }
      setForceStep(null);
      const closed = typeof pushResult.closedComments === 'number' ? pushResult.closedComments : 0;
      if (closed > 0) {
        setNotice(copy(`已自动关闭 ${closed} 条待处理评论。`, `Closed ${closed} open comment(s).`));
      }
      await Promise.all([load(), loadCloudProjects()]);
    } catch (cause) {
      setError(cloudErrorText(cause, copy));
    } finally {
      setBusy('');
    }
  };

  const saveSharePassword = async (nextPassword: string | null) => {
    if (busy) return;
    if (!signedIn) {
      requireAccount();
      return;
    }
    const cleanPassword = nextPassword?.trim() ?? '';
    if (nextPassword !== null && (cleanPassword.length < 4 || cleanPassword.length > 64)) {
      setError(copy('访问密码长度需在 4 到 64 个字符之间。', 'Access password must be between 4 and 64 characters.'));
      return;
    }
    setBusy('password'); setError(''); setNotice('');
    try {
      const payload: Record<string, unknown> = {id: draftId, action: 'update_password'};
      if (cleanPassword) payload.password = cleanPassword;
      const result = await request<Record<string, unknown>>('cloud/share', payload);
      const nextProtected = Boolean((result.share as {passwordProtected?: boolean} | undefined)?.passwordProtected);
      setShareProtected(nextProtected);
      setSharePassword(nextProtected ? cleanPassword : '');
      setEditingPassword(false);
      setPasswordDraft('');
      setShowPassword(false);
      await Promise.all([load(), loadCloudProjects()]);
    } catch (cause) {
      setError(cloudErrorText(cause, copy));
    } finally {
      setBusy('');
    }
  };

  const run = async (action: 'pull' | 'share', extra: Record<string, unknown> = {}) => {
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
        const nextProtected = Boolean((result.share as {passwordProtected?: boolean} | undefined)?.passwordProtected);
        setShareProtected(nextProtected);
        if (typeof result.password === 'string') {
          setSharePassword(result.password);
        } else if (!nextProtected) {
          setSharePassword('');
        }
      } else if (action === 'pull') {
        const pulled = Array.isArray(result.markers) ? result.markers as CloudMarker[] : [];
        setMarkers(pulled);
        setNotice(copy(`已拉取 ${pulled.length} 条云端评论。`, `Pulled ${pulled.length} cloud comments.`));
      }
      await load();
    } catch (cause) {
      setError(cloudErrorText(cause, copy));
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
      setError(cloudErrorText(cause, copy));
    } finally {
      setBusy('');
    }
  };

  const cloudProjectsUrl = new URL('/projects/', site).href;

  if (!draftId) return <section className="home-stack cloud-review-workspace">
    <header className="hub-heading">
      <div>
        <h1>{copy('云端审阅', 'Cloud review')}</h1>
        <p>{copy('查看并管理已上传的云端项目与审阅进度，或在下方选择本地工程上传并分享。', 'Manage your uploaded cloud projects and review progress, or select a local project below to upload and share.')}</p>
      </div>
    </header>
    {error && <p className="home-band home-error" role="alert">{error}</p>}

    <section className="home-stack publish-submissions-section" aria-label={copy('云端项目', 'Cloud projects')}>
      <div className="publish-submissions-head">
        <div>
          <h2>{copy('云端项目', 'Cloud projects')}</h2>
          <p>{copy('已上传到云端的工程，可在线观看审阅、查看批注进度或删除云端副本（不影响本地文件）。', 'Projects uploaded to the cloud. Open online review, track comments, or delete the cloud copy without affecting local files.')}</p>
        </div>
        {signedIn && <div className="home-actions">
          {cloudProjects && <span className="cloud-quota-pill">
            {copy(`配额 ${cloudProjects.length} / ${maxProjects}`, `Quota ${cloudProjects.length} / ${maxProjects}`)}
          </span>}
          <Button
            data-telemetry-id="studio.home.cloud.refresh-projects"
            variant="outline"
            size="sm"
            disabled={cloudListLoading}
            onClick={() => void loadCloudProjects()}
          >
            <RefreshCw size={14}/>{copy('刷新', 'Refresh')}
          </Button>
        </div>}
      </div>

      {!authLoaded ? (
        <Loading label={copy('正在检查登录状态…', 'Checking sign-in status…')}/>
      ) : !signedIn ? (
        <Empty icon={<Cloud size={22}/>} title={copy('登录后查看云端项目', 'Sign in to view cloud projects')}>
          <p>{copy('登录 MotionHarness 账户后，可以在这里管理所有已上传的云端工程与云端审阅。', 'Sign in to manage all uploaded cloud projects and review shares here.')}</p>
          <Button data-telemetry-id="studio.home.cloud.sign-in" onClick={requireAccount}>{copy('登录', 'Sign in')}</Button>
        </Empty>
      ) : (
        <>
          {cloudListError && <p className="home-band home-error" role="alert">{cloudListError}</p>}
          {cloudListLoading && !cloudProjects ? (
            <Loading label={copy('正在加载云端项目…', 'Loading cloud projects…')}/>
          ) : !cloudProjects?.length ? (
            <Empty icon={<Cloud size={22}/>} title={copy('还没有云端项目', 'No cloud projects yet')}>
              <p>{copy('在下方选择一个本地工程进入审阅并上传，即可生成分享链接并在此管理。', 'Select a local project below and upload it to create a review link and manage it here.')}</p>
            </Empty>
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
                        {item.share?.passwordProtected && <span className="cloud-lock-badge"><Lock size={11}/>{copy('需密码', 'Password')}</span>}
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
                      {item.updatedAt && <div>
                        <dt>{copy('更新于', 'Updated')}</dt>
                        <dd>{new Date(item.updatedAt * 1000).toLocaleString(copy('zh-CN', 'en'))}</dd>
                      </div>}
                      <div>
                        <dt><MessageSquare size={12}/>{copy('待处理评论', 'Open comments')}</dt>
                        <dd>{item.openComments ?? 0}</dd>
                      </div>
                      <div>
                        <dt><Link2 size={12}/>{copy('分享链接', 'Share link')}</dt>
                        <dd>{item.share?.active ? copy('已开启', 'On') : copy('未开启', 'Off')}{item.share?.active && item.commentsEnabled === false ? ` · ${copy('评论已关闭', 'Comments off')}` : ''}</dd>
                      </div>
                    </dl>
                    {(item.openComments ?? 0) > 0 && (() => {
                      const entry = projectComments[item.id];
                      const list = entry?.items ?? [];
                      const preview = list.slice(0, 4);
                      const remaining = Math.max(0, (item.openComments ?? list.length) - preview.length);
                      const isExported = exportedProjectId === item.id;
                      return <div className="cloud-project-comments-box">
                        <div className="cloud-project-comments-head">
                          <span className="cloud-project-comments-title">
                            <MessageSquare size={13} aria-hidden="true"/>
                            {copy(`待处理评论（${item.openComments ?? list.length}）`, `Open comments (${item.openComments ?? list.length})`)}
                          </span>
                          <Button
                            data-telemetry-id="studio.home.cloud.card-export-comments"
                            variant="outline"
                            size="xs"
                            disabled={!list.length}
                            onClick={() => {
                              void navigator.clipboard.writeText(promptForProjectComments(item.title, list)).then(() => {
                                setExportedProjectId(item.id);
                                window.setTimeout(() => setExportedProjectId(current => current === item.id ? '' : current), 2200);
                              }).catch(() => {});
                            }}
                          >
                            {isExported ? <Check size={12}/> : <Copy size={12}/>}
                            {isExported ? copy('已复制评论', 'Copied') : copy('导出评论', 'Export comments')}
                          </Button>
                        </div>
                        {entry?.loading && !list.length ? (
                          <p className="cloud-project-comments-empty" role="status">{copy('正在读取待处理评论…', 'Loading open comments…')}</p>
                        ) : entry?.error ? (
                          <p className="cloud-project-comments-empty">{entry.error}</p>
                        ) : preview.length > 0 ? (
                          <>
                            <ul className="cloud-project-comments-list">
                              {preview.map(comment => (
                                <li key={comment.id}>
                                  <span className="cloud-comment-num">#{comment.number}</span>
                                  {typeof comment.marker?.start === 'number' && <span className="cloud-comment-time">{comment.marker.start.toFixed(1)}s</span>}
                                  {comment.author?.name && <span className="cloud-comment-author">{comment.author.name}</span>}
                                  <span className="cloud-comment-body">{comment.marker?.notes || comment.marker?.label || copy('（无文字内容）', '(No text)')}</span>
                                </li>
                              ))}
                            </ul>
                            {remaining > 0 && <p className="cloud-project-comments-more">{copy(`还有 ${remaining} 条待处理评论，导出评论将包含全部内容。`, `+${remaining} more open comment(s) included on export.`)}</p>}
                          </>
                        ) : null}
                      </div>;
                    })()}
                    {confirming && <div className="hub-withdraw-confirm cloud-project-delete-confirm">
                      <p>{copy('删除云端项目将使分享链接失效并移除云端评论，不会删除你本机的工程文件。', 'Deleting the cloud project invalidates its share link and removes cloud comments. Local project files are not affected.')}</p>
                      <div className="home-actions">
                        <Button data-telemetry-id="studio.home.cloud.delete-confirm" variant="destructive" size="sm" disabled={deleting} onClick={() => void deleteCloudProject(item.id)}>
                          {deleting ? copy('正在删除…', 'Deleting…') : copy('确认删除云端项目', 'Confirm delete')}
                        </Button>
                        <Button data-telemetry-id="studio.home.cloud.delete-cancel" variant="outline" size="sm" disabled={deleting} onClick={() => setConfirmDeleteId('')}>
                          {copy('取消', 'Cancel')}
                        </Button>
                      </div>
                    </div>}
                  </article>
                </CornerFrame>;
              })}
            </div>
          )}
        </>
      )}
    </section>

    <section className="home-stack home-secondary-section" aria-label={copy('从本地工程发起云端审阅', 'Start cloud review from a local project')}>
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
            <p className={source ? 'home-path' : 'hub-muted'}>{source || copy('选择要上传并进行云端审阅的本地工程文件夹。', 'Choose a local project folder to upload and share for review.')}</p>
            <ActionBar>
              <Button data-telemetry-id="studio.home.cloud.choose-folder" type="button" variant="outline" disabled={Boolean(busy)} onClick={() => void chooseFolder()}>
                <FolderOpen size={16}/>{copy('选择工程文件夹…', 'Choose project folder…')}
              </Button>
              <Button data-telemetry-id="studio.home.cloud.start" type="submit" disabled={Boolean(busy) || !source}>
                {busy.startsWith('attach:') ? copy('正在准备…', 'Preparing…') : copy('进入云端审阅', 'Open review')}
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
                <Button data-telemetry-id="studio.home.cloud.back-to-recent" variant="outline" size="sm" onClick={back}>{copy('前往最近工程', 'Go to recent projects')}</Button>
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
  const currentStep = forceStep !== null ? forceStep : shareActive ? 2 : localBuild ? 1 : 0;
  const usedProjects = cloudProjects?.length ?? 0;
  const isAlreadyCounted = Boolean(status?.status === 'linked' && status.project?.id && cloudProjects?.some(item => item.id === status.project?.id));
  const quotaExceeded = Boolean(cloudProjects && !isAlreadyCounted && usedProjects >= maxProjects);
  const sizeRatio = localBuild ? Math.min(100, Math.round((localBuild.uploadBytes / Math.max(1, localBuild.limitBytes)) * 100)) : 0;

  const steps = [
    copy('本地构建', 'Local build'),
    copy('上传并分享', 'Upload & share'),
    copy('审阅与批注', 'Review & feedback'),
  ];
  const stepMessage = busy === 'build'
    ? copy('正在本机打包并编译可播放产物，请稍候…', 'Packaging and compiling the playable runtime locally…')
    : busy === 'upload-share'
      ? copy('正在上传构建产物并生成分享链接…', 'Uploading build archive and creating share link…')
      : busy === 'pull'
        ? copy('正在拉取云端审阅批注…', 'Pulling cloud review comments…')
        : currentStep === 0
          ? copy('第一步：先在本地构建可播放产物并核对构建体积，不占用云端配额。', 'Step 1: Build the playable bundle locally and verify its size before uploading.')
          : currentStep === 1
            ? copy('第二步：确认构建体积与云端配额，一键上传并生成分享链接。', 'Step 2: Review build size and cloud quota, then upload and create the link.')
            : copy('分享链接已就绪，随时可以复制链接发给协作者或拉取最新批注。', 'Your share link is ready. Send it to reviewers or pull comments anytime.');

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
          <LayoutGrid size={15}/>{copy('返回云端审阅', 'Back to cloud review')}
        </Button>
      </div>
      <div className="home-heading publish-title-heading">
        <h1>{title}</h1>
        {draft?.directory && <div className="home-project-path-bar" title={draft.directory}>
          <FolderOpen size={13} aria-hidden="true"/>
          <code>{draft.directory}</code>
          <button
            type="button"
            data-telemetry-id="studio.home.cloud.copy-path"
            className="home-path-copy"
            aria-label={copy('复制工程路径', 'Copy project path')}
            title={copy('复制工程路径', 'Copy project path')}
            onClick={() => {
              void navigator.clipboard?.writeText(draft.directory).then(() => {
                setPathCopied(true);
                window.setTimeout(() => setPathCopied(false), 1800);
              }).catch(() => {});
            }}
          >{pathCopied ? <Check size={12}/> : <Copy size={12}/>}</button>
        </div>}
      </div>
    </header>

    {linked && <CornerFrame asChild tone="neutral" surface>
      <div className="home-panel cloud-existing-banner" role="status">
        <div className="cloud-existing-banner-body">
          <Cloud size={18} aria-hidden="true"/>
          <strong>
            {copy(
              `该项目此前已上传至云端（当前版本 V${status?.currentBuild?.number ?? 1}）`,
              `This project is already in the cloud (current build V${status?.currentBuild?.number ?? 1})`,
            )}
          </strong>
        </div>
        <Button data-telemetry-id="studio.home.cloud.open-online" variant="outline" size="sm" asChild>
          <a href={status?.project?.url || cloudProjectsUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={14}/>{copy('在线审阅页', 'Open online review')}
          </a>
        </Button>
      </div>
    </CornerFrame>}

    {notice && <p className="home-band" role="status">{notice}</p>}
    {error && <p className="home-band home-error" role="alert">{error}</p>}

    <CornerFrame asChild tone="neutral" surface>
      <section className="home-panel home-stack cloud-workflow-card">
        <div className="publish-progress cloud-progress">
          <ol aria-label={copy('云端审阅流程', 'Cloud review progress')}>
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

        {currentStep === 0 && <div className="home-stack cloud-step-panel">
          <div>
            <h2>{copy('本地构建', 'Build locally')}</h2>
            <p>{copy('MotionHarness 会在本机打包源码并编译可在线播放的运行产物，构建完成后可检查体积再上传。', 'MotionHarness packages the source and compiles the playable runtime locally so you can verify its size before uploading.')}</p>
          </div>
          <div className="home-actions">
            <Button data-telemetry-id="studio.home.cloud.build" disabled={Boolean(busy)} onClick={() => void runBuild()}>
              <Hammer size={15}/>{busy === 'build' ? copy('正在本地构建…', 'Building locally…') : copy('开始本地构建', 'Start local build')}
            </Button>
          </div>
        </div>}

        {currentStep === 1 && <div className="home-stack cloud-step-panel">
          <div>
            <h2>{copy('上传并创建分享链接', 'Upload and create share link')}</h2>
            <p>{copy('确认下方构建体积与云端配额后，点击按钮一次性完成上传并生成审阅链接。', 'Check the build size and cloud quota below, then upload and generate the review link in one step.')}</p>
          </div>

          {localBuild && <div className={localBuild.overLimit ? 'cloud-metric-card is-over' : 'cloud-metric-card'}>
            <div className="cloud-metric-row">
              <span>{copy('构建产物大小', 'Build archive size')}</span>
              <strong>{formatBytes(localBuild.uploadBytes)} / {formatBytes(localBuild.limitBytes)}</strong>
            </div>
            <div className="cloud-meter" aria-hidden="true">
              <span style={{width: `${sizeRatio}%`}}/>
            </div>
            <p className="cloud-metric-hint">
              {localBuild.overLimit
                ? copy('构建产物已超过单次上传上限，请压缩视频/音频素材后重新构建。', 'Build exceeds the upload size limit. Compress large media assets and rebuild.')
                : copy(`源码包 ${formatBytes(localBuild.sourceBytes)}，大小符合上传要求。`, `Source archive ${formatBytes(localBuild.sourceBytes)} — ready to upload.`)}
            </p>
          </div>}

          <div className={quotaExceeded ? 'cloud-metric-card is-over' : 'cloud-metric-card'}>
            <div className="cloud-metric-row">
              <span>{copy('云端分享工程配额（内测）', 'Cloud project quota (beta)')}</span>
              <strong>{cloudProjects ? `${usedProjects} / ${maxProjects}` : copy('读取中…', 'Loading…')}</strong>
            </div>
            <p className="cloud-metric-hint">
              {quotaExceeded
                ? copy(`内测期间每位用户最多保留 ${maxProjects} 个云端分享工程。请先返回「云端审阅」列表删除旧工程后再上传。`, `During beta, each account can keep up to ${maxProjects} cloud project. Delete an existing cloud project from the Cloud review list first.`)
                : isAlreadyCounted
                  ? copy('当前工程已在云端，本次上传将直接更新现有版本，不额外占用配额。', 'This project is already in the cloud. Uploading will update it in place without using extra quota.')
                  : copy(`当前还可上传 ${Math.max(0, maxProjects - usedProjects)} 个云端工程。`, `You can upload ${Math.max(0, maxProjects - usedProjects)} more cloud project(s).`)}
            </p>
            {quotaExceeded && <div className="home-actions">
              <Button data-telemetry-id="studio.home.cloud.manage-projects" variant="outline" size="sm" onClick={() => openDraft('')}>{copy('前往云端项目管理', 'Manage cloud projects')}</Button>
            </div>}
          </div>

          <div className="home-actions">
            <Button
              data-telemetry-id="studio.home.cloud.upload-and-share"
              disabled={Boolean(busy) || Boolean(localBuild?.overLimit) || quotaExceeded}
              onClick={() => void runUploadAndShare()}
            >
              <Upload size={15}/>
              {busy === 'upload-share'
                ? copy('正在上传并创建链接…', 'Uploading & creating link…')
                : copy('上传并创建链接', 'Upload & create link')}
            </Button>
            <Button data-telemetry-id="studio.home.cloud.rebuild" variant="outline" disabled={Boolean(busy)} onClick={() => void runBuild()}>
              <RefreshCw size={14}/>{copy('重新构建', 'Rebuild')}
            </Button>
          </div>
        </div>}

        {currentStep === 2 && <div className="home-stack cloud-step-panel">
          <div className="cloud-step-head-row">
            <h2>{copy('分享链接与云端批注', 'Share link & cloud comments')}</h2>
            {shareProtected && <span className="cloud-lock-badge"><Lock size={12}/>{copy('已设访问密码', 'Password protected')}</span>}
          </div>

          {shareUrl && <div className="cloud-review-share">
            <input data-telemetry-id="studio.home.cloud.share-link" readOnly value={shareUrl} aria-label={copy('分享链接', 'Share link')} onFocus={event => event.currentTarget.select()}/>
            <Button data-telemetry-id="studio.home.cloud.copy-share-link" size="sm" variant="outline" onClick={() => {
              void navigator.clipboard.writeText(shareUrl).then(() => {
                setShareCopied(true);
                window.setTimeout(() => setShareCopied(false), 1800);
              });
            }}>
              {shareCopied ? <Check size={14}/> : <Copy size={14}/>}
              {shareCopied ? copy('已复制', 'Copied') : copy('复制链接', 'Copy link')}
            </Button>
          </div>}

          <div className="cloud-password-box">
            {editingPassword ? (
              <form className="cloud-password-edit" onSubmit={event => { event.preventDefault(); void saveSharePassword(passwordDraft); }}>
                <Input
                  data-telemetry-id="studio.home.cloud.password"
                  type="text"
                  autoFocus
                  autoComplete="off"
                  value={passwordDraft}
                  disabled={Boolean(busy)}
                  maxLength={64}
                  placeholder={copy('输入 4~64 位访问密码', 'Enter a 4–64 character password')}
                  aria-label={copy('访问密码', 'Access password')}
                  onChange={event => setPasswordDraft(event.target.value)}
                />
                <div className="cloud-password-actions">
                  <Button data-telemetry-id="studio.home.cloud.password-cancel" type="button" variant="outline" size="sm" disabled={Boolean(busy)} onClick={() => { setEditingPassword(false); setPasswordDraft(''); setError(''); }}>
                    {copy('取消', 'Cancel')}
                  </Button>
                  <Button data-telemetry-id="studio.home.cloud.password-save" type="submit" size="sm" disabled={Boolean(busy) || passwordDraft.trim().length < 4}>
                    {busy === 'password' ? copy('保存中…', 'Saving…') : copy('保存密码', 'Save password')}
                  </Button>
                </div>
              </form>
            ) : shareProtected ? (
              <div className="cloud-password-row">
                <div className="cloud-password-value">
                  <Lock size={14} aria-hidden="true"/>
                  <span>{copy('访问密码', 'Password')}</span>
                  {sharePassword ? (
                    <>
                      <code data-telemetry-id="studio.home.cloud.password-value">{showPassword ? sharePassword : '••••••••'}</code>
                      <button
                        type="button"
                        data-telemetry-id="studio.home.cloud.password-reveal"
                        className="cloud-icon-btn"
                        aria-label={copy(showPassword ? '隐藏密码' : '显示密码', showPassword ? 'Hide password' : 'Show password')}
                        onClick={() => setShowPassword(value => !value)}
                      >
                        {showPassword ? <EyeOff size={13}/> : <Eye size={13}/>}
                      </button>
                    </>
                  ) : (
                    <span className="cloud-password-unavailable">{copy('已设置（当前设备不可查看）', 'Set (not saved on this device)')}</span>
                  )}
                </div>
                <div className="cloud-password-actions">
                  {sharePassword && (
                    <Button data-telemetry-id="studio.home.cloud.copy-password" size="sm" variant="outline" onClick={() => {
                      void navigator.clipboard.writeText(sharePassword).then(() => {
                        setPasswordCopied(true);
                        window.setTimeout(() => setPasswordCopied(false), 1800);
                      });
                    }}>
                      {passwordCopied ? <Check size={13}/> : <Copy size={13}/>}
                      {passwordCopied ? copy('已复制密码', 'Copied') : copy('复制密码', 'Copy password')}
                    </Button>
                  )}
                  <Button data-telemetry-id="studio.home.cloud.password-edit" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => { setPasswordDraft(sharePassword); setEditingPassword(true); setError(''); }}>
                    {copy(sharePassword ? '修改密码' : '重设密码', sharePassword ? 'Change password' : 'Reset password')}
                  </Button>
                  <Button data-telemetry-id="studio.home.cloud.password-clear" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void saveSharePassword(null)}>
                    {copy('取消密码', 'Remove')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="cloud-password-row">
                <div className="cloud-password-value">
                  <Lock size={14} aria-hidden="true"/>
                  <span>{copy('访问密码：未设置', 'Password: none')}</span>
                </div>
                <div className="cloud-password-actions">
                  <Button data-telemetry-id="studio.home.cloud.password-edit" size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => { setPasswordDraft(''); setEditingPassword(true); setError(''); }}>
                    {copy('设置密码', 'Set password')}
                  </Button>
                </div>
              </div>
            )}
          </div>

          <div className="home-actions">
            <Button data-telemetry-id="studio.home.cloud.pull" disabled={Boolean(busy)} onClick={() => void run('pull')}>
              <MessageSquare size={15}/>{busy === 'pull' ? copy('正在拉取…', 'Pulling…') : copy('拉取评论', 'Pull comments')}
            </Button>
            <Button data-telemetry-id="studio.home.cloud.export-prompt" variant="outline" disabled={!markers.length} onClick={() => void copyPrompt()}>
              <Copy size={14}/>{copied ? copy('已复制意见提示词', 'Prompt copied') : copy('导出评论', 'Export comments')}
            </Button>
            <Button data-telemetry-id="studio.home.cloud.reset-share" variant="outline" disabled={Boolean(busy)} onClick={() => void run('share', {action: 'reset', preservePassword: shareProtected})}>
              <Link2 size={14}/>{busy === 'share' ? copy('正在重置…', 'Resetting…') : copy('重置分享链接', 'Reset share link')}
            </Button>
            <Button data-telemetry-id="studio.home.cloud.update-version" variant="outline" disabled={Boolean(busy)} onClick={() => { setLocalBuild(null); setForceStep(0); }}>
              <Hammer size={14}/>{copy('重新构建并更新', 'Rebuild & update')}
            </Button>
          </div>

          {status?.local?.changed && <p className="cloud-changed-note">
            <AlertTriangle size={14} aria-hidden="true"/>
            <span>{copy('检测到本地工程有新修改，点击「重新构建并更新」即可同步新版本到云端。', 'Local changes detected. Click "Rebuild & update" to publish a new version.')}</span>
          </p>}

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
