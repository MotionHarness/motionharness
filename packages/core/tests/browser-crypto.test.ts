import { afterEach, expect, it, vi } from 'vitest';
import { randomUuid, sha256Hex } from '../src/browser-crypto.js';

afterEach(() => vi.unstubAllGlobals());

it('keeps UUID and original-byte hashing available on plain HTTP Studio origins', async () => {
  const browserCrypto = globalThis.crypto;
  const bytes = new TextEncoder().encode('abc');
  const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  expect(await sha256Hex(bytes)).toBe(expected);
  vi.stubGlobal('crypto', { getRandomValues: browserCrypto.getRandomValues.bind(browserCrypto) });
  expect(randomUuid()).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  expect(await sha256Hex(bytes)).toBe(expected);
});
