import { selectReleasePlatforms } from './platform.mjs';

/** Build-only options shared by the native and npm assembly entrypoints. */
export function parseBuildOptions(args, { allowCandidate = true, requireOutput = false, allowPlatforms = false } = {}) {
  let candidate = false, authEnabled = true, outputDirectory, platformIds;
  for (let index = 0; index < args.length; index++) {
    const option = args[index];
    if (option === '--candidate') {
      if (!allowCandidate || candidate) throw new Error('Unsupported or repeated --candidate option');
      candidate = true;
    } else if (option === '--no-auth') {
      if (!authEnabled) throw new Error('Repeated --no-auth option');
      authEnabled = false;
    } else if (option === '--out') {
      const value = args[++index];
      if (outputDirectory !== undefined || !value || value.startsWith('--')) throw new Error('--out requires one new output directory');
      outputDirectory = value;
    } else if (option === '--platforms' && allowPlatforms) {
      const value = args[++index];
      if (platformIds !== undefined || !value || value.startsWith('--')) throw new Error('--platforms requires one comma-separated platform list');
      platformIds = value.split(',');
    } else throw new Error(`Unsupported release option: ${option}`);
  }
  if (requireOutput && outputDirectory === undefined) throw new Error('--out is required');
  return { candidate, authEnabled, outputDirectory, ...(allowPlatforms ? { platforms: selectReleasePlatforms(platformIds) } : {}) };
}
