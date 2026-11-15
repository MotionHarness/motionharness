import {useCallback, useEffect, useRef, useState} from 'react';
import {OperationKeys} from './model.js';

export type Resource<T> = {kind: 'loading'} | {kind: 'error'; error: unknown}
  | {kind: 'ready'; value: T; pollError: unknown | null};

export function useResource<T>(load: (signal: AbortSignal) => Promise<T>, poll = false) {
  const [resource, setResource] = useState<Resource<T>>({kind: 'loading'});
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    setResource({kind: 'loading'});
    const refresh = async () => {
      try {
        const value = await load(controller.signal);
        if (!controller.signal.aborted) setResource({kind: 'ready', value, pollError: null});
      } catch (error) {
        if (!controller.signal.aborted) setResource(current => current.kind === 'ready' ? {...current, pollError: error} : {kind: 'error', error});
      }
      if (poll && !controller.signal.aborted) timer = setTimeout(() => void refresh(), 5000);
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [load, poll, generation]);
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
