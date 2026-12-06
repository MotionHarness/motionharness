/** Best-effort thumbnails have their own reusable canvas and a fixed cadence.
 * They must never hold up the output artifact or export cancellation. */
export function createFramePreview(options: { maxWidth: number; maxHeight: number }, emit: (blob: Blob, frame: number) => void, signal: AbortSignal) {
  let canvas: HTMLCanvasElement | undefined;
  let pending = false, disposed = false, nextAt = -Infinity;
  const dispose = () => {
    disposed = true;
    signal.removeEventListener('abort', dispose);
    if (canvas) canvas.width = canvas.height = 0;
    canvas = undefined;
  };
  signal.addEventListener('abort', dispose, { once: true });
  return {
    capture(source: HTMLCanvasElement | ImageBitmap, frame: number) {
      const now = performance.now();
      if (disposed || pending || signal.aborted || now < nextAt) return;
      nextAt = now + 250;
      const scale = Math.min(1, options.maxWidth / source.width, options.maxHeight / source.height);
      const width = Math.max(1, Math.round(source.width * scale)), height = Math.max(1, Math.round(source.height * scale));
      canvas ??= document.createElement('canvas');
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) return;
      try {
        context.drawImage(source, 0, 0, width, height);
        pending = true;
        canvas.toBlob(blob => {
          pending = false;
          if (blob && !disposed && !signal.aborted) {
            try { emit(blob, frame); } catch { /* Best effort. */ }
          }
        }, 'image/png');
      } catch { pending = false; }
    },
    dispose,
  };
}
