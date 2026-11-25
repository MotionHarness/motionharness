import type { Composition } from '@motionharness/sdk';
import { createCompositionAudio } from '@motionharness/core/composition-audio';
import type { CompositionViewportSource } from '@motionharness/core/composition-surface';
import { CompositionPreview } from '../studio/CompositionPreview.js';
import type { WorkViewportProps } from '../studio/work-runtime.js';
import type { ProPlaybackRuntime } from './source.js';

/** Use only for trusted code. The product owns the build and resource lifetime. */
export function createDirectPlaybackRuntime({ composition, viewport, interactive = false }: {
  composition: Composition<any>; viewport?: CompositionViewportSource; interactive?: boolean;
}): ProPlaybackRuntime {
  function Viewport({ frame, ...props }: WorkViewportProps) {
    return <CompositionPreview {...props} source={viewport} interactive={interactive} frame={{ ...frame, composition }}/>;
  }
  return {
    Viewport,
    createAudio: (document, schema, resources, audio = {}) => createCompositionAudio(document, schema, resources, { ...audio, composition }),
  };
}
