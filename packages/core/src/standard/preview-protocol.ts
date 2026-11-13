/** Private Studio/preview messages. The parent admits one outstanding frame;
 * the isolated preview owns serialized preparation. */
export interface PreviewTarget {
  id: number;
  epoch: number;
  revision: number;
  time: number;
}
export interface PreviewReceipt extends PreviewTarget {
  buildId: string;
  generation: string;
}
export type PreviewReply =
  | { type: 'frame'; frame: PreviewReceipt; presented: boolean }
  | { type: 'error'; frame: PreviewReceipt; message: string };
export const previewProtocol = 'mh-standard-preview-v1';
export function validPreviewTarget(value: unknown): value is PreviewTarget {
  if (!value || typeof value !== 'object') return false;
  const target = value as PreviewTarget;
  return Number.isSafeInteger(target.id) && target.id >= 0
    && Number.isSafeInteger(target.epoch) && target.epoch >= 0
    && Number.isSafeInteger(target.revision) && target.revision >= 0
    && Number.isFinite(target.time) && target.time >= 0;
}
