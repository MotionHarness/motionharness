// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import type { AssetReference } from "@motionharness/sdk";
import { createImagePresentation } from "../src/composition/image-presentation.js";
const reference: AssetReference = {
  $asset: "a".repeat(64),
  kind: "image",
  name: "test.gif",
};
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function setup() {
  let serial = 0;
  const revoke = vi.fn();
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      decode() {
        return Promise.resolve();
      }
    },
  );
  vi.stubGlobal(
    "URL",
    Object.assign(class {}, {
      createObjectURL: vi.fn(() => `blob:frame-${++serial}`),
      revokeObjectURL: revoke,
    }),
  );
  const frame = vi.fn(async () => new Blob(["png"])),
    gif = {
      timing: { width: 1, height: 1, ends: [10, 20], duration: 0.2 },
      frame,
      poster: async () => new Blob(),
      dispose: () => {},
    };
  const scope = new AbortController(),
    presenter = createImagePresentation(() => gif, scope.signal),
    image = document.createElement("img");
  image.decode = vi.fn(async () => {});
  return { frame, revoke, scope, presenter, image };
}
it("a newer request for the displayed frame supersedes a pending different frame", async () => {
  const { frame, revoke, scope, presenter, image } = setup();
  await presenter.present(image, reference, 0, false, scope.signal);
  const first = image.src;
  let resolve!: (value: Blob) => void;
  frame.mockImplementationOnce(
    () =>
      new Promise<Blob>((done) => {
        resolve = done;
      }),
  );
  const pending = presenter
    .present(image, reference, 0.15, false, scope.signal)
    .catch((error) => error);
  await presenter.present(image, reference, 0.01, false, scope.signal);
  resolve(new Blob(["next"]));
  expect((await pending).name).toBe("AbortError");
  expect(image.src).toBe(first);
  expect(revoke).not.toHaveBeenCalled();
  presenter.release(image);
  expect(revoke).toHaveBeenCalledExactlyOnceWith(first);
});
it("pins each visible image independently and releases all URLs with its Scene", async () => {
  const { scope, presenter, image, revoke } = setup(),
    other = document.createElement("img");
  other.decode = vi.fn(async () => {});
  await presenter.present(image, reference, 0, false, scope.signal);
  await presenter.present(other, reference, 0.15, false, scope.signal);
  const first = image.src,
    second = other.src;
  expect(second).not.toBe(first);
  presenter.release(image);
  expect(revoke).toHaveBeenCalledExactlyOnceWith(first);
  scope.abort();
  presenter.dispose();
  expect(revoke.mock.calls.map(([url]) => url)).toEqual([first, second]);
});
it('restores the cached frame when React has reset the element to its poster',async()=>{
 const {scope,presenter,image,frame}=setup();await presenter.present(image,reference,.15,false,scope.signal);const displayed=image.src;image.src='blob:poster';await presenter.present(image,reference,.16,false,scope.signal);expect(image.src).toBe(displayed);expect(frame).toHaveBeenCalledTimes(1);presenter.dispose();
});
it('cancelled staging releases the unused PNG URL and preserves the displayed image',async()=>{
 const {scope,presenter,image,revoke}=setup();image.src='blob:existing-poster';let entered!:()=>void;const started=new Promise<void>(resolve=>{entered=resolve;});vi.stubGlobal('Image',class{src='';decode(){entered();return new Promise<void>(()=>{});}});const request=new AbortController(),work=presenter.present(image,reference,.15,false,request.signal).catch(error=>error);await started;request.abort();expect((await work).name).toBe('AbortError');expect(image.src).toBe('blob:existing-poster');expect(revoke).toHaveBeenCalledTimes(1);scope.abort();
});
