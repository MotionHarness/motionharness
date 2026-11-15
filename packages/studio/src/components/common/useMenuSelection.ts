import { useCallback, useRef } from 'react';

/** Let the menu release focus before opening a dialog or starting an action. */
export function useMenuSelection() {
  const next = useRef<{run():void;restoreFocus:boolean}>(undefined);
  const afterClose = useCallback((run: () => void, restoreFocus = false) => {
    next.current = {run, restoreFocus};
  }, []);
  const onCloseAutoFocus = useCallback((event: Event) => {
    const action = next.current;
    next.current = undefined;
    if (!action) return;
    if (!action.restoreFocus) event.preventDefault();
    action.run();
  }, []);
  return {afterClose, onCloseAutoFocus};
}
