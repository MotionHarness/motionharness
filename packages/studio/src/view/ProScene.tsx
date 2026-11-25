import { useLayoutEffect, useRef, useState } from 'react';
import { createCompositionFrameScope } from '@motionharness/core/composition-frames';
import type { ViewerSceneTarget } from './Scene.js';
import type { ProViewSource } from './source.js';

export function ProScene({ source, time, epoch, presented, failed, doubleBuffered }: ViewerSceneTarget & { source: ProViewSource }) {
  const [frames] = useState(createCompositionFrameScope);
  const lifetime = useRef<object | null>(null);
  useLayoutEffect(() => {
    const token = {}; lifetime.current = token;
    return () => queueMicrotask(() => { if (lifetime.current === token) void frames.dispose().catch(() => {}); });
  }, [frames]);
  return <source.runtime.Viewport buildId={source.buildId} generation={source.generation} frame={{ ...source.frame, time, frames }}
    draft={false} doubleBuffered={doubleBuffered} requestId={epoch} ready={presented} failed={failed}/>;
}
