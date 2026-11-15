/** GIF89a delays are integer hundredths of a second. Parsing timing separately
 * avoids browser playback-delay heuristics changing the authored timeline. */
export interface GifTiming {
  width: number;
  height: number;
  ends: readonly number[];
  duration: number;
}
export function parseGifTiming(bytes: Uint8Array): GifTiming {
  let offset = 0;
  const take = (count: number) => {
    if (offset + count > bytes.length)
      throw new Error("Truncated GIF original");
    const data = bytes.subarray(offset, offset + count);
    offset += count;
    return data;
  };
  const byte = () => take(1)[0],
    u16 = (data: Uint8Array, index: number) =>
      data[index] | (data[index + 1] << 8);
  const header = String.fromCharCode(...take(6));
  if (header !== "GIF87a" && header !== "GIF89a")
    throw new Error("Invalid GIF header");
  const screen = take(7),
    width = u16(screen, 0),
    height = u16(screen, 2);
  if (!width || !height) throw new Error("Invalid GIF dimensions");
  if (screen[4] & 128) take(3 * 2 ** ((screen[4] & 7) + 1));
  const blocks = () => {
    for (let size = byte(); size; size = byte()) take(size);
  };
  const ends: number[] = [];
  let delay = 0,
    total = 0,
    terminated = false;
  while (offset < bytes.length) {
    const tag = byte();
    if (tag === 0x3b) {
      terminated = true;
      break;
    }
    if (tag === 0x21) {
      const label = byte();
      if (label === 0xf9) {
        if (byte() !== 4) throw new Error("Invalid GIF control extension");
        const control = take(4);
        delay = u16(control, 1);
        if (byte() !== 0) throw new Error("Invalid GIF control terminator");
      } else {
        if (label === 1)
          throw new Error("GIF plain-text graphics are not supported");
        blocks();
      }
    } else if (tag === 0x2c) {
      const image = take(9),
        left = u16(image, 0),
        top = u16(image, 2),
        w = u16(image, 4),
        h = u16(image, 6);
      if (!w || !h || left + w > width || top + h > height)
        throw new Error("Invalid GIF frame bounds");
      if (image[8] & 128) take(3 * 2 ** ((image[8] & 7) + 1));
      const codeSize = byte();
      if (codeSize < 2 || codeSize > 8)
        throw new Error("Invalid GIF LZW code size");
      blocks();
      total += delay;
      ends.push(total);
      delay = 0;
    } else throw new Error("Invalid GIF block");
  }
  if (!terminated || !ends.length) throw new Error("Incomplete GIF original");
  return { width, height, ends: Object.freeze(ends), duration: total / 100 };
}
export function gifFrameIndex(
  timing: GifTiming,
  time: number,
  loop: boolean,
): number {
  if (!Number.isFinite(time)) throw new Error("GIF time must be finite");
  if (timing.duration === 0) return timing.ends.length - 1;
  let seconds = Math.max(0, time);
  if (loop) seconds %= timing.duration;
  else if (seconds >= timing.duration) return timing.ends.length - 1;
  let position = seconds * 100;
  const nearest = Math.round(position);
  if (
    Math.abs(position - nearest) <=
    Number.EPSILON * 8 * Math.max(1, Math.abs(position))
  )
    position = nearest;
  let low = 0,
    high = timing.ends.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (timing.ends[mid] > position) high = mid;
    else low = mid + 1;
  }
  return low;
}
