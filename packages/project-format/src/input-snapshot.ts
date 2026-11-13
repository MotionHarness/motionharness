import { archiveCheck } from "./archive-path.js";

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
/** Accept byte views from another realm while rejecting shared memory and impostors. */
export function isNonSharedByteView(value: unknown): value is Uint8Array<ArrayBuffer> {
  if (!ArrayBuffer.isView(value)) return false;
  try {
    const typed = Object.getPrototypeOf(Uint8Array.prototype);
    if (Object.getOwnPropertyDescriptor(typed, Symbol.toStringTag)!.get!.call(value) !== "Uint8Array") return false;
    const buffer = Object.getOwnPropertyDescriptor(typed, "buffer")!.get!.call(value);
    Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")!.get!.call(buffer);
    return true;
  } catch { return false; }
}
export function dataRecord(value: unknown, allowed: readonly string[], context: string): Record<string, unknown> {
  archiveCheck(value !== null && typeof value === "object" && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)), "invalid_writer_input", `${context} must be a plain object`);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  archiveCheck(Reflect.ownKeys(value).every(key => typeof key === "string" && allowed.includes(key) &&
    "value" in descriptors[key] && descriptors[key].enumerable), "invalid_writer_input", `${context} contains unsupported fields or accessors`);
  return value as Record<string, unknown>;
}
/** Clone plain JSON without invoking getters/toJSON, while bounding its encoded size. */
export function snapshotJson(value: unknown, maxBytes: number): Json {
  let size = 0;
  const ancestors = new Set<object>();
  const add = (count: number) => { size += count; archiveCheck(size <= maxBytes, "manifest_limit", "Manifest metadata exceeds byte limit"); };
  function stringSize(text: string) {
    add(2);
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 34 || code === 92 || [8, 9, 10, 12, 13].includes(code)) add(2);
      else if (code < 32) add(6);
      else if (code < 128) add(1);
      else if (code < 2048) add(2);
      else if (code >= 0xd800 && code <= 0xdbff && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) { add(4); i++; }
      else if (code >= 0xd800 && code <= 0xdfff) add(6);
      else add(3);
    }
  }
  function copy(input: unknown, depth: number): Json {
    archiveCheck(depth <= 64, "manifest_limit", "Manifest metadata nesting is too deep");
    if (input === null) { add(4); return null; }
    if (typeof input === "string") { stringSize(input); return input; }
    if (typeof input === "boolean") { add(input ? 4 : 5); return input; }
    if (typeof input === "number") {
      archiveCheck(Number.isFinite(input), "invalid_writer_input", "Manifest numbers must be finite");
      add(JSON.stringify(input).length); return input;
    }
    archiveCheck(typeof input === "object" && input !== null && !ancestors.has(input), "invalid_writer_input", "Manifest metadata must be acyclic JSON data");
    const array = Array.isArray(input);
    archiveCheck(array ? Object.getPrototypeOf(input) === Array.prototype : [Object.prototype, null].includes(Object.getPrototypeOf(input)), "invalid_writer_input", "Manifest metadata must contain plain JSON objects/arrays");
    const descriptors = Object.getOwnPropertyDescriptors(input);
    const keys = Reflect.ownKeys(input);
    archiveCheck(keys.every(key => typeof key === "string" && "value" in descriptors[key] && (array && key === "length" || descriptors[key].enumerable)), "invalid_writer_input", "Manifest metadata must not contain symbols or accessors");
    ancestors.add(input); add(2);
    let result: Json;
    if (array) {
      archiveCheck(keys.length === input.length + 1, "invalid_writer_input", "Manifest arrays must not contain holes or custom properties");
      result = [];
      for (let i = 0; i < input.length; i++) {
        archiveCheck(Object.hasOwn(descriptors, String(i)), "invalid_writer_input", "Manifest arrays must not contain holes");
        if (i) add(1); result.push(copy(descriptors[String(i)].value, depth + 1));
      }
    } else {
      result = Object.create(null) as { [key: string]: Json };
      for (const [index, key] of (keys as string[]).sort().entries()) {
        if (index) add(1); stringSize(key); add(1); result[key] = copy(descriptors[key].value, depth + 1);
      }
    }
    ancestors.delete(input); return result;
  }
  return copy(value, 0);
}
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
