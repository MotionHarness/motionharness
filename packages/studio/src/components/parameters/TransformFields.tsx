import { cloneElement, isValidElement, type ReactNode } from 'react';
import type { ParameterSchema } from '@motionharness/sdk';
import { Link2, Unlink2 } from 'lucide-react';
import { useStudioI18n } from '../../lib/i18n.js';

type FieldProps = { parameter?: ParameterSchema; compactLabel?: string };

/** Arrange independent channels without changing their values or editing callbacks. */
export function TransformFields({ children, anchorPresets, scaleLinked, onScaleLinkChange }: { children: ReactNode[]; anchorPresets?: ReactNode; scaleLinked?: boolean; onScaleLinkChange?(value:boolean):void }) {
  const { text } = useStudioI18n();
  const fields = (roles: string[], labels?: string[]) => children.flatMap(child => {
    if (!isValidElement<FieldProps>(child)) return [];
    const index = roles.indexOf(child.props.parameter?.basicProperty ?? '');
    return index < 0 ? [] : [{ index, child: cloneElement(child, { compactLabel: labels?.[index] ?? child.props.parameter!.label }) }];
  }).sort((a, b) => a.index - b.index).map(({ child }) => child);
  const group = (title: string, roles: string[], labels?: string[]) => {
    const items = fields(roles, labels);
    return (items.length > 0 || title === '尺寸' && fields(['aspectLocked']).length > 0) && <div className="studio-transform-block" role="group" aria-label={text(title)}>
      <div className="studio-transform-block-title">{text(title)}{title === '缩放' && items.length === 2 && onScaleLinkChange && <button type="button" data-telemetry-id="components.parameters.transform-fields.scale-link" className="studio-scale-link" aria-pressed={scaleLinked} aria-label={text(scaleLinked ? '解锁缩放比例' : '锁定缩放比例')} title={text(scaleLinked ? '解锁缩放比例' : '锁定缩放比例')} onClick={()=>onScaleLinkChange(!scaleLinked)}>{scaleLinked ? <Link2 size={13}/> : <Unlink2 size={13}/>}</button>}</div>
      <div className="studio-transform-pair">{items}</div>
      {title === '尺寸' && fields(['aspectLocked'])}
    </div>;
  };
  const anchors = fields(['anchorX', 'anchorY'], ['X', 'Y']);
  const appearance = fields(['rotation', 'skew']);
  const known = ['x', 'y', 'width', 'height', 'aspectLocked', 'scaleX', 'scaleY', 'rotation', 'skew', 'opacity', 'anchorX', 'anchorY'];
  const rest = children.filter(child => !isValidElement<FieldProps>(child) || !known.includes(child.props.parameter?.basicProperty ?? ''));
  return <div className="studio-transform-layout">
    {group('位置', ['x', 'y'], ['X', 'Y'])}
    {group('尺寸', ['width', 'height'], ['宽度', '高度'])}
    {group('缩放', ['scaleX', 'scaleY'], ['X', 'Y'])}
    {appearance.length > 0 && <div className="studio-transform-block studio-transform-pair">{appearance}</div>}
    {(anchors.length > 0 || anchorPresets) && <div className="studio-transform-block" role="group" aria-label={text('锚点定位')}>
      <div className="studio-transform-block-title" title={text('锚点以图层左上角为原点，使用像素。九宫格调整会同时补偿位置。')}>{text('锚点定位')}</div>
      <div className="studio-transform-anchor" data-has-presets={Boolean(anchorPresets) || undefined}>
        {anchorPresets}
        <div className="studio-transform-pair">{anchors}</div>
      </div>
    </div>}
    {fields(['opacity']).length > 0 && <div className="studio-transform-block studio-transform-opacity">{fields(['opacity'])}</div>}
    {rest}
  </div>;
}
