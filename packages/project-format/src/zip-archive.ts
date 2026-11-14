import { isNonSharedByteView } from "./input-snapshot.js";
import { Inflate } from "fflate";
import { archiveCheck, ArchiveValidationError, assertUniqueArchivePaths, type ArchiveEntryKind } from "./archive-path.js";

/**
 * A deliberately bounded ZIP profile, independent of the MotionHarness document schema.
 * Supports single-volume ZIP32, Stored/Deflate, ASCII or flagged UTF-8 names,
 * regular files/directories, comments, and signed/unsigned ZIP32 descriptors.
 * Rejects ZIP64, encryption, extra fields, unknown creator OS/file types,
 * self-extracting prefixes, orphan records, overlapping records and trailers.
 * Specification: https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
 * No code execution, filesystem writes, permission restoration or link creation.
 */
export interface ArchiveLimits {
  maxArchiveBytes: number;
  maxExpandedBytes: number;
  maxEntryBytes: number;
  maxEntries: number;
  maxPathBytes: number;
}
// Byte sizes are unbounded by default; ZIP32 itself caps offsets and sizes at 4 GiB.
// Callers such as the Hub worker pass their own byte budgets.
export const DEFAULT_ARCHIVE_LIMITS: Readonly<ArchiveLimits> = Object.freeze({
  maxArchiveBytes: Number.MAX_SAFE_INTEGER, maxExpandedBytes: Number.MAX_SAFE_INTEGER,
  maxEntryBytes: Number.MAX_SAFE_INTEGER, maxEntries: 4096, maxPathBytes: 1024,
});
export interface ZipEntry {
  readonly path: string;
  readonly kind: ArchiveEntryKind;
  readonly compression: 0 | 8;
  readonly compressedSize: number;
  readonly size: number;
  readonly crc32: number;
  readonly localOffset: number;
  readonly dataOffset: number;
  readonly recordEnd: number;
}
export interface ZipArchiveIndex {
  readonly entries: readonly ZipEntry[];
  readonly expandedBytes: number;
  readonly centralDirectoryOffset: number;
}
/** Shared internal limit validation for readers and writers. */
export function resolveArchiveLimits(options: Partial<ArchiveLimits>): ArchiveLimits {
  archiveCheck(Object.keys(options).every(key => Object.hasOwn(DEFAULT_ARCHIVE_LIMITS, key)), "invalid_limits", "Unknown archive limit");
  const limits = { ...DEFAULT_ARCHIVE_LIMITS, ...options };
  for (const [key, value] of Object.entries(limits)) {
    archiveCheck(Number.isSafeInteger(value) && value >= 0 && (key !== "maxPathBytes" || value > 0), "invalid_limits", `Invalid archive limit: ${key}`);
  }
  return limits;
}
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function decodeName(bytes: Uint8Array, flags: number): string {
  archiveCheck(!!(flags & 0x800) || bytes.every(byte => byte < 128), "unsupported_encoding", "Non-ASCII ZIP names require the UTF-8 flag");
  try { return utf8.decode(bytes); }
  catch { throw new ArchiveValidationError("invalid_encoding", "ZIP filename is not valid UTF-8"); }
}
function assertNoExtra(bytes: Uint8Array, offset: number, length: number): void {
  if (!length) return;
  archiveCheck(length >= 4, "truncated_zip", "Truncated ZIP extra field");
  const view = new DataView(bytes.buffer, bytes.byteOffset + offset, length);
  archiveCheck(view.getUint16(2, true) + 4 <= length, "truncated_zip", "ZIP extra field exceeds its header");
  throw new ArchiveValidationError("unsupported_extra", `ZIP extra field 0x${view.getUint16(0, true).toString(16)} is not supported (including ZIP64/alternate names/link metadata)`);
}
function entryKind(path: string, madeBy: number, attributes: number): ArchiveEntryKind {
  const os = madeBy >>> 8;
  archiveCheck([0, 3, 19].includes(os), "unsupported_os", `Unsupported ZIP creator OS: ${os}`);
  const mode = attributes >>> 16;
  const type = mode & 0xf000;
  const dos = attributes & 0xffff;
  archiveCheck((dos & ~0x37) === 0, "unsupported_file_type", `Unsupported DOS file attributes: ${path}`);
  if (os === 0) archiveCheck(mode === 0, "unsupported_file_type", `Unexpected Unix attributes in DOS ZIP entry: ${path}`);
  else archiveCheck(type === 0 || type === 0x8000 || type === 0x4000, "unsupported_file_type", `ZIP symlink or special Unix file is forbidden: ${path}`);
  const directory = path.endsWith("/");
  archiveCheck(!(dos & 0x10) || directory, "file_type_mismatch", `Directory attribute without directory name: ${path}`);
  archiveCheck(type !== 0x4000 || directory, "file_type_mismatch", `Unix directory attribute without directory name: ${path}`);
  archiveCheck(type !== 0x8000 || !directory, "file_type_mismatch", `Regular Unix file has directory name: ${path}`);
  return directory ? "directory" : "file";
}

