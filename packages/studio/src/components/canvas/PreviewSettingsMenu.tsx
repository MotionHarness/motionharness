import { useRef, useState } from 'react';
import { Keyboard, Maximize, Minimize, Settings } from 'lucide-react';
import { Button } from '@motionharness/ui/button';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuCheckboxItem, DropdownMenuSeparator, DropdownMenuShortcut } from '@motionharness/ui/dropdown-menu';
import { useStudioI18n } from '../../lib/i18n.js';
import { previewFrameRates, previewFramesPerSecond, previewResolutions, type PreviewSettings } from '../../studio/preview-settings.js';
import { shortcutAria, shortcutKeyLabel, shortcutKeys, useStudioShortcutBindings } from '../../studio/shortcut-bindings.js';
import { usePreviewFullscreen } from '../workspace/stage-slot.js';
import { StudioShortcutsDialog } from '../workspace/StudioShortcutsDialog.js';
import { useMenuSelection } from '../common/useMenuSelection.js';

export function PreviewSettingsMenu({ settings, change, project, sequential, changeSequential, locked, canMuteAudio = false, showLoopPlayback = false }: {
  settings: PreviewSettings; change(settings: PreviewSettings): void;
  project: { width: number; height: number; fps: number };
  sequential: boolean; changeSequential(value: boolean): void;
  locked: boolean; canMuteAudio?: boolean; showLoopPlayback?: boolean;
}) {
  const { text } = useStudioI18n();
  const fullscreen = usePreviewFullscreen();
  const shortcuts = useStudioShortcutBindings();
  const settingsButton = useRef<HTMLButtonElement>(null);
  const menu = useMenuSelection();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const description = text('按预览帧率等待完整画面，声音随预览速度变化；关闭后实时播放，允许跳帧。')
    + (canMuteAudio ? '\n' + text('如果预览非常卡顿，可以试着点击监听栏的喇叭按钮关闭声音。') : '');
  return <><DropdownMenu>
    <DropdownMenuTrigger asChild><Button ref={settingsButton} data-telemetry-id="preview.settings" className="studio-view-settings" variant="outline" size="icon-sm" aria-label={text('预览设置')} title={text('预览设置')}><Settings /></Button></DropdownMenuTrigger>
    <DropdownMenuContent side="top" align="end" collisionPadding={12} className="studio-preview-settings" aria-label={text('预览设置')} onCloseAutoFocus={menu.onCloseAutoFocus}>
      {fullscreen && <>
        <DropdownMenuItem data-telemetry-id="preview.fullscreen" aria-keyshortcuts={shortcutAria('fullscreen', shortcuts)} onSelect={fullscreen.toggle}>
          {fullscreen.active ? <Minimize /> : <Maximize />}{text(fullscreen.active ? '退出全屏预览' : '全屏预览')}
          <DropdownMenuShortcut aria-hidden="true">{shortcutKeyLabel(shortcutKeys('fullscreen', shortcuts)[0])}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
      </>}
      <DropdownMenuLabel>{text('预览分辨率')}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={String(settings.resolution)} onValueChange={value => change({ ...settings, resolution: Number(value) as PreviewSettings['resolution'] })} aria-label={text('预览分辨率')}>
        {previewResolutions.map(ratio => <DropdownMenuRadioItem key={ratio} value={String(ratio)} disabled={locked} data-telemetry-id={`preview.resolution.${ratio}`}>
          {ratio === 1 ? text('完整') : `1/${1 / ratio}`} · {Math.ceil(project.width * ratio)} × {Math.ceil(project.height * ratio)}
        </DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>{text('预览帧率')}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={String(settings.frameRate)} onValueChange={value => change({ ...settings, frameRate: value === 'project' ? value : Number(value) as PreviewSettings['frameRate'] })} aria-label={text('预览帧率')}>
        {previewFrameRates.map(rate => <DropdownMenuRadioItem key={rate} value={String(rate)} disabled={locked} data-telemetry-id={`preview.fps.${rate}`}>
          {rate === 'project' ? `${text('跟随工程')} · ${project.fps} fps` : `${rate} fps`}
          {rate !== 'project' && rate > project.fps && <span className="studio-preview-setting-note">{text('实际 {0} fps', [previewFramesPerSecond(project.fps, rate)])}</span>}
        </DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem data-telemetry-id="preview.double-buffer" checked={settings.doubleBuffered} disabled={locked}
        onCheckedChange={value=>change({...settings,doubleBuffered:value===true})}
        title={text('保留两份场景，准备完成后切换画面，会增加资源占用。')}>{text('双缓冲预览')}</DropdownMenuCheckboxItem>
      <DropdownMenuCheckboxItem data-telemetry-id="preview.frame-playback" checked={sequential} disabled={locked} onCheckedChange={changeSequential} title={description}>{text('逐帧慢放')}</DropdownMenuCheckboxItem>
      {showLoopPlayback && <DropdownMenuCheckboxItem data-telemetry-id="preview.loop-playback" checked={settings.loopPlayback} disabled={locked}
        onCheckedChange={value=>change({...settings,loopPlayback:value===true})}>{text('循环播放')}</DropdownMenuCheckboxItem>}
      <p className="studio-preview-settings-help">{text('仅影响监视器预览，工程与导出设置不变。')}</p>
      <DropdownMenuSeparator />
      <DropdownMenuItem data-telemetry-id="preview.shortcuts" aria-haspopup="dialog" onSelect={() => menu.afterClose(()=>setShortcutsOpen(true))}>
        <Keyboard />{text('键盘快捷键')}
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
  {shortcutsOpen && <StudioShortcutsDialog open onOpenChange={setShortcutsOpen} returnFocusTo={settingsButton.current} />}
  </>;
}
