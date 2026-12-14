import type { ParameterSchema, TableCell, TableRow } from '@motionharness/sdk';
import type { StandardParameter, StandardParameterValue, StandardTableRow, StandardValues } from '@motionharness/sdk/standard';

export interface StandardParameterDraft {
  readonly parameter: string;
  readonly value: unknown;
  readonly buildId: string;
  readonly generation: string;
  readonly revision: number;
}

export interface StandardParameterEntry {
  readonly key: string;
  readonly parameter: StandardParameter;
}

export interface StandardParameterGroup {
  readonly id: string;
  readonly title?: string;
  readonly entries: readonly StandardParameterEntry[];
}

export interface StandardTableChange {
  rows?: Record<string, TableCell>[];
  text?: string;
  delimiter?: ',' | '\t';
}

export function hasStandardParameters(parameters: Readonly<Record<string, StandardParameter>> | undefined): parameters is Readonly<Record<string, StandardParameter>> {
  return Boolean(parameters && Object.keys(parameters).length > 0);
}

export function groupStandardParameters(parameters: Readonly<Record<string, StandardParameter>> | undefined): StandardParameterGroup[] {
  if (!hasStandardParameters(parameters)) return [];
  const buckets = new Map<string, { title?: string; entries: StandardParameterEntry[] }>();
  for (const [key, parameter] of Object.entries(parameters)) {
    const title = parameter.group;
    const id = title ?? '';
    let bucket = buckets.get(id);
    if (!bucket) {
      bucket = { title, entries: [] };
      buckets.set(id, bucket);
    }
    bucket.entries.push({ key, parameter });
  }
  return [...buckets.entries()].map(([id, bucket]) => ({
    id,
    title: bucket.title,
    entries: bucket.entries,
  }));
}

export function standardParameterToSchema(key: string, parameter: StandardParameter): ParameterSchema {
  const label = parameter.label ?? key;
  if (parameter.kind !== 'table') return { ...parameter, label };
  const { identity, minItems, maxItems } = parameter;
  const columns = Object.fromEntries(Object.entries(parameter.columns).map(([name, column]) => [name, { ...column, label: column.label ?? name }]));
  return { kind: 'table', label, identity, minItems, maxItems, columns };
}

export function plainRowsToTableRows(rows: readonly StandardTableRow[], identity: string): TableRow[] {
  return rows.map(values => ({id: `${typeof values[identity]}:${values[identity]}`, values}));
}

export function resolveStandardPreviewValues(
  values: StandardValues | undefined,
  draft?: StandardParameterDraft,
): StandardValues | undefined {
  return draft ? { ...values, [draft.parameter]: draft.value as StandardParameterValue } : values;
}
