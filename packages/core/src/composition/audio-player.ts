import {createFrameAudioPlayback} from './audio-preview-player.js';
import type {CompositionAudio,AudioChunk} from './audio.js';
export {nextPreviewFrameTime} from './audio-preview-player.js';
// Browsers may leave resume() pending until a real gesture. Never let that
// suspend the transport or keep a cancelled start alive indefinitely.
async function resumeAudio(context:AudioContext,signal:AbortSignal,pending?:Promise<void>){
  await new Promise<void>((resolve,reject)=>{
    let timeout:ReturnType<typeof setTimeout>|undefined;
    const finish=(error?:unknown)=>{if(timeout)clearTimeout(timeout);signal.removeEventListener('abort',cancel);if(error)reject(error);else resolve();};
    const cancel=()=>finish(signal.reason??new Error('Audio start cancelled'));
    if(signal.aborted){cancel();return;}
    signal.addEventListener('abort',cancel,{once:true});
    // A shared activation already owns the device deadline. This waiter only
    // adds the current playback's cancellation, without resuming outside input.
    if(!pending)timeout=setTimeout(()=>finish(new Error('浏览器未允许声音播放或声音设备未就绪。请在 Studio 点击“播放”；若仍失败，请检查声音输出设备。')),2000);
    try{void (pending??context.resume()).then(()=>finish(),finish);}catch(error){finish(error);}
  });
}
/** Real-time previews use the AudioContext clock; sequential previews use a bounded PCM cursor. */
export function createCompositionAudioPlayer({ metering = true }: { metering?: boolean } = {}){
  let context:AudioContext|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  let generation=0,base=0,initial=0,duration=0,nextFrame=0,playing=false,once=false,playbackRate=1;
  let framePlayback:Awaited<ReturnType<typeof createFrameAudioPlayback>>|undefined;
  let playbackCancellation:AbortController|undefined;
  let activation:{context:AudioContext;cancellation:AbortController;promise:Promise<void>}|undefined;
  let unlistenError:(()=>void)|undefined;
  let monitor:GainNode|undefined,splitter:ChannelSplitterNode|undefined,analysers:AnalyserNode[]=[];let monitorDb=0;const meterData=metering?new Float32Array(2048):undefined;
  const nodes=new Set<AudioBufferSourceNode>();
  const audioContext=(sampleRate:number)=>{
    if(context?.state==='closed'){activation?.cancellation.abort();activation=undefined;context.onstatechange=null;unlistenError?.();unlistenError=undefined;monitor?.disconnect();splitter?.disconnect();analysers.forEach(node=>node.disconnect());monitor=undefined;splitter=undefined;analysers=[];context=undefined;}
    return context??=new AudioContext({sampleRate});
  };
  const clock=()=>{const at=initial+Math.max(0,(context?.currentTime??base)-base)*playbackRate;return once?Math.min(at,duration):at%duration;};
  const stop=(keepActivation=false)=>{if(framePlayback){initial=framePlayback.time;framePlayback.stop();framePlayback=undefined;}else if(playing&&context)initial=clock();generation++;playbackCancellation?.abort();playbackCancellation=undefined;if(!keepActivation){activation?.cancellation.abort();activation=undefined;}playing=false;if(timer)clearTimeout(timer);for(const node of nodes){node.onended=null;try{node.stop();}catch{}node.disconnect();}nodes.clear();};
  return {
    /** Call synchronously from a play/unmute interaction, before loading audio or
     * waiting for a picture. This only resumes this player's device; play() owns
     * the cancellable PCM start and reports whether playback actually succeeds. */
    async activate(sampleRate=48000){
      // A closed device invalidates the old play before its activation rejects.
      // Otherwise that play could cancel the replacement started below.
      if(context?.state==='closed')stop();
      const current=audioContext(sampleRate);
      // Repeated input must not cancel a device request already awaited by play.
      // The state may become running before that request's promise settles.
      if(activation?.context===current)return activation.promise;
      activation?.cancellation.abort();
      if(current.state==='running'){activation=undefined;return;}
      const cancellation=new AbortController();
      const request={context:current,cancellation,promise:resumeAudio(current,cancellation.signal)};activation=request;
      try{await request.promise;}
      finally{if(activation===request)activation=undefined;}
    },
    get time(){return framePlayback?.time??(playing&&context?clock():initial);},
    get canAdvanceFrame(){return framePlayback?.canAdvance??false;},
    followFrame(time:number,rate:number){framePlayback?.followFrame(time,rate);},
    get running(){return playing;},
    get monitorVolume(){return monitorDb;},
    setMonitorVolume(db:number){const gain=10**(db/20);if(!Number.isFinite(db)||!Number.isFinite(gain))throw new Error('Monitor volume must produce a finite gain');monitorDb=db;if(monitor&&context)monitor.gain.setTargetAtTime(gain,context.currentTime,.01);},
    meter(){if(!playing||!meterData)return [0,0];return analysers.map(analyser=>{analyser.getFloatTimeDomainData(meterData);let peak=0;for(const sample of meterData)peak=Math.max(peak,Math.abs(sample));return peak;});},
    async play(audio:CompositionAudio,time:number,span:number,failed:(error:unknown)=>void,options?:{frameFps:number;once?:true;rate?:never}|{frameFps?:never;once?:true;rate?:number}){
      // Retire old PCM, but keep the device activation begun by this interaction.
      stop(true);const token=generation,cancellation=new AbortController();playbackCancellation=cancellation;const signal=cancellation.signal;
      try {
      once=options?.once===true;
      const hasFrameFps=Boolean(options&&'frameFps' in options&&options.frameFps!==undefined);
      const hasRate=Boolean(options&&'rate' in options&&options.rate!==undefined);
      if(hasFrameFps&&hasRate)throw new Error('Sequential preview playback does not support a playback rate');
      const requestedRate=hasFrameFps?1:(options?.rate??1);
      if(!Number.isFinite(requestedRate)||requestedRate<=0)throw new Error('Playback rate must be positive');
      playbackRate=requestedRate;
      const totalFrames=Math.round(span*audio.sampleRate),initialFrame=once?Math.min(totalFrames-1,Math.max(0,Math.round(time*audio.sampleRate))):Math.round(time*audio.sampleRate)%totalFrames;
      if(totalFrames<1)throw new Error('Playback range must contain an audio sample');
      // PCM offsets use whole samples; the one-shot transport keeps the exact requested seconds.
      initial=once?Math.max(0,Math.min(time,span)):initialFrame/audio.sampleRate;
      duration=once?span:totalFrames/audio.sampleRate;
      const current=audioContext(audio.sampleRate);
      let resumed=false;
      const interrupted=(error:unknown)=>{
        if(token!==generation||context!==current||!resumed)return;
        const at=framePlayback?.time??(playing?clock():initial);
        stop();initial=at;failed(error);
      };
      current.onstatechange=()=>{if(current.state!=='running')interrupted(new Error('声音设备已中断或浏览器暂停了音频。恢复设备后请重新播放。'));};
      unlistenError?.();
      const deviceError=()=>interrupted(new Error('声音设备发生错误。检查输出设备后请重新播放。'));
      current.addEventListener?.('error',deviceError);unlistenError=()=>current.removeEventListener?.('error',deviceError);
      const requireRunning=()=>{if(current.state!==undefined&&current.state!=='running')throw new Error('浏览器未允许声音播放或设备已中断，请点击播放按钮重试。');};
      if(!monitor){monitor=current.createGain();monitor.gain.value=10**(monitorDb/20);monitor.connect(current.destination);if(metering){splitter=current.createChannelSplitter(2);monitor.connect(splitter);analysers=[0,1].map(channel=>{const node=current.createAnalyser();node.fftSize=2048;splitter!.connect(node,channel);return node;});}}
      await resumeAudio(current,signal,activation?.context===current?activation.promise:undefined);if(token!==generation)return;resumed=true;requireRunning();await audio.prepare();
      if(token!==generation)return;requireRunning();
      if(options&&'frameFps' in options&&options.frameFps!==undefined){
        if(!Number.isFinite(options.frameFps)||options.frameFps<=0)throw new Error('Preview frame rate must be positive');
        const sequential=await createFrameAudioPlayback(current,monitor!,audio,initial,duration,options.frameFps,error=>{if(token===generation){stop();failed(error);}},signal,once);
        if(token!==generation){sequential.stop();return;}
        framePlayback=sequential;playing=true;return;
      }
      const samplesPerSecond=audio.sampleRate*playbackRate;
      const atDeviceTime=(frames:number)=>base+frames/samplesPerSecond;
      const toSamples=(seconds:number)=>seconds*samplesPerSecond;
      const blockFrames=Math.max(1,Math.round(.12*Math.max(1,playbackRate)*audio.sampleRate));
      const firstCount=Math.min(blockFrames,totalFrames-initialFrame);
      let prefetched:AudioChunk|undefined=await audio.render(initialFrame/audio.sampleRate,firstCount/audio.sampleRate,signal);
      if(token!==generation)return;requireRunning();
      base=current.currentTime+.04;nextFrame=0;playing=true;
      const maxSamplesPerTick=blockFrames*4;
      const schedule=async()=>{
        if(token!==generation||!context)return;
        try{
          const tickStart=performance.now();
          let blocks=0,rendered=0;
          while(blocks++<32&&rendered<maxSamplesPerTick&&atDeviceTime(nextFrame)<context.currentTime+.45){
            if(!prefetched&&atDeviceTime(nextFrame)<context.currentTime)nextFrame=Math.ceil(toSamples(context.currentTime-base+.04));
            // One-shot previews use the absolute project clock and never schedule past the selected end.
            if(once&&initialFrame+nextFrame>=totalFrames)break;
            const projectFrame=(initialFrame+nextFrame)%totalFrames;
            const count=Math.min(blockFrames,totalFrames-projectFrame);
            const chunk=prefetched??await audio.render(projectFrame/audio.sampleRate,count/audio.sampleRate,signal);prefetched=undefined;
            if(token!==generation)return;
            const frames=chunk.channels[0].length;if(frames!==count)throw new Error('Audio renderer returned an incomplete sample block');
            rendered+=frames;
            const scheduled=atDeviceTime(nextFrame);nextFrame+=frames;
            // Rendering can finish after its deadline. Never start old blocks together
            // "now": discard elapsed samples while keeping the same project clock,
            // and yield back to the event loop instead of starving the UI in a loop.
            const skipped=Math.max(0,Math.ceil(toSamples(context.currentTime+.005-scheduled)));
            if(skipped>=frames)break;
            const buffer=context.createBuffer(2,frames-skipped,chunk.sampleRate);
            chunk.channels.forEach((channel,index)=>buffer.getChannelData(index).set(channel.subarray(skipped)));
            const node=context.createBufferSource();node.buffer=buffer;node.playbackRate.value=playbackRate;node.connect(monitor!);nodes.add(node);
            node.onended=()=>{nodes.delete(node);node.disconnect();};node.start(scheduled+skipped/samplesPerSecond);
            if(performance.now()-tickStart>=24)break;
          }
          if(!once||initialFrame+nextFrame<totalFrames)timer=setTimeout(()=>void schedule(),40);
        }catch(error){if(token===generation){stop();failed(error);}}
      };
      await schedule();
      }catch(error){if(token===generation){stop();failed(error);}}
    },
    /** Retire PCM while replacing a source under the same playback intent. */
    stopPlayback:()=>stop(true),
    stop:()=>stop(),
    async suspend(){stop();const current=context;if(current&&current.state!=='closed')await current.suspend();},
    async dispose(){stop();const previous=context;if(previous)previous.onstatechange=null;unlistenError?.();unlistenError=undefined;context=undefined;monitor?.disconnect();splitter?.disconnect();analysers.forEach(node=>node.disconnect());monitor=undefined;splitter=undefined;analysers=[];if(previous&&previous.state!=='closed')await previous.close();},
  };
}
