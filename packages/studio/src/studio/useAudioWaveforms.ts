import {useEffect,useMemo} from 'react';
import type {AuthorComputed} from './work-runtime.js';
import type {CompositionSchema} from '@motionharness/sdk';
import type {CompositionDocument} from '@motionharness/core/composition';
import type {CompositionResources} from '@motionharness/core/composition-resources';
import {animationDocument} from './animation-document.js';
import {audioWaveformCache} from './audio-waveform-cache.js';

/** Preparing the project's audio is independent of mounted/expanded rows and
 * the timeline viewport. Annotation-only edits reuse the animation document. */
export function useAudioWaveforms({document,schema,composition,resources}:{document:CompositionDocument;schema:CompositionSchema;composition:AuthorComputed|undefined;resources:CompositionResources}){
 const animation=animationDocument(document,schema),cache=useMemo(()=>audioWaveformCache(resources),[resources]);
 useEffect(()=>{cache.prepare({document:animation,schema,composition});},[cache,animation,schema,composition]);
}
