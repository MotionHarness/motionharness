import type {ComponentProps} from 'react';
import {DiagnosticNotice} from '@motionharness/ui/notice';
import {useStudioI18n} from '../../lib/i18n.js';

export function StudioDiagnosticNotice(props:Omit<ComponentProps<typeof DiagnosticNotice>,'labels'>){
 const {text}=useStudioI18n();
 return <DiagnosticNotice {...props} labels={{
  details:text('诊断详情'),copy:text('复制诊断'),copied:text('已复制'),
  copyFailed:text('无法自动复制，请展开诊断详情后手动复制。'),
 }}/>;
}
