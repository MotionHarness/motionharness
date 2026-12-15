import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Check, Copy as CopyIcon, FolderOpen } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@motionharness/ui/dialog';
import {
  authorizationEnded, errorMessage, updateAccountScope, webUrl,
  type AccountScope, type Auth, type Copy, type HomeRequest,
} from './studio-home-client.js';

const signedOut: Auth = { status: 'signed_out' };

export function useCopyWithFeedback(duration = 1800) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [copiedKey, setCopiedKey] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const reset = useCallback(() => {
    clearTimeout(timer.current);
    setStatus('idle');
    setCopiedKey('');
  }, []);

  const copyText = useCallback(async (value: string, key = 'default') => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(value);
      setStatus('copied');
      setCopiedKey(key);
      if (duration > 0) timer.current = setTimeout(() => { setStatus('idle'); setCopiedKey(''); }, duration);
      return true;
    } catch {
      setStatus('failed');
      setCopiedKey('');
      return false;
    }
  }, [duration]);

  return { status, copied: status === 'copied', copiedKey, copyText, reset };
}

export function ProjectPathBar({ directory, copy, telemetryId }: { directory: string; copy: Copy; telemetryId: string }) {
  const { copied, copyText } = useCopyWithFeedback(1800);
  const label = copy('复制工程路径', 'Copy project path');
  return <div className="home-project-path-bar" title={directory}>
    <FolderOpen size={13} aria-hidden="true"/>
    <code>{directory}</code>
    <button type="button" data-telemetry-id={telemetryId} className="home-path-copy" aria-label={label} title={label} onClick={() => void copyText(directory)}>
      {copied ? <Check size={12}/> : <CopyIcon size={12}/>}
    </button>
  </div>;
}

export function useCliAccountAuth({
  request, enabled = true, pollIntervalMs = 8000, waitActive = true, initialAuth,
  resetOnStatusError = false, onSignedIn, onStatusUpdated, onStatusFailed, onAuthChange,
}: {
  request: HomeRequest;
  enabled?: boolean;
  pollIntervalMs?: number;
  waitActive?: boolean;
  initialAuth?: Auth;
  resetOnStatusError?: boolean;
  onSignedIn?: () => void;
  onStatusUpdated?: (scope: AccountScope, scopeChanged: boolean, signal: AbortSignal) => Promise<void> | void;
  onStatusFailed?: (cause: unknown) => void;
  onAuthChange?: (auth: Auth) => void;
}) {
  const [auth, setAuth] = useState<Auth | undefined>(initialAuth);
  const [authLoaded, setAuthLoaded] = useState(false);
  const [scope, setScope] = useState<AccountScope>({ generation: 0 });
  const [statusError, setStatusError] = useState('');
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState(false);
  const authLive = useRef<Auth | undefined>(initialAuth);
  const scopeLive = useRef<AccountScope>(scope);
  const authRequest = useRef(0);
  const changing = useRef(false);
  const checking = useRef(false);
  const callbacks = useRef({ onSignedIn, onStatusUpdated, onStatusFailed, onAuthChange });
  callbacks.current = { onSignedIn, onStatusUpdated, onStatusFailed, onAuthChange };
  const scopeNow = useCallback(() => scopeLive.current, []);

  const applyAuth = useCallback((next: Auth, notify = false) => {
    if (next.status === 'signed_in' && !next.user?.id) {
      throw new Error('The CLI authorization response did not include an account.');
    }
    const updated = updateAccountScope(scopeLive.current, authLive.current, next);
    const changed = updated !== scopeLive.current;
    if (changed) { scopeLive.current = updated; setScope(updated); }
    authLive.current = next;
    setAuth(next);
    setAuthLoaded(true);
    if (next.status === 'signed_in') {
      setStatusError('');
      setActionError('');
      callbacks.current.onSignedIn?.();
    }
    if (notify) callbacks.current.onAuthChange?.(next);
    return { updated, changed };
  }, []);

  const refreshAuth = useCallback(async (signal?: AbortSignal) => {
    if (changing.current || checking.current || authLive.current?.status === 'authorization_pending') return;
    checking.current = true;
    const id = ++authRequest.current;
    try {
      const next = await request<Auth>('account/status', {}, signal);
      if (signal?.aborted || id !== authRequest.current) return;
      const { updated, changed } = applyAuth(next);
      setStatusError('');
      if (callbacks.current.onStatusUpdated) {
        await callbacks.current.onStatusUpdated(updated, changed, signal ?? new AbortController().signal);
      }
    } catch (cause) {
      if (!signal?.aborted && id === authRequest.current) {
        if (resetOnStatusError) {
          const updated = updateAccountScope(scopeLive.current, authLive.current, undefined);
          scopeLive.current = updated;
          setScope(updated);
          authLive.current = undefined;
          setAuth(undefined);
        }
        setStatusError(errorMessage(cause));
        setAuthLoaded(true);
        callbacks.current.onStatusFailed?.(cause);
      }
    } finally { checking.current = false; }
  }, [request, applyAuth, resetOnStatusError]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const refresh = () => { if (!document.hidden) void refreshAuth(controller.signal); };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, pollIntervalMs);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [enabled, pollIntervalMs, refreshAuth]);

  useEffect(() => {
    if (!waitActive || auth?.status !== 'authorization_pending') return;
    const controller = new AbortController();
    let timeout: number | undefined;
    const schedule = () => {
      timeout = window.setTimeout(() => void wait(), Math.max(1000, (authLive.current?.interval ?? 5) * 1000));
    };
    const wait = async () => {
      if (changing.current) { schedule(); return; }
      const generation = authRequest.current;
      try {
        const next = await request<Auth>('account/wait', {}, controller.signal);
        if (controller.signal.aborted || generation !== authRequest.current) return;
        setActionError('');
        if (next.status !== 'authorization_pending') { applyAuth(next); return; }
        applyAuth({ ...authLive.current, ...next });
        schedule();
      } catch (cause) {
        if (!controller.signal.aborted && generation === authRequest.current) {
          setActionError(errorMessage(cause));
          const expiresAt = authLive.current?.expiresAt;
          if (authorizationEnded(cause) || (expiresAt && Date.now() >= expiresAt * (expiresAt < 1e12 ? 1000 : 1))) {
            applyAuth(signedOut);
            return;
          }
          schedule();
        }
      }
    };
    schedule();
    return () => { controller.abort(); window.clearTimeout(timeout); };
  }, [waitActive, auth?.status, request, applyAuth]);

  const changeAccount = useCallback(async (action: 'login' | 'logout', onError?: (message: string) => void) => {
    if (changing.current) return;
    changing.current = true;
    setBusy(true);
    setActionError('');
    const id = ++authRequest.current;
    if (action === 'logout') {
      const nextScope = { generation: scopeLive.current.generation + 1 };
      scopeLive.current = nextScope;
      setScope(nextScope);
    }
    try {
      const next = await request<Auth>('account/' + action);
      if (id === authRequest.current) { applyAuth(next, true); setStatusError(''); }
    } catch (cause) {
      if (id === authRequest.current) {
        const message = errorMessage(cause);
        if (onError) onError(message); else setActionError(message);
        if (action === 'logout') { changing.current = false; void refreshAuth(); }
      }
    } finally { changing.current = false; setBusy(false); }
  }, [request, applyAuth, refreshAuth]);

  return { auth, authLoaded, scope, scopeNow, statusError, actionError, setActionError, busy, applyAuth, changeAccount };
}

