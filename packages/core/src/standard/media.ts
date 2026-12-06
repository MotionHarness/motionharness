import type {StandardMedia} from '@motionharness/sdk/standard';

export interface StandardNativeVideoFrame {time: number; signal: AbortSignal}
/** Optional helpers load existing media preparation only when requested. */
export function createStandardMedia(signal:AbortSignal, readNativeFrame:()=>StandardNativeVideoFrame|undefined):StandardMedia & {stopNativeVideo():void} {
  const videos=new Set<HTMLVideoElement>(),urls=new Set<string>();
  signal.addEventListener('abort',()=>{for(const video of videos){video.pause();video.removeAttribute('src');video.load();}videos.clear();for(const url of urls)URL.revokeObjectURL(url);urls.clear();},{once:true});
  let stopNativeVideo: ((video: HTMLVideoElement) => void) | undefined;
  return {stopNativeVideo(){for(const video of videos)stopNativeVideo?.(video);},async video(src){
    const {preparePreviewVideo,stopNativeVideoPreview}=await import('../runtime/native-video-preview.js');
    stopNativeVideo = stopNativeVideoPreview;
    signal.throwIfAborted();const response=await fetch(src,{signal});if(!response.ok)throw new Error(`Video unavailable: ${src}`);const blob=await response.blob();signal.throwIfAborted();const url=URL.createObjectURL(blob);urls.add(url);const element=document.createElement('video');element.muted=true;element.preload='auto';element.playsInline=true;element.src=url;videos.add(element);element.load();
    return {element,async prepareFrame(time){
      const frame = readNativeFrame();
      const frameSignal = frame ? AbortSignal.any([signal,frame.signal]) : signal;
      await preparePreviewVideo(element,time,frame?.time,{signal:frameSignal,timeoutMs:15000});
    }};
  }};
}
