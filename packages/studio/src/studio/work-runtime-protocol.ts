/**
 * Message protocol between Studio (parent page) and the sandboxed template
 * runtime pages (`studio/runtime.html`, `studio/control.html`). Both sides
 * import this module; every inbound message is untrusted and must pass a
 * reader below before use. See docs/design/template-studio.md §9.3.
 */
export const WORK_RUNTIME_PROTOCOL = 'mh-studio-runtime-v1';
/** Studio accepts the current and the previous protocol version (§6). */
export const WORK_RUNTIME_PROTOCOLS: readonly string[] = [WORK_RUNTIME_PROTOCOL];

export interface WorkRuntimeIdentity {
  protocol: string;
  session: string;
  versionId: string;
  manifestSha256: string;
  buildId: string;
}
export type WorkRuntimeRole = 'viewport' | 'snapshot' | 'worker';

export const limits = {
  identity: 256,
  message: 2000,
  mirrorNodes: 10_000,
  mirrorAttributes: 64,
  attributeValue: 8192,
  hitChain: 512,
  operations: 128,
  operationBytes: 1_048_576,
  controlHeight: 8192,
  audioChannels: 8,
  sampleTargets: 4096,
} as const;

export class ProtocolError extends Error {}
const fail = (what: string): never => { throw new ProtocolError(`Invalid runtime message: ${what}`); };

export function record(value: unknown, what = 'record'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(what);
  return value as Record<string, unknown>;
}
export function text(value: unknown, what: string, max: number = limits.message): string {
  if (typeof value !== 'string' || value.length > max) fail(what);
  return value as string;
}
/** Truncating reader for display-only strings such as error messages. */
export function message(value: unknown): string {
  return typeof value === 'string' ? value.slice(0, limits.message) : 'Template runtime error';
}
export function finite(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(what);
  return value as number;
}
export function integer(value: unknown, what: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) fail(what);
  return value as number;
}
function bool(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') fail(what);
  return value as boolean;
}

export function identityParams(identity: WorkRuntimeIdentity, role?: WorkRuntimeRole): URLSearchParams {
  const params = new URLSearchParams(Object.entries(identity));
  if (role) params.set('role', role);
  return params;
}
/** Runtime side: read the identity the parent put in the page URL. */
export function readIdentityParams(params: URLSearchParams, buildId: string): WorkRuntimeIdentity & { role: WorkRuntimeRole } {
  const get = (name: string) => { const value = params.get(name); if (!value || value.length > limits.identity) fail('identity'); return value!; };
  const identity = { protocol: get('protocol'), session: get('session'), versionId: get('versionId'), manifestSha256: get('manifestSha256'), buildId: get('buildId') };
  if (identity.protocol !== WORK_RUNTIME_PROTOCOL || identity.buildId !== buildId) fail('identity differs from this build');
  const role = params.get('role') ?? 'viewport';
  if (role !== 'viewport' && role !== 'snapshot' && role !== 'worker') fail('role');
  return { ...identity, role: role as WorkRuntimeRole };
}
export function matchesIdentity(value: unknown, identity: WorkRuntimeIdentity): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const data = value as Record<string, unknown>;
  return (Object.keys(identity) as (keyof WorkRuntimeIdentity)[]).every(key => data[key] === identity[key]);
}
export function envelope(identity: WorkRuntimeIdentity, data: Record<string, unknown>): Record<string, unknown> {
  return { ...data, ...identity };
}

// --- Displayed frames -------------------------------------------------------

export interface RuntimeReceipt { buildId: string; generation: string; revision: number; time: number; draft: boolean; requestId?: number }
export function readReceipt(value: unknown): RuntimeReceipt {
  const data = record(value, 'receipt');
  return {
    buildId: text(data.buildId, 'receipt build', limits.identity), generation: text(data.generation, 'receipt generation', limits.identity),
    revision: integer(data.revision, 'receipt revision'), time: finite(data.time, 'receipt time'), draft: bool(data.draft, 'receipt draft'),
    ...(data.requestId === undefined ? {} : { requestId: integer(data.requestId, 'receipt request') }),
  };
}

