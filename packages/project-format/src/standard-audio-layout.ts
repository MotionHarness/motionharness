export interface StandardAudioLayout {
  version: 1;
  audioFingerprint: string;
  rows: readonly (number | null)[];
}

export function readStandardAudioLayout(value:unknown,count?:number):StandardAudioLayout|undefined {
  if(!value||typeof value!=='object')return;
  const candidate=value as Partial<StandardAudioLayout>;
  if(candidate.version!==1||typeof candidate.audioFingerprint!=='string'||!/^[a-f0-9]{64}$/.test(candidate.audioFingerprint)||!Array.isArray(candidate.rows))return;
  const rows=candidate.rows;
  if(count!==undefined&&rows.length!==count||rows.some(row=>row!==null&&(!Number.isSafeInteger(row)||row<0||row>=rows.length)))return;
  return {version:1,audioFingerprint:candidate.audioFingerprint,rows:[...rows]};
}
