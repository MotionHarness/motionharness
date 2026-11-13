import { stat } from 'node:fs/promises';
import { join } from 'node:path';

export async function releaseNoticeFiles(root) {
  const files = ['LICENSE'];
  for (const name of ['NOTICE', 'THIRD_PARTY_NOTICES.md']) {
    try {
      if (!(await stat(join(root, name))).isFile()) throw new Error(`Release notice is not a file: ${name}`);
      files.push(name);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return files;
}
