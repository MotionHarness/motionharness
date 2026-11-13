import type { ReactNode } from 'react';
import { useStudioI18n } from '../../lib/i18n.js';

/** Presentation shared by Studio history and embedded product demonstrations.
 * Hosts supply records; this component does not change undo or checkpoint semantics. */
export interface HistoryTimelineItem {
  id: string;
  kind: 'edit' | 'checkpoint';
  source?: 'ui' | 'agent';
  actor?: string;
  timestamp: number | string;
  label: ReactNode;
  current?: boolean;
  undone?: boolean;
  action?: ReactNode;
}

export function HistoryTimeline({ items, compactTime = false }: { items: readonly HistoryTimelineItem[]; compactTime?: boolean }) {
  const { text, locale } = useStudioI18n();
  // Rows count down from the newest; the stylesheet numbers them from this.
  return <ol className="studio-history-timeline" style={{ counterReset: `studio-version ${items.length + 1}` }}>{items.map(item => {
    const value = typeof item.timestamp === 'number' ? item.timestamp : Date.parse(item.timestamp);
    const date = Number.isFinite(value) ? new Date(value) : undefined;
    return <li key={`${item.kind}:${item.id}`} data-history-kind={item.kind} data-history-source={item.source}
      data-checkpoint-id={item.kind === 'checkpoint' ? item.id : undefined}
      data-current={item.kind === 'checkpoint' && item.current || undefined}
      data-undone={item.undone || undefined} aria-current={item.kind === 'edit' && item.current ? 'step' : undefined}>
      <div className="studio-history-event-meta">
        {item.kind === 'checkpoint' ? <b>Checkpoint</b> : <span>{item.actor ?? text(item.source === 'agent' ? 'Agent 修改' : '界面修改')}</span>}
        <time dateTime={date?.toISOString()}>{date ? date.toLocaleString(locale, { ...(compactTime ? {} : { month: '2-digit', day: '2-digit' }), hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : String(item.timestamp)}</time>
      </div>
      <div className="studio-history-event-main"><strong>{item.label}</strong>{item.action ?? (item.kind === 'edit' && <small>{item.undone ? text('已撤销') : item.current ? text('当前') : ''}</small>)}</div>
      {item.kind === 'checkpoint' && item.current && <small className="studio-history-checkpoint-current">{text('当前 Checkpoint')}</small>}
    </li>;
  })}</ol>;
}
