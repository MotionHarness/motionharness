import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { crc32, deflateRawSync, gunzipSync, gzipSync, inflateRawSync } from 'node:zlib';
import { releasePlatforms } from './platform.mjs';

export const checksumsAssetName = 'SHA256SUMS.txt';
const maxUncompressedArchiveBytes = 512 * 1024 * 1024;
const dosEpochTime = 0x0000; // 00:00:00
const dosEpochDate = 0x0021; // 1980-01-01 (valid minimum DOS date)
const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');

export function githubReleaseStandaloneFilename(platform, version) {
  const spec = releasePlatforms[platform];
  assert(spec, `Unknown release platform: ${platform}`);
  return `motionharness-${version}-${platform}.${spec.os === 'win32' ? 'zip' : 'tar.gz'}`;
}

export function githubReleaseBridgeFilename(version) {
  return `motionharness-bridge-davinci-${version}.tgz`;
}

export function githubReleaseAssetNames(version) {
  return [
    ...Object.keys(releasePlatforms).map(platform => githubReleaseStandaloneFilename(platform, version)),
    githubReleaseBridgeFilename(version),
    checksumsAssetName,
  ].sort();
}

function validateRelativeArchivePath(path, allowTrailingSlash = false) {
  assert(typeof path === 'string' && path.length > 0, 'Archive path must be non-empty');
  assert(!path.startsWith('/') && !/[\\:\0]/.test(path), `Unsafe archive path: ${path}`);
  const normalized = allowTrailingSlash && path.endsWith('/') ? path.slice(0, -1) : path;
  assert(normalized.length > 0, `Unsafe archive path: ${path}`);
  for (const part of normalized.split('/')) {
    assert(part !== '' && part !== '.' && part !== '..', `Unsafe archive path: ${path}`);
  }
}

