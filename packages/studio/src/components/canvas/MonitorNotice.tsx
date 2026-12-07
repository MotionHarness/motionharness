import {Notice,NoticeStack,type NoticeProps} from '@motionharness/ui/notice';
import {useStudioChromeAttributes} from '../../lib/theme.js';
import type {ReactNode} from 'react';
import {useStudioI18n} from '../../lib/i18n.js';

export function MonitorNotices({children}:{children:ReactNode}){
 return <NoticeStack {...useStudioChromeAttributes()} className="studio-monitor-notices" style={{maxHeight:'calc(100% - 72px)'}}>{children}</NoticeStack>;
}

export function MonitorNotice({label,...props}:Omit<NoticeProps,'portal'>&{label?:string}){
 const {text}=useStudioI18n();
 return <Notice {...props} portal aria-label={label??props['aria-label']}
  dismissLabel={props.dismissLabel??text('关闭')}
  dismissTelemetryId={props.dismissTelemetryId??'monitor.notice.dismiss'}/>;
}
