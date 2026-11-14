import type { Composition, CompositionSchema } from '@motionharness/sdk';
import type { PreparedComposition } from './project-session.js';

/** A loaded author module; the local session wraps it in the direct work runtime. */
export type LoadedComposition = Omit<PreparedComposition, 'runtime'> & { composition: Composition<any> };

/** Loads a build in an explicitly supplied runtime document. Each handle owns only its styles. */
export async function loadCompositionGeneration(
  state: { generation: string; buildId: string; schema: CompositionSchema; styles: string[] },
  options: { base: string; document: Document; signal: AbortSignal },
): Promise<LoadedComposition> {
  const { base, document, signal } = options;
  signal.throwIfAborted();
  const module = await import(/* @vite-ignore */ `${base}/build/${encodeURIComponent(state.generation)}/discovery.js`) as { composition: Composition<any>; schema: CompositionSchema; buildId: string };
  signal.throwIfAborted();
  if (module.buildId !== state.buildId || JSON.stringify(module.schema) !== JSON.stringify(state.schema)) throw new Error('Prepared code and contract do not match the saved version');
  const links: HTMLLinkElement[] = [];
  const pending = new Set<(error?: Error) => void>();
  try {
    await Promise.all(state.styles.map(path => new Promise<void>((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet'; link.media = 'not all';
      link.dataset.mhStyle = state.generation;
      link.href = `${base}/build/${encodeURIComponent(state.generation)}/${path}`;
      links.push(link);
      const finish = (error?: Error) => {
        if (!pending.delete(finish)) return;
        clearTimeout(timeout); signal.removeEventListener('abort', abort);
        link.onload = link.onerror = null;
        if (error) reject(error); else resolve();
      };
      const abort = () => finish(new Error('Build loading cancelled'));
      const timeout = setTimeout(() => finish(new Error('New styles did not load')), 10000);
      pending.add(finish);
      signal.addEventListener('abort', abort, { once: true });
      link.onload = () => finish(); link.onerror = () => finish(new Error('New styles failed to load'));
      document.head.append(link);
    })));
    signal.throwIfAborted();
  } catch (error) {
    for (const finish of pending) finish(new Error('Build loading cancelled'));
    for (const link of links) link.remove();
    throw error;
  }
  let disposed = false;
  return {
    composition: module.composition,
    activate() { if (disposed) throw new Error('Build is disposed'); for (const link of links) link.media = 'all'; },
    dispose() { disposed = true; for (const link of links) link.remove(); },
  };
}
