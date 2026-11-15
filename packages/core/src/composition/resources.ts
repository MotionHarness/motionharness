import {clearAudioProcessingCache} from './audio-stretch.js';
import {decodeAudioOriginal} from './audio-media.js';
import {createGifResource,type GifResource} from "./gif-resource.js";
import {createImagePresentation} from "./image-presentation.js";
import { fontDefinitionKey, normalizeFontDefinitions, type FontDefinition } from "@motionharness/sdk/fonts";
import type { AssetReference } from "@motionharness/sdk";
import { validateStaticSvg } from "./image-original.js";
import { identifyCompositionAsset } from "./assets.js";
import { isAssetReference } from "@motionharness/sdk/values";

export interface CompositionResources {
  prepare(references: readonly AssetReference[], fonts?: readonly FontDefinition[]): Promise<void>;
  url(reference: AssetReference): string;
  mediaDuration(reference:AssetReference):number|undefined;
  audio(reference: AssetReference, stream?:number): Promise<AudioBuffer>;
  isAnimatedImage(reference:AssetReference):boolean;
  imageFrame(image:HTMLImageElement,reference:AssetReference,time:number,loop:boolean,signal:AbortSignal):Promise<void>;
  releaseImage(image:HTMLImageElement):void;
  fontFamily(reference: AssetReference | FontDefinition): string;
  fontCss(families:readonly string[]):Promise<string>;
  fontVariables(fonts: readonly FontDefinition[]): Record<string,string>;
  retain(references: readonly AssetReference[], fonts?: readonly FontDefinition[]): void;
  dispose(): void;
}
/** Each Scene owns its blob URLs, decoded images and font registrations. */
export function createCompositionResources(resolve: (reference: AssetReference) => string): CompositionResources {
  const scope = crypto.randomUUID().replaceAll("-", "");
  const abort = new AbortController();
  const pending = new Map<string, Promise<void>>();
  const audio = new Map<string, Promise<AudioBuffer>>();
  const audioSizes=new Map<string,number>();let audioBytes=0;
  const audioBudget=128*1024*1024;
  const dropAudio=(key:string)=>{audio.delete(key);audioBytes-=audioSizes.get(key)??0;audioSizes.delete(key);};
  const loading = new Set<string>();
  const entries = new Map<string, { reference: AssetReference; url: string; embedded?: Promise<string>; face?: FontFace; image?: HTMLImageElement; video?: HTMLVideoElement; gif?:GifResource }>();
  const presentation=createImagePresentation(reference=>entry(reference).gif,abort.signal);
  const fontGroups = new Map<string, { family: string; faces: FontFace[]; definition:FontDefinition }>();
  const fontPending = new Map<string, Promise<void>>();
  const fontLoadingAssets = new Map<string,number>();
  let nextFamily = 0;
  let disposed = false;
  const active = () => { if (disposed) throw new Error("Composition resources have been disposed"); };
  const family = (reference: AssetReference) => `mh-${scope}-${reference.$asset}`;
  async function prepare(reference: AssetReference) {
    active();
    if (!isAssetReference(reference)) throw new Error("Invalid asset reference");
    const response = await fetch(resolve(reference), { signal: abort.signal });
    if (!response.ok) throw new Error(`Original unavailable: ${reference.name} (${response.status})`);
    const bytes = await response.arrayBuffer();
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(value => value.toString(16).padStart(2, "0")).join("");
    if (hash !== reference.$asset) throw new Error(`Original content changed: ${reference.name}`);
    active();
    const identified = identifyCompositionAsset(new Uint8Array(bytes));
    if (identified.kind !== reference.kind) throw new Error(`Original kind differs: ${reference.name}`);
    if (identified.mime === "image/svg+xml") validateStaticSvg(bytes);
    let gif:GifResource|undefined;let blob:Blob;
    try{if(identified.mime==='image/gif'){gif=await createGifResource(bytes,abort.signal);blob=await gif.poster(abort.signal);}else blob=new Blob([bytes],{type:identified.mime});}catch(error){gif?.dispose();throw error;}
    active();
    const url = URL.createObjectURL(blob);
    const entry: { reference: AssetReference; url: string; embedded?: Promise<string>; face?: FontFace; image?: HTMLImageElement; video?: HTMLVideoElement; gif?:GifResource } = { reference, url, gif };
    entries.set(reference.$asset, entry);
    try {
      if (reference.kind === "font") {
        entry.face = new FontFace(family(reference), bytes);
        await entry.face.load(); active(); document.fonts.add(entry.face);
      } else if (reference.kind === "video") {
        const video = document.createElement("video"); entry.video = video; video.muted = true; video.preload = "auto";
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => done(new Error(`Video metadata timed out: ${reference.name}`)), 15000);
          const loaded = () => done(); const failed = () => done(new Error(`Video cannot be decoded: ${reference.name}`));
          const cancelled = () => done(abort.signal.reason);
          const done = (error?: unknown) => { clearTimeout(timer); video.removeEventListener("loadeddata", loaded); video.removeEventListener("error", failed); abort.signal.removeEventListener("abort", cancelled); error ? reject(error) : resolve(); };
          video.addEventListener("loadeddata", loaded, { once: true }); video.addEventListener("error", failed, { once: true }); abort.signal.addEventListener("abort", cancelled, { once: true }); video.src = url; video.load();
        });
        active(); video.pause();
      } else if (reference.kind !== 'audio') {
        entry.image = new Image(); entry.image.src = url;
        await entry.image.decode(); active();
      }
    } catch (error) {
      entry.gif?.dispose();URL.revokeObjectURL(url); if (entry.face) document.fonts.delete(entry.face); if (entry.video) { entry.video.removeAttribute("src"); entry.video.load(); }
      entries.delete(reference.$asset); throw error;
    }
  }
  function entry(reference: AssetReference) {
    active();
    const value = entries.get(reference.$asset);
    if (!value || value.reference.kind !== reference.kind) throw new Error(`Asset is not prepared: ${reference.name}`);
    return value;
  }
  async function prepareFont(definition: FontDefinition) {
    const key = fontDefinitionKey(definition);
    let work = fontPending.get(key);
    if (!work) {
      work = (async () => {
        const alias = `mh-${scope}-family-${nextFamily++}`;
        const faces: FontFace[] = [];
        for (const face of definition.faces) fontLoadingAssets.set(face.asset.$asset,(fontLoadingAssets.get(face.asset.$asset)??0)+1);
        try {
          for (const face of definition.faces) {
            const source = entry(face.asset);
            const registered = new FontFace(alias, `url("${source.url}")`, { weight:String(face.weight??400),style:face.style??'normal' });
            faces.push(registered);
          }
          await Promise.all(faces.map(face=>face.load())); active();
          for (const face of faces) document.fonts.add(face);
          fontGroups.set(key,{family:alias,faces,definition});
        } catch (error) { for (const face of faces) document.fonts.delete(face); throw error; }
        finally { for (const face of definition.faces) { const count=(fontLoadingAssets.get(face.asset.$asset)??1)-1; if(count)fontLoadingAssets.set(face.asset.$asset,count);else fontLoadingAssets.delete(face.asset.$asset); } }
      })().catch(error=>{fontPending.delete(key);throw error;});
      fontPending.set(key,work);
    }
    await work;
  }
  function declaredFamily(definition: FontDefinition) {
    active(); const group = fontGroups.get(fontDefinitionKey(definition));
    if (!group) throw new Error(`Font family is not prepared or declared: ${definition.family}`);
    return group.family;
  }
  const resources:CompositionResources = {
    async prepare(references, definitions = []) {
      active();
      const fonts = normalizeFontDefinitions(definitions);
      const allReferences = [...references,...fonts.flatMap(font=>font.faces.map(face=>face.asset))];
      await Promise.all(allReferences.map(reference => {
        let work = pending.get(reference.$asset);
        if (!work) { loading.add(reference.$asset); work = prepare(reference).catch(error => { pending.delete(reference.$asset); throw error; }).finally(() => loading.delete(reference.$asset)); pending.set(reference.$asset, work); }
        return work;
      }));
      await Promise.all(fonts.map(prepareFont));
      active();
    },
    url(reference) { return entry(reference).url; },
    mediaDuration(reference){return entry(reference).video?.duration;},
    audio(reference,stream=0) {
      if(reference.kind!=='audio' && reference.kind!=='video')throw new Error('Expected an audio or video original');
      const key=`${reference.$asset}:${stream}`;let work=audio.get(key);if(work){audio.delete(key);audio.set(key,work);}
      if(!work){
        work=(async()=>{
          const response=await fetch(entry(reference).url,{signal:abort.signal});
          const bytes=await response.arrayBuffer();active();
          const decoded=await decodeAudioOriginal(bytes,stream,abort.signal);active();
          if(decoded.numberOfChannels>2)throw new Error('Audio currently supports mono or stereo originals');
          const size=decoded.length*decoded.numberOfChannels*4;
          if(audio.get(key)===work){
            audioSizes.set(key,size);audioBytes+=size;
            for(const oldest of audio.keys()){if(audioBytes<=audioBudget)break;if(audioSizes.has(oldest))dropAudio(oldest);}
          }
          return decoded;
        })().catch(error=>{if(audio.get(key)===work)dropAudio(key);throw error;});
        audio.set(key,work);
      }
      return work;
    },
    isAnimatedImage(reference){return (entry(reference).gif?.timing.ends.length??0)>1;},
    imageFrame:(image,reference,time,loop,signal)=>presentation.present(image,reference,time,loop,signal),
    releaseImage:image=>presentation.release(image),
    fontFamily(reference) { if ("faces" in reference) return declaredFamily(reference); if (reference.kind !== "font") throw new Error("Expected a font reference"); entry(reference); return family(reference); },
    async fontCss(families) {
      active();const requested=new Set(families),rules:string[]=[];
      const encode=(reference:AssetReference)=>{const resource=entry(reference);return resource.embedded??=(async()=>{const blob=await(await fetch(entry(reference).url,{signal:abort.signal})).blob();return await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('Font embedding failed'));reader.readAsDataURL(blob);});})().catch(error=>{resource.embedded=undefined;throw error;});};
      for(const value of entries.values())if(value.reference.kind==='font'&&requested.has(family(value.reference)))rules.push(`@font-face{font-family:"${family(value.reference)}";src:url("${await encode(value.reference)}");font-weight:400;font-style:normal;}`);
      for(const group of fontGroups.values())if(requested.has(group.family))for(const face of group.definition.faces)rules.push(`@font-face{font-family:"${group.family}";src:url("${await encode(face.asset)}");font-weight:${face.weight??400};font-style:${face.style??'normal'};}`);
      active();return rules.join('\n');
    },
    fontVariables(fonts) { return Object.fromEntries(normalizeFontDefinitions(fonts).filter(font=>font.cssVariable).map(font=>[font.cssVariable!,declaredFamily(font)])); },
    retain(references, definitions = []) {
      active(); const fonts = normalizeFontDefinitions(definitions), fontKeys = new Set(fonts.map(fontDefinitionKey));
      for (const [key,group] of fontGroups) if (!fontKeys.has(key)) { for (const face of group.faces) document.fonts.delete(face); fontGroups.delete(key); fontPending.delete(key); }
      const retained = new Set([...references,...fonts.flatMap(font=>font.faces.map(face=>face.asset))].map(reference => reference.$asset));
      presentation.retain(retained);
      for (const [hash, entry] of entries) {
        if (retained.has(hash) || loading.has(hash) || fontLoadingAssets.has(hash)) continue;
        if (entry.face) document.fonts.delete(entry.face); if (entry.image) entry.image.src = ""; if (entry.video) { entry.video.pause(); entry.video.removeAttribute("src"); entry.video.load(); }
        entry.gif?.dispose();URL.revokeObjectURL(entry.url); entries.delete(hash); pending.delete(hash);for(const key of audio.keys())if(key.startsWith(`${hash}:`))dropAudio(key);
      }
    },
    dispose() {
      if (disposed) return; disposed = true;clearAudioProcessingCache(resources); abort.abort();presentation.dispose();
      for (const entry of entries.values()) { entry.gif?.dispose(); if (entry.face) document.fonts.delete(entry.face); if (entry.image) entry.image.src = ""; if (entry.video) { entry.video.pause(); entry.video.removeAttribute("src"); entry.video.load(); } URL.revokeObjectURL(entry.url); }
      for (const group of fontGroups.values()) for (const face of group.faces) document.fonts.delete(face);
      fontGroups.clear(); fontPending.clear(); entries.clear(); pending.clear();audio.clear();audioSizes.clear();audioBytes=0;
    },
  };
  return resources;
}
