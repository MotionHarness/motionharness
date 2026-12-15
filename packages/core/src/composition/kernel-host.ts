import type { AssetReference, CompositionSchema } from '@motionharness/sdk';
import { kernelCall } from './edit-kernel.js';
import type {StandardConfig} from '@motionharness/project-format';
import type {StandardState} from '../standard/viewport.js';
import type { CompositionDocument } from './document.js';
import type { CompositionEditHistoryEntry } from './history.js';
import type { BakeRequest, BakedSamples } from './bake.js';
import type { ComponentEditorRequest } from './component-editor.js';

export interface KernelHistorySnapshot {
  undoHistory: { undo: number; redo: number };
  editHistory: CompositionEditHistoryEntry[];
}

export class KernelHistory {
  #handle: number | undefined;
  private constructor(handle: number) { this.#handle = handle; }
  static create(): KernelHistory {
    return new KernelHistory(kernelCall<number>({ operation: 'historyCreate' }));
  }
  get disposed() { return this.#handle === undefined; }
  #call<T>(operation: string, input: Record<string, unknown> = {}): T {
    if (this.#handle === undefined) throw new Error('Undo history is disposed');
    return kernelCall<T>({ ...input, operation, handle: this.#handle });
  }
  clone(): KernelHistory {
    return new KernelHistory(this.#call<number>('historyClone'));
  }
  record(before: CompositionDocument, after: CompositionDocument, schema: CompositionSchema, studio: boolean): void {
    this.#call('historyRecord', { before, after, schema, studio });
  }
  recordMarkerCompletion(before: CompositionDocument, after: CompositionDocument, schema: CompositionSchema): void {
    this.#call('historyRecordMarkerCompletion', { before, after, schema });
  }
  step(direction: 'undo' | 'redo', document: CompositionDocument, schema: CompositionSchema): CompositionDocument {
    return this.#call('historyStep', { direction, document, schema });
  }
  seek(id: string, document: CompositionDocument, schema: CompositionSchema): CompositionDocument {
    return this.#call('historySeek', { id, document, schema });
  }
  read(): KernelHistorySnapshot { return this.#call('historyRead'); }
  clear(): void { this.#call('historyClear'); }
  retainedAssets(): AssetReference[] { return this.#call('historyRetainedAssets'); }
  estimatedMemoryBytes(): number { return this.#call('historyEstimatedMemory'); }
  dispose(): void {
    if (this.#handle === undefined) return;
    const handle = this.#handle;
    this.#handle = undefined;
    kernelCall({ operation: 'historyDispose', handle });
  }
}

export function kernelOpenSaved(document: unknown, schema: StandardConfig): StandardState['document'];
export function kernelOpenSaved(document: unknown, schema: CompositionSchema): CompositionDocument;
export function kernelOpenSaved(document: unknown, schema: StandardConfig | CompositionSchema) {
  return kernelCall<CompositionDocument | StandardState['document']>({operation: 'openSaved', document, schema});
}

export function kernelComponentApply(document: CompositionDocument, schema: CompositionSchema, request: ComponentEditorRequest, operations: readonly unknown[], control?: string): CompositionDocument {
  return kernelCall({ operation: 'componentApply', document, schema, request, operations, control: control ?? null });
}
export function kernelBakePlan(document: CompositionDocument, schema: CompositionSchema, request: BakeRequest): number[] {
  return kernelCall({ operation: 'bakePlan', document, schema, request });
}
export function kernelBakeApply(document: CompositionDocument, schema: CompositionSchema, request: BakeRequest, samples: readonly BakedSamples[]): CompositionDocument {
  return kernelCall({ operation: 'bakeApply', document, schema, request, samples });
}
export function kernelMutateWithReceipt(command: string, document: CompositionDocument, schema: CompositionSchema, request: unknown): { document: CompositionDocument; keyframeOccurrences: unknown[] } {
  return kernelCall({ operation: 'mutateWithReceipt', command, document, schema, request });
}
export function kernelRetainedAssets(document: CompositionDocument, schema: CompositionSchema, sources: readonly AssetReference[]): AssetReference[] {
  return kernelCall({ operation: 'retainedAssets', document, schema, sources });
}
export function kernelValidateLibraryRemoval(before: CompositionDocument, after: CompositionDocument, sources: readonly AssetReference[]): void {
  kernelCall({ operation: 'validateLibraryRemoval', before, after, sources });
}
export { kernelValidate } from './edit-kernel.js';
