import {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {
  ArrowUpRight, Bell, Check, CircleAlert, Cloud, CloudUpload, FolderOpen, LayoutGrid, Upload, UserRound,
} from 'lucide-react';
import {getLocale, subscribeLocale} from '@motionharness/core/i18n';
import {Button} from '@motionharness/ui/button';
import {Popover, PopoverContent, PopoverTrigger} from '@motionharness/ui/popover';
import {openTemplateCommunity} from './open-template-community.js';
import {createStudioCommunityClient, type ReviewReceipt} from './studio-community-client.js';
import {createHomeRequest, updateAccountScope, webUrl, type AccountScope, type Auth, type HomeState} from './studio-home-client.js';
import panelStyle from './studio-hub-panel.css?inline';

export function StudioHubAccount({
  home,
  variant = 'compact',
  busy = false,
  cloudReview,
  publishProject,
  onOpenCommunity,
  onOpenPublish,
  onOpenCloud,
  onOpenAccount,
}: {
  home: string;
  variant?: 'compact' | 'topbar';
  busy?: boolean;
  cloudReview?: () => Promise<void>;
  publishProject?: () => Promise<void>;
  onOpenCommunity?: () => void;
  onOpenPublish?: () => void;
  onOpenCloud?: () => void;
  onOpenAccount?: () => void;
}) {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  const en = locale === 'en';
  const request = useMemo(() => createHomeRequest(new URL('api', home).href), [home]);
  const [open, setOpen] = useState(false);
  const [site, setSite] = useState('https://motionharness.top/');
  const [auth, setAuth] = useState<Auth>();
  const [receipts, setReceipts] = useState<ReviewReceipt[]>([]);
  const [error, setError] = useState<'account' | 'receipts'>();
  const [failedAvatar, setFailedAvatar] = useState<string>();
  const [actionBusy, setActionBusy] = useState<'cloud' | 'publish' | null>(null);
  const [actionError, setActionError] = useState('');
  const scope = useRef<AccountScope>({generation: 0});
  const liveAuth = useRef<Auth>(undefined);
  const scopeNow = useCallback(() => scope.current, []);
  const client = useMemo(() => createStudioCommunityClient({request, scopeNow, site}), [request, scopeNow, site]);

  useEffect(() => {
    const controller = new AbortController();
    void request<HomeState>('state', {}, controller.signal).then(value => {
      const address = webUrl(value.hubUrl);
      if (!controller.signal.aborted && address) setSite(address);
    }).catch(() => {});
    return () => controller.abort();
  }, [request]);

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    let checking = false;
    async function refresh() {
      if (checking || document.hidden) return;
      checking = true;
      try {
        const next = await request<Auth>('account/status', {}, signal);
        if (signal.aborted) return;
        if (next.status === 'signed_in' && !next.user?.id) throw new Error('The CLI authorization response did not include an account.');
        const updated = updateAccountScope(scope.current, liveAuth.current, next);
        if (updated !== scope.current) {
          scope.current = updated;
          setReceipts([]);
        }
        liveAuth.current = next;
        setAuth(next);
        setError(undefined);
        if (!updated.accountId || !updated.credentialId) return;
        try {
          const result = await client.reviewReceipts({signal});
          if (!signal.aborted) {
            setReceipts(previous => {
              const read = new Set(previous.filter(item => item.read).map(item => item.id));
              return result.map(item => read.has(item.id) ? {...item, read: true} : item);
            });
          }
        } catch {
          if (!signal.aborted) setError('receipts');
        }
      } catch {
        if (!signal.aborted) {
          scope.current = updateAccountScope(scope.current, liveAuth.current, undefined);
          liveAuth.current = undefined;
          setAuth(undefined);
          setReceipts([]);
          setError('account');
        }
      } finally { checking = false; }
    }
    const check = () => void refresh();
    check();
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    const interval = window.setInterval(check, 30000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [client, request]);

  function manageAccount() {
    setOpen(false);
    if (onOpenAccount) {
      onOpenAccount();
      return;
    }
    const url = new URL(home);
    url.searchParams.set('account', '1');
    openTemplateCommunity(url);
  }

  function openCloudProjects() {
    setOpen(false);
    if (onOpenCloud) {
      onOpenCloud();
      return;
    }
    const url = new URL(home);
    url.searchParams.set('tab', 'cloud');
    openTemplateCommunity(url);
  }

  async function triggerCloudUpload() {
    if (busy || actionBusy) return;
    if (!cloudReview) {
      setOpen(false);
      if (onOpenCloud) {
        onOpenCloud();
        return;
      }
      const url = new URL(home);
      url.searchParams.set('tab', 'cloud');
      openTemplateCommunity(url);
      return;
    }
    setActionBusy('cloud');
    setActionError('');
    try {
      await cloudReview();
      setOpen(false);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setActionBusy(null);
    }
  }

  async function triggerPublishTemplate() {
    if (busy || actionBusy) return;
    if (publishProject) {
      setActionBusy('publish');
      setActionError('');
      try {
        await publishProject();
        setOpen(false);
      } catch (cause) {
        setActionError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setActionBusy(null);
      }
      return;
    }
    setOpen(false);
    if (onOpenPublish) {
      onOpenPublish();
      return;
    }
    const url = new URL(home);
    url.searchParams.set('tab', 'publish');
    openTemplateCommunity(url);
  }

  function openCommunity() {
    setOpen(false);
    if (onOpenCommunity) {
      onOpenCommunity();
      return;
    }
    const url = new URL(home);
    url.searchParams.set('tab', 'community');
    openTemplateCommunity(url);
  }

  function openReceipt(item: ReviewReceipt) {
    setOpen(false);
    const url = new URL(home);
    if (item.isPublic) {
      url.searchParams.set('tab', 'community');
      url.searchParams.set('template', item.templateId);
      url.searchParams.set('version', item.id);
    } else if (item.draftId) {
      url.searchParams.set('tab', 'publish');
      url.searchParams.set('draft', item.draftId);
    } else {
      url.href = new URL('/templates/mine/#' + item.id, site).href;
    }
    openTemplateCommunity(url);
    if (item.read) return;
    const generation = scope.current.generation;
    void client.markReviewRead(item.id).then(() => {
      if (scope.current.generation === generation) {
        setReceipts(previous => previous.map(receipt => receipt.id === item.id ? {...receipt, read: true} : receipt));
      }
    }).catch(() => { if (scope.current.generation === generation) setError('receipts'); });
  }

  const user = auth?.status === 'signed_in' ? auth.user : undefined;
  const authorizing = auth?.status === 'authorization_pending';
  const avatarUrl = webUrl(user?.avatarUrl);
  const unread = receipts.filter(item => !item.read).length;
  const account = en ? 'Account, cloud review, and template community' : '账号、云端审阅与模板社区';
  const accountLabel = unread
    ? (en ? `${account}, ${unread} unread notifications` : `${account}，${unread} 条未读通知`)
    : account;
  const signedOutLabel = error === 'account' ? (en ? 'Account unavailable' : '账号暂不可用') :
    authorizing ? (en ? 'Waiting for authorization' : '等待授权') :
    auth?.status === 'signed_out' ? (en ? 'Signed out' : '尚未登录') : (en ? 'MotionHarness account' : 'MotionHarness 账号');
  const manageLabel = user ? (en ? 'Manage account' : '管理账号') :
    authorizing ? (en ? 'Continue authorization' : '继续授权') : (en ? 'Sign in' : '登录');
  const sortedReceipts = useMemo(() => [...receipts].sort((a, b) => Number(a.read) - Number(b.read)), [receipts]);
  const hasAvatar = Boolean(avatarUrl && failedAvatar !== avatarUrl);
  const avatarNode = hasAvatar && avatarUrl
    ? <img src={avatarUrl} alt="" referrerPolicy="no-referrer" className="studio-hub-account-avatar" onError={() => setFailedAvatar(avatarUrl)}/>
    : <UserRound size={15} aria-hidden="true"/>;

  return <Popover open={open} onOpenChange={next => { setOpen(next); if (!next) setActionError(''); }}>
    <style>{panelStyle}</style>
    <PopoverTrigger asChild>
      {variant === 'topbar' ? (
        <Button
          className="studio-hub-account studio-hub-trigger studio-hub-trigger--pill"
          variant="outline"
          disabled={busy}
          data-telemetry-id="topbar.hub-account"
          aria-label={accountLabel}
          title={accountLabel}
        >
          <span className="studio-hub-trigger-avatar">
            {avatarNode}
            {unread > 0 && <span className="studio-hub-unread" aria-hidden="true"/>}
          </span>
          <span className="studio-hub-trigger-divider" aria-hidden="true"/>
          <span className="studio-hub-trigger-wordmark">Motion Hub</span>
        </Button>
      ) : (
        <Button
          className="studio-hub-account studio-hub-trigger studio-hub-trigger--compact"
          variant="ghost"
          size="icon"
          disabled={busy}
          data-telemetry-id="topbar.hub-account"
          aria-label={accountLabel}
          title={accountLabel}
        >
          {avatarNode}
          {unread > 0 && <span className="studio-hub-unread" aria-hidden="true"/>}
        </Button>
      )}
    </PopoverTrigger>

    <PopoverContent align="end" sideOffset={8} className="studio-hub-panel">
      <div className="studio-hub-panel-head">
        <div className="studio-hub-identity">
          <span className="studio-hub-avatar-lg" aria-hidden="true">
            {avatarUrl && failedAvatar !== avatarUrl
              ? <img src={avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setFailedAvatar(avatarUrl)}/>
              : <UserRound size={18}/>}
          </span>
          <div className="studio-hub-identity-meta">
            <strong>{user ? (user.displayName || user.username || (en ? 'Signed in' : '已登录')) : signedOutLabel}</strong>
            <small className="studio-hub-account-id">
              {user
                ? `ID ${user.id}`
                : (en ? 'Sign in to publish templates and sync cloud reviews' : '登录后可使用模板社区与云端审阅')}
            </small>
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          data-telemetry-id="studio.home.account.manage"
          onClick={manageAccount}
        >
          {manageLabel}
        </Button>
      </div>

      <div className="studio-hub-panel-grid">
        <section className="studio-hub-section" aria-label={en ? 'Template community' : '模板社区'}>
          <div className="studio-hub-section-title">
            <LayoutGrid size={14} aria-hidden="true"/>
            <span>{en ? 'Template community' : '模板社区'}</span>
          </div>
          <div className="studio-hub-section-body">
            <Button
              className="studio-hub-primary-action studio-hub-publish-action"
              data-telemetry-id="project.templates.publish"
              disabled={busy || Boolean(actionBusy)}
              onClick={() => void triggerPublishTemplate()}
            >
              <Upload size={16} aria-hidden="true"/>
              <span>{actionBusy === 'publish' ? (en ? 'Preparing…' : '正在准备…') : (en ? 'Submit template' : '投稿模板')}</span>
            </Button>
            <p className="studio-hub-action-hint">
              {publishProject
                ? (en ? 'Publish this project to the template community for others to reuse and remix.' : '将当前工程发布到模板社区，供他人复用与二创。')
                : (en ? 'Open the publishing workspace to submit projects as community templates.' : '前往投稿工作台，将你的工程发布为社区模板。')}
            </p>
            <Button
              variant="ghost"
              size="sm"
              className="studio-hub-secondary-action"
              data-telemetry-id="project.templates.browse"
              onClick={openCommunity}
            >
              <span className="studio-hub-secondary-action-left">
                <LayoutGrid size={14} aria-hidden="true"/>
                <span>{en ? 'Open template community' : '进入模板社区'}</span>
              </span>
              <ArrowUpRight size={13} aria-hidden="true"/>
            </Button>
          </div>
        </section>

        <section className="studio-hub-section" aria-label={en ? 'Cloud review' : '云端审阅'}>
          <div className="studio-hub-section-title">
            <Cloud size={14} aria-hidden="true"/>
            <span>{en ? 'Cloud review' : '云端审阅'}</span>
          </div>
          <div className="studio-hub-section-body">
            <Button
              variant="secondary"
              className="studio-hub-primary-action"
              data-telemetry-id="project.cloud-review"
              disabled={busy || Boolean(actionBusy)}
              onClick={() => void triggerCloudUpload()}
            >
              <CloudUpload size={16} aria-hidden="true"/>
              <span>{actionBusy === 'cloud' ? (en ? 'Preparing…' : '正在准备…') : (en ? 'Upload to cloud' : '上传至云端')}</span>
            </Button>
            <p className="studio-hub-action-hint">
              {cloudReview
                ? (en ? 'Upload to the cloud to share your project with others for review and annotations.' : '上传到云端后，可将工程分享给他人并进行批注。')
                : (en ? 'Open a local project to upload it to the cloud, share it, and collect annotations.' : '打开本地工程后即可上传到云端，分享给他人并进行批注。')}
            </p>
            <Button
              variant="ghost"
              size="sm"
              className="studio-hub-secondary-action"
              data-telemetry-id="studio.home.cloud-projects"
              onClick={openCloudProjects}
            >
              <span className="studio-hub-secondary-action-left">
                <FolderOpen size={14} aria-hidden="true"/>
                <span>{en ? 'Manage cloud projects' : '云端项目管理'}</span>
              </span>
              <ArrowUpRight size={13} aria-hidden="true"/>
            </Button>
          </div>
        </section>
      </div>

      <section className="studio-hub-notifications" aria-label={en ? 'Notifications' : '消息通知'}>
        <div className="studio-hub-notifications-head">
          <span className="studio-hub-notifications-title">
            <Bell size={13} aria-hidden="true"/>
            <span>{en ? 'Notifications' : '消息通知'}</span>
          </span>
          {unread > 0 && <span className="studio-hub-unread-pill">{en ? `${unread} unread` : `${unread} 条未读`}</span>}
        </div>
        {!user ? (
          <p className="studio-hub-notifications-empty">{en ? 'Sign in to view notifications.' : '登录后查看消息通知。'}</p>
        ) : error === 'receipts' ? (
          <p className="studio-hub-notifications-empty" role="status">{en ? 'Notifications unavailable.' : '暂时无法读取消息通知。'}</p>
        ) : !sortedReceipts.length ? (
          <p className="studio-hub-notifications-empty">{en ? 'No notifications yet.' : '暂无消息通知。'}</p>
        ) : (
          <ul className="studio-hub-notifications-list">
            {sortedReceipts.map(item => (
              <li key={item.id}>
                <button
                  type="button"
                  data-telemetry-id="studio.home.review.open"
                  className="studio-hub-notice-item"
                  onClick={() => openReceipt(item)}
                >
                  {item.state === 'published' ? <Check size={14} aria-hidden="true"/> : <CircleAlert size={14} aria-hidden="true"/>}
                  <span className="studio-hub-notice-copy">
                    <strong>{item.title}</strong>
                    <small>{item.state === 'published' ? (en ? 'Approved' : '已通过') : (en ? 'Changes requested' : '未通过')}{item.reason && ` · ${item.reason}`}</small>
                  </span>
                  {!item.read && <span className="studio-hub-unread" aria-label={en ? 'Unread' : '未读'}/>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {actionError && <p className="studio-hub-panel-error" role="alert">{actionError}</p>}
    </PopoverContent>
  </Popover>;
}
