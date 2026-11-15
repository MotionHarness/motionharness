import type { AssetReference } from "@motionharness/sdk";
import { abortableImageWork, type GifResource } from "./gif-resource.js";
import { gifFrameIndex } from "./gif-timing.js";
/** Each displayed image pins its own PNG URL. Evicting a decoded-frame cache
 * cannot invalidate an image still used by a DOM texture consumer. */
export function createImagePresentation(
  gifFor: (reference: AssetReference) => GifResource | undefined,
  scope: AbortSignal,
) {
  const owners = new Map<
    HTMLImageElement,
    {
      token: object;
      requestedHash?: string;
      hash?: string;
      index?: number;
      url?: string;
      ready?: Promise<void>;
    }
  >();
  let closed = false;
  const release = (image: HTMLImageElement) => {
    const owner = owners.get(image);
    owners.delete(image);
    if (owner?.url) URL.revokeObjectURL(owner.url);
  };
  const dispose = () => {
    if (closed) return;
    closed = true;
    for (const image of owners.keys()) release(image);
    scope.removeEventListener("abort", dispose);
  };
  scope.addEventListener("abort", dispose, { once: true });
  return {
    async present(
      image: HTMLImageElement,
      reference: AssetReference,
      time: number,
      loop: boolean,
      requestSignal: AbortSignal,
    ) {
      const signal = AbortSignal.any([scope, requestSignal]);
      signal.throwIfAborted();
      if (closed) throw new Error("Image presentation is disposed");
      const gif = gifFor(reference);
      if (!gif) return;
      const index = gifFrameIndex(gif.timing, time, loop),
        owner = owners.get(image) ?? { token: {} };
      const token = {};
      owner.token = token;
      owner.requestedHash = reference.$asset;
      owners.set(image, owner);
      const active = () => {
        signal.throwIfAborted();
        if (closed || owners.get(image) !== owner || owner.token !== token)
          throw new DOMException("Image frame superseded", "AbortError");
      };
      if (
        owner.hash === reference.$asset &&
        owner.index === index &&
        owner.url
      ) {
        // React may restore the poster src while an asset replacement is
        // superseded. A cache hit must restore the requested displayed frame.
        if(image.src!==owner.url){image.src=owner.url;owner.ready=image.decode();}
        await abortableImageWork(owner.ready ?? Promise.resolve(), signal);
        active();
        return;
      }
      const blob = await gif.frame(time, loop, signal);
      active();
      const url = URL.createObjectURL(blob),
        staged = new Image();
      let assigned = false,
        previous: string | undefined;
      try {
        staged.src = url;
        await abortableImageWork(staged.decode(), signal);
        active();
        previous = owner.url;
        image.src = url;
        owner.url = url;
        owner.hash = reference.$asset;
        owner.index = index;
        owner.ready = image.decode();
        assigned = true;
        await abortableImageWork(owner.ready, signal);
        active();
      } finally {
        staged.src = "";
        if (!assigned) URL.revokeObjectURL(url);
        if (previous) URL.revokeObjectURL(previous);
      }
    },
    release,
    retain(hashes: ReadonlySet<string>) {
      for (const [image, owner] of owners)
        if (!hashes.has(owner.requestedHash ?? owner.hash ?? ""))
          release(image);
    },
    dispose,
  };
}
