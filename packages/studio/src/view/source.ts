import type { CompositionResources } from '@motionharness/core/composition-resources';
import type { StandardState } from '@motionharness/core/standard-viewport';
import type { StandardWorkRuntime } from '../standard/runtime.js';
import type { WorkRuntime, WorkViewportProps } from '../studio/work-runtime.js';

export type StandardPlaybackRuntime = Pick<StandardWorkRuntime, 'createPreview' | 'audioSources'>;
export type ProPlaybackRuntime = Pick<WorkRuntime, 'Viewport' | 'createAudio'>;

export type StandardViewSource = { kind: 'standard'; state: StandardState; runtime: StandardPlaybackRuntime };
export type ProViewSource = { kind: 'pro'; buildId: string; generation: string; frame: Omit<WorkViewportProps['frame'], 'time' | 'frames' | 'resources'> & { resources: CompositionResources }; runtime: ProPlaybackRuntime };

/** The host supplies a prepared build and document, never an editing session. */
export type StudioViewSource = StandardViewSource | ProViewSource;
