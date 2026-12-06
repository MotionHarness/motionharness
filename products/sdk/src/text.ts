export type TextRevealUnit = 'character' | 'whitespace-token' | 'newline';
export interface TextRevealOptions {
  text: string;
  progress: number;
  unit?: TextRevealUnit;
  cursor?: false | { text?: string; blinkRate?: number };
}
export interface TextRevealState { text: string; cursorText: string; cursorVisible: boolean }
let graphemes: Intl.Segmenter | undefined;
/** Characters are grapheme clusters; words are whitespace-separated groups;
 * lines are explicit newlines, not browser-dependent visual wrapping. */
export function segmentText(text: string, unit: TextRevealUnit = 'character'): string[] {
  if (typeof text !== 'string') throw new Error('Reveal text must be a string');
  if (unit === 'character') {
    graphemes ??= new Intl.Segmenter('en', { granularity: 'grapheme' });
    return Array.from(graphemes.segment(text), part => part.segment);
  }
  if (unit === 'whitespace-token') return text.match(/\S+\s*|\s+/gu) ?? [];
  if (unit === 'newline') return (text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/gu) ?? []).filter(Boolean);
  throw new Error('Unknown text reveal unit');
}
export function revealText(text: string, progress: number, unit: TextRevealUnit = 'character'): string {
  if (!Number.isFinite(progress)) throw new Error('Text reveal progress must be finite');
  const parts = segmentText(text, unit), amount = Math.max(0, Math.min(1, progress));
  const count = Math.min(parts.length, Math.floor(parts.length * amount + Number.EPSILON * 8 * parts.length));
  return parts.slice(0, count).join('');
}
/** Progress may come from a keyframed parameter or code. Cursor blinking uses
 * only local MotionHarness seconds; blinkRate is full on/off cycles per second. */
export function textReveal(time: number, options: TextRevealOptions): TextRevealState {
  if (!Number.isFinite(time)) throw new Error('Text reveal time must be finite');
  const cursor = options.cursor || undefined, rate = cursor?.blinkRate ?? 1;
  if (!Number.isFinite(rate) || rate < 0 || cursor?.text !== undefined && typeof cursor.text !== 'string') throw new Error('Invalid text cursor');
  let phase = rate === 0 ? 0 : Math.max(0, time) % (1 / rate) * rate;
  if (Math.abs(phase - .5) < Number.EPSILON * 8) phase = .5;
  if (Math.abs(phase - 1) < Number.EPSILON * 8) phase = 0;
  return {
    text: revealText(options.text, options.progress, options.unit),
    cursorText: cursor?.text ?? '|',
    cursorVisible: Boolean(cursor) && phase < .5,
  };
}
