import type { CompositionSchema,TableCell } from '@motionharness/sdk';
import { type CompositionDocument } from './document.js';
import { kernelCall,kernelEdit } from './edit-kernel.js';

/** CSV and Excel clipboard TSV, including escaped quotes and multiline cells.
 * This parses strings only; formula-looking cells are never executed. */
export function parseDelimitedTable(text: string, delimiter: ',' | '\t' = ','): string[][] {
  return kernelCall<string[][]>({operation:'parseTable',text,delimiter});
}
export interface TableImportRequest {
  instanceId: string; parameter: string;
  /** Required for component lists; tables use the declared identity column. */
  identity?: string;
  rows?: readonly Record<string, TableCell>[];
  text?: string; delimiter?: ',' | '\t';
  /** Optional source header -> declared column mapping. */
  columns?: Record<string, string>;
  expectedRevision: number;
}
export function importCompositionTable(document: CompositionDocument, schema: CompositionSchema, request: TableImportRequest): CompositionDocument {
  return kernelEdit("table", document, schema, request);
}
