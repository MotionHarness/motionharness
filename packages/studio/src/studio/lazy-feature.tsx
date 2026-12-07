import { lazy, Suspense, type ReactNode } from 'react';

export function lazyFeature<Props extends object>(load: () => Promise<(props: Props) => ReactNode>) {
  const Feature = lazy(async () => ({ default: await load() }));
  return function DeferredFeature(props: Props) {
    return <Suspense fallback={null}><Feature {...props}/></Suspense>;
  };
}
