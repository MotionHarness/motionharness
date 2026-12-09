import { useId, useRef, useState, useSyncExternalStore } from 'react';
import { Activity } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { Switch } from '@motionharness/ui/switch';
import { Dialog, DialogContent } from '@motionharness/ui/dialog';
import { DialogHeading } from '@motionharness/ui/dialog-heading';
import { CornerFrame } from '@motionharness/ui/decoration';
import { useStudioI18n } from '../lib/i18n.js';
import { isTelemetryPreview, type StudioTelemetryController } from './telemetry-controller.js';
import { useProjectMenuItem } from '../components/workspace/project-menu.js';

export const telemetryPrivacy = '使用统计不会记录您的账号信息、作品内容、素材原件、文件路径或输入的文字。';
export const telemetryPurpose = '感谢您使用 MotionHarness！如果您愿意分享使用统计，这些数据会对项目改进很有帮助。我们会用它们了解哪些功能最常用、哪些操作可以更流畅，以及哪些问题需要优先修复。';
export const telemetryDisclosure = '统计包括功能和命令的使用情况、文本编辑区以外的快捷键、软件和系统版本、运行耗时和错误类型。我们用随机生成的安装 ID 关联同一次安装的记录。';
const scope = '此设置由本机 CLI、Standard 和 Pro Studio 共用。关闭会停止采集和发送，并清除未发送事件，保留安装 ID。';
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
  const statusId = useId();
  if (state.kind === 'disposed') return null;
  const status = state.kind === 'loading' ? '正在读取使用统计设置…'
    : state.kind === 'unavailable' ? '使用统计状态不可用，请重试。'
    : state.kind === 'updating' ? state.enabled ? '正在开启使用统计…' : '正在关闭使用统计并清除未发送事件…'
    : !state.settings.enabled ? '使用统计已关闭'
    : !state.settings.configured ? '使用统计偏好已开启；此安装未配置接收地址，不采集或发送。'
    : '使用统计已开启';
  const change = async (enabled: boolean) => {
    try { await controller.setEnabled(enabled); }
    catch { }
  };
  return <>
    {!inMenu && <Button data-telemetry-id="topbar.telemetry" variant="ghost" size="sm" onClick={event => show(event.currentTarget)}>
      <Activity size={15} aria-hidden="true"/><span>{text('使用统计与诊断')}</span>
    </Button>}
    <Dialog open={open} onOpenChange={setOpen}><CornerFrame asChild tone="neutral" surface><DialogContent className="studio-telemetry-dialog" data-telemetry-region="telemetry" showCloseButton={false}
      onCloseAutoFocus={event => { if (opener.current) { event.preventDefault(); opener.current.focus(); } }}>
      <DialogHeading icon={<Activity size={18}/>} title={text('使用统计与诊断')} description={text(telemetryPurpose)}/>
      <p><strong>{text(telemetryPrivacy)}</strong></p>
      <p>{text(telemetryDisclosure)}</p>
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
  </>;
}
