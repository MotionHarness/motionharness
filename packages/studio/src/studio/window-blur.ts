export function blurLeftPage(event: Event): boolean {
  const view = event.currentTarget as (Window & typeof globalThis) | null;
  const active = (view?.document ?? document).activeElement;
  return !(active instanceof (view?.HTMLIFrameElement ?? HTMLIFrameElement));
}
