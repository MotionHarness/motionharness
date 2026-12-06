/** Legacy (version 1) Standard rows, read only to migrate older projects and
 * packages to {@link AudioLayout}. Rows apply by index to the exact ordered
 * audio declaration the host-issued fingerprint was computed for. */
export interface StandardAudioLayout {
  version: 1;
  audioFingerprint: string;
  rows: readonly (number | null)[];
}

/** Optional metadata is discardable; malformed hints cannot block source use.
 * The native reader additionally checks the opaque host fingerprint against
 * the authored audio before applying these rows. */
export function readStandardAudioLayout(value:unknown,count?:number):StandardAudioLayout|undefined {
  if(!value||typeof value!=='object')return;
  const candidate=value as Partial<StandardAudioLayout>;
  if(candidate.version!==1||typeof candidate.audioFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(candidate.audioFingerprint)||!Array.isArray(candidate.rows))return;
  const rows=candidate.rows;
  if(count!==undefined&&rows.length!==count||rows.some(row=>row!==null&&(!Number.isSafeInteger(row)||row<0||row>=rows.length)))return;
  return {version:1,audioFingerprint:candidate.audioFingerprint,rows:[...rows]};
}
