import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowUpCircle, Loader2, RefreshCw } from 'lucide-react';
import { getLocale, localizeMessage, subscribeLocale } from '@motionharness/core/i18n';
import { Button } from '@motionharness/ui/button';
import {Checkbox} from '@motionharness/ui/checkbox';
import { Dialog, DialogContent, DialogDescription } from '@motionharness/ui/dialog';
import { DialogHeading } from '@motionharness/ui/dialog-heading';
import { ProgressRail } from '@motionharness/ui/progress-rail';
import { CornerFrame } from '@motionharness/ui/decoration';
import type { StudioRequest } from '@motionharness/studio';
import { useProjectMenuItem } from '@motionharness/studio/local';

export interface SoftwareUpdateChannel {
  custom: boolean;
  registry?: string | null;
  tag: string;
}

export interface SoftwareUpdateStatus {
  phase: 'idle' | 'checking' | 'preparing' | 'ready' | 'saving' | 'restarting' | 'error';
  currentVersion: string;
  latestVersion?: string;
  updateAvailable: boolean;
  prepared: boolean;
  installSupported: boolean;
  releaseNotesUrl?: string;
  handoffUrl?: string;
  error?: string;
  failureStage?: 'check' | 'download';
  channel?: SoftwareUpdateChannel;
  releaseChannel?: string;
  preferences: { autoCheck: boolean; autoDownload: boolean; autoInstall: boolean };
  /** message is English; messageZh is the worker's own Chinese line, when it wrote one. */
  lastResult?: { phase: string; message: string; messageZh?: string; installedVersion?: string; finishedAt?: number; acknowledged?: boolean };
}

export function updateHandoffUrl(value: string, clientId: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || !/^\/[a-f0-9]{64}$/.test(url.pathname)) throw new Error('Invalid update handoff address');
  url.searchParams.set('client', clientId);
  return url.href;
}

