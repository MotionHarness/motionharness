import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { readZipArchive, verifyArchiveFileIndex } from "../src/index.js";
const source = strToU8("// original source\nexport const answer = 42;\n");
const declaration = () => ({ path: "src/entry.ts", size: source.length, sha256: createHash("sha256").update(source).digest("hex") });
const files = () => readZipArchive(zipSync({ "manifest.json": strToU8("{}"), "src/entry.ts": source })).files;

describe("complete payload index integrity", () => {
  it("verifies the exact original bytes with independent SHA-256", async () => {
    await expect(verifyArchiveFileIndex(files(), [declaration()])).resolves.toBeUndefined();
  });
  it("rejects missing/undeclared payloads and the wrong manifest", async () => {
    await expect(verifyArchiveFileIndex(files(), [])).rejects.toMatchObject({ code: "file_index_mismatch" });
    await expect(verifyArchiveFileIndex(files(), [{ ...declaration(), path: "missing.ts" }])).rejects.toMatchObject({ code: "file_index_mismatch" });
    await expect(verifyArchiveFileIndex(files(), [declaration()], "different.json")).rejects.toMatchObject({ code: "missing_manifest" });
  });
  it("rejects duplicate declarations and manifest self-indexing", async () => {
    await expect(verifyArchiveFileIndex(files(), [declaration(), declaration()])).rejects.toMatchObject({ code: "duplicate_path" });
    await expect(verifyArchiveFileIndex(files(), [{ ...declaration(), path: "manifest.json" }])).rejects.toMatchObject({ code: "duplicate_path" });
  });
  it("rejects renamed, Unicode-equivalent and traversal declarations", async () => {
    await expect(verifyArchiveFileIndex(files(), [{ ...declaration(), path: "SRC/entry.ts" }])).rejects.toMatchObject({ code: "file_index_mismatch" });
    await expect(verifyArchiveFileIndex(files(), [{ ...declaration(), path: "../outside" }])).rejects.toMatchObject({ code: "unsafe_path" });
    await expect(verifyArchiveFileIndex(files(), [{ ...declaration(), path: "é.ts" }, { ...declaration(), path: "e\u0301.ts" }])).rejects.toMatchObject({ code: "path_collision" });
  });
  it("checks size and SHA-256, even after ZIP CRC has succeeded", async () => {
    await expect(verifyArchiveFileIndex(files(), [{ ...declaration(), size: source.length + 1 }])).rejects.toMatchObject({ code: "file_index_size" });
    await expect(verifyArchiveFileIndex(files(), [{ ...declaration(), sha256: "0".repeat(64) }])).rejects.toMatchObject({ code: "file_index_hash" });
    for (const sha256 of ["", "not-a-hash", "F".repeat(64)]) await expect(verifyArchiveFileIndex(files(), [{ ...declaration(), sha256 }])).rejects.toMatchObject({ code: "invalid_file_index" });
  });
});
