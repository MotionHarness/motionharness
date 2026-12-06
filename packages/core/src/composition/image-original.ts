/** Image originals stay immutable. Browser-only presentation preparation must
 * never start a second animation clock. Static GIF posters are separate from MH-timed playback. */
export function validateStaticSvg(bytes: ArrayBuffer): void {
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const parsed = new DOMParser().parseFromString(source, 'image/svg+xml');
  if (parsed.querySelector('parsererror') || parsed.documentElement.localName !== 'svg' || parsed.documentElement.namespaceURI !== 'http://www.w3.org/2000/svg') throw new Error('Invalid SVG image');
  if (parsed.doctype || parsed.querySelector('script, foreignObject, animate, animateMotion, animateTransform, set, discard')) throw new Error('SVG assets must be static, self-contained images; animate the component with MotionHarness time');
  for (const element of parsed.querySelectorAll('*')) {
    for (const attribute of element.attributes) {
      if (/^on/i.test(attribute.name)) throw new Error('SVG event handlers are not supported');
      if (attribute.localName === 'href' && !attribute.value.startsWith('#')) throw new Error('SVG external resources are not supported; embed the drawing in the original');
    }
    const css = element.getAttribute('style') ?? '';
    if (/@import|@keyframes|(?:^|[;{\s])(?:animation|transition)(?:-|\s*:)/i.test(css + (element.localName === 'style' ? element.textContent : ''))) throw new Error('SVG animation must be driven by MotionHarness time');
  }
  for (const match of source.matchAll(/url\(([^)]*)\)/gi)) {
    const target = match[1].trim().replace(/^["']|["']$/g, "");
    if (!target.startsWith('#')) throw new Error('SVG external URLs are not supported');
  }
}
interface Decoder {
  decode(options: { frameIndex: number; completeFramesOnly: boolean }): Promise<{ image: VideoFrame }>;
  close(): void;
}
export async function staticGifBlob(bytes: ArrayBuffer, signal: AbortSignal): Promise<Blob> {
  const Decoder = (globalThis as unknown as { ImageDecoder?: new (options: { data: ArrayBuffer; type: string }) => Decoder }).ImageDecoder;
  if (!Decoder) throw new Error('Static GIF import requires browser ImageDecoder support');
  signal.throwIfAborted();
  const decoder = new Decoder({ data: bytes, type: 'image/gif' });
  const cancel = () => decoder.close(); signal.addEventListener('abort', cancel, { once: true });
  let frame: VideoFrame | undefined;
  try {
    const decoded = await decoder.decode({ frameIndex: 0, completeFramesOnly: true }); frame = decoded.image;
    signal.throwIfAborted();
    const canvas = document.createElement('canvas'); canvas.width = frame.displayWidth; canvas.height = frame.displayHeight;
    const context = canvas.getContext('2d'); if (!context) throw new Error('GIF presentation canvas unavailable');
    context.drawImage(frame, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('GIF first frame could not be prepared')), 'image/png'));
    signal.throwIfAborted(); return blob;
  } finally { frame?.close(); signal.removeEventListener('abort', cancel); decoder.close(); }
}
