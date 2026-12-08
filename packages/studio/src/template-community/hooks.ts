import {useCallback, useEffect, useRef, useState} from 'react';
import {OperationKeys} from './model.js';

export type Resource<T> = {kind: 'loading'} | {kind: 'error'; error: unknown}
  | {kind: 'ready'; value: T; pollError: unknown | null; refreshing?: boolean};

export function useResource<T>(
  load: (signal: AbortSignal) => Promise<T>,
  poll = false,
  keepPrevious = false,
  initial?: {value: T; skipFetch?: boolean},
) {
  const initialLoadRef = useRef<((signal: AbortSignal) => Promise<T>) | null>(initial?.skipFetch ? load : null);
  const [resource, setResource] = useState<Resource<T>>(() =>
    initial ? {kind: 'ready', value: initial.value, pollError: null, refreshing: false} : {kind: 'loading'},
  );
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (generation === 0 && initialLoadRef.current === load && !poll) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    setResource(current => keepPrevious && current.kind === 'ready' ? {...current, refreshing: true, pollError: null} : {kind: 'loading'});
    const refresh = async (initialLoad: boolean) => {
      try {
        const value = await load(controller.signal);
        if (!controller.signal.aborted) setResource({kind: 'ready', value, pollError: null, refreshing: false});
      } catch (error) {
        if (!controller.signal.aborted) setResource(current => {
          if (current.kind === 'ready') {
            return initialLoad && keepPrevious ? {kind: 'error', error} : {...current, pollError: error, refreshing: false};
          }
          return {kind: 'error', error};
        });
      }
      if (poll && !controller.signal.aborted) timer = setTimeout(() => void refresh(false), 5000);
    };
    void refresh(true);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [load, poll, keepPrevious, generation]);
  return {resource, reload: useCallback(() => setGeneration(value => value + 1), [])};
}

export function useOperation() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown | null>(null);
  const controller = useRef<AbortController | null>(null);
  const keys = useRef(new OperationKeys());
  useEffect(() => () => controller.current?.abort(), []);
  async function run<T>(content: string, action: (signal: AbortSignal, key: string) => Promise<T>): Promise<T | undefined> {
    if (controller.current) return;
    const current = new AbortController(); controller.current = current;
    setPending(true); setError(null);
    try {
      const result = await action(current.signal, keys.current.for(content));
      return current.signal.aborted ? undefined : result;
    } catch (error) { if (!current.signal.aborted) setError(error); }
    finally {
      if (!current.signal.aborted) setPending(false);
      if (controller.current === current) controller.current = null;
    }
  }
  return {pending, error, run, clearError: () => setError(null)};
}
