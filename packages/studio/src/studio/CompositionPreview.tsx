import { CompositionSurface, CompositionViewport, type CompositionViewportSource } from '@motionharness/core/composition-surface';
import type { ComponentProps } from 'react';
export type { DisplayedFrame } from '@motionharness/core/composition-surface';
export function CompositionPreview({ source, interactive, ...props }: ComponentProps<typeof CompositionSurface> & { source?: CompositionViewportSource; interactive?: boolean }) {
  return source ? <CompositionViewport {...props} source={source} interactive={interactive} /> : <CompositionSurface {...props} />;
}
