import type { StandardAudioTrack } from '@motionharness/sdk/standard';

/** Private Studio/preview messages. The parent admits one outstanding frame;
 * the isolated preview owns serialized preparation. */
export interface PreviewTarget {
  id: number;
  epoch: number;
  revision: number;
  time: number;
  nativeVideoPlaying?: boolean;
}
export interface PreviewReceipt extends PreviewTarget {
  buildId: string;
  generation: string;
}
export type PreviewReply =
  | { type: 'frame'; frame: PreviewReceipt; presented: boolean }
  | { type: 'error'; frame: PreviewReceipt; message: string };
export const previewProtocol = 'mh-standard-preview-v1';
/** Handshake of the sandboxed Studio runtime (`studio/runtime.html`). Its port
 * carries the same targets and replies as `previewProtocol`; the ready message
 * also reports the build and its declared audio, so Studio never imports the
 * template's modules. Bump on incompatible changes; published templates are
 * rebuilt to adopt a new version. */
export const standardStudioProtocol = 'mh-standard-studio-v1';
export function validPreviewTarget(value: unknown): value is PreviewTarget {
  if (!value || typeof value !== 'object') return false;
  const target = value as PreviewTarget;
  return Number.isSafeInteger(target.id) && target.id >= 0
    && Number.isSafeInteger(target.epoch) && target.epoch >= 0
    && Number.isSafeInteger(target.revision) && target.revision >= 0
    && Number.isFinite(target.time) && target.time >= 0
    && (target.nativeVideoPlaying === undefined || typeof target.nativeVideoPlaying === 'boolean');
}

/** Replies from a preview are untrusted: only well-formed frame receipts pass. */
export function readPreviewReply(value: unknown): PreviewReply | undefined {
  if (!value || typeof value !== 'object') return;
  const reply = value as Record<string, unknown>, frame = reply.frame as Record<string, unknown> | undefined;
  if (!validPreviewTarget(frame) || typeof frame.buildId !== 'string' || typeof frame.generation !== 'string') return;
  const receipt: PreviewReceipt = { id: frame.id as number, epoch: frame.epoch as number, revision: frame.revision as number, time: frame.time as number, buildId: frame.buildId, generation: frame.generation,
    ...(typeof frame.nativeVideoPlaying === 'boolean' ? {nativeVideoPlaying: frame.nativeVideoPlaying} : {}) };
  if (reply.type === 'frame' && typeof reply.presented === 'boolean') return { type: 'frame', frame: receipt, presented: reply.presented };
  if (reply.type === 'error' && typeof reply.message === 'string') return { type: 'error', frame: receipt, message: reply.message.slice(0, 4096) };
}

const audioNumbers = ['start', 'duration', 'offset', 'volume', 'pan', 'fadeIn', 'fadeOut'] as const;
/** Audio declarations reported by a sandboxed runtime. Sources must stay inside
 * the runtime's own directory tree; other fields keep their declared types. */
export function readStandardAudioDeclarations(value: unknown, base: string): StandardAudioTrack[] {
  if (!Array.isArray(value) || value.length > 64) throw new Error('Invalid template audio declarations');
  const root = new URL(base);
  if (!root.pathname.endsWith('/')) throw new Error('Template runtime base must be a directory');
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid template audio declaration');
    const input = item as Record<string, unknown>;
    if (typeof input.src !== 'string' || input.src.length > 2048) throw new Error('Invalid template audio source');
    const source = new URL(input.src, root);
    if (source.origin !== root.origin || !source.pathname.startsWith(root.pathname) || source.username || source.password) throw new Error('Template audio must come from the template runtime');
    const track: StandardAudioTrack = { src: source.href };
    for (const key of audioNumbers) {
      if (input[key] === undefined) continue;
      if (typeof input[key] !== 'number' || !Number.isFinite(input[key])) throw new Error(`Invalid template audio ${key}`);
      track[key] = input[key] as number;
    }
    if (input.stream !== undefined) {
      if (!Number.isSafeInteger(input.stream) || (input.stream as number) < 0) throw new Error('Invalid template audio stream');
      track.stream = input.stream as number;
    }
    for (const key of ['loop', 'muted'] as const) {
      if (input[key] === undefined) continue;
      if (typeof input[key] !== 'boolean') throw new Error(`Invalid template audio ${key}`);
      track[key] = input[key] as boolean;
    }
    if (input.referenceId !== undefined) {
      if (typeof input.referenceId !== 'string' || input.referenceId.length > 256) throw new Error('Invalid template audio reference');
      return { ...track, referenceId: input.referenceId };
    }
    return track;
  });
}