// --- Scene mirror -----------------------------------------------------------

/** Order matches WorkSceneStyle. */
export const mirrorStyleKeys = ['transform', 'rotate', 'scale', 'translate', 'perspective', 'zoom', 'opacity', 'visibility', 'display'] as const;
export type MirrorStyle = Record<(typeof mirrorStyleKeys)[number], string>;
export interface MirrorNode {
  id: number;
  /** 0 for the document element. Parents precede their children. */
  parent: number;
  tag: string;
  attributes: [string, string][];
  /** Client rect in the runtime's (logical) viewport coordinates. */
  rect: [number, number, number, number];
  style: MirrorStyle;
  layout: { width: number; height: number; offsetWidth: number; offsetHeight: number; rendered: boolean };
}
export interface MirrorPayload { nodes: MirrorNode[] }

const tagPattern = /^[a-z][a-z0-9-]{0,63}$/;
const attributePattern = /^[a-z][a-z0-9_.:-]{0,127}$/;
/** Attributes the mirror keeps. Everything that could load, run or style content is dropped. */
export function mirroredAttribute(name: string): boolean {
  return attributePattern.test(name) && (name.startsWith('data-') || name === 'hidden' || name === 'inert' || name === 'id' || name === 'class' || name === 'aria-label' || name === 'aria-hidden' || name === 'role');
}
/** Tags that would be active in a document are mirrored as `div`. */
const inertTags = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'link', 'style', 'meta', 'base', 'template', 'form', 'audio', 'video', 'source', 'track', 'portal', 'slot', 'noscript', 'svg', 'math', 'image', 'html', 'body', 'head', 'title']);
export function mirroredTag(tag: string): string { return inertTags.has(tag) ? 'div' : tag; }

export function readMirror(value: unknown): MirrorPayload {
  const data = record(value, 'mirror');
  if (!Array.isArray(data.nodes) || data.nodes.length > limits.mirrorNodes) fail('mirror nodes');
  const seen = new Set<number>([0]);
  const nodes = (data.nodes as unknown[]).map(item => {
    const node = record(item, 'mirror node');
    const id = integer(node.id, 'mirror id', 1, 1e9), parent = integer(node.parent, 'mirror parent', 0, 1e9);
    if (seen.has(id) || !seen.has(parent)) fail('mirror order');
    seen.add(id);
    const tag = text(node.tag, 'mirror tag', 64);
    if (!tagPattern.test(tag)) fail('mirror tag');
    if (!Array.isArray(node.attributes) || node.attributes.length > limits.mirrorAttributes) fail('mirror attributes');
    const attributes = (node.attributes as unknown[]).flatMap(entry => {
      if (!Array.isArray(entry) || entry.length !== 2) fail('mirror attribute');
      const [name, attribute] = entry as unknown[];
      const key = text(name, 'attribute name', 128), content = text(attribute, 'attribute value', limits.attributeValue);
      return mirroredAttribute(key) ? [[key, content] as [string, string]] : [];
    });
    if (!Array.isArray(node.rect) || node.rect.length !== 4) fail('mirror rect');
    const rect = (node.rect as unknown[]).map(item => finite(item, 'mirror rect')) as MirrorNode['rect'];
    const styleRecord = record(node.style, 'mirror style');
    const style = Object.fromEntries(mirrorStyleKeys.map(key => [key, text(styleRecord[key], 'mirror style', 512)])) as MirrorStyle;
    const layoutRecord = record(node.layout, 'mirror layout');
    const layout = {
      width: finite(layoutRecord.width, 'layout'), height: finite(layoutRecord.height, 'layout'),
      offsetWidth: finite(layoutRecord.offsetWidth, 'layout'), offsetHeight: finite(layoutRecord.offsetHeight, 'layout'), rendered: bool(layoutRecord.rendered, 'layout'),
    };
    return { id, parent, tag, attributes, rect, style, layout };
  });
  if (nodes.length && nodes[0].parent !== 0) fail('mirror root');
  return { nodes };
}

// --- Relayed input ------------------------------------------------------------

