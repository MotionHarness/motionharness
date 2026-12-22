import type { StandardConfig, StandardAudioLayout, AudioLayout } from '@motionharness/project-format';
import type { StandardValues, Viewport3DPose } from '@motionharness/sdk/standard';
import { equalStandardValues, snapshotStandardValues } from './values.js';
import type { Viewport3DReceipt } from './preview-protocol.js';
export interface StandardState {
  standardAudioMutable?:boolean;
  audioLayout?:AudioLayout|null;
  standardAudioLayout?:StandardAudioLayout|null;
  projectType: 'standard'; schema: StandardConfig; buildId: string; generation: string; styles: string[];
  document: { revision: number; title?: string; settings: {width:number;height:number;duration:number;fps:number}; audio: unknown[]; values?: StandardValues; followDefaults?: string[]; markerTypes?:Record<string,string>; timeMarkers?: Record<string,any> };
  sourceCurrent: boolean; preparing?: boolean; error?: string; export?: any; history?: any; historyOperation?: any;
  [key: string]: any;
}
type StandardFrameElement = HTMLIFrameElement & { __mhInitialValues?: StandardValues };
type FrameWindow = Window & { __mhMount?: Promise<unknown>; __mhStandard?: {prepareFrame(time:number,nativeVideoPlaying?:boolean,values?:StandardValues,view3d?:Viewport3DPose|null):Promise<void>;view3d?():Viewport3DReceipt|undefined;stopNativeVideo():void;dispose():Promise<void>} };
function bounded<T>(work:Promise<T>,milliseconds:number,message:string):Promise<T> {
  let timer:ReturnType<typeof setTimeout>;
  return Promise.race([work,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),milliseconds);})]).finally(()=>clearTimeout(timer));
}
const escape = (text: string) => text.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');