/** Write deterministic ustar + gzip archives using only Node.js built-ins. */
export async function writeTarGzEntries(entries, output) {
  const blocks = [];
  const octal = (value, width) => value.toString(8).padStart(width - 1, '0') + '\0';
  for (const entry of entries) {
    const isDirectory = Boolean(entry.directory);
    validateRelativeArchivePath(entry.path, isDirectory);
    const data = isDirectory ? Buffer.alloc(0) : Buffer.from(entry.bytes);
    const mode = (entry.mode ?? (isDirectory ? 0o755 : 0o644)) & 0o777;
    let name = isDirectory && !entry.path.endsWith('/') ? `${entry.path}/` : entry.path;
    let prefix = '';
    if (Buffer.byteLength(name) > 100) {
      const split = [...name.matchAll(/\//g)].map(match => match.index).reverse()
        .find(index => Buffer.byteLength(name.slice(0, index)) <= 155 && Buffer.byteLength(name.slice(index + 1)) <= 100);
      if (split === undefined) throw new Error(`Path exceeds ustar limits: ${name}`);
      prefix = name.slice(0, split);
      name = name.slice(split + 1);
    }
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write(octal(mode, 8), 100, 8);
    header.write(octal(0, 8), 108, 8);
    header.write(octal(0, 8), 116, 8);
    header.write(octal(data.length, 12), 124, 12);
    header.write(octal(0, 12), 136, 12);
    header.fill(32, 148, 156);
    header[156] = isDirectory ? 53 : 48;
    header.write('ustar\0', 257, 6);
    header.write('00', 263, 2);
    header.write('root', 265, 32);
    header.write('root', 297, 32);
    header.write(prefix, 345, 155);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    blocks.push(header);
    if (data.length) blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  const compressed = gzipSync(Buffer.concat(blocks));
  // Normalize the gzip OS header byte to Unix (3) for cross-OS determinism.
  if (compressed.length >= 10) compressed[9] = 3;
  await writeFile(output, compressed);
}

/** Audit a standalone .tar.gz archive in memory without extracting to disk. */
export async function inspectTarGzArchive(path) {
  const bytes = await readFile(path);
  const tar = gunzipSync(bytes, { maxOutputLength: maxUncompressedArchiveBytes });
  const text = (header, offset, length) => header.subarray(offset, offset + length).toString().split('\0')[0];
  const entries = new Map(), directories = new Set();
  let ended = false;
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) { ended = true; break; }
    const rawSize = text(header, 124, 12).trim();
    const rawChecksum = text(header, 148, 8).trim();
    assert(/^[0-7]+$/.test(rawSize) && /^[0-7]+$/.test(rawChecksum), 'Invalid tar header numeric field');
    const size = Number.parseInt(rawSize, 8);
    const checksum = Number.parseInt(rawChecksum, 8);
    assert.equal(header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0), checksum, 'Invalid tar header checksum');
    const prefix = text(header, 345, 155);
    const name = `${prefix ? `${prefix}/` : ''}${text(header, 0, 100)}`;
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) throw new Error('Truncated tar archive');
    const type = header[156];
    const rawMode = text(header, 100, 8).trim();
    assert(/^[0-7]+$/.test(rawMode), `Invalid tar entry mode: ${name}`);
    const mode = Number.parseInt(rawMode, 8);
    if (type === 53) {
      validateRelativeArchivePath(name, true);
      assert.equal(size, 0, 'Directory entries cannot contain payloads');
      const normalized = name.endsWith('/') ? name : `${name}/`;
      assert(!directories.has(normalized), `Duplicate tar directory: ${normalized}`);
      directories.add(normalized);
    } else if (type === 0 || type === 48) {
      validateRelativeArchivePath(name, false);
      assert(!entries.has(name), `Duplicate tar file: ${name}`);
      entries.set(name, { bytes: Buffer.from(tar.subarray(offset + 512, offset + 512 + size)), mode });
    } else {
      throw new Error('Only regular files and directories are allowed in release tar archives');
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  assert(ended, 'Incomplete tar archive');
  return { entries, directories, sha256: sha256Hex(bytes), bytes: bytes.length };
}

/** Write deterministic ZIP32 archives using only Node.js built-ins. */
export async function writeZipEntries(entries, output) {
  assert(entries.length <= 0xffff, 'Too many ZIP entries');
  const localParts = [], centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const isDirectory = Boolean(entry.directory);
    validateRelativeArchivePath(entry.path, isDirectory);
    const name = isDirectory && !entry.path.endsWith('/') ? `${entry.path}/` : entry.path;
    const nameBytes = Buffer.from(name, 'utf8');
    assert(nameBytes.length <= 0xffff, `ZIP path is too long: ${name}`);
    const data = isDirectory ? Buffer.alloc(0) : Buffer.from(entry.bytes);
    assert(data.length <= 0xffffffff, `ZIP entry exceeds 4 GiB limit: ${name}`);
    const checksum = isDirectory ? 0 : (crc32(data) >>> 0);
    let method = 0, payload = data;
    if (!isDirectory && data.length > 0) {
      const deflated = deflateRawSync(data);
      if (deflated.length < data.length) {
        method = 8;
        payload = deflated;
      }
    }
    assert(payload.length <= 0xffffffff && offset <= 0xffffffff, `ZIP archive exceeds 4 GiB limit: ${name}`);
    const mode = (entry.mode ?? (isDirectory ? 0o755 : 0o644)) & 0o777;
    const externalAttributes = ((((isDirectory ? 0o040000 : 0o100000) | mode) << 16) | (isDirectory ? 0x10 : 0)) >>> 0;

    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosEpochTime, 10);
    local.writeUInt16LE(dosEpochDate, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    nameBytes.copy(local, 30);
    localParts.push(local, payload);

    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosEpochTime, 12);
    central.writeUInt16LE(dosEpochDate, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(externalAttributes, 38);
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);
    centralParts.push(central);

    offset += local.length + payload.length;
  }
  const centralBuffer = Buffer.concat(centralParts);
  assert(offset <= 0xffffffff && centralBuffer.length <= 0xffffffff, 'ZIP central directory exceeds 4 GiB limit');
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  await writeFile(output, Buffer.concat([...localParts, centralBuffer, eocd]));
}

