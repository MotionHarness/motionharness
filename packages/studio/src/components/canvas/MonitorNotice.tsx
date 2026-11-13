import {Notice,NoticeStack,type NoticeProps} from '@motionharness/ui/notice';
import {useStudioChromeAttributes} from '../../lib/theme.js';
import type {ReactNode} from 'react';
import {useStudioI18n} from '../../lib/i18n.js';

/** The shared viewport belongs to the monitor, outside authored/scaled content. */
export function MonitorNotices({children}:{children:ReactNode}){
 // Reserve the bottom row for the monitor's pan/fit/zoom controls.
 return <NoticeStack {...useStudioChromeAttributes()} className="studio-monitor-notices" style={{maxHeight:'calc(100% - 72px)'}}>{children}</NoticeStack>;
}

/** Studio supplies localized labels; the UI package owns presentation and portals. */
export function MonitorNotice({label,...props}:Omit<NoticeProps,'portal'>&{label?:string}){
 const {text}=useStudioI18n();
 return <Notice {...props} portal aria-label={label??props['aria-label']}
  dismissLabel={props.dismissLabel??text('关闭')}
  dismissTelemetryId={props.dismissTelemetryId??'monitor.notice.dismiss'}/>;
}
