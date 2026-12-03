import { createContext, useContext, type ReactNode } from 'react';
import type { TimeMarker } from '@motionharness/sdk';
import type { StudioRequest } from '../../studio/transport.js';

export interface ProHandoff { directory: string; instanceIds: string[]; time: number; requests: { id: string; requestVersion: number }[] }
interface SplitEditor { id: string; render(close: () => void): ReactNode; close(): void }
interface Workflow {
  projectType: 'standard' | 'pro'; active: boolean; marking: boolean; locked: boolean; pending: number; handoff?: ProHandoff;
  error: string; copied: boolean; prompt: string; editor?: SplitEditor; visible: boolean;
  start(): void; finish(): void; cancel(): void; open(): void; copy(): void; dismiss(): void;
}
export interface ProWorkflowProps {
  projectType: 'standard' | 'pro'; projectDirectory?: string; marking: boolean; /** Resolves false when the user chose to keep an unsaved sketch: nothing after it should run. */
  onMarkingChange(value: boolean): Promise<boolean | void> | boolean | void;
  onDiscard(): Promise<void> | void; onReveal?(result: ProHandoff): void; markers?: Record<string, TimeMarker>; handoff?: ProHandoff;
  request: StudioRequest; locked: boolean; editor?: SplitEditor; children: ReactNode;
}
export const ProWorkflowContext = createContext<Workflow | null>(null);
export type { Workflow };
export const useProWorkflow = () => useContext(ProWorkflowContext);
export const proRequestIds = (markers?: Record<string, TimeMarker>, includeCompleted = false) => Object.entries(markers ?? {})
  .filter(([, marker]) => marker.intent?.kind === 'pro-edit' && marker.origin !== 'agent' && (includeCompleted || !marker.completion)).map(([id]) => id);
