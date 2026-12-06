import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { kernelCall } from '../src/composition/edit-kernel.js';
import { KernelHistory, kernelBakeApply, kernelBakePlan, kernelComponentApply, kernelMutateWithReceipt } from '../src/composition/kernel-host.js';

const vectors = JSON.parse(readFileSync(new URL('../../../products/cli/tests/fixtures/domain-contract.json', import.meta.url), 'utf8'));
const schema = vectors.schema;
const created = () => kernelCall<any>({ operation: 'create', schema, initial: {} });
const rename = (document: any, title: string) => kernelMutateWithReceipt('rename', document, schema, { expectedRevision: document.revision, title }).document;

it('KernelHistory records, undoes, redoes and seeks like the native daemon', () => {
  const history = KernelHistory.create();
  const original = created(), one = rename(original, 'One'), two = rename(one, 'Two');
  history.record(original, one, schema, true);
  history.record(one, two, schema, true);
  const snapshot = history.read();
  expect(snapshot.undoHistory).toEqual({ undo: 2, redo: 0 });
  expect(snapshot.editHistory.map(entry => [entry.label, entry.source, entry.current])).toEqual([['重命名工程', 'ui', false], ['重命名工程', 'ui', true]]);
  const undone = history.step('undo', two, schema);
  expect([undone.title, undone.revision]).toEqual(['One', two.revision + 1]);
  expect(() => history.step('redo', original, schema)).toThrow(/Undo target changed/);
  expect(history.read().undoHistory).toEqual({ undo: 1, redo: 1 });
  const redone = history.step('redo', undone, schema);
  expect(redone.title).toBe('Two');
  const sought = history.seek(snapshot.editHistory[0].id, redone, schema);
  expect([sought.title, sought.revision]).toEqual(['One', redone.revision + 1]);
  expect(history.estimatedMemoryBytes()).toBeGreaterThan(0);
  expect(Array.isArray(history.retainedAssets())).toBe(true);
  history.clear();
  expect(history.read().undoHistory).toEqual({ undo: 0, redo: 0 });
  history.dispose();
  expect(history.disposed).toBe(true);
  expect(() => history.read()).toThrow(/disposed/);
});

it('KernelHistory clones are independent', () => {
  const history = KernelHistory.create(), original = created(), one = rename(original, 'One');
  history.record(original, one, schema, true);
  const copy = history.clone();
  copy.step('undo', one, schema);
  expect(copy.read().undoHistory).toEqual({ undo: 0, redo: 1 });
  expect(history.read().undoHistory).toEqual({ undo: 1, redo: 0 });
  copy.dispose(); history.dispose();
});

it('component apply and bake match the native contract cases', () => {
  for (const sample of vectors.componentCases) {
    const run = () => kernelComponentApply(vectors.document, schema, sample.request, sample.commands, sample.control);
    if (sample.error) expect(run).toThrow();
    else expect(run().revision).toBe(sample.result.revision);
  }
  for (const sample of vectors.bakeCases) {
    const run = () => kernelBakeApply(vectors.document, schema, sample.request, sample.samples);
    if (sample.error) { expect(run).toThrow(); continue; }
    expect(kernelBakePlan(vectors.document, schema, sample.request)).toEqual(sample.times);
    expect(run().revision).toBe(sample.result.revision);
  }
});
