// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import type { CompositionSchema } from '@motionharness/sdk';
import { loadCompositionGeneration } from '../src/studio/source-update.js';

const schema = { id: 'loader-test' } as CompositionSchema;
const state = { buildId: 'a', generation: '1', schema, styles: ['one.css', 'two.css'] };
const base = `data:text/javascript,${encodeURIComponent(`export const buildId='a';export const schema=${JSON.stringify(schema)};export const composition={}; //`)}`;
afterEach(() => { document.head.replaceChildren(); vi.restoreAllMocks(); });

it('keeps old and unrelated styles until activation, and disposes only its own links', async () => {
  const previous = document.createElement('link'); previous.dataset.mhStyle = '0'; document.head.append(previous);
  const work = loadCompositionGeneration(state, { base, document, signal: new AbortController().signal });
  await waitFor(() => expect(document.querySelectorAll('link[data-mh-style="1"]')).toHaveLength(2));
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[data-mh-style="1"]')];
  expect(links.every(link => link.media === 'not all')).toBe(true);
  links.forEach(link => link.dispatchEvent(new Event('load')));
  const prepared = await work;
  prepared.activate();
  expect(links.every(link => link.media === 'all')).toBe(true);
  prepared.dispose(); prepared.dispose();
  expect(links.every(link => !link.isConnected)).toBe(true);
  expect(previous.isConnected).toBe(true);
});

it('cancels all remaining stylesheet listeners and timers when one stylesheet fails', async () => {
  const cleared = vi.spyOn(globalThis, 'clearTimeout');
  const work = loadCompositionGeneration(state, { base, document, signal: new AbortController().signal });
  const rejected = expect(work).rejects.toThrow('New styles failed to load');
  await waitFor(() => expect(document.querySelectorAll('link')).toHaveLength(2));
  const links = [...document.querySelectorAll('link')];
  links[0].dispatchEvent(new Event('error'));
  await rejected;
  expect(links.every(link => !link.isConnected && link.onload === null && link.onerror === null)).toBe(true);
  expect(cleared.mock.calls.length).toBeGreaterThanOrEqual(2);
});

it('releases pending styles when the owning view is cancelled', async () => {
  const controller = new AbortController();
  const work = loadCompositionGeneration(state, { base, document, signal: controller.signal });
  const rejected = expect(work).rejects.toThrow(/cancelled/);
  await waitFor(() => expect(document.querySelectorAll('link')).toHaveLength(2));
  controller.abort(); await rejected;
  expect(document.querySelectorAll('link')).toHaveLength(0);
});