export function createStandardViewport(container: HTMLElement, base: string, state: StandardState, target?: {width:number;height:number;pixelRatio?:number}, doubleBuffered = false, drawingPixelRatio?: number) {
  if (drawingPixelRatio !== undefined && (!Number.isFinite(drawingPixelRatio) || drawingPixelRatio <= 0)) throw new Error('Drawing pixel ratio must be positive');
  const {width,height} = state.document.settings;
  const surface = document.createElement('div'); surface.dataset.mhViewport = '';
  Object.assign(surface.style, {position:'relative',width:`${target?.width??width}px`,height:`${target?.height??height}px`,overflow:'hidden'});
  container.append(surface);
  let front = -1, disposed = false, busy = false;
  let latestView3D: Viewport3DReceipt | undefined;
  let latestValues: StandardValues | undefined = state.document.values !== undefined ? snapshotStandardValues(state.document.values) : undefined;
  const buffers: Array<{element:StandardFrameElement;ready:Promise<FrameWindow>;cancelReady():void;syncedValues:StandardValues|undefined}|undefined> = [];
  const ratio = target ? target.pixelRatio??Math.max(target.width/width,target.height/height) : drawingPixelRatio??devicePixelRatio;
  const create = (index:number) => {
    const element = document.createElement('iframe') as StandardFrameElement; element.title = 'Standard scene';
    Object.assign(element.style, {position:'absolute',left:'0',top:'0',width:`${width}px`,height:`${height}px`,border:'0',opacity:'0',pointerEvents:'none',transformOrigin:'0 0',transform:`scale(${target?target.width/width:1},${target?target.height/height:1})`});
    const entry = new URL(`${base}/build/${state.generation}/frame.js`,location.href).href;
    const initialValues = latestValues;
    if (initialValues !== undefined) element.__mhInitialValues = initialValues;
    let cancelReady=()=>{};
    const ready = new Promise<FrameWindow>((resolve,reject) => {
      const timer = setTimeout(() => reject(new Error('Scene initialization timed out')),30000);
      cancelReady=()=>{clearTimeout(timer);reject(new Error('Viewport was disposed'));};
      element.onload = () => {
        const frame = element.contentWindow as FrameWindow;
        Promise.resolve(frame.__mhMount).then(() => {
          if (!frame.__mhStandard) throw new Error('Scene did not initialize');
          if (disposed) { void frame.__mhStandard.dispose(); throw new Error('Viewport was disposed'); }
          resolve(frame);
        },reject).catch(reject).finally(()=>clearTimeout(timer));
      };
      element.onerror = () => {clearTimeout(timer); reject(new Error('Scene failed to load'));};
    });
    element.srcdoc = `<!doctype html><meta charset="utf-8"><meta name="mh-pixel-ratio" content="${ratio}">${state.styles.map(path=>`<link rel="stylesheet" href="${escape(new URL(`${base}/build/${state.generation}/${path}`,location.href).href)}">`).join('')}<style>html,body{width:100%;height:100%;margin:0;background:transparent;overflow:hidden}</style><div id="root"></div><script type="module" src="${escape(entry)}"></script>`;
    surface.append(element); const buffer = {element,ready,cancelReady,syncedValues:initialValues}; ready.catch(()=>{}); buffers[index]=buffer; return buffer;
  };
  return {
    element:surface,
    stopNativeVideo() {
      for (const buffer of buffers) (buffer?.element.contentWindow as FrameWindow | null)?.__mhStandard?.stopNativeVideo?.();
    },
    readView3D() {
      return latestView3D;
    },
    async prepareFrame(time:number, current:()=>boolean = ()=>true, nativeVideoPlaying = false, values?:StandardValues, view3d?:Viewport3DPose|null) {
      if(disposed) throw new Error('Viewport was disposed');
      if(busy) throw new Error('Viewport preparation must be serialized');
      if (values !== undefined) {
        const nextValues = snapshotStandardValues(values);
        if (latestValues === undefined || (nextValues !== latestValues && !equalStandardValues(nextValues, latestValues))) {
          latestValues = nextValues;
        }
      }
      const frameValues = latestValues;
      busy=true;
      const back = doubleBuffered&&front===0?1:0, buffer=buffers[back]??create(back);
      try {
        const frame=await buffer.ready;
        if (disposed || !current()) return false;
        const playNative = nativeVideoPlaying && !doubleBuffered;
        const needsValues = frameValues !== undefined && frameValues !== buffer.syncedValues;
        await bounded(
          view3d !== undefined
            ? frame.__mhStandard!.prepareFrame(time, playNative, needsValues ? frameValues : undefined, view3d)
            : needsValues
              ? frame.__mhStandard!.prepareFrame(time, playNative, frameValues)
              : frame.__mhStandard!.prepareFrame(time, playNative),
          20000,
          'Scene frame preparation timed out',
        );
        if (needsValues) buffer.syncedValues = frameValues;
        if(disposed || !current()) return false;
        latestView3D = frame.__mhStandard!.view3d?.();
        buffer.element.style.opacity='1';
        if(front>=0 && buffers[front]!==buffer) buffers[front]!.element.style.opacity='0';
        front=back;
        return true;
      } catch(error) {
        buffers[back]=undefined;
        if(front===back)front=-1;
        delete buffer.element.__mhInitialValues;
        const frame=buffer.element.contentWindow as FrameWindow|null;
        if(frame?.__mhStandard)void frame.__mhStandard.dispose().catch(()=>{});
        buffer.element.remove();
        throw error;
      } finally {busy=false;}
    },
    async dispose() {
      if(disposed)return;disposed=true;
      await Promise.all(buffers.map(async buffer=>{if(!buffer)return;buffer.cancelReady();delete buffer.element.__mhInitialValues;try{const frame=buffer.element.contentWindow as FrameWindow|null;if(frame?.__mhStandard)await bounded(frame.__mhStandard.dispose(),2000,'Scene cleanup timed out');}catch{}finally{buffer.element.remove();}}));
      surface.remove();
    },
  };
}
