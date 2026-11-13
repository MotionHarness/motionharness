// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { createGifResource } from "../src/composition/gif-resource.js";
const bytes = () =>
  new Uint8Array(readFileSync("tests/fixtures/gif/timed-disposal.gif")).buffer;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function setup() {
  const close = vi.fn(),
    frameClose = vi.fn(),
    decode = vi.fn(async (_options: { frameIndex: number }) => ({
      image: { displayWidth: 6, displayHeight: 4, close: frameClose },
    }));
  vi.stubGlobal(
    "ImageDecoder",
    class {
      tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: 4 } };
      completed = Promise.resolve();
      decode = decode;
      close = close;
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
    (callback) => callback(new Blob(["png"])),
  );
  return { close, frameClose, decode };
}
it("caches requested frames and closes every decoded frame and the Scene decoder", async () => {
  const { close, frameClose, decode } = setup(),
    scope = new AbortController(),
    resource = await createGifResource(bytes(), scope.signal),
    request = new AbortController();
  const first = await resource.frame(0.35, false, request.signal);
  expect(decode).toHaveBeenCalledWith({
    frameIndex: 2,
    completeFramesOnly: true,
  });
  expect(await resource.frame(0.36, false, request.signal)).toBe(first);
  expect(decode).toHaveBeenCalledTimes(1);
  await resource.poster(request.signal);
  expect(frameClose).toHaveBeenCalledTimes(2);
  scope.abort();
  resource.dispose();
  expect(close).toHaveBeenCalledTimes(1);
  expect(() => resource.frame(0, false, request.signal)).toThrow();
});
it("does not decode queued frames after every interested request has been cancelled", async () => {
  const { decode } = setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  decode.mockImplementationOnce(async () => {
    await gate;
    return { image: { displayWidth: 6, displayHeight: 4, close: vi.fn() } };
  });
  const scope = new AbortController(),
    resource = await createGifResource(bytes(), scope.signal),
    request = new AbortController();
  const first = resource.frame(0, false, scope.signal);
  await Promise.resolve();
  const queued = resource.frame(0.2, false, request.signal);
  const rejected = queued.catch((error) => error);
  request.abort();
  await rejected;
  release();
  await first;
  await Promise.resolve();
  await Promise.resolve();
  expect(decode).toHaveBeenCalledTimes(1);
  resource.dispose();
});
it('closes a decoded frame even if the Scene was disposed while decode was pending',async()=>{
 const {decode,close,frameClose}=setup();let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});decode.mockImplementationOnce(async()=>{await gate;return {image:{displayWidth:6,displayHeight:4,close:frameClose}};});const scope=new AbortController(),resource=await createGifResource(bytes(),scope.signal);const work=resource.frame(.15,false,scope.signal).catch(error=>error);await Promise.resolve();scope.abort();expect((await work).name).toBe('AbortError');release();await Promise.resolve();await Promise.resolve();await Promise.resolve();expect(frameClose).toHaveBeenCalledTimes(1);expect(close).toHaveBeenCalledTimes(1);
});
