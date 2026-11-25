import { lazy, Suspense, type ReactNode } from 'react';

/** A feature's code is requested only when its slot is rendered. */
export function lazyFeature<Props extends object>(load: () => Promise<(props: Props) => ReactNode>) {
  const Feature = lazy(async () => ({ default: await load() }));
  return function DeferredFeature(props: Props) {
    return <Suspense fallback={null}><Feature {...props}/></Suspense>;
  };
}