export const relayedEventTypes = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture', 'click', 'dblclick', 'contextmenu', 'wheel', 'gesturestart', 'gesturechange', 'gestureend', 'keydown', 'keyup'] as const;
export type RelayedEventType = (typeof relayedEventTypes)[number];
const numberFields = ['detail', 'button', 'buttons', 'pointerId', 'pressure', 'deltaX', 'deltaY', 'deltaZ', 'deltaMode', 'clientX', 'clientY', 'scale', 'rotation'] as const;
const booleanFields = ['isPrimary', 'altKey', 'ctrlKey', 'metaKey', 'shiftKey', 'repeat'] as const;
const stringFields = ['pointerType', 'key', 'code'] as const;
export type RelayedEvent = { type: RelayedEventType } & Partial<Record<(typeof numberFields)[number], number> & Record<(typeof booleanFields)[number], boolean> & Record<(typeof stringFields)[number], string>>;
export interface RelayedHits { plain: number[]; revealed: number[] }

export function captureEvent(event: Event): RelayedEvent {
  const source = event as unknown as Record<string, unknown>, result: Record<string, unknown> = { type: event.type };
  for (const key of numberFields) if (typeof source[key] === 'number' && Number.isFinite(source[key])) result[key] = source[key];
  for (const key of booleanFields) if (typeof source[key] === 'boolean') result[key] = source[key];
  for (const key of stringFields) if (typeof source[key] === 'string') result[key] = (source[key] as string).slice(0, 64);
  return result as RelayedEvent;
}
export function readRelayedEvent(value: unknown): RelayedEvent {
  const data = record(value, 'event');
  if (!(relayedEventTypes as readonly unknown[]).includes(data.type)) fail('event type');
  const result: Record<string, unknown> = { type: data.type };
  for (const key of numberFields) if (data[key] !== undefined) result[key] = finite(data[key], key);
  for (const key of booleanFields) if (data[key] !== undefined) result[key] = bool(data[key], key);
  for (const key of stringFields) if (data[key] !== undefined) result[key] = text(data[key], key, 64);
  return result as RelayedEvent;
}
export function readHits(value: unknown): RelayedHits | undefined {
  if (value === undefined) return undefined;
  const data = record(value, 'hits');
  const chain = (items: unknown) => {
    if (!Array.isArray(items) || items.length > limits.hitChain) fail('hit chain');
    return (items as unknown[]).map(item => integer(item, 'hit node', 1, 1e9));
  };
  return { plain: chain(data.plain), revealed: chain(data.revealed) };
}

// --- Author calls -------------------------------------------------------------

/** Author operations are re-validated by the edit kernel; this only bounds their size. */
export function readOperations(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length > limits.operations) fail('operations');
  let bytes: number;
  try { bytes = JSON.stringify(value).length; } catch { return fail('operations are not JSON'); }
  if (bytes > limits.operationBytes) fail('operations size');
  return JSON.parse(JSON.stringify(value)) as unknown[];
}
export function readSamples(value: unknown, targets: number): unknown[] {
  if (!Array.isArray(value) || value.length > Math.min(targets, limits.sampleTargets)) fail('bake samples');
  return JSON.parse(JSON.stringify(value)) as unknown[];
}
export function readAudioChunk(value: unknown, maxFrames: number): { sampleRate: number; channels: Float32Array[] } {
  const data = record(value, 'audio chunk');
  const sampleRate = integer(data.sampleRate, 'sample rate', 1, 384_000);
  if (!Array.isArray(data.channels) || data.channels.length > limits.audioChannels) fail('audio channels');
  const channels = (data.channels as unknown[]).map(channel => {
    if (!(channel instanceof Float32Array) || channel.length > maxFrames) fail('audio channel');
    return channel as Float32Array;
  });
  return { sampleRate, channels };
}
export function readControlTarget(value: unknown): { instanceId: string; parameter?: string } {
  const data = record(value, 'control target');
  return { instanceId: text(data.instanceId, 'target instance', 256), ...(data.parameter === undefined ? {} : { parameter: text(data.parameter, 'target parameter', 256) }) };
}
