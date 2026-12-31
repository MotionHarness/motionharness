import { useRef, useState, useSyncExternalStore } from 'react';
import { FolderOpen, HardDrive } from 'lucide-react';
import { getLocale, subscribeLocale } from '@motionharness/core/i18n';
import type { StudioRequest } from '@motionharness/studio';
import { useProjectMenuItem } from '@motionharness/studio/local';
import { Button } from '@motionharness/ui/button';
import { Dialog, DialogContent, DialogDescription } from '@motionharness/ui/dialog';
import { DialogHeading } from '@motionharness/ui/dialog-heading';
import { CornerFrame } from '@motionharness/ui/decoration';
import { errorText, formatBytes } from './studio-home-client.js';

type Usage = { totalBytes: number; reclaimableBytes: number; removedBytes: number; skipped: string[] };

export function StorageSettings({request}: {request: StudioRequest}) {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  const copy = (zh: string, en: string) => locale === 'zh-CN' ? zh : en;
  const [open, setOpen] = useState(false);
  const [usage, setUsage] = useState<Usage>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const opener = useRef<HTMLButtonElement | null>(null);
  const run = async (action: 'status' | 'clean' | 'reveal') => {
    setBusy(true);
    setMessage('');
    try {
      const data = await request<Usage>('storage/' + action, action === 'status' ? undefined : {});
      if (action !== 'reveal') setUsage(data);
      if (action === 'clean') setMessage(copy('已清理 ', 'Removed ') + formatBytes(data.removedBytes));
    } catch (error) { setMessage(errorText(error, locale)); }
    finally { setBusy(false); }
  };
  const label = copy('存储管理', 'Storage');
  useProjectMenuItem('topbar.storage', location.hostname !== '127.0.0.1' ? undefined : {
    label, icon: HardDrive, dialog: true, select: button => {
      opener.current = button;
      setOpen(true);
      if (!busy) { setUsage(undefined); void run('status'); }
    },
  });
  return <Dialog open={open} onOpenChange={setOpen}><CornerFrame asChild tone="neutral" surface>
    <DialogContent className="studio-software-update-dialog" closeLabel={copy('关闭', 'Close')}
      onCloseAutoFocus={event => { if (opener.current) { event.preventDefault(); opener.current.focus(); } }}>
      <DialogHeading icon={<HardDrive size={20}/>} title={label}/>
      <DialogDescription>{copy('包含运行资源、渲染引擎和软件更新缓存。清理不会影响工程、素材和个人设置。', 'Includes runtime resources, rendering engines and update caches. Your projects, media and preferences are kept.')}</DialogDescription>
      {usage && <div className="studio-software-update-preferences">
        <div className="studio-software-update-version">{copy('本地存储占用', 'Local storage')}<b>{formatBytes(usage.totalBytes)}</b></div>
        <div className="studio-software-update-version">{copy('可清理空间', 'Reclaimable')}<span>{formatBytes(usage.reclaimableBytes)}</span></div>
      </div>}
      <div className="studio-software-update-status" role="status">{busy ? copy('正在处理…','Working…') : message}
        {!!usage?.skipped.length && <p>{copy('已跳过正在使用或无法访问的项目。','Busy or inaccessible items were skipped.')}</p>}
      </div>
      <div className="studio-software-update-actions">
        <Button data-telemetry-id="storage.reveal" size="sm" variant="outline" disabled={busy} onClick={() => void run('reveal')}><FolderOpen size={14}/>{copy('打开存储目录', 'Open cache folder')}</Button>
        <Button data-telemetry-id="storage.clean" size="sm" disabled={busy || usage?.reclaimableBytes === 0} onClick={() => void run(usage ? 'clean' : 'status')}>
          {usage ? copy('清理无用缓存','Clean unused cache') : copy('重试','Retry')}
        </Button>
      </div>
    </DialogContent>
  </CornerFrame></Dialog>;
}