/** The local product keeps update polling active while the project menu is closed. */
export function SoftwareUpdateButton({ request, currentVersion, clientId, navigate = url => location.assign(url) }: {
  request: StudioRequest; currentVersion: string; clientId: string; navigate?(url: string): void;
}) {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  const text = (source: string) => localizeMessage(source, locale);
  const [open, setOpen] = useState(false), [status, setStatus] = useState<SoftwareUpdateStatus>();
  const [pending, setPending] = useState(false), [error, setError] = useState<{ message: string; checking: boolean }>();
  const navigating = useRef(false), mounted = useRef(true), started = useRef(false), acknowledged = useRef<number>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const callbacks = useRef({ navigate }); callbacks.current = { navigate };
  const accept = (next: SoftwareUpdateStatus) => {
    if (!mounted.current) return;
    if (next.phase === 'error') started.current = false;
    setStatus(next);
    const result = next.lastResult;
    // The host remembers which failure was shown, so another browser does not repeat it.
    if (['rolled-back', 'error', 'postponed'].includes(result?.phase ?? '') && result?.finishedAt && !result.acknowledged && acknowledged.current !== result.finishedAt) {
      acknowledged.current = result.finishedAt; setOpen(true);
      void request('software-update/acknowledge', { finishedAt: result.finishedAt }).catch(() => { acknowledged.current = undefined; });
    }
    if (next.phase === 'restarting' && next.handoffUrl && !navigating.current) {
      const destination = updateHandoffUrl(next.handoffUrl, clientId);
      navigating.current = true; callbacks.current.navigate(destination);
    }
  };
  useEffect(() => {
    mounted.current = true; const controller = new AbortController(); let polling = false;
    const poll = async () => {
      if (polling || navigating.current) return;
      polling = true;
      try { accept(await request<SoftwareUpdateStatus>('software-update/status', undefined, { signal: controller.signal })); }
      catch { /* A failed background check never interrupts editing. */ }
      finally { polling = false; }
    };
    void poll(); const timer = setInterval(() => void poll(), 2000);
    const wake = () => { if (!document.hidden) void poll(); };
    window.addEventListener('focus', wake); document.addEventListener('visibilitychange', wake);
    return () => { mounted.current = false; controller.abort(); clearInterval(timer); window.removeEventListener('focus', wake); document.removeEventListener('visibilitychange', wake); };
  }, [request, clientId]);
  const perform = async (operation: 'check' | 'start' | 'preferences' | 'reset-channel', body = {}) => {
    if (pending) return;
    if (operation === 'start') started.current = true;
    setPending(true); setError(undefined);
    try { accept(await request<SoftwareUpdateStatus>(`software-update/${operation}`, body)); }
    catch (cause) { started.current = false; if (mounted.current) setError({ message: String(cause), checking: operation === 'check' || operation === 'reset-channel' }); }
    finally { if (mounted.current) setPending(false); }
  };
  const preparing = status?.phase === 'preparing', checking = status?.phase === 'checking';
  const available = status?.updateAvailable === true;
  const busy = pending || started.current || preparing || checking || status?.phase === 'saving' || status?.phase === 'restarting';
  const version = status?.currentVersion ?? currentVersion;
  const customChannel = status?.channel?.custom === true;
  const betaBuild = customChannel || version.split('+')[0].includes('-');
  const label = available ? text('发现新版本') : preparing || checking ? text('检查更新中…') : text('软件更新');
  const show = (button: HTMLButtonElement | null) => { opener.current = button; setOpen(true); };
  const inMenu = useProjectMenuItem('topbar.software-update', {
    label, icon: preparing || checking ? Loader2 : ArrowUpCircle, dialog: true, select: show,
  });
  const saving = status?.phase === 'saving';
  const message = text(saving ? '正在保存所有打开的工程…'
    : preparing ? '正在后台下载并验证更新，当前工程可以继续编辑。'
    : checking ? '正在检查新版本…'
    : error?.checking ? '无法检查更新。'
    : status?.phase === 'error' ? (status.failureStage === 'download' ? '发现新版本，下载或验证失败。' : status.failureStage === 'check' ? '无法检查更新。' : '更新未完成。')
    : status?.prepared ? '更新已准备好。安装后将重新打开当前工程。'
    : available ? '有新版本可用。更新时会先保存所有打开的工程。'
    : status?.phase === 'idle' && status.latestVersion ? '当前已是最新版本。'
    : '打开后会自动检查更新，也可以手动检查。');
  const result = status?.lastResult, resultMessage = result && (locale === 'zh-CN' && result.messageZh ? result.messageZh : result.message);
  const failure = error?.message || status?.error || (!busy && ['error', 'postponed'].includes(result?.phase ?? '') ? resultMessage : undefined);
  return <>
    {(!inMenu || available) && <Button data-telemetry-id="topbar.software-update" className="studio-software-update-trigger" data-update-available={available || undefined}
      variant={available ? 'default' : 'ghost'} size="sm" aria-label={label} title={label} onClick={event => show(event.currentTarget)}>
      {preparing || checking ? <Loader2 size={15} className="studio-update-spinner" aria-hidden="true"/> : <ArrowUpCircle size={15} aria-hidden="true"/>}
      <span>{label}</span>
    </Button>}
    <Dialog open={open} onOpenChange={setOpen}><CornerFrame asChild tone="neutral" surface><DialogContent className="studio-software-update-dialog" closeLabel={text('关闭')}
      onCloseAutoFocus={event => { if (opener.current) { event.preventDefault(); opener.current.focus(); } }}>
      <DialogHeading icon={<ArrowUpCircle size={20}/>} title={text('软件更新')}/>
      <DialogDescription>{text('更新 MotionHarness 与 Studio，保留工程锁定的 SDK 版本。')}</DialogDescription>
      <div className="studio-software-update-version"><b>MotionHarness {version}</b>
        {betaBuild && <span data-channel={customChannel ? 'custom' : 'beta'}>Beta</span>}
        {available && <span>→ {status.latestVersion}</span>}</div>
      {customChannel && <p className="studio-software-update-hint">{text('当前使用自定义更新源')}：{status.channel?.tag}{status.channel?.registry ? ` (${status.channel.registry})` : ''}</p>}
      <p role="status" className="studio-software-update-status">{message}</p>
      {/* The host reports no byte counts, so in-flight work shows an indeterminate rail. */}
      {(preparing || checking || saving) && <ProgressRail className="studio-software-update-rail" size="hairline" label={text('软件更新')} valueText={message}/>}
      {available && status?.releaseNotesUrl && <a className="studio-update-release-notes" href={status.releaseNotesUrl} target="_blank" rel="noreferrer">{text('查看版本变更')} ↗</a>}
      {status && !status.installSupported && status.latestVersion && <p className="studio-software-update-hint">{text('此安装来源请使用原包管理器更新。应用内更新支持 npm 全局安装。')}</p>}
      <fieldset disabled={busy} className="studio-software-update-preferences">
        <label><Checkbox data-telemetry-id="software-update.auto-check" checked={status?.preferences.autoCheck ?? true} onCheckedChange={value => void perform('preferences', { autoCheck: value === true })}/>{text('自动检查更新')}</label>
        <label><Checkbox data-telemetry-id="software-update.auto-download" checked={status?.preferences.autoDownload ?? true} onCheckedChange={value => void perform('preferences', { autoDownload: value === true })}/>{text('后台下载更新')}</label>
        <label><Checkbox data-telemetry-id="software-update.auto-install" disabled={!status?.installSupported} checked={status?.preferences.autoInstall ?? false} onCheckedChange={value => void perform('preferences', { autoInstall: value === true })}/>{text('所有工程会话结束后自动安装')}</label>
      </fieldset>
      <p className="studio-software-update-hint">{text('导出、构建和未确认的编辑会暂缓更新。')}</p>
      {failure && <p role="alert" className="studio-field-error">{text(failure)}</p>}
      {status?.lastResult?.phase === 'rolled-back' && <p role="status">{text('上次更新未完成，已恢复原版本。')}</p>}
      <div className="studio-software-update-actions">
        <Button data-telemetry-id="software-update.check" variant="outline" disabled={busy} onClick={() => void perform('check')}><RefreshCw size={14}/>{text('检查更新')}</Button>
        {customChannel && <Button data-telemetry-id="software-update.reset-channel" variant="outline" disabled={busy} onClick={() => void perform('reset-channel')}>{text('切回正式版')}</Button>}
        <Button data-telemetry-id="software-update.dismiss" variant="ghost" onClick={() => setOpen(false)}>{text(started.current || status?.phase === 'saving' || status?.phase === 'restarting' ? '关闭' : '稍后')}</Button>
        {available && <Button data-telemetry-id="software-update.install" disabled={busy || !status?.installSupported} onClick={() => void perform('start')}>{pending ? <Loader2 size={14} className="studio-update-spinner"/> : <ArrowUpCircle size={14}/>}{text('更新并重新打开')}</Button>}
      </div>
    </DialogContent></CornerFrame></Dialog>
  </>;
}
