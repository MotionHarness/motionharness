import {useEffect, useMemo, useState, useSyncExternalStore} from 'react';
import {
  ArrowUpRight, Bell, Check, CircleAlert, Cloud, CloudUpload, FolderOpen, LayoutGrid, Upload, UserRound, X, LogIn, LogOut
} from 'lucide-react';
import {getLocale, subscribeLocale} from '@motionharness/core/i18n';
import {Button} from '@motionharness/ui/button';
import {CornerFrame} from '@motionharness/ui/decoration';
import {Popover, PopoverContent, PopoverTrigger} from '@motionharness/ui/popover';
import {openTemplateCommunity} from './open-template-community.js';
import {createStudioCommunityClient, type ReviewReceipt} from './studio-community-client.js';
import {createHomeRequest, errorMessage, errorText, webUrl, type Auth, type Copy, type HomeState} from './studio-home-client.js';
import {DeviceAuthDialog, useCliAccountAuth} from './studio-home-shared.js';
import panelStyle from './studio-hub-panel.css?inline';

type PendingIntent = 'publish' | 'cloud' | null;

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
  onAuthChange,
}: {
  home: string;
  variant?: 'compact' | 'topbar' | 'home';
  busy?: boolean;
  cloudReview?: () => Promise<void>;
  publishProject?: () => Promise<void>;
  onOpenCommunity?: () => void;
  onOpenPublish?: () => void;
  onOpenCloud?: () => void;
  onOpenAccount?: () => void;
  onAuthChange?: (auth: Auth) => void;
}) {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  const en = locale === 'en';
  const copy: Copy = (zh, english) => en ? english : zh;
  const request = useMemo(() => createHomeRequest(new URL('api', home).href), [home]);
  const [open, setOpen] = useState(false);
  const [site, setSite] = useState('');
  const [receipts, setReceipts] = useState<ReviewReceipt[]>([]);
  const [error, setError] = useState<'account' | 'receipts'>();
  const [failedAvatar, setFailedAvatar] = useState<string>();
  const [actionBusy, setActionBusy] = useState<'cloud' | 'publish' | null>(null);
  const [actionError, setActionError] = useState('');
  const [loginOpen, setLoginOpen] = useState(false);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [pendingIntent, setPendingIntent] = useState<PendingIntent>(null);

  const {
    auth, scopeNow, actionError: loginError, setActionError: setLoginError, busy: loginBusy, changeAccount: runAccountChange,
  } = useCliAccountAuth({
    request,
    pollIntervalMs: 30000,
    waitActive: loginOpen,
    resetOnStatusError: true,
    onAuthChange,
    onStatusUpdated: async (updated, changed, signal) => {
      if (changed) setReceipts([]);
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
    },
    onStatusFailed: () => {
      setReceipts([]);
      setError('account');
    },
  });
  const client = useMemo(() => createStudioCommunityClient({request, scopeNow, site}), [request, scopeNow, site]);
  const actionErrorMessage = errorText(actionError, locale);
  const loginErrorMessage = errorText(loginError, locale);

  useEffect(() => {
    const controller = new AbortController();
    void request<HomeState>('state', {}, controller.signal).then(value => {
      const address = webUrl(value.hubUrl);
      if (!controller.signal.aborted && address) setSite(address);
    }).catch(() => {});
    return () => controller.abort();
  }, [request]);

  function openLoginPrompt(intent: PendingIntent = null) {
    setOpen(false);
    if (onOpenAccount) {
      onOpenAccount();
      return;
    }
    setPendingIntent(intent);
    setLoginError('');
    setLoginOpen(true);
  }

  async function changeAccount(action: 'login' | 'logout') {
    setActionError('');
    if (action === 'logout') setReceipts([]);
    await runAccountChange(action, loginOpen ? undefined : setActionError);
  }

  function manageAccount() {
    if (auth?.status !== 'signed_in' || !auth.user?.id) {
      openLoginPrompt(null);
      return;
    }
    setOpen(false);
    if (site) openTemplateCommunity(new URL('/account/', site));
  }

  function openHomeTab(tab: string, handler?: () => void) {
    setOpen(false);
    if (handler) { handler(); return; }
    const url = new URL(home);
    url.searchParams.set('tab', tab);
    openTemplateCommunity(url);
  }

  async function runProjectAction(kind: 'cloud' | 'publish', action: (() => Promise<void>) | undefined, fallbackHandler?: () => void) {
    if (busy || actionBusy) return;
    if (auth?.status !== 'signed_in' || !auth.user?.id) { openLoginPrompt(kind); return; }
    if (!action) { openHomeTab(kind, fallbackHandler); return; }
    setActionBusy(kind);
    setActionError('');
    try {
      await action();
      setOpen(false);
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setActionBusy(null);
    }
  }

  const openCloudProjects = () => openHomeTab('cloud', onOpenCloud);
  const triggerCloudUpload = () => runProjectAction('cloud', cloudReview, onOpenCloud);
  const triggerPublishTemplate = () => runProjectAction('publish', publishProject, onOpenPublish);
  const openCommunity = () => openHomeTab('community', onOpenCommunity);

  async function markAllRead() {
    if (markingAllRead) return;
    const unreadItems = receipts.filter(item => !item.read);
    if (!unreadItems.length) return;
    setMarkingAllRead(true);
    const generation = scopeNow().generation;
    const ids = new Set(unreadItems.map(item => item.id));
    setReceipts(previous => previous.map(item => ids.has(item.id) ? {...item, read: true} : item));
    try {
      await Promise.allSettled(unreadItems.map(item => client.markReviewRead(item.id)));
    } catch {
      if (scopeNow().generation === generation) setError('receipts');
    } finally {
      if (scopeNow().generation === generation) setMarkingAllRead(false);
    }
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
    } else if (site) {
      url.href = new URL('/templates/mine/#' + item.id, site).href;
    } else {
      url.searchParams.set('tab', 'submissions');
    }
    openTemplateCommunity(url);
    if (item.read) return;
    const generation = scopeNow().generation;
    void client.markReviewRead(item.id).then(() => {
      if (scopeNow().generation === generation) {
        setReceipts(previous => previous.map(receipt => receipt.id === item.id ? {...receipt, read: true} : receipt));
      }
    }).catch(() => { if (scopeNow().generation === generation) setError('receipts'); });
  }

  const user = auth?.status === 'signed_in' ? auth.user : undefined;
  const authorizing = auth?.status === 'authorization_pending';
  const avatarUrl = webUrl(user?.avatarUrl);
  const unread = receipts.filter(item => !item.read).length;
  const account = en ? 'Account, cloud review, and template community' : '账户、云端审阅与模板社区';
  const accountLabel = unread
    ? (en ? `${account}, ${unread} unread notifications` : `${account}，${unread} 条未读通知`)
    : account;
  const signedOutLabel = error === 'account' ? (en ? 'Account unavailable' : '账户暂不可用') :
    authorizing ? (en ? 'Waiting for authorization' : '等待授权') :
    auth?.status === 'signed_out' ? (en ? 'Signed out' : '尚未登录') : (en ? 'MotionHarness account' : 'MotionHarness 账户');
  const manageLabel = user ? (en ? 'Manage account' : '管理账户') :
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
      ) : variant === 'home' ? (
        <CornerFrame asChild tone="accent" active>
          <Button
            className="studio-hub-account studio-hub-trigger studio-hub-trigger--home"
            variant="ghost"
            size="lg"
            disabled={busy}
            data-telemetry-id="topbar.hub-account"
            title={accountLabel}
          >
            {user ? avatarNode : <LogIn size={15} aria-hidden="true"/>}
            <span>{user ? (user.displayName || user.username || user.id) : (en ? 'Sign in' : '登录')}</span>
            {unread > 0 && <span className="studio-hub-unread" aria-hidden="true"/>}
          </Button>
        </CornerFrame>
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
        <div className="studio-hub-head-actions">
          <Button
            size="sm"
            variant="outline"
            data-telemetry-id="studio.home.account.manage"
            onClick={manageAccount}
          >
            {manageLabel}
          </Button>
          {user && <Button
            size="icon-sm"
            variant="outline"
            className="studio-hub-logout-btn"
            data-telemetry-id="studio.home.sign-out"
            aria-label={en ? 'Sign out' : '退出当前登录'}
            title={en ? 'Sign out' : '退出当前登录'}
            disabled={busy || loginBusy}
            onClick={() => void changeAccount('logout')}
          >
            <LogOut size={14} aria-hidden="true"/>
          </Button>}
        </div>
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
              <span>{actionBusy === 'cloud' ? (en ? 'Preparing…' : '正在准备…') : (en ? 'Cloud review' : '云端审阅')}</span>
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
          {unread > 0 && <span className="studio-hub-unread-pill">
            <span>{en ? `${unread} unread` : `${unread} 条未读`}</span>
            <button
              type="button"
              className="studio-hub-mark-all-read"
              data-telemetry-id="studio.home.review.mark-all-read"
              disabled={markingAllRead}
              aria-label={en ? `Mark all ${unread} notifications as read` : `一键已读全部 ${unread} 条未读消息`}
              title={en ? 'Mark all as read' : '一键已读全部'}
              onClick={() => void markAllRead()}
            >
              <X size={10} aria-hidden="true"/>
            </button>
          </span>}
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

      {actionErrorMessage && <p className="studio-hub-panel-error" role="alert">{actionErrorMessage}</p>}
    </PopoverContent>
    {!onOpenAccount && <DeviceAuthDialog
      open={loginOpen}
      onOpenChange={next => { setLoginOpen(next); if (!next) { setPendingIntent(null); setLoginError(''); } }}
      contentClassName="studio-hub-login-dialog"
      title={pendingIntent === 'publish'
        ? copy('登录以投稿模板', 'Sign in to submit a template')
        : pendingIntent === 'cloud'
          ? copy('登录以使用云端审阅', 'Sign in to use cloud review')
          : copy('登录 MotionHarness 账户', 'Sign in to MotionHarness')}
      description={pendingIntent === 'publish'
        ? copy('请先登录或注册 MotionHarness 账户，再将当前工程投稿至模板社区。', 'Sign in or register your MotionHarness account first to compile and submit this project to the template community.')
        : pendingIntent === 'cloud'
          ? copy('请先登录或注册 MotionHarness 账户，再将工程上传至云端并云端审阅。', 'Sign in or register your MotionHarness account first to upload this project to the cloud and share it for review.')
          : copy('Studio 使用 CLI 设备授权。即使已登录官网，也请在浏览器里确认此安装的授权。', 'Studio uses CLI device authorization. Confirm this installation in your browser even if you already signed in on the website.')}
      auth={auth}
      busy={loginBusy}
      error={loginErrorMessage}
      copy={copy}
      onStart={() => void changeAccount('login')}
      onCancel={() => void changeAccount('logout')}
      pendingButtonLayout="grouped"
      telemetry={{
        start: 'studio.hub.login.start',
        cancel: 'studio.hub.login.cancel-authorization',
        openPage: 'studio.hub.login.open-authorization',
      }}
      signedInContent={user ? (
        <div className="studio-hub-login-actions">
          <p className="studio-hub-login-status">{en ? `Signed in as ${user.displayName || user.username || user.id}` : `已登录：${user.displayName || user.username || user.id}`}</p>
          <div className="studio-hub-login-buttons">
            {pendingIntent === 'publish' && <Button data-telemetry-id="studio.hub.login.continue-publish" onClick={() => { setLoginOpen(false); setPendingIntent(null); void triggerPublishTemplate(); }}>{en ? 'Continue to submit template' : '继续投稿模板'}</Button>}
            {pendingIntent === 'cloud' && <Button data-telemetry-id="studio.hub.login.continue-cloud" onClick={() => { setLoginOpen(false); setPendingIntent(null); void triggerCloudUpload(); }}>{en ? 'Continue to cloud review' : '继续云端审阅'}</Button>}
            {!pendingIntent && <Button data-telemetry-id="studio.hub.login.done" variant="outline" onClick={() => setLoginOpen(false)}>{en ? 'Done' : '完成'}</Button>}
          </div>
        </div>
      ) : undefined}
    />}
  </Popover>;
}
