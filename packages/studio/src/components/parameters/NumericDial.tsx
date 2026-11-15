import {Dial} from '@motionharness/ui/dial';
import {useEditContext,type EditContextSource} from './edit-context.js';
import {useStudioI18n} from '../../lib/i18n.js';
export type NumericDialKind='scale'|'rotation';

/** Values and commit identity belong to Studio; the shared dial owns gestures. */
export function NumericDial(props:{
 kind:NumericDialKind;label:string;value:number;min?:number;max?:number;unit?:string;mixed?:boolean;disabled?:boolean;
 contextKey:EditContextSource;resetToken?:string|number;describedBy?:string;
 adjust(value:number,delta:number,fine:boolean):number;
 onBegin():void;onChange(value:number):void;onCommit():void;onCancel():void;
}){
 const {text}=useStudioI18n(),context=useEditContext(props.contextKey);
 const angle=props.kind==='rotation'?((props.value%360)+360)%360:Math.max(-135,Math.min(135,(props.value-100)*1.35));
 return <Dial {...props} data-dial-kind={props.kind} telemetryId="components.parameters.numeric-dial.adjust" angle={angle} label={text('{0}旋钮',[props.label])}
  className="studio-numeric-dial" faceClassName="studio-dial-face" wrapperClassName="studio-dial-wrap"
  valueText={props.mixed?text('多个值'):`${Number(props.value.toFixed(4))}${props.unit??''}`}
  instruction={text('拖动调节，Shift 精细调节；Esc 取消')}
  resetKey={JSON.stringify([context.read(),props.resetToken])} readVersion={context.read} subscribeVersion={context.subscribe}
  onBlur={event=>{if(event.relatedTarget instanceof Element&&event.relatedTarget.closest('.studio-numeric-editor')===event.currentTarget.closest('.studio-numeric-editor'))event.preventDefault();}}/>;
}
