import type {RenderedExportPreview} from '../../studio/export-task.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Minimize2, Pause, Play } from 'lucide-react';
import {Annot} from '../common/Annot.js';
import { Button } from '@motionharness/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@motionharness/ui/dialog';
import { ExportCompositionPreview, type ExportPreviewSource } from '../../studio/ExportCompositionPreview.js';
import { useStudioI18n } from '../../lib/i18n.js';

export function ExportPreviewMonitor({ input, rendered, time, width, height, disabled, playable, playing, toggle, pause, ready, error }: {
  input?: ExportPreviewSource; time: number; width: number; height: number; disabled: boolean;
  rendered?:{url:string;format:RenderedExportPreview['format']};
  playable: boolean; playing: boolean; toggle(): void; pause(): void; ready(time: number): void; error?: string;
}) {
  const { text } = useStudioI18n();
  const [expanded, setExpanded] = useState(false);
  const [viewportHeight, setViewportHeight] = useState(window.innerHeight), [surfaceVersion, setSurfaceVersion] = useState(0);
  const opener = useRef<HTMLButtonElement>(null);
  const clip = useRef<HTMLVideoElement>(null);
  const sound = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const video = clip.current ?? sound.current;
    // A detached media element can keep playing until collection. Stop the
    // owned clip when settings change, live preview returns or the dialog closes.
    return () => video?.pause();
  }, [rendered?.url]);
  // Moving one portal host preserves the frame scope, iframe and decoded media.
  const [surface] = useState(() => document.createElement('div'));
  const attach = useCallback((element: HTMLDivElement) => {
    if (surface.parentElement === element) return;
    if (surface.isConnected && 'moveBefore' in element) {
      // Ordinary reparenting reloads an iframe and invalidates its message channel.
      (element as HTMLDivElement & { moveBefore(node: Node, before: Node | null): void }).moveBefore(surface, null);
    } else {
      if (surface.isConnected) setSurfaceVersion(value => value + 1);
      element.appendChild(surface);
    }
  }, [surface]);
  const normalSlot = useCallback((element: HTMLDivElement | null) => { if (element && !expanded) attach(element); }, [expanded, attach]);
  const expandedSlot = useCallback((element: HTMLDivElement | null) => { if (element && expanded) attach(element); }, [expanded, attach]);
  useEffect(() => {
    const resize = () => setViewportHeight(window.innerHeight);
    window.addEventListener('resize', resize); return () => window.removeEventListener('resize', resize);
  }, []);
  const resize = (next: boolean) => { pause(); setExpanded(next); };
  const playButton = playable && !rendered ? <Button type="button" variant="ghost" data-telemetry-id="export.preview.play" disabled={disabled || !input} onClick={toggle}
    aria-label={text(playing ? '暂停预览' : '播放选区')} title={text(playing ? '暂停预览' : '播放选区')}>
    {playing ? <Pause size={12}/> : <Play size={12}/>}<span>{text(playing ? '暂停' : '播放选区')}</span>
  </Button> : null;
  return <>
    <div className="studio-export-deck-monitor">
      <div className="studio-export-monitor-heading"><b>{text(rendered?'导出效果':'预览')}</b><Annot en={rendered?'RENDER':'PREVIEW'} zh={rendered?'导出':'预览'}/></div>
      <div className="studio-export-screen-bezel"><div ref={normalSlot}/></div>
      <div className="studio-export-monitor-foot studio-export-preview-tools">
        {playButton}<small>{rendered?.format==='wav'?'48 kHz · PCM':<>{width} × {height}</>}</small>
        <Button ref={opener} type="button" variant="ghost" data-telemetry-id="export.preview.expand" disabled={disabled || (!input&&!rendered)} onClick={() => resize(true)} aria-label={text('放大预览')} title={text('放大预览')}><Maximize2 size={12}/></Button>
      </div>
    </div>
    {createPortal(rendered ? <div className="studio-export-rendered-preview" style={{maxHeight:expanded?Math.max(120,viewportHeight-190):270}}>{rendered.format==='wav'?<audio ref={sound} src={rendered.url} controls aria-label={text('混音试听')}/>:rendered.format!=='mp4'?<img src={rendered.url} alt={text('导出效果')}/>:<video ref={clip} src={rendered.url} aria-label={text('导出效果片段')} controls playsInline/>}</div>:input ? <ExportCompositionPreview key={surfaceVersion} input={input} time={time} playing={playing} maxHeight={expanded ? Math.max(120, viewportHeight - 190) : 270} onReady={ready} onFailed={pause}/>
      : <div className="studio-export-preview-placeholder">{text('预览不可用')}</div>, surface)}
    <Dialog open={expanded} onOpenChange={resize}>
      <DialogContent className="studio-export-preview-dialog" returnFocusTo={opener.current} closeLabel={text('缩小预览')}
        onKeyDownCapture={event => {
          // The focused preview owns Escape even when a hidden toolbar popover keeps a global layer mounted.
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); resize(false); }
        }}>
        <DialogTitle>{text('导出预览')}</DialogTitle><DialogDescription className="sr-only">{text('检查导出画面，按 Esc 返回导出设置。')}</DialogDescription>
        <div className="studio-export-expanded-screen" ref={expandedSlot}/>
        <div className="studio-export-preview-tools">
          {playButton}<span className="studio-export-expanded-time">{time.toFixed(3)} s</span>
          <small>{rendered?.format==='wav'?'48 kHz · PCM':<>{width} × {height}</>}</small>
          <Button type="button" variant="ghost" data-telemetry-id="export.preview.collapse" onClick={() => resize(false)} aria-label={text('返回导出设置')}><Minimize2 size={14}/><span>{text('返回设置')}</span></Button>
        </div>
        {error && <p className="studio-field-error" role="alert">{text(error)}</p>}
      </DialogContent>
    </Dialog>
  </>;
}
