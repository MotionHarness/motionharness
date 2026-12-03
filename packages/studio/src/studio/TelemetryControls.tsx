import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Activity } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { Switch } from '@motionharness/ui/switch';
import { Dialog, DialogContent } from '@motionharness/ui/dialog';
import { DialogHeading } from '@motionharness/ui/dialog-heading';
import { CornerFrame } from '@motionharness/ui/decoration';
import { useStudioI18n } from '../lib/i18n.js';
import { StudioChrome } from '../lib/theme.js';
import { isTelemetryPreview, type StudioTelemetryController } from './telemetry-controller.js';
import { useProjectMenuItem } from '../components/workspace/project-menu.js';

const disclosure = 'MotionHarness 默认开启使用统计与诊断，以稳定的随机安装 ID 关联固定的点击操作标识、编辑区域外的非文本按键代码、环境版本、性能和错误分类。不采集作品内容、文件路径或输入的文本内容。';
const scope = '此设置由本机 CLI、Standard 和 Pro Studio 共用。关闭会停止采集和发送，并清除未发送事件，保留安装 ID。';
// The first-use notice waits for dialogs and the non-modal quick-start tour.
const overlayIsOpen = () => Boolean(document.querySelector('[role="dialog"]:not([data-state="closed"]), .studio-quick-start'));
function subscribeOverlay(listener: () => void) {
  const observer = new MutationObserver(listener);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['role', 'data-state'] });
  return () => observer.disconnect();
}

/** Telemetry controls and the usage notice are available only in the local product. */
export function TelemetryControls({ controller }: { controller: StudioTelemetryController }) {
  return isTelemetryPreview() ? null : <LocalTelemetryControls controller={controller}/>;
}

function LocalTelemetryControls({ controller }: { controller: StudioTelemetryController }) {
  const { text } = useStudioI18n();
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const show = (button: HTMLButtonElement | null) => { opener.current = button; setOpen(true); };
  const inMenu = useProjectMenuItem('topbar.telemetry', state.kind === 'disposed' ? undefined : {
    label: text('使用统计与诊断'), icon: Activity, dialog: true, select: show,
  });
  const overlayOpen = useSyncExternalStore(subscribeOverlay, overlayIsOpen, () => true);
  const [notice, setNotice] = useState<number | null>(null), [noticeError, setNoticeError] = useState(false);
  const seen = useRef<number | null>(null), presented = useRef<number | null>(null);
  const statusId = useId(), noticeId = useId();
  useEffect(() => {
    if (state.kind === 'ready' && state.settings.configured && state.settings.notice.state === 'pending' && (seen.current === null || state.settings.notice.version > seen.current)) {
      seen.current = state.settings.notice.version; setNotice(state.settings.notice.version);
    }
  }, [state]);
  const configured = (state.kind === 'ready' || state.kind === 'updating' || state.kind === 'unavailable') && state.settings?.configured === true;
  const visibleNotice = notice !== null && !overlayOpen && configured;
  useEffect(() => {
    if (!visibleNotice || notice === null || document.hidden || overlayIsOpen() || presented.current === notice) return;
    presented.current = notice;
    let mounted = true;
    void controller.markNoticePresented(notice).catch(() => { if (mounted) setNoticeError(true); });
    return () => { mounted = false; };
  }, [controller, notice, visibleNotice]);
  if (state.kind === 'disposed') return null;
  const busy = state.kind === 'updating';
  const status = state.kind === 'loading' ? '正在读取使用统计设置…'
    : state.kind === 'unavailable' ? '使用统计状态不可用，请重试。'
    : state.kind === 'updating' ? state.enabled ? '正在开启使用统计…' : '正在关闭使用统计并清除未发送事件…'
    : !state.settings.enabled ? '使用统计已关闭'
    : !state.settings.configured ? '使用统计偏好已开启；此安装未配置接收地址，不采集或发送。'
    : '使用统计已开启';
  const change = async (enabled: boolean) => {
    try { await controller.setEnabled(enabled); if (!enabled) setNotice(null); }
    catch { /* The controller keeps failed writes visibly unconfirmed. */ }
  };
  const acknowledge = async () => {
    if (notice === null) return;
    try { await controller.markNoticePresented(notice); setNoticeError(false); setNotice(null); }
    catch { setNoticeError(true); }
  };
  return <>
    {!inMenu && <Button data-telemetry-id="topbar.telemetry" variant="ghost" size="sm" onClick={event => show(event.currentTarget)}>
      <Activity size={15} aria-hidden="true"/><span>{text('使用统计与诊断')}</span>
    </Button>}
    <Dialog open={open} onOpenChange={setOpen}><CornerFrame asChild tone="neutral" surface><DialogContent className="studio-telemetry-dialog" data-telemetry-region="telemetry" showCloseButton={false}
      onCloseAutoFocus={event => { if (opener.current) { event.preventDefault(); opener.current.focus(); } }}>
      <DialogHeading icon={<Activity size={18}/>} title={text('使用统计与诊断')} description={text(disclosure)}/>
      <p className="studio-telemetry-scope">{text(scope)}</p>
      <p id={statusId} className="studio-telemetry-status" role="status" aria-live="polite">{text(status)}</p>
      {state.kind === 'ready' && <label className="studio-telemetry-switch">
        <Switch data-telemetry-id="telemetry.enabled" aria-label={text('发送使用统计与诊断')} aria-describedby={statusId} checked={state.settings.enabled} onCheckedChange={enabled => void change(enabled)}/>
        <span>{text('发送使用统计与诊断')}</span>
      </label>}
      <div className="studio-telemetry-actions">
        {state.kind === 'unavailable' && <>
          <Button data-telemetry-id="telemetry.retry" variant="outline" size="sm" onClick={() => void controller.refresh()}>{text('重新读取设置')}</Button>
          <Button data-telemetry-id="telemetry.disable-retry" variant="outline" size="sm" onClick={() => void change(false)}>{text('关闭使用统计')}</Button>
        </>}
        <Button data-telemetry-id="telemetry.dismiss" variant="ghost" size="sm" onClick={() => setOpen(false)}>{text('关闭')}</Button>
      </div>
    </DialogContent></CornerFrame></Dialog>
    {visibleNotice && createPortal(<StudioChrome className="studio-telemetry-notice" data-mh-ui-glass="dense" role="region" aria-live="polite" aria-labelledby={noticeId} data-telemetry-region="telemetry">
      <div className="studio-telemetry-heading"><Activity size={16} aria-hidden="true"/><h2 id={noticeId}>{text('使用统计与诊断')}</h2></div>
      <p>{text(disclosure)}</p><p className="studio-telemetry-scope">{text(scope)}</p>
      {(state.kind === 'ready' || busy) && <p className="studio-telemetry-status" role="status">{text(status)}</p>}
      {(noticeError || state.kind === 'unavailable') && <p className="studio-telemetry-error" role="alert">{text(noticeError ? '未能保存告知状态，请重试。' : '使用统计状态不可用，请重试。')}</p>}
      <div className="studio-telemetry-actions">
        <Button data-telemetry-id="telemetry.notice.disable" variant="outline" size="sm" disabled={busy} onClick={() => void change(false)}>{text('关闭使用统计')}</Button>
        <Button data-telemetry-id="telemetry.notice.acknowledge" size="sm" disabled={busy} onClick={() => void acknowledge()}>{text('知道了')}</Button>
      </div>
    </StudioChrome>, document.body)}
  </>;
}
