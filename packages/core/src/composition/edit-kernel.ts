import { randomUuid } from '../browser-crypto.js';
import { kernelBase64 } from '../generated/edit-kernel.js';
import type { CompositionSchema } from '@motionharness/sdk';
import type { CompositionDocument } from './document.js';

interface Kernel {
  memory: WebAssembly.Memory;
  mh_alloc(length: number): number;
  mh_free(pointer: number, length: number): void;
  mh_call(pointer: number, length: number): bigint;
}
const encoder = new TextEncoder(), decoder = new TextDecoder();
let kernel: Kernel;
let panicMessage: string | undefined;
let allocateId = randomUuid;
function write(text: string): { pointer: number; length: number } {
  const bytes = encoder.encode(text), pointer = kernel.mh_alloc(bytes.length);
  new Uint8Array(kernel.memory.buffer, pointer, bytes.length).set(bytes);
  return { pointer, length: bytes.length };
}

// Compile asynchronously before consumers mount. Editing remains synchronous and
// local afterward. Bytes travel inside the normal versioned Core browser bundle.
const bytes = Uint8Array.from(atob(kernelBase64), character => character.charCodeAt(0));
const loaded = await WebAssembly.instantiate(bytes, { mh: {
  next_id(instance: number) {
    const value = write(instance ? allocateId() : randomUuid());
    return (BigInt(value.length) << 32n) | BigInt(value.pointer);
  },
  clock_ms: () => Date.now(),
  panic_message(pointer: number, length: number) {
    panicMessage = decoder.decode(new Uint8Array(kernel.memory.buffer, pointer, length));
  },
} });
kernel = loaded.instance.exports as unknown as Kernel;

export function kernelCall<T>(input: Record<string, unknown>, allocator?: () => string): T {
  return callSerialized<T>(JSON.stringify(input), allocator);
}

// Static validation is a pure function of this complete JSON request. Compare
// contents rather than object identity/revision so in-place edits also miss.
// Retain only the last successful input; failed requests reach the kernel again.
let validatedRequest: string | undefined;
export function kernelValidate(document: CompositionDocument, schema: CompositionSchema): void {
  const request = JSON.stringify({operation:'validate',document,schema});
  if (request === validatedRequest) return;
  callSerialized(request);
  validatedRequest = request;
}

function callSerialized<T>(input: string, allocator?: () => string): T {
  const previous = allocateId;
  if (allocator) allocateId = allocator;
  let request: { pointer: number; length: number } | undefined;
  let response: { pointer: number; length: number } | undefined;
  try {
    panicMessage = undefined;
    request = write(input);
    const packed = kernel.mh_call(request.pointer, request.length);
    response = { pointer: Number(packed & 0xffffffffn), length: Number(packed >> 32n) };
    const value = JSON.parse(decoder.decode(new Uint8Array(kernel.memory.buffer, response.pointer, response.length)));
    if (value.error) throw Object.assign(new Error(value.error), { operationIndex: value.operationIndex });
    return value.result as T;
  } catch (error) {
    if (panicMessage) throw new Error(`Editing kernel failed: ${panicMessage}`, { cause: error });
    throw error;
  } finally {
    if (response) kernel.mh_free(response.pointer, response.length);
    if (request) kernel.mh_free(request.pointer, request.length);
    allocateId = previous;
  }
}

export function kernelEdit(command: string, document: CompositionDocument, schema: CompositionSchema, request: unknown): CompositionDocument {
  return kernelCall({ operation: 'mutate', command, document, schema, request });
}
