import type { AssetReference, MarkerAttachment, CompositionSchema } from '@motionharness/sdk';
import type { CompositionDocument } from './document.js';
import { kernelCall, kernelEdit } from './edit-kernel.js';
export interface AssetLibraryEntry { reference: AssetReference; label: string; tags: string[] }
export type AssetLibrary = Record<string, AssetLibraryEntry>;
export interface AssetUsage { kind: 'parameter' | 'effect' | 'default' | 'font' | 'source' | 'marker'; reference: MarkerAttachment; instanceId?: string; componentId?: string; parameter?: string; effectId?: string; name?: string; family?: string;markerId?:string }
export interface AssetLibraryRequest { operation: 'put' | 'rename' | 'tags' | 'remove' | 'replace'; assetId?: string; reference?: AssetReference; label?: string; tags?: string[]; replacement?: AssetReference; expectedRevision: number }
export function validateAssetLibrary(library: unknown): asserts library is AssetLibrary {
  kernelCall({ operation: 'validateLibrary', library });
}
export function compositionAssetUsages(document: CompositionDocument, schema: CompositionSchema, sourceAssets: readonly AssetReference[] = []): AssetUsage[] {
  return kernelCall({ operation: 'assetUsages', document, schema, sources: sourceAssets });
}
export function retainedLibraryReferences(document: CompositionDocument, schema: CompositionSchema, sourceAssets: readonly AssetReference[] = []): MarkerAttachment[] {
  return kernelCall({ operation: 'retainedAssets', document, schema, sources: sourceAssets });
}
export function editCompositionAssetLibrary(document: CompositionDocument, schema: CompositionSchema, request: AssetLibraryRequest): CompositionDocument {
  return kernelEdit('library', document, schema, request);
}
export function validateLibraryRemoval(before: CompositionDocument, after: CompositionDocument, sourceAssets: readonly AssetReference[]): void {
  kernelCall({ operation: 'validateLibraryRemoval', before, after, sources: sourceAssets });
}
