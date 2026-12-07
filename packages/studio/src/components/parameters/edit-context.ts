import {useCallback, useLayoutEffect, useMemo, useRef} from 'react';

export interface EditContext {
  read(): string;
  subscribe(listener: () => void): () => void;
}
export type EditContextSource = string | EditContext;

export function createEditContext(initial: string) {
  let key = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => key,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    publish(next: string) {
      if (key === next) return;
      key = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

export function useEditContext(source: EditContextSource): EditContext {
  const current = useRef(source);
  useLayoutEffect(() => { current.current = source; }, [source]);
  const read = useCallback(() => {
    const value = current.current;
    return typeof value === 'string' ? value : value.read();
  }, []);
  const subscribe = useCallback((listener: () => void) =>
    typeof source === 'string' ? () => {} : source.subscribe(listener), [source]);
  return useMemo(() => ({read, subscribe}), [read, subscribe]);
}
