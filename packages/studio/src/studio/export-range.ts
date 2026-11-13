export interface ExportRange { start: number; end: number }

/** Input drafts may be empty or invalid; never coerce them into a new selection. */
export function readExportRange(start: string, duration: string, total: number): ExportRange | undefined {
  if (!start.trim() || !duration.trim()) return;
  const from = Number(start), length = Number(duration), end = from + length;
  if (!Number.isFinite(from) || !Number.isFinite(length) || from < 0 || length <= 0 || end <= from || from >= total || end > total + 1e-8) return;
  return { start: from, end: Math.min(total, end) };
}

export function exportTime(value: number) { return Number(value.toPrecision(15)); }

/** Keep typed decimal precision when converting endpoints to a duration. */
export function exportDurationFromInputs(start: string, end: string): string {
  if (!start.trim() || !end.trim() || !Number.isFinite(Number(start)) || !Number.isFinite(Number(end))) return '';
  const decimalPlaces = (value: string) => {
    const [coefficient, exponent = '0'] = value.toLowerCase().split('e');
    return Math.max(0, (coefficient.split('.')[1]?.length ?? 0) - Number(exponent));
  };
  const precision = Math.max(decimalPlaces(start), decimalPlaces(end));
  const difference = Number(end) - Number(start);
  return String(precision <= 100 ? Number(difference.toFixed(precision)) : exportTime(difference));
}

/** Select a bounded export sample; omitting time selects the last sample before the exclusive end. */
export function exportSampleTime(range: ExportRange, fps: number, time = range.end) {
  const frameDuration = 1 / fps;
  const frames = Math.max(1, Math.ceil((range.end - range.start) / frameDuration - 1e-8));
  // Invalid FPS drafts still go to host validation, but must not break the preview.
  if (!Number.isFinite(frameDuration) || !Number.isSafeInteger(frames)) return range.start;
  const index = Math.max(0, Math.min(frames - 1, Math.floor((time - range.start) / frameDuration + 1e-8)));
  return range.start + index * frameDuration;
}
