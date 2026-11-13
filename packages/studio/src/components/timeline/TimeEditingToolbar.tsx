import {Settings2, X} from 'lucide-react';
import {useAiMarkers} from '../../studio/ai-markers.js';
import {Button} from '@motionharness/ui/button';
import {ButtonGroup} from '@motionharness/ui/button-group';
import {MarkerFlag} from './TimeMarkerLane.js';
import {useStudioI18n} from '../../lib/i18n.js';

type Props = {
  presentation?:'all'|'primary'|'secondary';
  markerLayerName?:string;
  locked:boolean; addingMarker:boolean; creationColor:string;
  pointActive:boolean; onPointActiveChange(active:boolean):void;
  retimeOpen:boolean; hasRetimeTarget:boolean;
  addMarker():void; openMarkerSettings(anchor:DOMRect,anchorElement?:HTMLElement):void; closeRetime():void; addSpeedPoint():void;
};
export function TimeEditingToolbar(props:Props) {
  const {text,locale}=useStudioI18n(),markers=useAiMarkers();
  const pointLabel=text('点选标记'),pointLines=locale==='en'?pointLabel.split(' '):[pointLabel.slice(0,2),pointLabel.slice(2)];
  const disabled=props.locked||props.addingMarker||Boolean(markers?.locked);
  const primary=props.presentation!=='secondary',secondary=props.presentation!=='primary';
  return <>
    <div className="studio-marker-tools">
      <ButtonGroup className="studio-marker-split studio-marker-actions" variant={props.presentation==='secondary'?'separated':'joined'} orientation={props.presentation==='secondary'?'vertical':'horizontal'} aria-label={text('AI 标记')}>
        {primary&&<Button data-telemetry-id="timeline.markers.add" size="sm" variant="outline" aria-keyshortcuts="M" aria-label={text('AI 标记')}
          title={props.markerLayerName?text('在播放头给「{0}」添加 AI 标记（M）',[props.markerLayerName]):text('在播放头给时间线添加 AI 标记（M）')} disabled={disabled} onClick={()=>{props.onPointActiveChange(false);props.addMarker();}}>
          <MarkerFlag color={props.creationColor}/><span>{text('AI 标记')}</span>
        </Button>}
        {secondary&&<><Button data-telemetry-id="markers.point-tool" className="studio-marker-point" size="icon-sm" variant="outline" aria-label={pointLabel} aria-pressed={Boolean(props.pointActive)}
          title={text('点选画面或参数，向 AI 提出修改要求')} disabled={disabled} onClick={()=>props.onPointActiveChange(!props.pointActive)}>
          <svg className="studio-marker-point-glyph" width={19} height={19} viewBox="0 0 31.32 31.32" style={{width:19,height:19}} aria-hidden="true" focusable="false">
            <path d="M22.3 13.8 26 12.6 3.5 3.5 12.6 26 14.5 20.2" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"/>
            <g fill="currentColor" fontFamily="PingFang SC,Microsoft YaHei,sans-serif" fontWeight={500} fontSize={locale==='en'?4.3:6.1}>
              <text x={15.7} y={20.9}>{pointLines[0]}</text>
              <text x={15.7} y={27.6}>{pointLines[1]}</text>
            </g>
          </svg>
        </Button>
        <Button data-telemetry-id="timeline.markers.settings" size="icon-sm" variant="outline" aria-label={text('AI 标记设置')} aria-haspopup="dialog"
          title={text('AI 标记设置')} onClick={event=>props.openMarkerSettings(event.currentTarget.getBoundingClientRect(),event.currentTarget)}><Settings2 size={14}/></Button>
        </>}
      </ButtonGroup>
      {primary&&props.pointActive&&<span className="studio-marker-tool-hint" role="status">{text('点击元素添加标注 · Esc 取消')}</span>}
    </div>
    {secondary&&props.retimeOpen&&<RetimeToolbar presentation={props.presentation} locked={props.locked} hasRetimeTarget={props.hasRetimeTarget} closeRetime={props.closeRetime} addSpeedPoint={props.addSpeedPoint}/>}
  </>;
}
/** Closing every speed control and adding a speed point, while a layer's speed controls
 * are open. Pro shows only these in the timeline toolbar; its AI notes are written in
 * To Agent under the picture, as Standard's are. */
export function RetimeToolbar(props:Pick<Props,'presentation'|'locked'|'hasRetimeTarget'|'closeRetime'|'addSpeedPoint'>){
  const {text}=useStudioI18n();
  return <ButtonGroup data-keyframe-interaction="" className="studio-marker-split studio-retime-toolbar" variant={props.presentation==='secondary'?'separated':'joined'} orientation={props.presentation==='secondary'?'vertical':'horizontal'} aria-label={text('变速控制')}>
    <Button data-telemetry-id="timeline.retime.close-all" size="sm" variant="outline" aria-label={text('关闭全部变速控制')} title={text('关闭全部变速控制')} onClick={props.closeRetime}><X/><span className="studio-control-label">{text('关闭全部变速控制')}</span></Button>
    <Button data-telemetry-id="timeline.retime.add-point" size="icon-sm" variant="outline" aria-label={text('添加速度点')}
      title={text(props.hasRetimeTarget?'在播放头添加速度点':'选择已开启变速控制的图层')}
      disabled={props.locked||!props.hasRetimeTarget} onClick={props.addSpeedPoint}><span aria-hidden="true">＋</span></Button>
  </ButtonGroup>;
}
