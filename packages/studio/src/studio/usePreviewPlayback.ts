import {useEffect, useLayoutEffect, useRef, useState, type RefObject} from 'react';
import {nextPreviewFrameTime, type createCompositionAudioPlayer} from '@motionharness/core/composition-audio-player';
import type {CompositionAudio} from '@motionharness/core/composition-audio';
import type {createPlaybackController, PlaybackOperation} from './playback.js';
import type {DisplayedFrame} from './CompositionPreview.js';
import {createPreviewCadence, createPreviewRate, framePlaybackPreference, previewMayAdvance, readFramePlaybackPreference} from './preview-playback.js';
import {defaultPreviewPlaybackRate, type PreviewPlaybackMode} from './preview-settings.js';

export function usePreviewPlayback({playing, playback, audio, audioPlayer, fps, buildId, generation, revision, displayed, displayedAt, failed, once=false, framePlayback, mode: controlledMode, onModeChange, waitForFrame=false}: {
  playing: boolean; playback: ReturnType<typeof createPlaybackController>;
  audio: CompositionAudio | ((signal: AbortSignal)=>Promise<CompositionAudio|undefined>) | undefined; audioPlayer: ReturnType<typeof createCompositionAudioPlayer>;
  fps: number; buildId: string; generation: string; revision: number;
  displayed: RefObject<DisplayedFrame | undefined>; displayedAt: RefObject<number>;
  failed?(error: unknown): void;
  once?:boolean;framePlayback?:boolean;
  mode?:PreviewPlaybackMode;onModeChange?(next:PreviewPlaybackMode):void;
  /** Start from a completed picture and submit the latest clock sample only when it settles. */
  waitForFrame?:boolean;
}) {
  const [internalMode, setInternalMode] = useState<PreviewPlaybackMode>(() =>
    framePlayback === true ? 'sequential'
      : framePlayback === false ? defaultPreviewPlaybackRate
      : readFramePlaybackPreference() ? 'sequential' : defaultPreviewPlaybackRate,
  );
  const [slow, setSlow] = useState(false);
  const [seekVersion, setSeekVersion] = useState(0);
  const pressureUntil = useRef(0), slowRef = useRef(false);
  const resumeRef = useRef<{buildId: string; generation: string; revision: number; audio: typeof audio; viewTime: number; time: number; wrapped: boolean} | undefined>(undefined);
  const onFailure = useRef(failed); onFailure.current = failed;
  const normalizeMode = (value: PreviewPlaybackMode): PreviewPlaybackMode =>
    framePlayback === true ? 'sequential'
      : framePlayback === false ? (value === 'sequential' ? defaultPreviewPlaybackRate : value)
      : value;
  const mode = normalizeMode(controlledMode ?? internalMode);
  const sequentialMode = mode === 'sequential';
  const rate = sequentialMode ? defaultPreviewPlaybackRate : mode;
  const setMode = (next: PreviewPlaybackMode) => {
    const normalized = normalizeMode(next);
    if (controlledMode === undefined) {
      setInternalMode(normalized);
      if (framePlayback === undefined) {
        try { localStorage.setItem(framePlaybackPreference, String(normalized === 'sequential')); } catch { /* session preference still works */ }
      }
    }
    onModeChange?.(normalized);
  };
  const changeSequential = (value: boolean) => setMode(value ? 'sequential' : defaultPreviewPlaybackRate);
  useLayoutEffect(()=>()=>audioPlayer.stop(),[audioPlayer]);
  useLayoutEffect(()=>{
    // Muting/removing the audio source ends its device preparation while the
    // picture transport can continue under the same play intent.
    if(!audio)audioPlayer.stop();
    let wasPlaying=playback.read().view.playing;
    // Controller observers run inside the button/keyboard event, before React
    // effects or Standard's asynchronous scene loading can defer audio resume.
    // Remote controls without transient activation retain play()'s single start.
    return playback.subscribe(()=>{
      const next=playback.read().view.playing,start=next&&!wasPlaying,stop=!next&&wasPlaying;wasPlaying=next;
      if(stop)audioPlayer.stop();
      if(start&&audio&&navigator.userActivation?.isActive)void audioPlayer.activate(typeof audio==='function'?undefined:audio.sampleRate).catch(()=>{
        // play() reports the actual start result; an obsolete activation must
        // not stop a newer play or clear its diagnostics.
      });
    });
  },[playback,audio,audioPlayer]);
  useEffect(() => {
    if (!playing) { resumeRef.current = undefined; return; }
    const audioLoad = new AbortController();
    let frame = 0, cancelled = false, internal = false, started = false, beginning = false, audioPlayEntered = false;
    let preparedAudio:CompositionAudio|undefined=typeof audio==='function'?undefined:audio;
    let previous = playback.read().view, lastReady: DisplayedFrame | undefined;
    let requestedAt: number | undefined, slowUntil = pressureUntil.current, wasSlow = slowRef.current;
    const interval = 1000 / fps;
    const monitorFps = sequentialMode ? fps : Math.min(fps, fps * rate);
    let origin = performance.now(), lastPresentedAt = origin, paceOrigin = origin, seekStep = 1, nextSeekAt = origin + interval;
    let averageGap = 1000 / monitorFps, gapSamples = 0;
    const resume = resumeRef.current;
    resumeRef.current = undefined;
    const resumed = !sequentialMode && resume && resume.buildId === buildId && resume.generation === generation
      && resume.revision === revision && resume.audio === audio && resume.viewTime === previous.time
      ? resume : undefined;
    const startTime = resumed ? resumed.time : previous.time;
    let lastClock = startTime;
    let pendingWrap = !once && Boolean(resumed?.wrapped);
    const liveClock = (now: number) => {
      const elapsed = startTime + (Math.max(0, now - origin) / 1000) * rate;
      const duration = playback.read().view.duration;
      return duration > 0 ? (once ? Math.min(elapsed, duration) : elapsed % duration) : startTime;
    };
    const cadence = createPreviewCadence(fps, origin), estimateRate = createPreviewRate(fps);
    const dispatch = (operation: PlaybackOperation) => {
      internal = true;
      try {
        if(once&&operation.type==='advance'&&previous.time+operation.seconds>=previous.duration){
          playback.dispatch({type:'pause'});previous=playback.dispatch({type:'seek',time:previous.duration}).view;audioPlayer.stop();
        }else previous = playback.dispatch(operation).view;
      } finally { internal = false; }
    };
    const unsubscribe = playback.subscribe(() => {
      if (internal || cancelled) return;
      const current = playback.read().view;
      if (!current.playing || current.time !== previous.time) {
        audioPlayer.stop();
        cancelled = true; audioLoad.abort(); cancelAnimationFrame(frame);
        if (current.playing) setSeekVersion(value => value + 1);
      }
      previous = current;
    });
    const fail = (error: unknown) => {
      if (cancelled) return;
      // Before audio starts, its retained clock may belong to an earlier play.
      const at = started ? audioPlayer.time : playback.read().view.time;
      dispatch({type: 'pause'});
      if (audio) dispatch({type: 'seek', time: at});
      playback.failed(error); audioLoad.abort();
      onFailure.current?.(error);
    };
    const begin = (startedAt = performance.now()) => {
      if (beginning) return;
      beginning = true;
      if (!audio) {
        if (waitForFrame) { origin=startedAt; lastPresentedAt=startedAt; paceOrigin=startedAt; seekStep=1; nextSeekAt=startedAt+interval; }
        started=true;
        playback.started(false);
        return;
      }
      playback.preparing();
      void (async()=>{
        preparedAudio=typeof audio==='function'?await audio(audioLoad.signal):audio;
        if(cancelled)return;
        const audioOptions=sequentialMode
          ?(once?{once:true as const,frameFps:fps}:{frameFps:fps})
          :once&&rate!==1?{once:true as const,rate}
          :once?{once:true as const}
          :rate!==1?{rate}
          :undefined;
        if(preparedAudio){
          audioPlayEntered=true;
          await audioPlayer.play(preparedAudio,startTime,previous.duration,fail,audioOptions);
        }
        if(!cancelled&&(!preparedAudio||audioPlayer.running)){playback.started(Boolean(preparedAudio));started=true;origin=performance.now();lastPresentedAt=origin;paceOrigin=origin;seekStep=1;nextSeekAt=origin+interval;}
      })().catch(fail);
    };
    if (!waitForFrame) begin();
    const tick = (now: number) => {
      frame=0;
      if (cancelled || !playback.read().view.playing) return;
      const current = playback.read().view;
      const receipt = displayed.current;
      const ready = previewMayAdvance(receipt, {time: current.time, buildId, generation, revision});
      if (waitForFrame && ready) begin(now);
      if (started) {
        const valid = receipt && !receipt.draft && receipt.buildId === buildId && receipt.generation === generation && receipt.revision === revision;
        let overloaded = now - lastPresentedAt > Math.max(100, 2000 / monitorFps);
        if (valid && receipt !== lastReady) {
          if (lastReady) {
            averageGap += (Math.max(0, displayedAt.current - lastPresentedAt) - averageGap) * .2;
            gapSamples++;
            overloaded ||= gapSamples >= 4 && averageGap > 1200 / monitorFps;
          }
          lastReady = receipt; lastPresentedAt = Math.max(origin, displayedAt.current);
        }
        if (sequentialMode) {
          if (preparedAudio) {
            if (ready) {
              const rate = requestedAt === undefined ? 1 : estimateRate(Math.max(0, displayedAt.current - requestedAt));
              // Grant each frame once: waiting for the audio cursor must not
              // repeatedly feed the same timing sample into the estimator.
              if (requestedAt !== undefined || receipt?.time === startTime && lastGranted === undefined) {
                audioPlayer.followFrame(current.time, rate); lastGranted = current.time; requestedAt = undefined;
              }
              if (audioPlayer.canAdvanceFrame) {
                requestedAt = now;
                dispatch({type: 'advance', seconds: nextPreviewFrameTime(current.time, current.duration, fps) - current.time});
              }
            }
          } else {
            const next = cadence.tick(now, ready ? displayedAt.current : undefined, current.time, current.duration);
            overloaded ||= next.slow;
            if (next.seconds > 0) dispatch({type: 'advance', seconds: next.seconds});
          }
        } else {
          const elapsed=startTime+(Math.max(0,now-origin)/1000)*rate;
          const at=preparedAudio?audioPlayer.time:once?elapsed:elapsed%current.duration;
          if(once&&at>=current.duration){dispatch({type:'pause'});dispatch({type:'seek',time:current.duration});audioPlayer.stop();return;}
          const target = Math.floor(at * fps) / fps;
          // Detect loops in the source clock, allowing its whole-sample precision.
          // Sampling at a lower preview FPS must never rewind an off-grid seek.
          const sampleTolerance = preparedAudio ? 1 / preparedAudio.sampleRate : 0;
          if (!once && at + sampleTolerance < lastClock) pendingWrap = true;
          lastClock = at;
          const allowed = rate <= 1 || now >= nextSeekAt;
          if (allowed && (!waitForFrame || ready)) {
            if (target !== current.time && (target > current.time || pendingWrap)) {
              pendingWrap = false;
              dispatch({type: 'seek', time: target});
              if (rate > 1) {
                if (now >= nextSeekAt + interval) { paceOrigin = now; seekStep = 1; }
                else seekStep++;
                nextSeekAt = paceOrigin + (seekStep * 1000) / fps;
              }
            } else if (target === current.time) {
              pendingWrap = false;
            }
          }
        }
        if (overloaded) { slowUntil = now + 2500; pressureUntil.current = slowUntil; }
        const nextSlow = now < slowUntil;
        if (nextSlow !== wasSlow) { wasSlow = nextSlow; slowRef.current = nextSlow; setSlow(nextSlow); }
      }
      if(!once||!document.hidden)frame = requestAnimationFrame(tick);
    };
    let lastGranted: number | undefined;
    frame = requestAnimationFrame(tick);
    // Hidden browser tabs may suspend RAF. A once-through scene still follows
    // the audio clock and reaches its end; this is host work, not an author rule.
    const background=once&&!waitForFrame?setInterval(()=>{if(document.hidden||!frame)tick(performance.now());},200):undefined;
    // Pause and unmount cancel activation synchronously above. Effect replacement
    // only retires PCM, retaining a new unmute interaction for the next source.
    return () => {
      if(background)clearInterval(background);
      const current=playback.read().view;
      if(!cancelled&&current.playing&&!sequentialMode){
        const liveAudio=Boolean(preparedAudio)&&(started||(audioPlayEntered&&audioPlayer.running));
        const precise=liveAudio?audioPlayer.time:started?liveClock(performance.now()):lastClock;
        const sampleTolerance=preparedAudio?1/preparedAudio.sampleRate:0;
        const wrapped=!once&&(pendingWrap||precise+sampleTolerance<lastClock);
        resumeRef.current={buildId,generation,revision,audio,viewTime:current.time,time:precise,wrapped};
      }else resumeRef.current=undefined;
      cancelled = true; audioLoad.abort(); unsubscribe(); cancelAnimationFrame(frame); audioPlayer.stopPlayback();
    };
  }, [playing, playback, audio, audioPlayer, fps, buildId, generation, revision, mode, once, waitForFrame, seekVersion, displayed, displayedAt]);
  return {mode, setMode, sequential: sequentialMode, changeSequential, slow};
}
