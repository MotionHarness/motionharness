import { mountExportSurface } from './export-surface.js';
import { createRoot } from "react-dom/client";
import type { AssetReference, Composition, CompositionSchema } from "@motionharness/sdk";
import type { CompositionDocument } from "@motionharness/core/composition";
import { createCompositionFrameScope } from "@motionharness/core/composition-frames";
import { createCompositionResources } from "@motionharness/core/composition-resources";
import {createCompositionAudio,hasCompositionAudio} from '@motionharness/core/composition-audio';

import { mountExportHost } from './export-runner.js';
export async function mountCompositionHost(options: { composition: Composition<any>; schema: CompositionSchema; buildId:string }) {
  const api = document.querySelector<HTMLMetaElement>('meta[name="mh-api"]')!.content;
  const frames=createCompositionFrameScope(), resources=createCompositionResources(reference=>`${api}/assets/${reference.$asset}`);
  const audioInputs=new Set<string>();
  const root=createRoot(document.getElementById('root')!);
  let disposed=false;
  return mountExportHost<CompositionDocument,CompositionSchema>({
    validate(snapshot) { if(snapshot.buildId!==options.buildId||JSON.stringify(snapshot.schema)!==JSON.stringify(options.schema))throw new Error('Export code and data contract differ'); },
    async surface(snapshot, signal) {
      const entry=document.querySelector<HTMLScriptElement>('script[type="module"][src]')!.src;
      const source={entry:new URL('frame.js',entry).href,styles:[...document.querySelectorAll<HTMLLinkElement>('link[data-mh-style]')].map(link=>link.href),imports:JSON.parse(document.querySelector('script[type="importmap"]')!.textContent!).imports,assets:snapshot.sourceAssets,assetUrl:(reference:AssetReference)=>new URL(`${api}/assets/${reference.$asset}`,location.href).href};
      return mountExportSurface(root,{schema:options.schema,buildId:options.buildId,source,document:snapshot.document,request:snapshot.request,frames,signal});
    },
    async audio(snapshot,blockSamples) {
      if(!hasCompositionAudio(snapshot.document,snapshot.schema))return;
      // The mixer resolves visibility, mute and linked video ownership. Prepare
      // originals only when it actually asks for their sound, including video duration.
      const mix=createCompositionAudio(snapshot.document,snapshot.schema,{
        async audio(reference,stream) {
          audioInputs.add(reference.$asset);
          await resources.prepare([reference]);
          return resources.audio(reference,stream);
        },
        mediaDuration:reference=>resources.mediaDuration(reference),
      },{composition:options.composition,sampleRate:48000,range:snapshot.request.format==='wav'
        ? {start:snapshot.request.start,duration:snapshot.request.duration,blockSamples} : undefined});
      return mix.instanceIds.length?mix:undefined;
    },
    audioInputs:()=>[...audioInputs],
    async dispose() { if(disposed)return;disposed=true;root.unmount();try{await frames.dispose();}finally{resources.dispose();} },
  });
}
