import { Input } from '@motionharness/ui/input';
import { useRef, useState } from 'react';

export function ExportTimeInput({ label, value, disabled, compact = false, invalid, change, commit, begin }: {
  label: string; value: string; disabled: boolean; compact?: boolean; invalid?: boolean;
  change(value: string): void; commit?(): void; begin?(): void;
}) {
  const [focused, setFocused] = useState(false), original = useRef(value), cancelled = useRef(false);
  const displayed = !focused && value.trim() && Number.isFinite(Number(value)) ? String(Number(Number(value).toFixed(3))) : value;
  const input = <Input type="number" step="any" inputMode="decimal" aria-label={label} title={label} aria-invalid={invalid || undefined}
        data-telemetry-id="export.time.input" data-export-time-editing={focused || undefined} value={displayed} disabled={disabled}
        onFocus={event => {
          original.current = value; cancelled.current = false;
          // Expose exact digits before the browser selects text; a later value swap loses that selection.
          event.currentTarget.value = value;
          event.currentTarget.select();
          setFocused(true); begin?.();
        }}
        onBlur={() => { setFocused(false); if (!cancelled.current) commit?.(); }}
        onChange={event => change(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelled.current = true; change(original.current); event.currentTarget.blur(); }
          if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); event.currentTarget.blur(); }
        }}/>;
  if (compact) return <div className="studio-transport-time studio-export-time-compact"><div className="studio-time-entry" data-invalid={invalid || undefined}>{input}</div></div>;
  return <div className="studio-export-unit">
      {input}
      <i aria-hidden="true">s</i>
  </div>;
}