export function DeviceAuthDialog({
  open, onOpenChange, contentClassName, title, description, auth, busy, error, copy,
  onStart, onCancel, signedInContent, telemetry, pendingButtonLayout = 'inline',
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  contentClassName: string;
  title: string;
  description: string;
  auth: Auth | undefined;
  busy: boolean;
  error: string;
  copy: Copy;
  onStart(): void;
  onCancel(): void;
  signedInContent?: ReactNode;
  telemetry: { start: string; cancel: string; openPage?: string };
  pendingButtonLayout?: 'inline' | 'grouped';
}) {
  const grouped = pendingButtonLayout === 'grouped';
  const authorizing = auth?.status === 'authorization_pending';
  const authUrl = webUrl(auth?.verificationUriComplete ?? auth?.verificationUri);
  const startLabel = grouped && busy ? copy('正在打开浏览器…', 'Opening browser…') : copy('在浏览器中登录 / 注册', 'Sign in or register in browser');
  const startButton = <Button data-telemetry-id={telemetry.start} disabled={busy} onClick={onStart}>{startLabel}</Button>;
  const authLink = authUrl && (grouped
    ? <Button data-telemetry-id={telemetry.openPage} asChild variant="outline"><a href={authUrl} target="_blank" rel="noopener noreferrer">{copy('打开授权页', 'Open authorization page')}<ArrowUpRight size={14} aria-hidden="true"/></a></Button>
    : <a href={authUrl} target="_blank" rel="noopener noreferrer">{copy('打开授权页', 'Open authorization page')} <ArrowUpRight size={13}/></a>);
  const cancelButton = <Button data-telemetry-id={telemetry.cancel} variant={grouped ? 'ghost' : 'outline'} disabled={busy} onClick={onCancel}>{copy('取消授权', grouped ? 'Cancel' : 'Cancel authorization')}</Button>;
  const pendingBody = <>
    <p className={grouped ? 'studio-hub-login-status' : undefined} role="status">{copy('等待在浏览器确认授权…', 'Waiting for authorization in the browser…')}</p>
    {auth?.userCode && <p className={grouped ? 'studio-hub-login-code' : undefined}>{copy('设备代码', 'Device code')}: <code>{auth.userCode}</code></p>}
    {grouped ? <div className="studio-hub-login-buttons">{authLink}{cancelButton}</div> : <>{authLink}{cancelButton}</>}
  </>;
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className={contentClassName}>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription>{description}</DialogDescription>
      {signedInContent ?? (authorizing ? (grouped ? <div className="studio-hub-login-actions">{pendingBody}</div> : pendingBody)
        : (grouped ? <div className="studio-hub-login-buttons">{startButton}</div> : startButton))}
      {error && <p className={grouped ? 'studio-hub-login-error' : undefined} role="alert">{error}</p>}
    </DialogContent>
  </Dialog>;
}
