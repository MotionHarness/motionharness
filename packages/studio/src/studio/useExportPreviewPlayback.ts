import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createCompositionAudio, createCompositionAudioPlayer, hasCompositionAudio } from '@motionharness/core/composition-audio';
import type { ExportPreviewSource } from './ExportCompositionPreview.js';
import { exportSampleTime, type ExportRange } from './export-range.js';

/** A separate transport auditions the authored mix without changing the editor clock or monitor settings. */
export function useExportPreviewPlayback({ input, time, range, fps, enabled, seek }: {
  input?: ExportPreviewSource; time: number; range: ExportRange; fps: number; enabled: boolean;
  seek(time: number): void;
}) {
  const [player] = useState(createCompositionAudioPlayer);
  const [playing, setPlaying] = useState(false), [error, setError] = useState('');
  const cancellation=useRef(new AbortController());
  const generation = useRef(0), animation = useRef(0), displayed = useRef<number | undefined>(undefined), requested = useRef(time);
  requested.current = time;
  const frame = input&&input.kind!=='standard'?input.frame:undefined;
  const audio = useMemo(() => frame?.resources && hasCompositionAudio(frame.document, frame.schema)
    ? createCompositionAudio(frame.document, frame.schema, frame.resources, { composition: frame.composition })
    : undefined, [frame?.document, frame?.schema, frame?.resources, frame?.composition]);
  const pause = useCallback(() => {
    generation.current++; cancellation.current.abort();cancellation.current=new AbortController();cancelAnimationFrame(animation.current); player.stop(); setPlaying(false);
  }, [player]);
  useEffect(() => {
    pause(); setError('');
  }, [pause, enabled, fps, range.start, range.end, input?.buildId, input?.generation, frame?.document.revision, audio]);
  useEffect(() => {
    const hide = () => { if (document.hidden) pause(); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); generation.current++;cancellation.current.abort(); cancelAnimationFrame(animation.current); void player.dispose(); };
  }, [pause, player]);
  const ready = useCallback((at: number) => { displayed.current = at; }, []);
  const play = () => {
    if (!enabled || !input) return;
    pause(); setError('');
    // Retain this interaction while the complete first picture or scene module
    // is still loading. PCM starts below only after that preparation succeeds.
    if(audio||input.kind==='standard'&&input.state.document.audio.length)void player.activate(audio?.sampleRate).catch(()=>{
      // player.play owns the bounded start and its current cancellation token.
    });
    const token = generation.current, last = exportSampleTime(range, fps);
    const at = time >= range.start && time < last - 1e-8 ? time : range.start;
    requested.current = at; seek(at); setPlaying(true);
    const failed = (cause: unknown) => {
      if (token !== generation.current) return;
      pause(); setError(cause instanceof Error ? cause.message : String(cause));
    };
    const begin = async () => {
      if (token !== generation.current) return;
      // Start sound only after the first complete picture is available.
      if (displayed.current !== at) { animation.current = requestAnimationFrame(() => void begin()); return; }
      let playbackAudio=audio;
      if(input.kind==='standard'&&input.state.document.audio.length){
        const [{createStandardAudio},scene]=await Promise.all([import('@motionharness/core/standard-audio'),import(/* @vite-ignore */ `${input.base}/build/${input.generation}/project.js`)]);
        if(token!==generation.current)return;
        playbackAudio=createStandardAudio(scene.audio,cancellation.current.signal);
      }
      if (playbackAudio) await player.play(playbackAudio, at, range.end, failed, { once: true });
      if (token !== generation.current) return;
      const started = performance.now();
      const tick = () => {
        if (token !== generation.current) return;
        const now = playbackAudio ? player.time : at + (performance.now() - started) / 1000;
        if (now >= range.end - 1e-8) { pause(); seek(last); return; }
        // Slow frames may be skipped, but never replaced before their complete receipt.
        if (displayed.current === requested.current) {
          const next = exportSampleTime(range, fps, now);
          if (next !== requested.current) { requested.current = next; seek(next); }
        }
        animation.current = requestAnimationFrame(tick);
      };
      animation.current = requestAnimationFrame(tick);
    };
    void begin().catch(failed);
  };
  return { playing, error, pause, ready, toggle: () => playing ? pause() : play() };
}
