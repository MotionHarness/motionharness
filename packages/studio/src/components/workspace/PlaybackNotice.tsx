import {UiSurface} from '@motionharness/ui/provider';
import {useStudioI18n} from '../../lib/i18n.js';
import {Notice,NoticeDescription} from '@motionharness/ui/notice';

/** A passive hint pointing to the monitor's preview settings. */
export function PlaybackNotice({sequential,canMuteAudio=false}: {sequential: boolean;canMuteAudio?:boolean}) {
  const {text} = useStudioI18n();
  return <UiSurface><Notice role="note" aria-label={text('预览性能提示')}>
    {text(sequential ? '逐帧慢放中 · 监视器右下角齿轮可调整' : '预览卡顿 · 可在监视器右下角齿轮降低预览分辨率或帧率')}
    {canMuteAudio&&<NoticeDescription>{text('如果预览非常卡顿，可以试着点击监听栏的喇叭按钮关闭声音。')}</NoticeDescription>}
  </Notice></UiSurface>;
}
