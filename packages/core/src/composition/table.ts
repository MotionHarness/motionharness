import type { CompositionSchema,TableCell } from '@motionharness/sdk';
import { type CompositionDocument } from './document.js';
import { kernelCall,kernelEdit } from './edit-kernel.js';

export function parseDelimitedTable(text: string, delimiter: ',' | '\t' = ','): string[][] {
  return kernelCall<string[][]>({operation:'parseTable',text,delimiter});
}
export interface TableImportRequest {
  instanceId: string; parameter: string;
  identity?: string;
  rows?: readonly Record<string, TableCell>[];
  text?: string; delimiter?: ',' | '\t';
  columns?: Record<string, string>;
  expectedRevision: number;
}
export function importCompositionTable(document: CompositionDocument, schema: CompositionSchema, request: TableImportRequest): CompositionDocument {
  return kernelEdit("table", document, schema, request);
}
