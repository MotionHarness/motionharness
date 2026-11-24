import {createContext} from 'react';

export {WaveformCanvas,waveformEnvelope,type WaveformReader} from '@motionharness/ui/waveform';

/** Display preference only. Peaks and authored audio gain remain unchanged. */
export const WaveformActualAmplitude=createContext(false);
