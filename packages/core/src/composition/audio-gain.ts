import type {AudioBinding} from '@motionharness/sdk';
import {audioFadeGain, type AudioFadeWindow} from './audio-fades.js';
import type {InstanceClock} from './audio-source.js';

type ValueReader = (field: string, time: number) => unknown;

export function audioParameterNumber(read: ValueReader, field: string | undefined, time: number, fallback = 0) {
  const value = field ? read(field, time) : fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Audio parameter must be a finite number');
  return value;
}

/** Clip gain shared by PCM rendering and timeline peaks. Monitor gain is separate. */
export function createAudioGainReader(binding: AudioBinding, read: ValueReader, window: AudioFadeWindow) {
  return (clock: InstanceClock) => {
    if (binding.muted && read(binding.muted, clock.time) === true) return 0;
    const volume = audioParameterNumber(read, binding.volume, clock.time);
    const fadeIn = audioParameterNumber(read, binding.fadeIn, clock.time);
    const fadeOut = audioParameterNumber(read, binding.fadeOut, clock.time);
    const gain = 10 ** (volume / 20) * audioFadeGain(clock.elapsed, fadeIn, fadeOut, window);
    if (!Number.isFinite(gain)) throw new Error('Audio gain exceeds numerical range');
    return gain;
  };
}