/** Checks structure and declared sizes only. Use readZipArchive to verify actual output and CRC. */
export function inspectZipArchive(bytes: Uint8Array, options: Partial<ArchiveLimits> = {}): ZipArchiveIndex {
  const limits = resolveArchiveLimits(options);
  archiveCheck(isNonSharedByteView(bytes), "invalid_input", "Expected ZIP bytes");
  archiveCheck(Object.prototype.toString.call(bytes.buffer) !== "[object SharedArrayBuffer]", "invalid_input", "Shared mutable archive buffers are not supported");
  archiveCheck(bytes.length <= limits.maxArchiveBytes, "archive_limit", "ZIP exceeds compressed archive size limit");
  archiveCheck(bytes.length >= 22, "truncated_zip", "ZIP end record is missing");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const candidates: number[] = [];
  for (let offset = bytes.length - 22; offset >= Math.max(0, bytes.length - 22 - 65535); offset--) {
    if (u32(offset) === 0x06054b50 && offset + 22 + u16(offset + 20) === bytes.length) candidates.push(offset);
  }
  archiveCheck(candidates.length === 1, "invalid_end_record", "Missing or ambiguous ZIP end record / trailing data");
  const end = candidates[0];
  archiveCheck(u16(end + 4) === 0 && u16(end + 6) === 0 && u16(end + 8) === u16(end + 10), "unsupported_multivolume", "Multi-volume ZIP is not supported");
  const count = u16(end + 10), directorySize = u32(end + 12), directoryStart = u32(end + 16);
  archiveCheck(count !== 0xffff && directorySize !== 0xffffffff && directoryStart !== 0xffffffff, "unsupported_zip64", "ZIP64 is not supported");
  archiveCheck(count <= limits.maxEntries, "entry_count_limit", "ZIP contains too many entries");
  archiveCheck(directoryStart + directorySize === end, "invalid_directory", "ZIP central directory bounds are inconsistent");
  const entries: ZipEntry[] = [];
  const pending: Array<{ entry: ZipEntry; flags: number; version: number; nameBytes: Uint8Array; time: number; date: number }> = [];
  let cursor = directoryStart, total = 0;
  for (let i = 0; i < count; i++) {
    archiveCheck(cursor + 46 <= end && u32(cursor) === 0x02014b50, "truncated_zip", "Missing/truncated ZIP central header");
    const madeBy = u16(cursor + 4), version = u16(cursor + 6), flags = u16(cursor + 8), method = u16(cursor + 10);
    archiveCheck([10, 20, 45].includes(version), "unsupported_version", `Unsupported ZIP extraction version: ${version}`);
    // client-zip uses version 45 even without ZIP64. Reject actual ZIP64 fields,
    // rather than mistaking the version hint alone for the feature.
    archiveCheck(method === 0 || method === 8, "unsupported_compression", `Unsupported ZIP compression: ${method}`);
    archiveCheck((flags & ~(0x808 | (method === 8 ? 6 : 0))) === 0, "unsupported_flags", "Encrypted or unsupported ZIP flags");
    const compressedSize = u32(cursor + 20), size = u32(cursor + 24), localOffset = u32(cursor + 42);
    archiveCheck(compressedSize !== 0xffffffff && size !== 0xffffffff && localOffset !== 0xffffffff, "unsupported_zip64", "ZIP64 entry is not supported");
    archiveCheck(u16(cursor + 34) === 0, "unsupported_multivolume", "ZIP entry belongs to another disk");
    const nameLength = u16(cursor + 28), extraLength = u16(cursor + 30), commentLength = u16(cursor + 32);
    const recordEnd = cursor + 46 + nameLength + extraLength + commentLength;
    archiveCheck(recordEnd <= end, "truncated_zip", "ZIP central filename/extra/comment exceeds directory");
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const path = decodeName(nameBytes, flags);
    const kind = entryKind(path, madeBy, u32(cursor + 38));
    assertNoExtra(bytes, cursor + 46 + nameLength, extraLength);
    archiveCheck(size <= limits.maxEntryBytes, "entry_size_limit", `ZIP entry is too large: ${path}`);
    total += size;
    archiveCheck(total <= limits.maxExpandedBytes, "expanded_size_limit", "ZIP declared expansion exceeds total limit");
    archiveCheck(method !== 0 || compressedSize === size, "size_mismatch", `Stored ZIP sizes disagree: ${path}`);
    archiveCheck(kind !== "directory" || (method === 0 && size === 0 && compressedSize === 0), "file_type_mismatch", `ZIP directory contains data: ${path}`);
    const entry: ZipEntry = { path, kind, compression: method, compressedSize, size, crc32: u32(cursor + 16), localOffset, dataOffset: 0, recordEnd: 0 };
    entries.push(entry);
    pending.push({ entry, flags, version, nameBytes, time: u16(cursor + 12), date: u16(cursor + 14) });
    cursor = recordEnd;
  }
  archiveCheck(cursor === end, "invalid_directory", "Unindexed ZIP central records or mismatched entry count");
  assertUniqueArchivePaths(entries, limits.maxPathBytes);
  pending.sort((a, b) => a.entry.localOffset - b.entry.localOffset);
  cursor = 0;
  for (let i = 0; i < pending.length; i++) {
    const { entry, flags, version, nameBytes, time, date } = pending[i];
    const offset = entry.localOffset;
    archiveCheck(offset === cursor && offset + 30 <= directoryStart && u32(offset) === 0x04034b50, "invalid_local_record", "ZIP prefix, overlap, gap, orphan or invalid local header");
    archiveCheck(u16(offset + 4) === version && u16(offset + 6) === flags && u16(offset + 8) === entry.compression && u16(offset + 10) === time && u16(offset + 12) === date, "header_mismatch", `ZIP local and central metadata disagree: ${entry.path}`);
    const nameLength = u16(offset + 26), extraLength = u16(offset + 28);
    const dataOffset = offset + 30 + nameLength + extraLength;
    archiveCheck(dataOffset <= directoryStart, "truncated_zip", "ZIP local filename/extra exceeds data region");
    archiveCheck(nameLength === nameBytes.length && nameBytes.every((byte, index) => byte === bytes[offset + 30 + index]), "header_mismatch", `ZIP local and central filenames disagree: ${entry.path}`);
    assertNoExtra(bytes, offset + 30 + nameLength, extraLength);
    const actualEnd = dataOffset + entry.compressedSize;
    const nextOffset = pending[i + 1]?.entry.localOffset ?? directoryStart;
    archiveCheck(nextOffset <= directoryStart && actualEnd <= nextOffset, "invalid_local_record", `ZIP data overlaps another record: ${entry.path}`);
    const centralValues = [entry.crc32, entry.compressedSize, entry.size];
    for (let j = 0; j < 3; j++) {
      const localValue = u32(offset + 14 + j * 4);
      archiveCheck(localValue === centralValues[j] || (!!(flags & 8) && localValue === 0), "header_mismatch", `ZIP local size/CRC disagrees: ${entry.path}`);
    }
    if (flags & 8) {
      const descriptorSize = nextOffset - actualEnd;
      archiveCheck(descriptorSize === 12 || descriptorSize === 16, "invalid_descriptor", `Unsupported/truncated ZIP data descriptor: ${entry.path}`);
      const descriptor = actualEnd + (descriptorSize === 16 ? 4 : 0);
      archiveCheck(descriptorSize !== 16 || u32(actualEnd) === 0x08074b50, "invalid_descriptor", "Invalid ZIP data descriptor signature");
      archiveCheck(centralValues.every((value, j) => u32(descriptor + j * 4) === value), "invalid_descriptor", `ZIP descriptor size/CRC disagrees: ${entry.path}`);
    } else archiveCheck(actualEnd === nextOffset, "invalid_local_record", `Unindexed ZIP data between records: ${entry.path}`);
    Object.assign(entry, { dataOffset, recordEnd: nextOffset });
    cursor = nextOffset;
  }
  archiveCheck(cursor === directoryStart, "invalid_local_record", "ZIP contains unindexed local data");
  return Object.freeze({ entries: Object.freeze(entries.map(entry => Object.freeze(entry))), expandedBytes: total, centralDirectoryOffset: directoryStart });
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc >>> 0;
});
/** Returns regular-file bytes only, after all entries pass actual size/CRC checks. */
export function readZipArchive(bytes: Uint8Array, options: Partial<ArchiveLimits> = {}): { index: ZipArchiveIndex; files: ReadonlyMap<string, Uint8Array> } {
  const limits = resolveArchiveLimits(options), index = inspectZipArchive(bytes, limits);
  const files = new Map<string, Uint8Array>();
  let total = 0;
  for (const entry of index.entries) {
    let crc = 0xffffffff, length = 0;
    const chunks: Uint8Array[] = [];
    const receive = (chunk: Uint8Array) => {
      length += chunk.length; total += chunk.length;
      archiveCheck(length <= limits.maxEntryBytes && total <= limits.maxExpandedBytes, "expanded_size_limit", `Actual ZIP expansion exceeds limit: ${entry.path}`);
      archiveCheck(length <= entry.size, "size_mismatch", `ZIP expands beyond its declared size: ${entry.path}`);
      for (const byte of chunk) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff];
      chunks.push(new Uint8Array(chunk));
    };
    const compressed = bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize);
    if (entry.compression === 0) receive(compressed);
    else {
      // Small compressed chunks bound decoder work between output-limit checks.
      // fflate may allocate one output chunk before this callback: this is not
      // an operating-system heap/CPU sandbox or a strict peak-memory guarantee.
      const inflate = new Inflate(receive);
      try {
        if (!compressed.length) inflate.push(compressed, true);
        for (let offset = 0; offset < compressed.length; offset += 1024) {
          inflate.push(compressed.subarray(offset, offset + 1024), offset + 1024 >= compressed.length);
        }
      } catch (error) {
        if (error instanceof ArchiveValidationError) throw error;
        throw new ArchiveValidationError("invalid_compressed_data", `Invalid Deflate stream: ${entry.path}`);
      }
    }
    archiveCheck(length === entry.size, "size_mismatch", `ZIP expanded size disagrees: ${entry.path}`);
    archiveCheck(((crc ^ 0xffffffff) >>> 0) === entry.crc32, "crc_mismatch", `ZIP CRC check failed: ${entry.path}`);
    if (entry.kind === "file") {
      const content = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) { content.set(chunk, offset); offset += chunk.length; }
      files.set(entry.path, content);
    }
  }
  return { index, files };
}
