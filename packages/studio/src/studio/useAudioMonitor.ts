import {useEffect, useMemo, useState} from 'react';
import type {Composition, CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {createCompositionAudio, createCompositionAudioPlayer, hasCompositionAudio} from '@motionharness/core/composition-audio';

/** Monitoring state is ephemeral; authored mute/volume remain document parameters. */
export function useAudioMonitor(document:CompositionDocument, schema:CompositionSchema, resources:CompositionResources, composition:Composition<any>) {
  const [audioPlayer] = useState(createCompositionAudioPlayer);
  const [monitorMuted, setMonitorMuted] = useState(false);
  const [soloIds, setSoloIds] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    setSoloIds(previous => {
      const next = new Set([...previous].filter(id => document.instances[id]));
      return next.size === previous.size ? previous : next;
    });
  }, [document]);
  const hasAudio = useMemo(() => hasCompositionAudio(document, schema), [document, schema]);
  const audio = useMemo(() => hasAudio && !monitorMuted
    ? createCompositionAudio(document, schema, resources, {composition, solo:soloIds})
    : undefined, [document, schema, resources, composition, soloIds, hasAudio, monitorMuted]);
  useEffect(() => () => { void audioPlayer.dispose(); }, [audioPlayer]);
  const changeMonitorMuted = (muted:boolean) => {
    if (muted) void audioPlayer.suspend().catch(() => { /* Sources are already stopped if the device cannot suspend. */ });
    setMonitorMuted(muted);
  };
  const toggleSolo = (id:string) => setSoloIds(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  return {audioPlayer, audio, hasAudio, monitorMuted, changeMonitorMuted, soloIds, toggleSolo};
}
