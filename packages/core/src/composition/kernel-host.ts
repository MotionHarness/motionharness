import type { AssetReference, CompositionSchema } from '@motionharness/sdk';
import { kernelCall } from './edit-kernel.js';
import type { CompositionDocument } from './document.js';
import type { CompositionEditHistoryEntry } from './history.js';
import type { BakeRequest, BakedSamples } from './bake.js';
import type { ComponentEditorRequest } from './component-editor.js';

/** Host-side kernel operations a browser host needs to mirror the native daemon. */
export interface KernelHistorySnapshot {
  undoHistory: { undo: number; redo: number };
  editHistory: CompositionEditHistoryEntry[];
}

/**
 * Undo history owned by the WebAssembly kernel (the same `undo::History` the
 * native daemon uses). Call `dispose` when the history is no longer needed.
 */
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
  /** Independent copy for transactional updates; dispose whichever is discarded. */
  clone(): KernelHistory {
    return new KernelHistory(this.#call<number>('historyClone'));
  }
  /** `studio` matches the daemon's `origin === 'studio'` rule for user-visible entries. */
  record(before: CompositionDocument, after: CompositionDocument, schema: CompositionSchema, studio: boolean): void {
    this.#call('historyRecord', { before, after, schema, studio });
  }
  recordMarkerCompletion(before: CompositionDocument, after: CompositionDocument, schema: CompositionSchema): void {
    this.#call('historyRecordMarkerCompletion', { before, after, schema });
  }
  /** Prepare and commit one undo/redo step; history is unchanged on failure. */
  step(direction: 'undo' | 'redo', document: CompositionDocument, schema: CompositionSchema): CompositionDocument {
    return this.#call('historyStep', { direction, document, schema });
  }
  /** Move to the state after entry `id`; history is unchanged on failure. */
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

/**
 * Apply operations produced by author code (`component/action`, or
 * `component/control` when `control` is set) inside the component's owned scope.
 */
export function kernelComponentApply(document: CompositionDocument, schema: CompositionSchema, request: ComponentEditorRequest, operations: readonly unknown[], control?: string): CompositionDocument {
  return kernelCall({ operation: 'componentApply', document, schema, request, operations, control: control ?? null });
}
/** Sample times the author runtime must evaluate for `request`. */
export function kernelBakePlan(document: CompositionDocument, schema: CompositionSchema, request: BakeRequest): number[] {
  return kernelCall({ operation: 'bakePlan', document, schema, request });
}
/** Commit sampled author outputs as linear keyframes. */
export function kernelBakeApply(document: CompositionDocument, schema: CompositionSchema, request: BakeRequest, samples: readonly BakedSamples[]): CompositionDocument {
  return kernelCall({ operation: 'bakeApply', document, schema, request, samples });
}
/** One ordinary write plus its transaction-local keyframe receipt. */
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
