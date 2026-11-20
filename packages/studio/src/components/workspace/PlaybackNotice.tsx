import {useState} from 'react';
import {UiSurface} from '@motionharness/ui/provider';
import {useStudioI18n} from '../../lib/i18n.js';
import {Notice,NoticeDescription} from '@motionharness/ui/notice';

/** Mounted for one playback so dismissal survives changes in preview cadence. */
export function PlaybackNotice({sequential,canMuteAudio=false,visible=true}: {
  sequential:boolean;canMuteAudio?:boolean;visible?:boolean;
}) {
  const {text} = useStudioI18n();
  const [dismissed,setDismissed] = useState(false);
  if(!visible||dismissed)return null;
  return <UiSurface className="studio-playback-notice" data-mh-ui-glass="edge"><Notice role="note" aria-label={text('预览性能提示')}
    onDismiss={()=>setDismissed(true)} dismissLabel={text('关闭预览性能提示')} dismissTelemetryId="preview.performance.dismiss">
    {text(sequential ? '逐帧慢放中 · 监视器右下角齿轮可调整' : '预览卡顿 · 可在监视器右下角齿轮降低预览分辨率或帧率')}
    {canMuteAudio&&<NoticeDescription>{text('如果预览非常卡顿，可以试着点击监听栏的喇叭按钮关闭声音。')}</NoticeDescription>}
  </Notice></UiSurface>;
}
