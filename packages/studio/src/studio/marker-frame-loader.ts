import type { markerFrameCapture } from './marker-attachments.js';

let attachments: Promise<typeof import('./marker-attachments.js')> | undefined;
export function loadMarkerAttachments() {
  return attachments ??= import('./marker-attachments.js');
}

export const deferMarkerFrameCapture: typeof markerFrameCapture = (...input) => async (seconds, signal) => {
  const { markerFrameCapture: capture } = await loadMarkerAttachments();
  signal.throwIfAborted();
  return capture(...input)(seconds, signal);
};
