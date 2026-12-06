import { useState } from 'react';
import { RotateCcw, Save } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { Input } from '@motionharness/ui/input';
import { useStudioI18n } from '../../lib/i18n.js';

type Run = (work: () => Promise<void>, message: string) => Promise<void>;

export function CreateCheckpoint({ disabled, blocked, create, run }: {
  disabled: boolean; blocked?: string; create(label: string): Promise<void>; run: Run;
}) {
  const { text } = useStudioI18n();
  const [label, setLabel] = useState('');
  return <>
    <form className="studio-checkpoint-create" onSubmit={event => {
      event.preventDefault();
      if (!label.trim() || blocked) return;
      void run(async () => { await create(label.trim()); setLabel(''); }, 'Checkpoint 已创建');
    }}>
      <label htmlFor="checkpoint-label">{text('记录名称')}</label>
      <Input data-telemetry-id="checkpoint.label" id="checkpoint-label" aria-label="Checkpoint label" value={label} disabled={disabled}
        onChange={event => setLabel(event.target.value)} placeholder={text('例如：完成入场动画')}/>
      <Button data-telemetry-id="components.history.project-history-panel.button.001" type="submit" disabled={disabled || !label.trim() || Boolean(blocked)}>
        <Save size={14}/>{text('创建 Checkpoint')}
      </Button>
    </form>
    {blocked && <p className="studio-field-description">{text(blocked)}</p>}
  </>;
}

export function RestoreCheckpoint({ id, label, disabled, restore, run }: {
  id: string; label: string; disabled: boolean; restore(id: string): Promise<void>; run: Run;
}) {
  const { text } = useStudioI18n();
  return <Button data-telemetry-id="components.history.project-history-panel.button.002" variant="outline" size="sm" disabled={disabled}
    aria-label={`Restore checkpoint ${id}`} onClick={() => void run(() => restore(id), text('已恢复“{0}”，可继续编辑源码和参数', [label]))}>
    <RotateCcw size={13}/>{text('恢复')}
  </Button>;
}
