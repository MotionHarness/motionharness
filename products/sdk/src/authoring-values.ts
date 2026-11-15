import type { AssetAccept, AssetKind, AssetReference, TransformValue, TableRow, ParameterSchema } from "./authoring-types.js";

export const TRANSFORM_AXES = ["x", "y", "scaleX", "scaleY", "rotation"] as const;
export function isTransformValue(value: unknown): value is TransformValue {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== TRANSFORM_AXES.length) return false;
  const candidate = value as TransformValue;
  return TRANSFORM_AXES.every(axis => Number.isFinite(candidate[axis]));
}

export function isAssetReference(value: unknown): value is AssetReference {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const ref = value as AssetReference;
  return Object.keys(value).length === 3 && typeof ref.$asset === "string" && /^[a-f0-9]{64}$/.test(ref.$asset)
    && ["image", "font", "video", "audio"].includes(ref.kind) && typeof ref.name === "string" && ref.name.length > 0;
}

/** Shared validation for discovered defaults and saved table data. */
export function validateTableValue(parameter: ParameterSchema, value: unknown, path: string): asserts value is TableRow[] {
  if (!Array.isArray(value) || value.length < (parameter.minItems ?? 0) || value.length > (parameter.maxItems ?? Infinity)) throw new Error(`Invalid table bounds: ${path}`);
  const ids = new Set<string>(), identities = new Set<string>();
  for (const [index, row] of value.entries()) {
    if (!row || typeof row !== 'object' || typeof row.id !== 'string' || !row.id || ['__proto__','constructor','prototype'].includes(row.id) || ids.has(row.id) || !row.values || typeof row.values !== 'object' || Array.isArray(row.values) || Object.keys(row.values).length !== Object.keys(parameter.columns!).length || Object.keys(row).some(key => !['id','values'].includes(key))) throw new Error(`Invalid table row ${index + 1}: ${path}`);
    ids.add(row.id);
    for (const [name, column] of Object.entries(parameter.columns!)) {
      const cell = row.values[name];
      if (!Object.hasOwn(row.values, name) || (column.kind === 'number' ? typeof cell !== 'number' || !Number.isFinite(cell) || column.min !== undefined && cell < column.min || column.max !== undefined && cell > column.max : column.kind === 'boolean' ? typeof cell !== 'boolean' : typeof cell !== 'string') || column.kind === 'select' && !column.options?.some(option => option.value === cell)) throw new Error(`Invalid table cell ${index + 1}.${name}: ${path}`);
    }
    const identity = row.values[parameter.identity!], key = `${typeof identity}:${identity}`;
    if (typeof identity === 'string' && !identity.trim() || identities.has(key)) throw new Error(`Missing or duplicate table identity at row ${index + 1}: ${path}`);
    identities.add(key);
  }
}

/** A field can accept several original kinds without changing the asset identity. */
export function assetAccepts(accept: AssetAccept | undefined, kind: AssetKind): boolean {
  return Array.isArray(accept) ? accept.includes(kind) : accept === kind;
}
export function assetAcceptKey(accept: AssetAccept | undefined): string {
  return (Array.isArray(accept) ? [...accept] : accept ? [accept] : []).sort().join(',');
}

export { normalizeColor, interpolateColor } from "./color.js";
