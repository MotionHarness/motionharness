import {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {Check, CircleAlert, Cloud, FolderOpen, UserRound} from 'lucide-react';
import {getLocale, subscribeLocale} from '@motionharness/core/i18n';
import {Button} from '@motionharness/ui/button';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger} from '@motionharness/ui/dropdown-menu';
import {openTemplateCommunity} from './open-template-community.js';
import {createStudioCommunityClient, type ReviewReceipt} from './studio-community-client.js';
import {createHomeRequest, updateAccountScope, webUrl, type AccountScope, type Auth, type HomeState} from './studio-home-client.js';

export function StudioHubAccount({home, cloudReview}: {home: string; cloudReview?: () => Promise<void>}) {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  const en = locale === 'en';
  const request = useMemo(() => createHomeRequest(new URL('api', home).href), [home]);
  const [site, setSite] = useState('https://motionharness.top/');
  const [auth, setAuth] = useState<Auth>();
  const [receipts, setReceipts] = useState<ReviewReceipt[]>([]);
  const [error, setError] = useState<'account' | 'receipts'>();
  const [failedAvatar, setFailedAvatar] = useState<string>();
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
    const url = new URL(home);
    url.searchParams.set('account', '1');
    openTemplateCommunity(url);
  }
  function openCloud(path = '/projects/') {
    openTemplateCommunity(new URL(path, site));
  }
  function openCloudReview() {
    if (cloudReview) void cloudReview();
    else {
      const url = new URL(home);
      url.searchParams.set('tab', 'cloud');
      openTemplateCommunity(url);
    }
  }
  function openReceipt(item: ReviewReceipt) {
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
  const account = en ? 'Account information' : '账号信息';
  const accountLabel = unread ? (en ? `${account}, ${unread} unread review results` : `${account}，${unread} 条未读审核回执`) : account;
  const signedOutLabel = error === 'account' ? (en ? 'Account unavailable' : '账号暂不可用') :
    authorizing ? (en ? 'Waiting for authorization' : '等待授权') :
    auth?.status === 'signed_out' ? (en ? 'Signed out' : '尚未登录') : account;
  const manageLabel = user ? (en ? 'Manage account' : '管理账号') :
    authorizing ? (en ? 'Continue authorization' : '继续授权') : (en ? 'Sign in' : '登录');
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button className="studio-hub-account" variant="ghost" size="icon"
        data-telemetry-id="topbar.hub-account" aria-label={accountLabel} title={accountLabel}>
        {avatarUrl && failedAvatar !== avatarUrl
          ? <img src={avatarUrl} alt="" referrerPolicy="no-referrer" className="studio-hub-account-avatar" onError={()=>setFailedAvatar(avatarUrl)}/>
          : <UserRound aria-hidden="true"/>}
        {unread > 0 && <span className="studio-hub-unread" aria-hidden="true"/>}
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="studio-hub-account-menu">
      <DropdownMenuItem data-telemetry-id="studio.home.cloud-review" onSelect={openCloudReview}>
        <Cloud aria-hidden="true"/>{en ? 'Cloud review' : '云端审阅'}
      </DropdownMenuItem>
      <DropdownMenuItem data-telemetry-id="studio.home.my-projects" onSelect={() => openCloud()}>
        <FolderOpen aria-hidden="true"/>{en ? 'My projects' : '我的项目'}
      </DropdownMenuItem>
      <DropdownMenuSeparator/>
      {user ? <>
        <DropdownMenuLabel>{user.displayName || user.username || (en ? 'Signed in' : '已登录')}<small className="studio-hub-account-id">ID {user.id}</small></DropdownMenuLabel>
        <DropdownMenuSeparator/>
        <DropdownMenuLabel>{en?'Review results':'审核回执'}</DropdownMenuLabel>
        {error === 'receipts' && <DropdownMenuLabel role="status">{en?'Review results unavailable.':'暂时无法读取审核回执。'}</DropdownMenuLabel>}
        {!receipts.length && !error && <DropdownMenuLabel>{en?'No review results yet.':'暂无审核回执'}</DropdownMenuLabel>}
        {[...receipts].sort((a,b)=>Number(a.read)-Number(b.read)).map(item =>
          <DropdownMenuItem data-telemetry-id="studio.home.review.open" key={item.id} className="studio-review-receipt" onSelect={()=>openReceipt(item)}>
            {item.state === 'published' ? <Check aria-hidden="true"/> : <CircleAlert aria-hidden="true"/>}
            <span>
              <strong>{item.title}</strong>
              <small>{item.state === 'published' ? (en?'Approved':'已通过') : (en?'Changes requested':'未通过')}{item.reason && ` · ${item.reason}`}</small>
            </span>
            {!item.read && <span className="studio-hub-unread" aria-label={en?'Unread':'未读'}/>}
          </DropdownMenuItem>)}
      </> : <DropdownMenuLabel>{signedOutLabel}</DropdownMenuLabel>}
      <DropdownMenuSeparator/>
      <DropdownMenuItem data-telemetry-id="studio.home.account.manage" onSelect={manageAccount}><UserRound aria-hidden="true"/>{manageLabel}</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}
