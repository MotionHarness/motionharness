import {X} from 'lucide-react';
import {Button} from '@motionharness/ui/button';
import {ButtonGroup} from '@motionharness/ui/button-group';
import {useStudioI18n} from '../../lib/i18n.js';

type Props = {
  presentation?:'all'|'primary'|'secondary';
  locked:boolean;
  hasRetimeTarget:boolean;
  closeRetime():void;
  addSpeedPoint():void;
};
export function RetimeToolbar(props:Props){
  const {text}=useStudioI18n();
  return <ButtonGroup data-keyframe-interaction="" className="studio-marker-split studio-retime-toolbar" variant={props.presentation==='secondary'?'separated':'joined'} orientation={props.presentation==='secondary'?'vertical':'horizontal'} aria-label={text('变速控制')}>
    <Button data-telemetry-id="timeline.retime.close-all" size="sm" variant="outline" aria-label={text('关闭全部变速控制')} title={text('关闭全部变速控制')} onClick={props.closeRetime}><X/><span className="studio-control-label">{text('关闭全部变速控制')}</span></Button>
    <Button data-telemetry-id="timeline.retime.add-point" size="icon-sm" variant="outline" aria-label={text('添加速度点')}
      title={text(props.hasRetimeTarget?'在播放头添加速度点':'选择已开启变速控制的图层')}
      disabled={props.locked||!props.hasRetimeTarget} onClick={props.addSpeedPoint}><span aria-hidden="true">＋</span></Button>
  </ButtonGroup>;
}
