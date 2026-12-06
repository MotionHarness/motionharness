import { useStudioI18n } from '../../lib/i18n.js';
import type { ValueCurve } from '../../studio/value-graph.js';

/** Uses the plotted curves themselves so visibility and colors stay in sync. */
export function TimelineCurveLegend({ curves }: { curves: readonly ValueCurve[] }) {
  const { text } = useStudioI18n();
  return <span className="studio-timeline-curve-legend" role="img"
    aria-label={text('显示曲线：{0}', [curves.map(curve => text(curve.label)).join(' · ')])}>
    {curves.map(curve => <span key={curve.id} data-curve-id={curve.id} title={text(curve.label)}
      style={{ backgroundColor: curve.color }} aria-hidden="true" />)}
  </span>;
}
