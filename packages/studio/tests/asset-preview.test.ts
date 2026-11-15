import { expect, it, vi } from "vitest";
import { createAssetPreviewLoader } from "../src/studio/asset-preview.js";
const info = { kind: "image", mime: "image/png", bytes: 1, thumbnail: "png" };
it("limits parallel preview decoding, skips cancelled queued work and reuses completed originals", async () => {
  const release: Array<() => void> = [],
    read = vi.fn(async () => {
      await new Promise<void>((resolve) => release.push(resolve));
      return info;
    });
  const load = createAssetPreviewLoader(read),
    a = new AbortController(),
    b = new AbortController(),
    c = new AbortController();
  const first = load("a", a.signal),
    second = load("b", b.signal),
    third = load("c", c.signal).catch((error) => error);
  expect(read).toHaveBeenCalledTimes(2);
  c.abort();
  release[0]();
  await first;
  expect((await third).name).toBe("AbortError");
  expect(read).toHaveBeenCalledTimes(2);
  release[1]();
  await second;
  expect(await load("a", a.signal)).toEqual(info);
  expect(read).toHaveBeenCalledTimes(2);
});

it('requests source-aspect thumbnails for filled Standard previews without changing default catalog previews', async () => {
  const read = vi.fn(async () => info), signal = new AbortController().signal;
  await createAssetPreviewLoader(read, 'assets/info', 'source')('wide-image', signal);
  expect(read).toHaveBeenLastCalledWith('assets/info?hash=wide-image&thumbnail=true&thumbnailFit=source', signal);
  await createAssetPreviewLoader(read)('wide-image', signal);
  expect(read).toHaveBeenLastCalledWith('assets/info?hash=wide-image&thumbnail=true', signal);
});

it('reads file metadata without decoding or sharing the thumbnail cache', async () => {
  const read=vi.fn(async()=>info),signal=new AbortController().signal,load=createAssetPreviewLoader(read);
  await load('file',signal,true);
  expect(read).toHaveBeenLastCalledWith('assets/info?hash=file&metadata=true',signal);
  await load('file',signal);
  expect(read).toHaveBeenLastCalledWith('assets/info?hash=file&thumbnail=true',signal);
  await load('file',signal,true);expect(read).toHaveBeenCalledTimes(2);
});
