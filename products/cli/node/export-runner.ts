import type { RenderRequest } from '@motionharness/sdk/host/render';
import type { AssetReference } from '@motionharness/sdk';
import type { CompositionAudio } from '@motionharness/core/composition-audio';
export interface ExportSnapshot<D,S> {
  document:D; schema:S; sourceAssets:AssetReference[]; buildId:string; generation:string; styles:string[];
  request:RenderRequest; recordPerformance?:boolean; captureConcurrency:number; captureQueueDepth:number;
}
interface ExportHost<D,S> {
  validate(snapshot:ExportSnapshot<D,S>):void;
  surface(snapshot:ExportSnapshot<D,S>,signal:AbortSignal):Promise<(time:number)=>Promise<Record<string,number>>>;
  audio(snapshot:ExportSnapshot<D,S>,blockSamples:number):Promise<CompositionAudio|undefined>;
  audioInputs?():string[];
  dispose():Promise<void>;
}
export async function mountExportHost<D,S>(options: ExportHost<D,S>) {
  const api = document.querySelector<HTMLMetaElement>('meta[name="mh-api"]')!.content;
  const id = document.querySelector<HTMLMetaElement>('meta[name="mh-export"]')!.content;
  const runner = document.querySelector<HTMLMetaElement>('meta[name="mh-runner"]')!.content;
  const response = await fetch(`${api}/exports/${id}/snapshot?runner=${runner}`);
  const snapshot = await response.json() as ExportSnapshot<D,S> & { error?: string };
  if (!response.ok) throw new Error(snapshot.error || 'Export snapshot unavailable');
  if (snapshot.request.alpha === 'straight') document.body.style.background = 'transparent';
  const controller = new AbortController();
  let validated=false;
  const validate=()=>{if(!validated){options.validate(snapshot);validated=true;}};
  const prepare = async () => { validate(); return options.surface(snapshot, controller.signal); };
  let surface: ReturnType<typeof prepare> | undefined;
  (window as unknown as { __mhExportFrame: (time: number) => Promise<Record<string, number>> }).__mhExportFrame = async time => {
    if (!Number.isFinite(time) || time < 0) throw new Error('Frame time must be finite and non-negative');
    return (await (surface ??= prepare()))(time);
  };
  let audio: CompositionAudio | undefined;
  (window as unknown as { __mhExportAudio: (offset: number, count: number) => Promise<{pcm:string|null;inputs?:string[]}> }).__mhExportAudio = async (offset, count) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(count) || count < 1 || count > 48000) throw new Error('Invalid audio sample block');
    validate();
    audio ??= await options.audio(snapshot,count);
    const inputs=()=>offset===0&&snapshot.request.format==='wav'?options.audioInputs?.():undefined;
    if (!audio) return {pcm:null,inputs:inputs()};
    const chunk = await audio.render(snapshot.request.start + offset / 48000, count / 48000, controller.signal);
    if (chunk.channels.length !== 2 || chunk.channels.some(channel => channel.length !== count)) throw new Error('Audio mixer returned an incomplete sample block');
    const bytes = new Uint8Array(count * 8), view = new DataView(bytes.buffer);
    for (let sample = 0; sample < count; sample++) for (let channel = 0; channel < 2; channel++) view.setFloat32((sample * 2 + channel) * 4, chunk.channels[channel][sample], true);
    let binary = ''; for (let at = 0; at < bytes.length; at += 8192) binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
    return {pcm:btoa(binary),inputs:inputs()};
  };
  let disposed = false;
  const dispose = async () => {
    if (disposed) return; disposed = true; controller.abort(); await options.dispose();
  };
  (window as unknown as { __mhExportDispose: () => Promise<void> }).__mhExportDispose = dispose;
  window.addEventListener('pagehide', () => { void dispose().catch(() => {}); }, { once: true });
}
