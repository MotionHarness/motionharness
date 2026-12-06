import type { CompositionFrameScope } from './frames.js';

/** Resource readiness belongs to the frame producer, not to its display/capture consumer. */
export async function prepareSurfaceFrame(
  scope: CompositionFrameScope | undefined,
  element: () => HTMLElement,
  signal: AbortSignal,
  timeoutMs = 20000,
): Promise<void> {
  const deadline = new AbortController();
  const combined = AbortSignal.any([signal, deadline.signal]);
  let abort = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(combined.reason);
    combined.addEventListener('abort', abort, { once: true });
    if (combined.aborted) abort();
  });
  const timer = setTimeout(() => deadline.abort(new Error('Frame resources timed out')), timeoutMs);
  try {
    await Promise.race([(async () => {
      await scope?.wait({ signal: combined, mode: 'preview' });
      combined.throwIfAborted();
      // Parent refs attach after child layout effects. Read the committed root
      // only after the work barrier, never during the child's effect setup.
      const root = element();
      await Promise.all([
        ...Array.from(root.querySelectorAll('img'), image => image.decode()),
        root.ownerDocument.fonts?.ready,
      ]);
      combined.throwIfAborted();
    })(), cancelled]);
  } finally {
    clearTimeout(timer);
    combined.removeEventListener('abort', abort);
  }
}
