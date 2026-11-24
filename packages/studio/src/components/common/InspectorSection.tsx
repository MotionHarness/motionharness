import {type ReactNode} from 'react';
import {PanelSection} from '@motionharness/ui/panel-section';
import {CornerFrame} from '@motionharness/ui/decoration';
import { useStudioI18n } from '../../lib/i18n.js';

export function InspectorPage({ title, tag, children }: { title: string; tag: string; children: ReactNode }) {
  const { locale } = useStudioI18n();
  return <div className="studio-inspector-page">
    <header className="studio-inspector-page-heading"><small lang={locale === 'en' ? 'zh-CN' : 'en'}>{tag}</small><h2>{title}</h2></header>
    {children}
  </div>;
}

/** Shared sidebar card. Collapsing only changes presentation, never form drafts. */
export function InspectorSection({ title, className = '', meta, children }: {
  title: string; className?: string; meta?: ReactNode; children: ReactNode;
}) {
  return <CornerFrame asChild tone="neutral" surface>
    <PanelSection className={`studio-inspector-section ${className}`} aria-label={title} title={<h2>{title}</h2>} actions={meta}>
      {children}
    </PanelSection>
  </CornerFrame>;
}
