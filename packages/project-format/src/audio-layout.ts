/** Studio's remembered display row for one sound. `key` identifies the sound
 * within its project type: a Pro owner and instance ID, or a Standard content
 * hash. `source` names the original so an edited Standard reference can still
 * be recognised. Rows never affect playback, export or authored data. */
export interface AudioLayoutClip {
  key: string;
  row: number;
  source?: string;
}

/** Optional editor metadata shared by Standard and Pro projects. */
export interface AudioLayout {
  version: 2;
  clips: readonly AudioLayoutClip[];
}

export const audioLayoutLimits = { clips: 10000, rows: 10000, text: 256 } as const;

const text = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= audioLayoutLimits.text;

/** Discardable metadata: anything malformed is ignored rather than blocking the
 * project. The native host applies the same structural rules. */
export function readAudioLayout(value: unknown): AudioLayout | undefined {
  if (!value || typeof value !== 'object') return;
  const candidate = value as Partial<AudioLayout>;
  if (candidate.version !== 2 || !Array.isArray(candidate.clips) || candidate.clips.length > audioLayoutLimits.clips) return;
  const keys = new Set<string>(), clips: AudioLayoutClip[] = [];
  for (const item of candidate.clips as unknown[]) {
    if (!item || typeof item !== 'object') return;
    const {key, row, source} = item as Partial<AudioLayoutClip>;
    if (!text(key) || keys.has(key!) || !Number.isSafeInteger(row) || row! < 0 || row! >= audioLayoutLimits.rows || (source !== undefined && !text(source))) return;
    keys.add(key!);
    clips.push(source === undefined ? {key: key!, row: row!} : {key: key!, row: row!, source});
  }
  return {version: 2, clips};
}
