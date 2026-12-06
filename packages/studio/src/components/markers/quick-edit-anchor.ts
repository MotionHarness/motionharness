import type { MarkerGlassBox } from './marker-glass-motion.js';

export type MarkerNoteSource = { plate?: Element; from: MarkerGlassBox; expanded?: boolean };
export type QuickEditAnchor = { id: string; x: number; y: number; source?: MarkerNoteSource };

/** Capture the clicked plate before selection or focus can change its dimensions. */
export function markerNoteSource(plate: HTMLElement): MarkerNoteSource {
  const { left, top, right, bottom } = plate.getBoundingClientRect();
  const radius = parseFloat(getComputedStyle(plate).borderTopLeftRadius) || 6;
  const expanded = getComputedStyle(plate.querySelector('.studio-mark-note') ?? plate).whiteSpace === 'normal';
  return { plate, from: { left, top, right, bottom, radius }, expanded };
}

/** The leader stands at the bottom of the clicked mark (the start of a range). */
export function quickEditAnchor(id: string, anchor: DOMRect): QuickEditAnchor {
  let source: MarkerNoteSource | undefined;
  for (const element of document.querySelectorAll(`[data-time-marker-id="${CSS.escape(id)}"]`)) {
    const bounds = element.getBoundingClientRect();
    if (Math.abs(bounds.left - anchor.left) >= .5 || Math.abs(bounds.top - anchor.top) >= .5) continue;
    const plate = element.querySelector<HTMLElement>('.studio-mark-body');
    if (plate) source = markerNoteSource(plate);
    break;
  }
  return { id, x: anchor.width > 24 ? anchor.left : anchor.left + anchor.width / 2, y: anchor.bottom, source };
}
