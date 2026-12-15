import type { StandardParameter, StandardScalarParameter } from "@motionharness/sdk/standard";
import { normalizeColor } from "@motionharness/sdk/values";

export type ProjectType = "standard" | "pro";
export interface StandardConfig {
  version: 3;
  projectType: "standard";
  runtimeVersion: 1;
  entry: string;
  width: number;
  height: number;
  duration: number;
  fps: number;
  parameters?: Record<string, StandardParameter>;
}
export interface TemplateOrigin {
  templateId: string;
  versionId: string;
  link: string;
  sha256?: string;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SCALAR_KINDS = new Set(["text", "number", "color", "boolean", "select"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertIdentifier(key: string, label: string): void {
  if (!key || key.trim() !== key || FORBIDDEN_KEYS.has(key)) throw new Error(`Invalid Standard ${label}: ${key}`);
}

function validateParameterMetadata(field: Record<string, unknown>, path: string, allowGroup: boolean): void {
  const allowed = ["kind", "default", "label"];
  if (allowGroup) allowed.push("group");
  if (field.kind === "number") allowed.push("min", "max", "step", "unit");
  if (field.kind === "select") allowed.push("options");
  if (field.kind === "table") allowed.push("identity", "columns", "minItems", "maxItems");
  for (const key of Object.keys(field)) {
    if (!allowed.includes(key)) throw new Error(`Unknown field '${key}' in Standard parameter '${path}'`);
    if (["label", "group", "unit"].includes(key)) {
      const value = field[key];
      if (typeof value !== "string" || !value.trim()) throw new Error(`Invalid Standard parameter ${key}: ${path}`);
    }
  }
}

function validateScalarValue(field: Record<string, unknown>, value: unknown, path: string): void {
  const kind = field.kind;
  if (kind === "text") {
    if (typeof value !== "string") throw new Error(`Invalid Standard parameter value: ${path}`);
    return;
  }
  if (kind === "boolean") {
    if (typeof value !== "boolean") throw new Error(`Invalid Standard parameter value: ${path}`);
    return;
  }
  if (kind === "color") {
    if (typeof value !== "string") throw new Error(`Invalid Standard parameter value: ${path}`);
    normalizeColor(value);
    return;
  }
  if (kind === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`Invalid Standard parameter value: ${path}`);
    if (typeof field.min === "number" && value < field.min) throw new Error(`Standard parameter value below min: ${path}`);
    if (typeof field.max === "number" && value > field.max) throw new Error(`Standard parameter value above max: ${path}`);
    return;
  }
  if (kind === "select") {
    const options = field.options as readonly { value: string }[];
    if (typeof value !== "string" || !options.some(option => option.value === value)) {
      throw new Error(`Invalid Standard select value: ${path}`);
    }
  }
}

function validateScalarParameter(value: unknown, path: string, allowGroup: boolean): asserts value is StandardScalarParameter {
  if (!isPlainRecord(value)) throw new Error(`Invalid Standard parameter: ${path}`);
  const kind = value.kind;
  if (typeof kind !== "string" || !SCALAR_KINDS.has(kind)) {
    throw new Error(`Invalid Standard parameter kind: ${path}`);
  }
  validateParameterMetadata(value, path, allowGroup);
  if (kind === "number") {
    for (const bound of ["min", "max", "step"] as const) {
      if (value[bound] !== undefined && (typeof value[bound] !== "number" || !Number.isFinite(value[bound]))) {
        throw new Error(`Invalid Standard number ${bound}: ${path}`);
      }
    }
    if (typeof value.min === "number" && typeof value.max === "number" && value.min > value.max) {
      throw new Error(`Invalid Standard number range: ${path}`);
    }
    if (typeof value.step === "number" && value.step <= 0) {
      throw new Error(`Invalid Standard number step: ${path}`);
    }
  }
  if (kind === "select") {
    if (!Array.isArray(value.options) || value.options.length === 0) {
      throw new Error(`Invalid Standard select options: ${path}`);
    }
    const seen = new Set<string>();
    for (const option of value.options) {
      if (!isPlainRecord(option) || Object.keys(option).length !== 2 || typeof option.label !== "string" || !option.label.trim() || typeof option.value !== "string" || !option.value || seen.has(option.value)) {
        throw new Error(`Invalid Standard select option: ${path}`);
      }
      seen.add(option.value);
    }
  }
  if (!Object.hasOwn(value, "default") || value.default === undefined) {
    throw new Error(`Missing Standard parameter default: ${path}`);
  }
  validateScalarValue(value, value.default, path);
}

function validateTableParameter(value: Record<string, unknown>, path: string): void {
  validateParameterMetadata(value, path, true);
  if (!isPlainRecord(value.columns)) throw new Error(`Invalid Standard table columns: ${path}`);
  const columnEntries = Object.entries(value.columns);
  if (columnEntries.length === 0) throw new Error(`Standard table requires at least one column: ${path}`);
  for (const [colKey, colValue] of columnEntries) {
    assertIdentifier(colKey, "table column");
    validateScalarParameter(colValue, `${path}.columns.${colKey}`, false);
  }
  if (typeof value.identity !== "string" || !Object.hasOwn(value.columns, value.identity)) {
    throw new Error(`Standard table requires a valid identity column: ${path}`);
  }
  const identityColumn = value.columns[value.identity] as StandardScalarParameter;
  if (identityColumn.kind !== "text" && identityColumn.kind !== "number") {
    throw new Error(`Standard table identity column must be text or number: ${path}`);
  }
  for (const bound of ["minItems", "maxItems"] as const) {
    if (value[bound] !== undefined && (typeof value[bound] !== "number" || !Number.isSafeInteger(value[bound]) || value[bound] < 0)) {
      throw new Error(`Invalid Standard table ${bound}: ${path}`);
    }
  }
  if (typeof value.minItems === "number" && typeof value.maxItems === "number" && value.minItems > value.maxItems) {
    throw new Error(`Invalid Standard table bounds: ${path}`);
  }
  if (!Object.hasOwn(value, "default") || !Array.isArray(value.default)) {
    throw new Error(`Standard table default must be an array of plain row objects: ${path}`);
  }
  const minItems = typeof value.minItems === "number" ? value.minItems : 0;
  const maxItems = typeof value.maxItems === "number" ? value.maxItems : Infinity;
  if (value.default.length < minItems || value.default.length > maxItems) {
    throw new Error(`Standard table default violates item bounds: ${path}`);
  }
  const identities = new Set<string>();
  for (const [index, row] of value.default.entries()) {
    if (!isPlainRecord(row) || Object.keys(row).length !== columnEntries.length) {
      throw new Error(`Invalid Standard table default row ${index + 1}: ${path}`);
    }
    for (const [colKey, colValue] of columnEntries) {
      if (!Object.hasOwn(row, colKey)) {
        throw new Error(`Missing Standard table cell ${index + 1}.${colKey}: ${path}`);
      }
      validateScalarValue(colValue as Record<string, unknown>, row[colKey], `${path}[${index}].${colKey}`);
    }
    const idValue = row[value.identity];
    if (typeof idValue === "string" && !idValue.trim()) {
      throw new Error(`Standard table identity cannot be blank at row ${index + 1}: ${path}`);
    }
    const idKey = `${typeof idValue}:${idValue === 0 ? 0 : idValue}`;
    if (identities.has(idKey)) {
      throw new Error(`Duplicate Standard table identity at row ${index + 1}: ${path}`);
    }
    identities.add(idKey);
  }
}

export function validateStandardParameters(value: unknown): asserts value is Record<string, StandardParameter> {
  if (!isPlainRecord(value)) throw new Error("parameters must be an object");
  for (const [key, field] of Object.entries(value)) {
    assertIdentifier(key, "parameter");
    if (!isPlainRecord(field)) throw new Error(`Invalid Standard parameter: ${key}`);
    if (field.kind === "table") validateTableParameter(field, key);
    else validateScalarParameter(field, key, true);
  }
}

export function validateTemplateOrigin(value: unknown): asserts value is TemplateOrigin {
  const origin = value as Record<string, unknown> | null;
  if (!origin || typeof origin !== "object" || Array.isArray(origin)
    || Object.keys(origin).some(key => !["templateId", "versionId", "link", "sha256"].includes(key))
    || ["templateId", "versionId", "link"].some(key => typeof origin[key] !== "string" || !(origin[key] as string))
    || origin.sha256 !== undefined && (typeof origin.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(origin.sha256))) throw new Error("template must record templateId, versionId and link");
}
export function projectType(config: unknown): ProjectType {
  if (!config || typeof config !== "object") throw new Error("Invalid mh.json");
  const value = config as Record<string, unknown>;
  if (value.version === 2 && (value.projectType === undefined || value.projectType === "pro")) {
    if (value.runtimeVersion !== undefined && value.runtimeVersion !== 1) throw new Error("Unsupported runtimeVersion");
    return "pro";
  }
  if (value.version !== 3) throw new Error("Unsupported mh.json version");
  if (value.projectType !== "standard" && value.projectType !== "pro") throw new Error("Unsupported projectType");
  if (value.runtimeVersion !== 1) throw new Error("Unsupported runtimeVersion");
  return value.projectType;
}
export function validateProjectConfig(config: unknown): ProjectType {
  const type = projectType(config), value = config as Record<string, unknown>;
  if (value.template !== undefined) validateTemplateOrigin(value.template);
  if (typeof value.entry !== "string" || !value.entry || value.entry.includes("\\") || value.entry.includes("\0") || value.entry.includes(":") || value.entry.replace(/^(\.\/)+/, "").split("/").some(part => !part || part === "." || part === "..") || /^[a-z]:/i.test(value.entry)) throw new Error("entry must be a project-relative file path");
  if (type === "standard") {
    for (const key of ["width", "height", "duration", "fps"]) {
      const number = value[key];
      if (typeof number !== "number" || !Number.isFinite(number) || number <= 0 || (["width", "height"].includes(key) && !Number.isSafeInteger(number))) throw new Error(`Invalid Standard ${key}`);
    }
    if (value.audio !== undefined) {
      if (!Array.isArray(value.audio)) throw new Error('audio must be an array');
      for (const track of value.audio) {
        if (!track || typeof track.src !== 'string' || !track.src || /[\\\0:]/.test(track.src) || track.src.replace(/^(\.\/)+/, '').split('/').some((part:string)=>!part||part==='.'||part==='..')) throw new Error('audio src must be a project-relative file path');
        for (const key of ['start','offset','duration','fadeIn','fadeOut','stream','volume','pan']) if (track[key] !== undefined && (typeof track[key] !== 'number' || !Number.isFinite(track[key]) || !['volume','pan'].includes(key) && track[key]<0 || key==='stream'&&!Number.isSafeInteger(track[key]) || key==='pan'&&Math.abs(track[key])>1)) throw new Error(`Invalid audio ${key}`);
        for (const key of ['muted','loop']) if (track[key] !== undefined && typeof track[key] !== 'boolean') throw new Error(`Audio ${key} must be a boolean`);
      }
    }
    if (value.parameters !== undefined) validateStandardParameters(value.parameters);
  }
  return type;
}
