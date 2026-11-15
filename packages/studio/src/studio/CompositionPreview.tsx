import { CompositionSurface, CompositionViewport, type CompositionViewportSource } from '@motionharness/core/composition-surface';
import type { ComponentProps } from 'react';
export type { DisplayedFrame } from '@motionharness/core/composition-surface';
export function CompositionPreview({ source, ...props }: ComponentProps<typeof CompositionSurface> & { source?: CompositionViewportSource }) {
  return source ? <CompositionViewport {...props} source={source} /> : <CompositionSurface {...props} />;
}
