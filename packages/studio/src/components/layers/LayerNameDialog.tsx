import { useRef, useState } from 'react';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@motionharness/ui/dialog';
import { Input } from '@motionharness/ui/input';
import { Button } from '@motionharness/ui/button';
import { useStudioI18n } from '../../lib/i18n.js';

export function LayerNameDialog({ name, locked, rename, close }: {
  name: string; locked: boolean; rename(name: string): Promise<void>; close(): void;
}) {
  const { text } = useStudioI18n();
  const [value, setValue] = useState(name), [pending, setPending] = useState(false), [error, setError] = useState('');
  const busy = useRef(false);
  return <Dialog open onOpenChange={open => { if (!open && !busy.current) close(); }}>
    <DialogContent className="studio-layer-rename" showCloseButton={!pending}
      onEscapeKeyDown={event => { if (pending) event.preventDefault(); }} onInteractOutside={event => { if (pending) event.preventDefault(); }}>
      <DialogTitle>{text('重命名图层')}</DialogTitle>
      <DialogDescription>{text('名称会随图层保留，调整排列顺序不会改变名称。')}</DialogDescription>
      <form onSubmit={event => {
        event.preventDefault();
        if (locked || busy.current || !value.trim()) return;
        if (value.trim() === name) { close(); return; }
        busy.current = true; setPending(true); setError('');
        void rename(value.trim()).then(close).catch(cause => setError(cause instanceof Error ? cause.message : String(cause)))
          .finally(() => { busy.current = false; setPending(false); });
      }}>
        <Input data-telemetry-id="layers.rename" aria-label={text('图层名称')} value={value} disabled={locked || pending} autoFocus
          onFocus={event => event.target.select()} onChange={event => { setValue(event.target.value); setError(''); }}/>
        {error && <p role="alert" className="studio-field-error">{text(error)}</p>}
        <div className="studio-settings-actions">
          <Button data-telemetry-id="layers.rename.cancel" type="button" variant="outline" disabled={pending} onClick={close}>{text('取消')}</Button>
          <Button data-telemetry-id="layers.rename.save" type="submit" disabled={locked || pending || !value.trim()}>{text(pending ? '保存中…' : '保存')}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}
