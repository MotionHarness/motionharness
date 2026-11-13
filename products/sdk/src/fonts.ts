import type { AssetReference } from './authoring-types.js';
import { isAssetReference } from './authoring-values.js';
export interface FontDefinition {
  readonly family: string;
  readonly faces: readonly { readonly asset: AssetReference; readonly weight?: number; readonly style?: 'normal' | 'italic' | 'oblique' }[];
  readonly cssVariable?: `--mh-font-${string}`;
}
/** Static source declaration; Runtime owns registrations, aliases and loading. */
export function defineFont(definition: FontDefinition): FontDefinition {
  if (!definition || typeof definition.family !== 'string' || !definition.family.trim() || !Array.isArray(definition.faces) || !definition.faces.length || definition.cssVariable !== undefined && !/^--mh-font-[a-z][a-z0-9-]*$/.test(definition.cssVariable)) throw new Error('Invalid font family or CSS binding');
  const descriptors = new Set<string>();
  const faces = definition.faces.map(face => {
    const weight = face.weight ?? 400, style = face.style ?? 'normal';
    if (!isAssetReference(face.asset) || face.asset.kind !== 'font' || !Number.isInteger(weight) || weight < 1 || weight > 1000 || !['normal','italic','oblique'].includes(style)) throw new Error('Invalid font face asset, weight or style');
    const key = `${weight}:${style}`;
    if (descriptors.has(key)) throw new Error('Duplicate font weight/style in one family'); descriptors.add(key);
    return Object.freeze({asset:Object.freeze({...face.asset}),weight,style});
  });
  return Object.freeze({family:definition.family.trim(),faces:Object.freeze(faces),...(definition.cssVariable?{cssVariable:definition.cssVariable}:{})});
}
export function normalizeFontDefinitions(definitions: readonly FontDefinition[] = []): FontDefinition[] {
  if (!Array.isArray(definitions)) throw new Error('Fonts must be an array of declarations');
  const fonts = definitions.map(defineFont), families = new Set<string>(), variables = new Set<string>();
  for (const font of fonts) {
    const family = font.family.toLowerCase();
    if (families.has(family) || font.cssVariable && variables.has(font.cssVariable)) throw new Error('Duplicate font family or CSS variable');
    families.add(family); if (font.cssVariable) variables.add(font.cssVariable);
  }
  return fonts;
}
export function fontDefinitionKey(definition: FontDefinition): string {
  const font = defineFont(definition);
  return JSON.stringify([font.family.toLowerCase(),font.cssVariable??'',font.faces.map(face=>[face.asset.$asset,face.weight,face.style]).sort((a,b)=>JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0)]);
}
