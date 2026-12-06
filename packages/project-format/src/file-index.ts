import { archiveCheck, assertArchivePath, assertUniqueArchivePaths } from "./archive-path.js";

export interface ArchiveFileDeclaration {
  path: string;
  size: number;
  sha256: string;
}
/**
 * Checks the exact payload set and SHA-256 against a package manifest's index.
 * The named manifest itself is the sole unindexed regular file. This does not
 * parse/execute that manifest or establish authenticity of the package author.
 * Pass the verified regular-file map returned by readZipArchive.
 */
export async function verifyArchiveFileIndex(
  files: ReadonlyMap<string, Uint8Array>,
  declarations: readonly ArchiveFileDeclaration[],
  manifestPath = "manifest.json",
): Promise<void> {
  assertArchivePath(manifestPath);
  archiveCheck(files.has(manifestPath), "missing_manifest", `Archive is missing ${manifestPath}`);
  archiveCheck(Array.isArray(declarations), "invalid_file_index", "File index must be an array");
  archiveCheck(declarations.every(file => file && typeof file === "object" && typeof file.path === "string" &&
    Number.isSafeInteger(file.size) && file.size >= 0 && typeof file.sha256 === "string" && /^[a-f0-9]{64}$/.test(file.sha256)), "invalid_file_index", "Invalid file index path, size or SHA-256");
  assertUniqueArchivePaths([...files.keys()].map(path => ({ path, kind: "file" as const })));
  assertUniqueArchivePaths([{ path: manifestPath, kind: "file" }, ...declarations.map(file => ({ path: file.path, kind: "file" as const }))]);
  archiveCheck(declarations.length + 1 === files.size, "file_index_mismatch", "File index does not cover exactly the archive payload");
  for (const declaration of declarations) {
    const bytes = files.get(declaration.path);
    archiveCheck(bytes !== undefined, "file_index_mismatch", `Indexed file is missing: ${declaration.path}`);
    archiveCheck(bytes.length === declaration.size, "file_index_size", `Indexed file size differs: ${declaration.path}`);
  }
  archiveCheck(!!globalThis.crypto?.subtle, "crypto_unavailable", "SHA-256 verification requires Web Crypto");
  // Sequential digests avoid scheduling an additional full copy of every asset.
  for (const declaration of declarations) {
    const bytes = new Uint8Array(files.get(declaration.path)!);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const actual = [...digest].map(byte => byte.toString(16).padStart(2, "0")).join("");
    archiveCheck(actual === declaration.sha256, "file_index_hash", `Indexed file SHA-256 differs: ${declaration.path}`);
  }
}
