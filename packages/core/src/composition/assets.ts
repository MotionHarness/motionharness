import { effectAssetReferences, type EffectInstance } from "@motionharness/sdk/effects";
import type { AssetKind, AssetReference, CompositionSchema } from "@motionharness/sdk";
import type { CompositionDocument } from "./document.js";

/** Read declared track handlers, never text that happens to occur in mdat. */
function isoTrackKinds(bytes:Uint8Array){
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let audio=false,video=false;
 const visit=(from:number,end:number,depth:number)=>{for(let at=from;at+8<=end;){let size=view.getUint32(at),header=8;const type=String.fromCharCode(...bytes.subarray(at+4,at+8));
  if(size===1){if(at+16>end)throw new Error('Truncated ISO media box');size=Number(view.getBigUint64(at+8));header=16;}else if(size===0)size=end-at;
  if(!Number.isSafeInteger(size)||size<header||size>end-at)throw new Error('Invalid ISO media box size');
  if(type==='hdlr'&&depth===3&&size>=header+12){const handler=String.fromCharCode(...bytes.subarray(at+header+8,at+header+12));audio||=handler==='soun';video||=handler==='vide';}
  if(type===(['moov','trak','mdia'] as const)[depth])visit(at+header,at+size,depth+1);at+=size;
 }};visit(0,bytes.length,0);return {audio,video};
}
export function identifyCompositionAsset(bytes: Uint8Array): { kind: AssetKind; mime: string } {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  const text = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (text(0,4)==='RIFF' && text(8,4)==='WAVE') return {kind:'audio',mime:'audio/wav'};
  if (bytes.length>=7 && bytes[0]===255 && (bytes[1]&0xf6)===0xf0) return {kind:'audio',mime:'audio/aac'};
  if (text(0,3)==='ID3' || bytes.length>=4 && bytes[0]===255 && (bytes[1]&0xe0)===0xe0) return {kind:'audio',mime:'audio/mpeg'};
  if (bytes.length >= 24 && starts(137, 80, 78, 71, 13, 10, 26, 10)) return { kind: "image", mime: "image/png" };
  if (bytes.length >= 4 && starts(255, 216, 255)) return { kind: "image", mime: "image/jpeg" };
  if (text(0, 4) === "RIFF" && text(8, 4) === "WEBP") return { kind: "image", mime: "image/webp" };
  if (bytes.length >= 13 && ["GIF87a", "GIF89a"].includes(text(0, 6))) return { kind: "image", mime: "image/gif" };
  if (bytes.length >= 16 && text(4, 4) === "ftyp") {
    const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
    if (size < 16 || size > bytes.length || size % 4) throw new Error("Invalid ISO media file-type box");
    const brands = [text(8, 4)];
    for (let offset = 16; offset < size; offset += 4) brands.push(text(offset, 4));
    if (brands.some(brand => brand === "avif" || brand === "avis")) return { kind: "image", mime: "image/avif" };
    const tracks=isoTrackKinds(bytes);
    if(tracks.video)return {kind:'video',mime:'video/mp4'};
    if(tracks.audio||brands.some(brand=>brand==='M4A '||brand==='M4B '))return {kind:'audio',mime:'audio/mp4'};
    if (brands.some(brand => /^(?:isom|iso[2-9]|mp4[12]|avc1|dash|M4V |qt  )$/.test(brand))) return { kind: "video", mime: "video/mp4" };
    throw new Error("Unsupported ISO media brand");
  }
  // Sniff the root rather than relying on a filename. XML validity and static
  // resource policy are checked by the browser before any SVG becomes visible.
  const prefix = new TextDecoder().decode(bytes.subarray(0, 65536)).replace(/^\uFEFF/, "")
    .replace(/^\s*<\?xml[\s\S]*?\?>/, "").replace(/^(?:\s*<!--[\s\S]*?-->)*\s*/, "");
  if (/^<svg(?:\s|>)/.test(prefix)) return { kind: "image", mime: "image/svg+xml" };
  if (text(0, 4) === "wOF2") return { kind: "font", mime: "font/woff2" };
  if (text(0, 4) === "wOFF") return { kind: "font", mime: "font/woff" };
  if (text(0, 4) === "OTTO") return { kind: "font", mime: "font/otf" };
  if (bytes.length >= 12 && (starts(0, 1, 0, 0) || text(0, 4) === "true")) return { kind: "font", mime: "font/ttf" };
  if (starts(26, 69, 223, 163)) return { kind: "video", mime: "video/webm" };
  throw new Error("Unsupported original: expected PNG, JPEG, WebP, SVG, GIF, AVIF, WOFF/WOFF2, TTF, OTF, MP4, WebM, WAV, MP3 or M4A/AAC");
}
/** Interpret asset references by their declared fields, never by scanning arbitrary JSON. */
export function compositionAssetReferences(document: CompositionDocument, schema: CompositionSchema, sourceAssets: readonly AssetReference[] = []): AssetReference[] {
  const references = new Map(sourceAssets.map(asset => [asset.$asset, asset]));
  for (const font of schema.fonts ?? []) for (const face of font.faces) references.set(face.asset.$asset, face.asset);
  for (const instance of Object.values(document.instances)) {
    for (const [name, parameter] of Object.entries(schema.components[instance.componentId].parameters)) {
      if(parameter.kind==="effects")for(const reference of effectAssetReferences(instance.values[name] as EffectInstance[]))references.set(reference.$asset,reference);
      if (parameter.kind !== "asset") continue;
      const reference = instance.values[name] as AssetReference | null;
      if (!reference) continue;
      references.set(reference.$asset, reference);
    }
  }
  return [...references.values()];
}
