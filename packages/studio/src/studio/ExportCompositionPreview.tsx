import { useLayoutEffect, useRef, useState } from 'react';
import { createCompositionFrameScope } from '@motionharness/core/composition-frames';
import type { DisplayedFrame } from './CompositionPreview.js';
import type { WorkRuntime, WorkViewportProps } from './work-runtime.js';
import type {StandardState} from '@motionharness/core/standard-viewport';
import type {StandardWorkRuntime} from '../standard/runtime.js';
import { useStudioI18n } from '../lib/i18n.js';

export type ProExportPreviewSource = {kind?:'pro'; runtime: WorkRuntime} & Pick<WorkViewportProps, 'buildId' | 'generation'> & {
  frame: Omit<WorkViewportProps['frame'], 'time' | 'frames'>;
};

export type ExportPreviewSource = ProExportPreviewSource | {kind:'standard';state:StandardState;runtime:StandardWorkRuntime;buildId:string;generation:string};

export function ExportCompositionPreview(props:{input:ExportPreviewSource;time:number;maxHeight?:number;playing?:boolean;onReady?(time:number):void;onFailed?():void}){
 if(props.input.kind!=='standard')return <ProExportPreview {...props} input={props.input}/>;
 const {input,...rest}=props,Preview=input.runtime.ExportPreview;
 return Preview?<Preview {...rest} state={input.state}/>:null;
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
        <input.runtime.Viewport buildId={input.buildId} generation={input.generation} frame={{ ...input.frame, time, frames }} draft={false} ready={receipt => { setDisplayed(receipt); onReady?.(receipt.time); }} failed={message => { setFailure({ key, message }); onFailed?.(); }} />
      </div>}
    </div>
    <small className={!error&&(ready||playing&&displayed)?'sr-only':'studio-export-preview-state'} role="status" aria-live={playing?'off':'polite'}>{error ? text(error) : !ready ? text('正在准备预览…') : text('画面时间：{0} 秒', [Number(displayed.time.toFixed(6))])}</small>
  </div>;
}
