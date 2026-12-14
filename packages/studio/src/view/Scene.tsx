import { useLayoutEffect, useRef } from 'react';
import { lazyFeature } from '../studio/lazy-feature.js';
import type { DisplayedFrame } from '../studio/CompositionPreview.js';
import type { StandardPreview } from '../standard/runtime.js';
import type { StandardViewSource, StudioViewSource } from './source.js';

const ProScene = lazyFeature(async () => (await import('./ProScene.js')).ProScene);

export type ViewerSceneTarget = {
  time: number; epoch: number;
  presented(frame: DisplayedFrame): void;
  failed(message: string): void;
  doubleBuffered: boolean;
};

export function ViewerScene({ source, ...target }: ViewerSceneTarget & { source: StudioViewSource }) {
  return source.kind === 'standard' ? <StandardScene source={source} {...target}/> : <ProScene source={source} {...target}/>;
}

function StandardScene({ source: { runtime, state }, time, epoch, presented, failed, doubleBuffered }: ViewerSceneTarget & { source: StandardViewSource }) {
  const element = useRef<HTMLDivElement>(null), preview = useRef<StandardPreview>(undefined);
  const callbacks = useRef({ presented, failed, epoch });
  useLayoutEffect(() => { callbacks.current = { presented, failed, epoch }; });
  useLayoutEffect(() => {
    let active = true;
    try {
      preview.current = runtime.createPreview(element.current!, state, {
        presented(frame) {
          if (active && frame.epoch === callbacks.current.epoch) callbacks.current.presented({ ...frame, requestId: frame.epoch, draft: false });
        },
        failed(error) { if (active) callbacks.current.failed(error.message); },
      }, { doubleBuffered });
    } catch (error) { callbacks.current.failed(error instanceof Error ? error.message : String(error)); }
    return () => {
      active = false;
      void preview.current?.dispose().catch(() => {});
      preview.current = undefined;
    };
  }, [runtime, state, doubleBuffered]);
  useLayoutEffect(() => {
    preview.current?.setTarget({ time, epoch, revision: state.document.revision, ...(state.document.values && {values: state.document.values}) });
  }, [time, epoch, state, runtime, doubleBuffered]);
  return <div ref={element} style={{ width: '100%', height: '100%' }}/>;
}
