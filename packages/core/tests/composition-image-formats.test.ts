// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { identifyCompositionAsset } from '../src/composition/assets.js';
import { validateStaticSvg } from '../src/composition/image-original.js';
const bytes = (source: string) => new TextEncoder().encode(source);
function ftyp(major: string, ...compatible: string[]) {
  const output = new Uint8Array(16 + compatible.length * 4);
  new DataView(output.buffer).setUint32(0, output.length);
  output.set(bytes('ftyp' + major), 4);
  compatible.forEach((brand, index) => output.set(bytes(brand), 16 + index * 4));
  return output;
}
it('distinguishes AVIF major/compatible brands from MP4 and rejects incomplete or unknown boxes', () => {
  expect(identifyCompositionAsset(ftyp('avif', 'mif1'))).toEqual({ kind: 'image', mime: 'image/avif' });
  expect(identifyCompositionAsset(ftyp('mif1', 'avif'))).toEqual({ kind: 'image', mime: 'image/avif' });
  expect(identifyCompositionAsset(ftyp('isom', 'mp42'))).toEqual({ kind: 'video', mime: 'video/mp4' });
  expect(() => identifyCompositionAsset(ftyp('heic', 'mif1'))).toThrow(/Unsupported ISO/);
  expect(() => identifyCompositionAsset(ftyp('avif', 'mif1').subarray(0, 17))).toThrow(/Invalid ISO/);
});
it('sniffs GIF and XML/comment-prefixed SVG originals independent of names', () => {
  expect(identifyCompositionAsset(bytes('GIF89a' + '\x01\0\x01\0\0\0\0')).mime).toBe('image/gif');
  expect(identifyCompositionAsset(bytes('<?xml version="1.0"?>\n<!-- logo -->\n<svg xmlns="http://www.w3.org/2000/svg"/>')).mime).toBe('image/svg+xml');
  expect(() => identifyCompositionAsset(bytes('not SVG <svg/>'))).toThrow(/Unsupported original/);
});
it('accepts static SVG including quoted local paint references but refuses independent clocks and external resources', () => {
  const svg = (content: string) => bytes(`<svg xmlns="http://www.w3.org/2000/svg">${content}</svg>`).buffer as ArrayBuffer;
  expect(() => validateStaticSvg(svg('<defs><linearGradient id="a"/></defs><rect fill="url(\'#a\')"/>'))).not.toThrow();
  for (const content of ['<animate attributeName="x"/>', '<script/>', '<style>@keyframes pulse{}</style>', '<image href="https://example.test/a.png"/>', '<rect fill="url(https://example.test/a)"/>']) expect(() => validateStaticSvg(svg(content))).toThrow();
});
