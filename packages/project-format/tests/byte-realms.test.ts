import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { isNonSharedByteView } from "../src/input-snapshot.js";

it("accepts native byte views from other realms without accepting shared or forged buffers", () => {
  expect(isNonSharedByteView(runInNewContext("new Uint8Array([1,2,3])"))).toBe(true);
  expect(isNonSharedByteView(new DataView(new ArrayBuffer(2)))).toBe(false);
  expect(isNonSharedByteView(Object.create(Uint8Array.prototype))).toBe(false);
  const shared = new Uint8Array(new SharedArrayBuffer(2));
  Object.defineProperty(shared, "buffer", { value: new ArrayBuffer(2) });
  expect(isNonSharedByteView(shared)).toBe(false);
});