/** Audit a standalone .zip archive in memory without extracting to disk. */
export async function inspectZipArchive(path) {
  const bytes = await readFile(path);
  assert(bytes.length >= 22, 'Truncated ZIP archive');
  const eocdOffset = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(eocdOffset), 0x06054b50, 'Invalid ZIP end-of-central-directory signature');
  assert.equal(bytes.readUInt16LE(eocdOffset + 4), 0, 'Multi-disk ZIP archives are not supported');
  assert.equal(bytes.readUInt16LE(eocdOffset + 6), 0, 'Multi-disk ZIP archives are not supported');
  const entryCount = bytes.readUInt16LE(eocdOffset + 8);
  assert.equal(bytes.readUInt16LE(eocdOffset + 10), entryCount, 'ZIP entry counts disagree');
  const centralSize = bytes.readUInt32LE(eocdOffset + 12);
  const centralOffset = bytes.readUInt32LE(eocdOffset + 16);
  assert.equal(bytes.readUInt16LE(eocdOffset + 20), 0, 'Unexpected ZIP archive comment');
  assert.equal(centralOffset + centralSize, eocdOffset, 'ZIP central directory bounds are inconsistent');

  const entries = new Map(), directories = new Set();
  let cursor = centralOffset, expectedLocalOffset = 0;
  for (let index = 0; index < entryCount; index++) {
    assert(cursor + 46 <= eocdOffset, 'Truncated ZIP central directory entry');
    assert.equal(bytes.readUInt32LE(cursor), 0x02014b50, 'Invalid ZIP central directory signature');
    const versionMadeBy = bytes.readUInt16LE(cursor + 4);
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const expectedCrc = bytes.readUInt32LE(cursor + 16);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const uncompressedSize = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const externalAttributes = bytes.readUInt32LE(cursor + 38);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    assert(cursor + 46 + nameLength + extraLength + commentLength <= eocdOffset, 'Truncated ZIP central directory name');
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    cursor += 46 + nameLength + extraLength + commentLength;

    assert.equal(flags & 0x0009, 0, `Unsupported ZIP flags for ${name}`);
    assert([0, 8].includes(method), `Unsupported ZIP compression method for ${name}`);
    const isDirectory = name.endsWith('/');
    const unixMode = (versionMadeBy >> 8) === 3 ? (externalAttributes >>> 16) : 0;
    const fileType = unixMode & 0o170000;
    assert(fileType !== 0o120000, `Symlinks are not allowed in ZIP archives: ${name}`);
    if (isDirectory) assert(fileType === 0 || fileType === 0o040000, `Unsupported ZIP directory type: ${name}`);
    else assert(fileType === 0 || fileType === 0o100000, `Unsupported ZIP entry type: ${name}`);

    assert.equal(localOffset, expectedLocalOffset, `Non-contiguous ZIP local header for ${name}`);
    assert(localOffset + 30 <= centralOffset, `Truncated ZIP local header for ${name}`);
    assert.equal(bytes.readUInt32LE(localOffset), 0x04034b50, `Invalid ZIP local header signature for ${name}`);
    assert.equal(bytes.readUInt16LE(localOffset + 6), flags, `ZIP flags mismatch for ${name}`);
    assert.equal(bytes.readUInt16LE(localOffset + 8), method, `ZIP method mismatch for ${name}`);
    assert.equal(bytes.readUInt32LE(localOffset + 14), expectedCrc, `ZIP CRC mismatch in header for ${name}`);
    assert.equal(bytes.readUInt32LE(localOffset + 18), compressedSize, `ZIP compressed size mismatch for ${name}`);
    assert.equal(bytes.readUInt32LE(localOffset + 22), uncompressedSize, `ZIP uncompressed size mismatch for ${name}`);
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const payloadStart = localOffset + 30 + localNameLength + localExtraLength;
    const payloadEnd = payloadStart + compressedSize;
    assert(payloadEnd <= centralOffset, `Truncated ZIP payload for ${name}`);
    assert.equal(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength).toString('utf8'), name, `ZIP filename mismatch for ${name}`);
    expectedLocalOffset = payloadEnd;

    const payload = bytes.subarray(payloadStart, payloadEnd);
    const data = method === 0 ? Buffer.from(payload) : inflateRawSync(payload, { maxOutputLength: maxUncompressedArchiveBytes });
    assert.equal(data.length, uncompressedSize, `ZIP decompressed size mismatch for ${name}`);
    assert.equal(crc32(data) >>> 0, expectedCrc, `ZIP CRC-32 verification failed for ${name}`);

    if (isDirectory) {
      validateRelativeArchivePath(name, true);
      assert.equal(data.length, 0, `ZIP directory cannot contain payload: ${name}`);
      assert(!directories.has(name), `Duplicate ZIP directory: ${name}`);
      directories.add(name);
    } else {
      validateRelativeArchivePath(name, false);
      assert(!entries.has(name), `Duplicate ZIP file: ${name}`);
      entries.set(name, { bytes: data, mode: unixMode & 0o777 });
    }
  }
  assert.equal(cursor, eocdOffset, 'Unexpected trailing bytes in ZIP central directory');
  assert.equal(expectedLocalOffset, centralOffset, 'Unexpected gap before ZIP central directory');
  return { entries, directories, sha256: sha256Hex(bytes), bytes: bytes.length };
}

export function parseChecksumsFile(text) {
  assert(typeof text === 'string' && text.length > 0, 'SHA256SUMS.txt must be non-empty');
  assert(text.endsWith('\n'), 'SHA256SUMS.txt must end with a newline');
  const lines = text.slice(0, -1).split('\n');
  const entries = new Map();
  for (const line of lines) {
    const match = /^([a-f0-9]{64})  ([^\s/\\]+)$/.exec(line);
    assert(match, `Invalid SHA256SUMS.txt line: ${line}`);
    const [, hash, filename] = match;
    assert(!entries.has(filename), `Duplicate SHA256SUMS.txt entry: ${filename}`);
    entries.set(filename, hash);
  }
  return entries;
}
