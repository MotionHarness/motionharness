/** Portable archive paths. Validation never renames or normalizes the stored name. */
export type ArchiveEntryKind = "file" | "directory";
export class ArchiveValidationError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = "ArchiveValidationError";
  }
}
export function archiveCheck(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) throw new ArchiveValidationError(code, message);
}
const encoder = new TextEncoder();
const forbidden = /[<>:"\\|?*\p{Cc}\p{Cf}]/u;
const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9]|lpt[0-9])(?:\.|$)/i;
/** Conservative NFKC/case equivalence, also used for every parent directory. */
export function archivePathKey(path: string): string {
  return path.normalize("NFKC").toUpperCase().toLowerCase();
}
export function assertArchivePath(path: string, kind: ArchiveEntryKind = "file", maxBytes = 1024): void {
  archiveCheck(typeof path === "string" && !!path, "unsafe_path", "Archive path must be a nonempty string");
  archiveCheck(Number.isSafeInteger(maxBytes) && maxBytes > 0, "invalid_limits", "Path limit must be a positive integer");
  archiveCheck(encoder.encode(path).length <= maxBytes, "path_limit", `Archive path is too long: ${path}`);
  archiveCheck(!/[\uD800-\uDFFF]/u.test(path), "unsafe_path", "Archive path contains an unpaired surrogate");
  archiveCheck(kind === "file" || kind === "directory", "unsafe_path", "Unknown archive entry kind");
  archiveCheck(kind === "directory" ? path.endsWith("/") : !path.endsWith("/"), "unsafe_path", `Entry kind and path disagree: ${path}`);
  const body = kind === "directory" ? path.slice(0, -1) : path;
  const segments = body.split("/");
  archiveCheck(segments.length <= 64, "path_limit", "Archive path is too deeply nested");
  for (const segment of segments) {
    // Validate both spellings to reject compatibility characters that turn into
    // separators, traversal or reserved device names on a target filesystem.
    for (const value of [segment, archivePathKey(segment)]) {
      archiveCheck(value !== "" && value !== "." && value !== ".." && !value.includes("/") &&
        !forbidden.test(value) && !/[. ]$/.test(value) && !reserved.test(value) &&
        !/%(?:2e|2f|5c|00)/i.test(value), "unsafe_path", `Unsafe archive path: ${path}`);
    }
  }
}

export function assertUniqueArchivePaths(entries: readonly { path: string; kind: ArchiveEntryKind }[], maxBytes = 1024): void {
  const nodes = new Map<string, { spelling: string; kind: ArchiveEntryKind; explicit: boolean }>();
  for (const entry of entries) {
    assertArchivePath(entry.path, entry.kind, maxBytes);
    const segments = (entry.kind === "directory" ? entry.path.slice(0, -1) : entry.path).split("/");
    for (let i = 1; i <= segments.length; i++) {
      const spelling = segments.slice(0, i).join("/");
      const key = archivePathKey(spelling);
      const explicit = i === segments.length;
      const kind = explicit ? entry.kind : "directory";
      const previous = nodes.get(key);
      if (previous) {
        archiveCheck(previous.spelling === spelling, "path_collision", `Equivalent archive paths: ${previous.spelling} and ${spelling}`);
        archiveCheck(previous.kind === kind, "path_conflict", `A file is also used as a directory: ${spelling}`);
        archiveCheck(!(explicit && previous.explicit), "duplicate_path", `Duplicate archive path: ${entry.path}`);
        previous.explicit ||= explicit;
      } else nodes.set(key, { spelling, kind, explicit });
    }
  }
}
