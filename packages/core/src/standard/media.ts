import type {StandardMedia} from '@motionharness/sdk/standard';
/** Optional helpers load existing media preparation only when requested. */
export function createStandardMedia(signal:AbortSignal):StandardMedia {
  const videos=new Set<HTMLVideoElement>(),urls=new Set<string>();
  signal.addEventListener('abort',()=>{for(const video of videos){video.pause();video.removeAttribute('src');video.load();}videos.clear();for(const url of urls)URL.revokeObjectURL(url);urls.clear();},{once:true});
  return {async video(src){
    const {prepareMhVideoFrame}=await import('../runtime/media-frame.js');
    signal.throwIfAborted();const response=await fetch(src,{signal});if(!response.ok)throw new Error(`Video unavailable: ${src}`);const blob=await response.blob();signal.throwIfAborted();const url=URL.createObjectURL(blob);urls.add(url);const element=document.createElement('video');element.muted=true;element.preload='auto';element.playsInline=true;element.src=url;videos.add(element);element.load();
    return {element,async prepareFrame(time){await prepareMhVideoFrame(element,time,{signal,timeoutMs:15000});}};
  }};
}
