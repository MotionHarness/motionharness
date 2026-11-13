import { MH_CAPTURE_SYNC_MARKER_SIZE, type MhCaptureLayout } from './capture-layout.js';

type YuvSample = readonly [number, number, number];
type Matrix = 'smpte170m' | 'bt709';

// Chromium's software tab capture can produce limited-range BT.601 I420 while
// reporting BT.709. Measure known colors outside the copied scene; neither the
// operating system nor a browser version establishes the actual conversion.
export function captureUsesBt601(samples: readonly YuvSample[]) {
  if (samples.length !== 3) return false;
  const error = (matrix: Matrix) => {
    const [kr, kb] = matrix === 'smpte170m' ? [.299, .114] : [.2126, .0722];
    return samples.reduce((sum, sample, channel) => {
      const luminance = [kr, 1 - kr - kb, kb][channel];
      const red = channel === 0 ? 1 : 0, blue = channel === 2 ? 1 : 0;
      const expected = [16 + 219 * luminance, 128 + 112 * (blue - luminance) / (1 - kb), 128 + 112 * (red - luminance) / (1 - kr)];
      return sum + sample.reduce((total, value, plane) => total + Math.abs(value - expected[plane]), 0);
    }, 0);
  };
  const bt601 = error('smpte170m');
  return bt601 < 36 && bt601 + 24 < error('bt709');
}

export function decodeBt601I420(bytes: Uint8Array, planes: readonly PlaneLayout[], width: number, height: number, rgba: Uint8ClampedArray) {
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const luminance = (bytes[planes[0].offset + y * planes[0].stride + x] - 16) * 255 / 219;
      const chromaX = Math.floor(x / 2), chromaY = Math.floor(y / 2);
      const u = (bytes[planes[1].offset + chromaY * planes[1].stride + chromaX] - 128) * 255 / 224;
      const v = (bytes[planes[2].offset + chromaY * planes[2].stride + chromaX] - 128) * 255 / 224;
      const offset = (y * width + x) * 4;
      rgba[offset] = luminance + 1.402 * v;
      rgba[offset + 1] = luminance - .344136 * u - .714136 * v;
      rgba[offset + 2] = luminance + 1.772 * u;
      rgba[offset + 3] = 255;
    }
  }
}

export function createCaptureColorCalibration(element: HTMLElement) {
  const strip = document.createElement('div');
  Object.assign(strip.style, {
    position: 'absolute', left: '0', bottom: '0', height: `${MH_CAPTURE_SYNC_MARKER_SIZE - 4}px`,
    display: 'flex', zIndex: '4', pointerEvents: 'none', contain: 'strict',
    width: `${MH_CAPTURE_SYNC_MARKER_SIZE * 3}px`,
  });
  strip.setAttribute('data-mh-capture-color-calibration', '');
  for (const color of ['#ff0000', '#00ff00', '#0000ff']) {
    const patch = document.createElement('div');
    Object.assign(patch.style, { width: `${MH_CAPTURE_SYNC_MARKER_SIZE}px`, height: '100%', background: color });
    strip.append(patch);
  }
  element.append(strip);
  let signature = '', correct = false;
  let bytes = new Uint8Array(0), rgba = new Uint8ClampedArray(0);
  return {
    async frame(frame: VideoFrame, layout: MhCaptureLayout): Promise<VideoFrame> {
      if (frame.format !== 'I420' || frame.colorSpace.fullRange !== false || frame.colorSpace.matrix !== 'bt709') return frame;
      const width = frame.visibleRect?.width ?? frame.codedWidth, height = frame.visibleRect?.height ?? frame.codedHeight;
      const nextSignature = `${width}:${height}:${JSON.stringify(frame.colorSpace.toJSON())}`;
      if (signature === nextSignature && !correct) return frame;
      const size = frame.allocationSize();
      if (bytes.length !== size) bytes = new Uint8Array(size);
      const planes = await frame.copyTo(bytes);
      if (signature !== nextSignature) {
        const samples = [0, 1, 2].map(channel => {
          const x = Math.min(width - 1, Math.floor((channel + .5) * MH_CAPTURE_SYNC_MARKER_SIZE * width / layout.frameWidth));
          const y = Math.min(height - 1, Math.floor((layout.frameHeight - (MH_CAPTURE_SYNC_MARKER_SIZE - 4) / 2) * height / layout.frameHeight));
          return planes.map((plane, index) => bytes[plane.offset + Math.floor(y / (index ? 2 : 1)) * plane.stride + Math.floor(x / (index ? 2 : 1))]) as unknown as YuvSample;
        });
        correct = captureUsesBt601(samples);
        signature = nextSignature;
      }
      if (!correct) return frame;
      if (rgba.length !== width * height * 4) rgba = new Uint8ClampedArray(width * height * 4);
      decodeBt601I420(bytes, planes, width, height, rgba);
      // Materialize RGB so Canvas cannot apply the incorrect YUV metadata (or
      // another browser-specific YUV shader) a second time.
      return new VideoFrame(rgba, {
        format: 'RGBA', codedWidth: width, codedHeight: height, timestamp: frame.timestamp,
        displayWidth: frame.displayWidth, displayHeight: frame.displayHeight,
        colorSpace: { primaries: 'bt709', transfer: 'iec61966-2-1', matrix: 'rgb', fullRange: true },
      });
    },
    dispose() { strip.remove(); },
  };
}
