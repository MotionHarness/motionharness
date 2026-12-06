import { expect, it } from 'vitest';
import { captureUsesBt601, decodeBt601I420 } from '../src/capture-colors.js';

it('recognizes the mislabeled BT.601 primary colors from Linux tab capture', () => {
  expect(captureUsesBt601([[82, 90, 239], [144, 54, 34], [41, 239, 110]])).toBe(true);
});

it('preserves genuine BT.709 capture and rejects missing or unrelated calibration pixels', () => {
  expect(captureUsesBt601([[63, 102, 240], [173, 42, 26], [32, 240, 118]])).toBe(false);
  expect(captureUsesBt601([[128, 128, 128], [128, 128, 128], [128, 128, 128]])).toBe(false);
  expect(captureUsesBt601([])).toBe(false);
});

it('decodes limited-range BT.601 primaries with padded plane strides and offsets', () => {
  const bytes = new Uint8Array(40).fill(255);
  const planes = [{ offset: 5, stride: 8 }, { offset: 23, stride: 5 }, { offset: 31, stride: 5 }];
  for (let row = 0; row < 2; row += 1) bytes.set([82, 82, 144, 144, 41, 41], 5 + row * 8);
  bytes.set([90, 54, 239], 23);
  bytes.set([239, 34, 110], 31);
  const rgba = new Uint8ClampedArray(6 * 2 * 4);
  decodeBt601I420(bytes, planes, 6, 2, rgba);
  for (let row = 0; row < 2; row += 1) {
    for (const [index, expected] of [[254, 1, 0, 255], [0, 254, 0, 255], [0, 0, 253, 255]].entries()) {
      expect([...rgba.slice((row * 6 + index * 2) * 4, (row * 6 + index * 2) * 4 + 4)]).toEqual(expected);
    }
  }
});
