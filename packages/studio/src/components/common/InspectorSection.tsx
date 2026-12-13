import {type ReactNode} from 'react';
import {PanelSection} from '@motionharness/ui/panel-section';
import {CornerFrame} from '@motionharness/ui/decoration';

export function InspectorSection({ title, className = '', meta, children }: {
  title: string; className?: string; meta?: ReactNode; children: ReactNode;
}) {
  return <CornerFrame asChild tone="neutral" surface>
    <PanelSection className={`studio-inspector-section ${className}`} aria-label={title} title={<h2>{title}</h2>} actions={meta}>
      {children}
    </PanelSection>
  </CornerFrame>;
}
