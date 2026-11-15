import { StreamTarget } from 'mediabunny';
import { aacRollRecoveryPatch } from './mp4-audio-metadata.js';

/** Native export pages live in a disposable Chrome profile. Keep encoded media
 * on disk there, then upload the File without constructing a whole-file buffer. */
export async function createMp4File() {
  const directory = await navigator.storage.getDirectory();
  const name = `mh-export-${crypto.randomUUID()}.mp4`;
  const handle = await directory.getFileHandle(name, { create: true });
  const stream = await handle.createWritable();
  const target = new StreamTarget(stream, { chunked: true, chunkSize: 1024 * 1024 });
  return {
    target,
    async artifact(audio: boolean): Promise<Blob> {
      if (audio) {
        const patch = await aacRollRecoveryPatch(await handle.getFile());
        if (patch) {
          const writer = await handle.createWritable({ keepExistingData: true });
          try { await writer.write({ type: 'write', position: patch.position, data: patch.bytes }); await writer.close(); }
          catch (error) { await writer.abort().catch(() => {}); throw error; }
        }
      }
      const file = await handle.getFile();
      return file.slice(0, file.size, 'video/mp4');
    },
    async discard() { await stream.abort().catch(() => {}); await directory.removeEntry(name).catch(() => {}); },
  };
}
