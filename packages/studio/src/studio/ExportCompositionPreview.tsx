import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { createCompositionFrameScope } from '@motionharness/core/composition-frames';
import { CompositionPreview, type DisplayedFrame } from './CompositionPreview.js';
import { StandardExportPreview } from '../standard/export-preview.js';
import type {StandardState} from '@motionharness/core/standard-viewport';
import { useStudioI18n } from '../lib/i18n.js';

type PreviewProps = ComponentProps<typeof CompositionPreview>;
export type ProExportPreviewSource = {kind?:'pro'} & Pick<PreviewProps, 'source' | 'buildId' | 'generation'> & {
  frame: Omit<PreviewProps['frame'], 'time' | 'frames'>;
};

export type ExportPreviewSource = ProExportPreviewSource | {kind:'standard';state:StandardState;base:string;buildId:string;generation:string};

export function ExportCompositionPreview(props:{input:ExportPreviewSource;time:number;maxHeight?:number;playing?:boolean;onReady?(time:number):void;onFailed?():void}){
 return props.input.kind==='standard'?<StandardExportPreview {...props} input={props.input}/>:<ProExportPreview {...props} input={props.input}/>;
}

/** A read-only preview owns its frame barrier independently of the editor canvas. */
function ProExportPreview({ input, time, maxHeight = 270, playing = false, onReady, onFailed }: {
  input: ProExportPreviewSource; time: number; maxHeight?: number; playing?: boolean;
  onReady?(time: number): void; onFailed?(): void;
}) {
  const { text } = useStudioI18n();
  const [frames] = useState(createCompositionFrameScope);
  const lifetime = useRef<object | null>(null), host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0), [displayed, setDisplayed] = useState<DisplayedFrame>(), [failure, setFailure] = useState<{ key: string; message: string }>();
  const key = JSON.stringify([input.buildId, input.generation, input.frame.document.revision, time]);
  useLayoutEffect(() => {
    const token = {}; lifetime.current = token;
    return () => queueMicrotask(() => { if (lifetime.current === token) void frames.dispose().catch(() => {}); });
  }, [frames]);
  useLayoutEffect(() => {
    const element = host.current!;
    const resize = () => setWidth(element.clientWidth);
    resize(); const observer = new ResizeObserver(resize); observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const settings = input.frame.document.settings;
  const scale = Math.min(width / settings.width, maxHeight / settings.height);
  const ready = displayed?.time === time && displayed.buildId === input.buildId && displayed.generation === input.generation && displayed.revision === input.frame.document.revision;
  const error = failure?.key === key ? failure.message : undefined;
  return <div className="studio-export-live-preview">
    <div ref={host} className="studio-export-preview-viewport" style={{ height: width ? settings.height * scale : undefined, aspectRatio: width ? undefined : `${settings.width} / ${settings.height}` }} aria-busy={!ready && !error}>
      {width > 0 && <div className="studio-export-preview-scene" inert style={{ left: (width - settings.width * scale) / 2, width: settings.width, height: settings.height, transform: `scale(${scale})` }}>
        <CompositionPreview {...input} frame={{ ...input.frame, time, frames }} draft={false} ready={receipt => { setDisplayed(receipt); onReady?.(receipt.time); }} failed={message => { setFailure({ key, message }); onFailed?.(); }} />
      </div>}
    </div>
    <small className={!error&&(ready||playing&&displayed)?'sr-only':'studio-export-preview-state'} role="status" aria-live={playing?'off':'polite'}>{error ? text(error) : !ready ? text('正在准备预览…') : text('画面时间：{0} 秒', [Number(displayed.time.toFixed(6))])}</small>
  </div>;
}
