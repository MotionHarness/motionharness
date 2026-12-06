/**
 * Whether a window `blur` means the user left the page. The page window also blurs
 * when focus moves into a frame on it, such as the isolated canvas runtime on the
 * first click inside the picture; that pointer is still in Studio, so canvas
 * gestures must continue.
 */
export function blurLeftPage(event: Event): boolean {
  const view = event.currentTarget as (Window & typeof globalThis) | null;
  const active = (view?.document ?? document).activeElement;
  return !(active instanceof (view?.HTMLIFrameElement ?? HTMLIFrameElement));
}
