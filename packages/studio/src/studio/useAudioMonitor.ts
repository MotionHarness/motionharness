import {useEffect, useMemo, useState} from 'react';
import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {createCompositionAudioPlayer, hasCompositionAudio} from '@motionharness/core/composition-audio';
import type {WorkRuntime} from './work-runtime.js';
import {readMonitorMuted,restoreMonitorVolume,writeMonitorMuted} from './monitor-storage.js';

/** Monitoring mute and volume are remembered per browser; authored mute/volume remain document parameters. */
export function useAudioMonitor(document:CompositionDocument, schema:CompositionSchema, resources:CompositionResources, runtime:Pick<WorkRuntime,'createAudio'>) {
  const [audioPlayer] = useState(() => { const player = createCompositionAudioPlayer(); restoreMonitorVolume(player); return player; });
  const [monitorMuted, setMonitorMuted] = useState(readMonitorMuted);
  const [soloIds, setSoloIds] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    setSoloIds(previous => {
      const next = new Set([...previous].filter(id => document.instances[id]));
      return next.size === previous.size ? previous : next;
    });
  }, [document]);
  const hasAudio = useMemo(() => hasCompositionAudio(document, schema), [document, schema]);
  const audio = useMemo(() => hasAudio && !monitorMuted
    ? runtime.createAudio(document, schema, resources, {solo:soloIds})
    : undefined, [document, schema, resources, runtime, soloIds, hasAudio, monitorMuted]);
  useEffect(() => () => { void audioPlayer.dispose(); }, [audioPlayer]);
  const changeMonitorMuted = (muted:boolean) => {
    if (muted) void audioPlayer.suspend().catch(() => { /* Sources are already stopped if the device cannot suspend. */ });
    setMonitorMuted(muted);
    writeMonitorMuted(muted);
  };
  const toggleSolo = (id:string) => setSoloIds(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  return {audioPlayer, audio, hasAudio, monitorMuted, changeMonitorMuted, soloIds, toggleSolo};
}
