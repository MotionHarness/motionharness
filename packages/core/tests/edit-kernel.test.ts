import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { kernelCall } from '../src/composition/edit-kernel.js';

const vectors = JSON.parse(readFileSync(new URL('../../../products/cli/tests/fixtures/domain-contract.json', import.meta.url), 'utf8'));
function normalize(document: any) {
  const ids = new Map<string, string>();
  Object.keys(document.instances ?? {}).forEach((id, index) => ids.set(id, `instance-${index}`));
  function visit(value: any): any {
    if (typeof value === 'string') {
      if (ids.has(value)) return ids.get(value);
      if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) {
        const id = `generated-${ids.size}`; ids.set(value, id); return id;
      }
    }
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
      .sort(([a], [b]) => (ids.get(a) ?? a) < (ids.get(b) ?? b) ? -1 : (ids.get(a) ?? a) > (ids.get(b) ?? b) ? 1 : 0)
      .map(([key, value]) => [ids.get(key) ?? key, visit(value)]));
    return value;
  }
  return visit(document);
}

it('WASM preserves the same document contracts exercised by native Rust', () => {
  for (const sample of vectors.cases) {
    const run = () => kernelCall({ operation: 'mutate', command: sample.operation, document: sample.document ?? vectors.document, schema: vectors.schema, request: sample.request });
    if (sample.error) expect(run, sample.operation).toThrow();
    else expect(normalize(run()), sample.operation).toEqual(normalize(sample.result));
  }
});

it('WASM returns structured batch failures and never mutates the input document', () => {
  const document = structuredClone(vectors.document), original = structuredClone(document);
  const run = () => kernelCall({ operation: 'mutate', command: 'batch', document, schema: vectors.schema,
    request: { expectedRevision: document.revision, operations: [{ type: 'rename', title: 'Draft' }, { type: 'unknown' }] } });
  expect(run).toThrowError(expect.objectContaining({ operationIndex: 2 }));
  expect(document).toEqual(original);
});
