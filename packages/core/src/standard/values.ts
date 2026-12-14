import type { StandardConfig } from '@motionharness/project-format';
import type { StandardParameterValue, StandardTableCell, StandardTableRow, StandardValues } from '@motionharness/sdk/standard';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const frozenSnapshots = new WeakSet<object>();

export const EMPTY_STANDARD_VALUES: StandardValues = Object.freeze({});
frozenSnapshots.add(EMPTY_STANDARD_VALUES);

function isCrossRealmRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.prototype.toString.call(value) === '[object Object]';
}

function isScalarCell(value: unknown): value is StandardTableCell {
  return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}

export function isValidStandardValues(value: unknown): value is StandardValues {
  if (value && typeof value === 'object' && frozenSnapshots.has(value)) return true;
  if (!isCrossRealmRecord(value)) return false;
  for (const [key, entry] of Object.entries(value)) {
    if (!key || FORBIDDEN_KEYS.has(key)) return false;
    if (isScalarCell(entry)) continue;
    if (!Array.isArray(entry)) return false;
    for (const row of entry) {
      if (!isCrossRealmRecord(row)) return false;
      for (const [col, cell] of Object.entries(row)) {
        if (!col || FORBIDDEN_KEYS.has(col) || !isScalarCell(cell)) return false;
      }
    }
  }
  return true;
}

function cloneTableRow(row: unknown): StandardTableRow {
  if (!isCrossRealmRecord(row)) throw new Error('Standard table row must be a plain object');
  const result: Record<string, StandardTableCell> = {};
  for (const [key, cell] of Object.entries(row)) {
    if (!key || FORBIDDEN_KEYS.has(key) || !isScalarCell(cell)) throw new Error(`Invalid Standard table cell: ${key}`);
    result[key] = cell;
  }
  return Object.freeze(result);
}

export function snapshotStandardValues(values: StandardValues | undefined): StandardValues {
  if (values === undefined) return EMPTY_STANDARD_VALUES;
  if (frozenSnapshots.has(values)) return values;
  if (!isCrossRealmRecord(values)) throw new Error('Standard values must be a plain object');
  const entries = Object.entries(values);
  if (entries.length === 0) return EMPTY_STANDARD_VALUES;
  const result: Record<string, StandardParameterValue> = {};
  for (const [key, entry] of entries) {
    if (!key || FORBIDDEN_KEYS.has(key)) throw new Error(`Invalid Standard parameter key: ${key}`);
    if (Array.isArray(entry)) {
      result[key] = Object.freeze(entry.map(cloneTableRow));
    } else if (isScalarCell(entry)) {
      result[key] = entry;
    } else {
      throw new Error(`Invalid Standard parameter value: ${key}`);
    }
  }
  const frozen = Object.freeze(result);
  frozenSnapshots.add(frozen);
  return frozen;
}

export function equalStandardValues(left: StandardValues | undefined, right: StandardValues | undefined): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key)) return false;
    const a = left[key];
    const b = right[key];
    if (a === b) continue;
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const rowA = a[i];
      const rowB = b[i];
      if (rowA === rowB) continue;
      const colsA = Object.keys(rowA);
      const colsB = Object.keys(rowB);
      if (colsA.length !== colsB.length) return false;
      for (const col of colsA) {
        if (!Object.hasOwn(rowB, col) || rowA[col] !== rowB[col]) return false;
      }
    }
  }
  return true;
}

export function defaultStandardValues(config: StandardConfig): StandardValues | undefined {
  if (!config.parameters) return undefined;
  const result: Record<string, StandardParameterValue> = {};
  for (const [key, parameter] of Object.entries(config.parameters)) {
    result[key] = parameter.default;
  }
  return snapshotStandardValues(result);
}
