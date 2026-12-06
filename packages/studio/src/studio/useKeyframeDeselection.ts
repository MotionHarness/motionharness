import { useEffect } from 'react';
import { preservesKeyframeSelection } from './keyframe-interaction.js';
import { useStudioScope, inStudioScope } from './scope.js';
import type { createStudioSession } from './session.js';

export function useKeyframeDeselection(session: ReturnType<typeof createStudioSession>) {
  const scope = useStudioScope();
  useEffect(() => {
    const clear = (event: Event) => {
      if (!inStudioScope(scope, event) || !(event.target instanceof Element) || preservesKeyframeSelection(event.target)) return;
      const { selection } = session.read();
      if (selection.keys.length) session.dispatch({ type: 'select', instances: [...selection.instances], markers: [...selection.markers], keyframes: { keys: [] } });
    };
    // Capture before a scrub or another selection updates the session. Pointer
    // capture then keeps an in-progress key drag selected outside its lane.
    window.addEventListener('pointerdown', clear, true);
    window.addEventListener('click', clear, true);
    return () => { window.removeEventListener('pointerdown', clear, true); window.removeEventListener('click', clear, true); };
  }, [session, scope?.root]);
}
